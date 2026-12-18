//! Shared OS/libuv primitives, O(1) generational connection slab, loop-synced clock,
//! and zero-copy read/write helpers for `uv` and Linux `epoll` backends.

#![cfg(any(unix, windows))]

use std::alloc::{alloc_zeroed, dealloc, Layout};
use std::ffi::{c_int, c_void};
use std::io;
use std::mem::MaybeUninit;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, TcpListener as StdTcpListener};
#[cfg(unix)]
use std::os::fd::{AsRawFd, IntoRawFd, OwnedFd, RawFd};
#[cfg(windows)]
use std::os::windows::io::{AsRawSocket, FromRawSocket, IntoRawSocket, OwnedSocket, RawSocket};
use std::sync::{Arc, OnceLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

#[cfg(windows)]
use windows_sys::Win32::Foundation::{SetHandleInformation, HANDLE, HANDLE_FLAG_INHERIT};
#[cfg(windows)]
use windows_sys::Win32::Networking::WinSock;
#[cfg(windows)]
use windows_sys::Win32::System::LibraryLoader::{
    GetModuleHandleA, GetModuleHandleW, GetProcAddress,
};

use nifra_http::date::{self, ClockLeaseGuard};
use nifra_tls::{feed_ciphertext, ServerConnection, SniCertInput, TlsError, TlsInput, TlsStore};

use crate::uv::{UvCallbacks, WriteResult};
use crate::{ConnAction, SocketConfig};

pub(crate) const UV_CHECK: c_int = 2;
pub(crate) const UV_POLL: c_int = 8;
pub(crate) const UV_TIMER: c_int = 13;

pub(crate) const UV_READABLE: c_int = 1;
pub(crate) const UV_WRITABLE: c_int = 2;

pub(crate) const READ_SCRATCH_SIZE: usize = 64 * 1024;
pub(crate) const SHRINK_THRESHOLD: usize = 64 * 1024;
pub(crate) const MAX_WRITE_BUF_BYTES: usize = 16 * 1024 * 1024;
pub(crate) const MAX_READ_PER_EVENT: usize = 256 * 1024;
pub(crate) const DATE_TICK_INTERVAL_MS: u64 = 250;
pub(crate) const IDLE_SWEEP_INTERVAL_MS: u64 = 1_000;
pub(crate) const HALF_CLOSE_GRACE: Duration = Duration::from_millis(250);
pub(crate) const HANDLE_ALIGN: usize = 16;
const SENT_PREFIX_COMPACT_BYTES: usize = 64 * 1024;
/// Unsent output past this stops the connection being read, so a peer that does not read cannot
/// make the server answer (and hold) more.
const WRITE_PAUSE_BYTES: usize = 1024 * 1024;
/// An unmasked, empty RFC 6455 Ping.
pub(crate) const WS_PING_FRAME: [u8; 2] = [0x89, 0x00];

/// Number of low bits reserved for the slot index inside a `conn_id`.
///
/// A retired id is refused only until its slot has been reused `MAX_GEN` times, so the generation
/// takes 12 of the bits a 262,144-connection slab leaves free (keeping bit 30 free for virtual H2 WebSocket ids).
pub const SLOT_BITS: u32 = 18;
pub const SLOT_MASK: u32 = (1 << SLOT_BITS) - 1;
const MAX_SLOTS: usize = 1 << SLOT_BITS;
const MAX_GEN: u16 = 4095; // keeps bits 30..31 = 0 so every conn_id stays below H2_WS_ID_BIT (1 << 30)

/// Extract the direct O(1) slot index from a `conn_id`.
#[inline]
pub const fn conn_slot(conn_id: u32) -> usize {
    (conn_id & SLOT_MASK) as usize
}

pub(crate) type UvPollCb = unsafe extern "C" fn(handle: *mut c_void, status: c_int, events: c_int);
pub(crate) type UvCheckCb = unsafe extern "C" fn(handle: *mut c_void);
pub(crate) type UvTimerCb = unsafe extern "C" fn(handle: *mut c_void);
pub(crate) type UvCloseCb = unsafe extern "C" fn(handle: *mut c_void);

#[cfg(unix)]
pub(crate) type RawSock = RawFd;
#[cfg(unix)]
pub(crate) type OwnedSock = OwnedFd;
#[cfg(unix)]
pub(crate) type UvOsSock = c_int;
#[cfg(unix)]
pub(crate) const INVALID_SOCK: RawSock = -1;

#[cfg(windows)]
pub(crate) type RawSock = RawSocket;
#[cfg(windows)]
pub(crate) type OwnedSock = OwnedSocket;
#[cfg(windows)]
pub(crate) type UvOsSock = usize;
#[cfg(windows)]
pub(crate) const INVALID_SOCK: RawSock = WinSock::INVALID_SOCKET as RawSock;

#[inline]
pub(crate) fn is_valid_sock(sock: RawSock) -> bool {
    #[cfg(unix)]
    {
        sock >= 0
    }
    #[cfg(windows)]
    {
        sock != INVALID_SOCK
    }
}

#[inline]
pub(crate) fn into_raw_sock(sock: OwnedSock) -> RawSock {
    #[cfg(unix)]
    {
        sock.into_raw_fd()
    }
    #[cfg(windows)]
    {
        sock.into_raw_socket()
    }
}

#[inline]
pub(crate) fn as_raw_sock(sock: &OwnedSock) -> RawSock {
    #[cfg(unix)]
    {
        sock.as_raw_fd()
    }
    #[cfg(windows)]
    {
        sock.as_raw_socket()
    }
}

#[inline]
pub(crate) fn tcp_into_owned_sock(listener: StdTcpListener) -> OwnedSock {
    #[cfg(unix)]
    {
        OwnedFd::from(listener)
    }
    #[cfg(windows)]
    {
        OwnedSocket::from(listener)
    }
}

#[inline]
pub(crate) fn to_uv_os_sock(sock: RawSock) -> UvOsSock {
    sock as UvOsSock
}

pub(crate) struct UvApi {
    pub handle_get_data: unsafe extern "C" fn(*const c_void) -> *mut c_void,
    pub handle_set_data: unsafe extern "C" fn(*mut c_void, *mut c_void),
    #[allow(dead_code)] // Used by Linux epoll/io_uring backends (`cfg(target_os = "linux")`)
    pub poll_init: unsafe extern "C" fn(*mut c_void, *mut c_void, c_int) -> c_int,
    pub poll_init_socket: unsafe extern "C" fn(*mut c_void, *mut c_void, UvOsSock) -> c_int,
    pub poll_start: unsafe extern "C" fn(*mut c_void, c_int, UvPollCb) -> c_int,
    pub poll_stop: unsafe extern "C" fn(*mut c_void) -> c_int,
    pub check_init: unsafe extern "C" fn(*mut c_void, *mut c_void) -> c_int,
    pub check_start: unsafe extern "C" fn(*mut c_void, UvCheckCb) -> c_int,
    pub check_stop: unsafe extern "C" fn(*mut c_void) -> c_int,
    pub timer_init: unsafe extern "C" fn(*mut c_void, *mut c_void) -> c_int,
    pub timer_start: unsafe extern "C" fn(*mut c_void, UvTimerCb, u64, u64) -> c_int,
    pub timer_stop: unsafe extern "C" fn(*mut c_void) -> c_int,
    pub now: unsafe extern "C" fn(*const c_void) -> u64,
    pub unref: unsafe extern "C" fn(*mut c_void),
    pub close: unsafe extern "C" fn(*mut c_void, UvCloseCb),
    pub is_closing: unsafe extern "C" fn(*const c_void) -> c_int,
    pub poll_size: usize,
    pub check_size: usize,
    pub timer_size: usize,
}

// SAFETY: `UvApi` holds only immutable function pointers and handle-size integers resolved once.
unsafe impl Send for UvApi {}
// SAFETY: `UvApi` holds only immutable function pointers and handle-size integers resolved once.
unsafe impl Sync for UvApi {}

static UV_API: OnceLock<Result<UvApi, String>> = OnceLock::new();

unsafe fn resolve_sym<T>(name: &'static [u8]) -> Result<T, String> {
    #[cfg(unix)]
    let ptr = libc::dlsym(libc::RTLD_DEFAULT, name.as_ptr().cast());
    #[cfg(windows)]
    let ptr = {
        let candidates: [*const u8; 4] = [
            std::ptr::null(),
            b"libnode.dll\0".as_ptr(),
            b"node.dll\0".as_ptr(),
            b"libuv.dll\0".as_ptr(),
        ];
        let mut found: *mut c_void = std::ptr::null_mut();
        for mod_name in candidates {
            let hmod = if mod_name.is_null() {
                GetModuleHandleW(std::ptr::null())
            } else {
                GetModuleHandleA(mod_name)
            };
            if hmod != 0 {
                if let Some(sym) = GetProcAddress(hmod, name.as_ptr()) {
                    found = sym as *mut c_void;
                    break;
                }
            }
        }
        found
    };
    if ptr.is_null() {
        let s = std::str::from_utf8(&name[..name.len() - 1]).unwrap_or("unknown");
        return Err(format!("libuv symbol `{s}` not found in host process"));
    }
    Ok(std::mem::transmute_copy(&ptr))
}

pub(crate) fn uv_api() -> io::Result<&'static UvApi> {
    // SAFETY: Each resolved symbol matches the C ABI signature of the host Node.js libuv export.
    let res = UV_API.get_or_init(|| unsafe {
        let handle_size: unsafe extern "C" fn(c_int) -> usize = resolve_sym(b"uv_handle_size\0")?;
        let poll_size = handle_size(UV_POLL);
        let check_size = handle_size(UV_CHECK);
        let timer_size = handle_size(UV_TIMER);
        if poll_size == 0 || check_size == 0 || timer_size == 0 {
            return Err("uv_handle_size returned 0".into());
        }
        Ok(UvApi {
            handle_get_data: resolve_sym(b"uv_handle_get_data\0")?,
            handle_set_data: resolve_sym(b"uv_handle_set_data\0")?,
            poll_init: resolve_sym(b"uv_poll_init\0")?,
            poll_init_socket: resolve_sym(b"uv_poll_init_socket\0")?,
            poll_start: resolve_sym(b"uv_poll_start\0")?,
            poll_stop: resolve_sym(b"uv_poll_stop\0")?,
            check_init: resolve_sym(b"uv_check_init\0")?,
            check_start: resolve_sym(b"uv_check_start\0")?,
            check_stop: resolve_sym(b"uv_check_stop\0")?,
            timer_init: resolve_sym(b"uv_timer_init\0")?,
            timer_start: resolve_sym(b"uv_timer_start\0")?,
            timer_stop: resolve_sym(b"uv_timer_stop\0")?,
            now: resolve_sym(b"uv_now\0")?,
            unref: resolve_sym(b"uv_unref\0")?,
            close: resolve_sym(b"uv_close\0")?,
            is_closing: resolve_sym(b"uv_is_closing\0")?,
            poll_size,
            check_size,
            timer_size,
        })
    });
    match res {
        Ok(api) => Ok(api),
        Err(msg) => Err(io::Error::new(io::ErrorKind::Unsupported, msg.clone())),
    }
}

pub(crate) unsafe fn alloc_handle(size: usize) -> *mut c_void {
    #[allow(clippy::expect_used)] // `size` is libuv's own handle size
    // nifra-allow(noUnwrapOrExpectInProd): `size` comes from `uv_handle_size` and `HANDLE_ALIGN` is a power-of-two constant
    let layout = Layout::from_size_align(size, HANDLE_ALIGN).expect("valid handle layout");
    let ptr = alloc_zeroed(layout);
    if ptr.is_null() {
        std::alloc::handle_alloc_error(layout);
    }
    ptr.cast()
}

pub(crate) unsafe fn free_handle(ptr: *mut c_void, size: usize) {
    #[allow(clippy::expect_used)] // `size` is libuv's own handle size
    // nifra-allow(noUnwrapOrExpectInProd): `size` comes from `uv_handle_size` and `HANDLE_ALIGN` is a power-of-two constant
    let layout = Layout::from_size_align(size, HANDLE_ALIGN).expect("valid handle layout");
    dealloc(ptr.cast(), layout);
}

/// Allocate, initialize, unref, and start the periodic loop timer handle.
pub(crate) unsafe fn init_timer_handle<T>(
    uv: &UvApi,
    uv_loop: *mut c_void,
    ctx: T,
    cb: UvTimerCb,
) -> *mut c_void {
    let th = alloc_handle(uv.timer_size);
    if (uv.timer_init)(uv_loop, th) == 0 {
        let t_ctx = Box::into_raw(Box::new(ctx));
        (uv.handle_set_data)(th, t_ctx.cast());
        (uv.unref)(th);
        let _ = (uv.timer_start)(th, cb, DATE_TICK_INTERVAL_MS, DATE_TICK_INTERVAL_MS);
        th
    } else {
        free_handle(th, uv.timer_size);
        std::ptr::null_mut()
    }
}

#[inline]
pub(crate) unsafe fn close_poll_handle(uv: &UvApi, handle: &mut *mut c_void, close_cb: UvCloseCb) {
    if !handle.is_null() {
        let h = *handle;
        *handle = std::ptr::null_mut();
        if (uv.is_closing)(h) == 0 {
            (uv.poll_stop)(h);
            (uv.close)(h, close_cb);
        }
    }
}

#[inline]
unsafe fn close_check_handle(
    uv: &UvApi,
    handle: &mut *mut c_void,
    stop: bool,
    close_cb: UvCloseCb,
) {
    if !handle.is_null() {
        let h = *handle;
        *handle = std::ptr::null_mut();
        if (uv.is_closing)(h) == 0 {
            if stop {
                (uv.check_stop)(h);
            }
            (uv.close)(h, close_cb);
        }
    }
}

#[inline]
unsafe fn close_timer_handle(uv: &UvApi, handle: &mut *mut c_void, close_cb: UvCloseCb) {
    if !handle.is_null() {
        let h = *handle;
        *handle = std::ptr::null_mut();
        if (uv.is_closing)(h) == 0 {
            (uv.timer_stop)(h);
            (uv.close)(h, close_cb);
        }
    }
}

pub(crate) unsafe extern "C" fn free_raw_poll_handle(handle: *mut c_void) {
    if let Ok(uv) = uv_api() {
        free_handle(handle, uv.poll_size);
    }
}

#[inline]
unsafe fn free_boxed_handle<T>(handle: *mut c_void, size_of: impl FnOnce(&UvApi) -> usize) {
    if let Ok(uv) = uv_api() {
        let data = (uv.handle_get_data)(handle);
        if !data.is_null() {
            drop(Box::from_raw(data as *mut T));
        }
        free_handle(handle, size_of(uv));
    }
}

#[allow(dead_code)] // Used by Linux `io_uring` backend (`cfg(target_os = "linux")`)
pub(crate) unsafe extern "C" fn free_boxed_poll_handle<T>(handle: *mut c_void) {
    free_boxed_handle::<T>(handle, |uv| uv.poll_size);
}

unsafe extern "C" fn free_boxed_check_handle<T>(handle: *mut c_void) {
    free_boxed_handle::<T>(handle, |uv| uv.check_size);
}

unsafe extern "C" fn free_boxed_timer_handle<T>(handle: *mut c_void) {
    free_boxed_handle::<T>(handle, |uv| uv.timer_size);
}

#[inline]
unsafe fn close_shared_handles<CheckT, TimerT>(
    uv: &UvApi,
    check_handle: &mut *mut c_void,
    stop_check: bool,
    timer_handle: &mut *mut c_void,
    callbacks: &mut Option<Box<dyn UvCallbacks>>,
    spare_fd: &mut RawSock,
) {
    close_check_handle(
        uv,
        check_handle,
        stop_check,
        free_boxed_check_handle::<CheckT>,
    );
    close_timer_handle(uv, timer_handle, free_boxed_timer_handle::<TimerT>);
    *callbacks = None;
    if is_valid_sock(*spare_fd) {
        close_sock(*spare_fd);
        *spare_fd = INVALID_SOCK;
    }
}

#[inline]
pub(crate) unsafe fn handle_ctx<'a, T>(handle: *mut c_void) -> Option<(&'static UvApi, &'a T)> {
    let uv = uv_api().ok()?;
    let data = (uv.handle_get_data)(handle);
    if data.is_null() {
        return None;
    }
    Some((uv, &*(data as *const T)))
}

#[inline]
pub(crate) unsafe fn poll_handle_ctx<'a, T>(
    handle: *mut c_void,
    status: c_int,
) -> Option<(&'static UvApi, &'a T)> {
    if status < 0 {
        return None;
    }
    handle_ctx(handle)
}

#[cfg(unix)]
pub(crate) type SockaddrStorage = libc::sockaddr_storage;
#[cfg(windows)]
pub(crate) type SockaddrStorage = WinSock::SOCKADDR_STORAGE;

#[inline]
pub(crate) unsafe fn peer_ip_from_storage(storage: &SockaddrStorage) -> Option<IpAddr> {
    #[cfg(unix)]
    {
        match storage.ss_family as c_int {
            libc::AF_INET => {
                let sin = &*(storage as *const libc::sockaddr_storage as *const libc::sockaddr_in);
                Some(IpAddr::V4(Ipv4Addr::from(u32::from_be(
                    sin.sin_addr.s_addr,
                ))))
            }
            libc::AF_INET6 => {
                let sin6 =
                    &*(storage as *const libc::sockaddr_storage as *const libc::sockaddr_in6);
                Some(IpAddr::V6(Ipv6Addr::from(sin6.sin6_addr.s6_addr)))
            }
            _ => None,
        }
    }
    #[cfg(windows)]
    {
        match storage.ss_family {
            WinSock::AF_INET => {
                let sin =
                    &*(storage as *const WinSock::SOCKADDR_STORAGE as *const WinSock::SOCKADDR_IN);
                Some(IpAddr::V4(Ipv4Addr::from(u32::from_be(
                    sin.sin_addr.S_un.S_addr,
                ))))
            }
            WinSock::AF_INET6 => {
                let sin6 =
                    &*(storage as *const WinSock::SOCKADDR_STORAGE as *const WinSock::SOCKADDR_IN6);
                Some(IpAddr::V6(Ipv6Addr::from(sin6.sin6_addr.u.Byte)))
            }
            _ => None,
        }
    }
}

pub(crate) fn open_spare_fd() -> RawSock {
    #[cfg(unix)]
    {
        // SAFETY: `c"/dev/null"` is a valid static NUL-terminated C string.
        unsafe { libc::open(c"/dev/null".as_ptr(), libc::O_RDONLY | libc::O_CLOEXEC) }
    }
    #[cfg(windows)]
    {
        INVALID_SOCK
    }
}

#[inline]
pub(crate) unsafe fn close_sock(sock: RawSock) {
    #[cfg(unix)]
    if sock >= 0 {
        libc::close(sock);
    }
    #[cfg(windows)]
    if sock != INVALID_SOCK {
        WinSock::closesocket(sock as WinSock::SOCKET);
    }
}

#[inline]
pub(crate) unsafe fn shutdown_write(sock: RawSock) {
    #[cfg(unix)]
    {
        libc::shutdown(sock, libc::SHUT_WR);
    }
    #[cfg(windows)]
    {
        WinSock::shutdown(sock as WinSock::SOCKET, WinSock::SD_SEND);
    }
}

#[inline]
pub(crate) unsafe fn configure_accepted_socket(sock: RawSock, nodelay: bool) {
    #[cfg(unix)]
    {
        libc::fcntl(sock, libc::F_SETFD, libc::FD_CLOEXEC);
        let flags = libc::fcntl(sock, libc::F_GETFL, 0);
        if flags >= 0 {
            libc::fcntl(sock, libc::F_SETFL, flags | libc::O_NONBLOCK);
        }
        set_nosigpipe_if_supported(sock);
    }
    #[cfg(windows)]
    {
        let _ = SetHandleInformation(sock as HANDLE, HANDLE_FLAG_INHERIT, 0);
        let mut nonblocking: u32 = 1;
        WinSock::ioctlsocket(sock as WinSock::SOCKET, WinSock::FIONBIO, &mut nonblocking);
    }
    if nodelay {
        set_tcp_nodelay(sock);
    }
}

pub(crate) enum AcceptOutcome {
    Accepted {
        sock: RawSock,
        peer_ip: Option<IpAddr>,
    },
    Emfile,
    Retry,
    WouldBlock,
}

#[inline]
pub(crate) unsafe fn accept_nonblock(listener: RawSock) -> AcceptOutcome {
    let mut storage: SockaddrStorage = std::mem::zeroed();
    #[cfg(unix)]
    {
        let mut addr_len = std::mem::size_of::<SockaddrStorage>() as libc::socklen_t;
        let client_fd = libc::accept(
            listener,
            (&mut storage as *mut SockaddrStorage).cast(),
            &mut addr_len,
        );
        if client_fd >= 0 {
            return AcceptOutcome::Accepted {
                sock: client_fd,
                peer_ip: peer_ip_from_storage(&storage),
            };
        }
        let err = io::Error::last_os_error();
        match err.raw_os_error() {
            Some(libc::EMFILE | libc::ENFILE) => AcceptOutcome::Emfile,
            Some(libc::ECONNABORTED | libc::EPROTO | libc::EINTR) => AcceptOutcome::Retry,
            _ => AcceptOutcome::WouldBlock,
        }
    }
    #[cfg(windows)]
    {
        let mut addr_len = std::mem::size_of::<SockaddrStorage>() as i32;
        let client = WinSock::accept(
            listener as WinSock::SOCKET,
            (&mut storage as *mut SockaddrStorage).cast(),
            &mut addr_len,
        );
        if client != WinSock::INVALID_SOCKET {
            return AcceptOutcome::Accepted {
                sock: client as RawSock,
                peer_ip: peer_ip_from_storage(&storage),
            };
        }
        match WinSock::WSAGetLastError() {
            WinSock::WSAEMFILE | WinSock::WSAENOBUFS => AcceptOutcome::Emfile,
            WinSock::WSAECONNRESET | WinSock::WSAEINTR | WinSock::WSAECONNABORTED => {
                AcceptOutcome::Retry
            }
            _ => AcceptOutcome::WouldBlock,
        }
    }
}

pub(crate) struct AcceptedClient {
    pub sock: RawSock,
    pub peer_ip: Option<IpAddr>,
    pub tls: Option<ServerConnection>,
}

/// Accept the next client socket from `listener`, shedding on EMFILE via `spare_fd`,
/// enforcing `max_connections`, initializing TLS, and configuring non-blocking/nodelay flags.
#[inline]
pub(crate) unsafe fn accept_next_client(
    listener: RawSock,
    spare_fd: &mut RawSock,
    live_conns: usize,
    max_connections: usize,
    tls: &Option<Arc<TlsStore>>,
    nodelay: bool,
) -> Option<AcceptedClient> {
    loop {
        let (client_fd, peer_ip) = match accept_nonblock(listener) {
            AcceptOutcome::Accepted { sock, peer_ip } => (sock, peer_ip),
            AcceptOutcome::Emfile => {
                if is_valid_sock(*spare_fd) {
                    close_sock(*spare_fd);
                    accept_and_discard(listener);
                    *spare_fd = open_spare_fd();
                    continue;
                }
                return None;
            }
            AcceptOutcome::Retry => continue,
            AcceptOutcome::WouldBlock => return None,
        };
        if max_connections > 0 && live_conns >= max_connections {
            close_sock(client_fd);
            continue;
        }
        let tls_conn = match tls {
            Some(store) => match store.new_connection() {
                Ok(c) => Some(c),
                Err(_) => {
                    close_sock(client_fd);
                    continue;
                }
            },
            None => None,
        };
        configure_accepted_socket(client_fd, nodelay);
        return Some(AcceptedClient {
            sock: client_fd,
            peer_ip,
            tls: tls_conn,
        });
    }
}

#[inline]
pub(crate) unsafe fn accept_and_discard(listener: RawSock) {
    #[cfg(unix)]
    {
        let shed = libc::accept(listener, std::ptr::null_mut(), std::ptr::null_mut());
        if shed >= 0 {
            libc::close(shed);
        }
    }
    #[cfg(windows)]
    {
        let shed = WinSock::accept(
            listener as WinSock::SOCKET,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
        );
        if shed != WinSock::INVALID_SOCKET {
            WinSock::closesocket(shed);
        }
    }
}

#[inline]
pub(crate) unsafe fn set_tcp_nodelay(sock: RawSock) -> bool {
    let one: c_int = 1;
    #[cfg(unix)]
    {
        libc::setsockopt(
            sock,
            libc::IPPROTO_TCP,
            libc::TCP_NODELAY,
            (&one as *const c_int).cast(),
            std::mem::size_of::<c_int>() as libc::socklen_t,
        ) == 0
    }
    #[cfg(windows)]
    {
        WinSock::setsockopt(
            sock as WinSock::SOCKET,
            WinSock::IPPROTO_TCP,
            WinSock::TCP_NODELAY,
            (&one as *const c_int).cast(),
            std::mem::size_of::<c_int>() as i32,
        ) == 0
    }
}

#[cfg(unix)]
pub(crate) fn is_sock_nonblocking(sock: RawSock) -> io::Result<bool> {
    // SAFETY: `fcntl(F_GETFL)` only inspects descriptor flags and returns `-1` on invalid fd.
    let flags = unsafe { libc::fcntl(sock, libc::F_GETFL, 0) };
    if flags < 0 {
        return Err(io::Error::last_os_error());
    }
    Ok((flags & libc::O_NONBLOCK) != 0)
}

#[cfg(windows)]
#[allow(dead_code)] // Cross-platform stub matching the Unix helper used in tests
pub(crate) fn is_sock_nonblocking(_sock: RawSock) -> io::Result<bool> {
    Ok(true)
}

#[cfg(unix)]
pub fn dup_listener_sock(raw_fd: i32) -> io::Result<OwnedSock> {
    use std::os::fd::FromRawFd;
    if raw_fd < 0 {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "listenerFd must be a non-negative descriptor",
        ));
    }
    // SAFETY: `raw_fd` was verified non-negative; `fcntl(F_DUPFD_CLOEXEC)` returns `-1` if invalid.
    let duped = unsafe { libc::fcntl(raw_fd, libc::F_DUPFD_CLOEXEC, 0) };
    if duped < 0 {
        return Err(io::Error::last_os_error());
    }
    // SAFETY: `F_DUPFD_CLOEXEC` returned a fresh owned file descriptor.
    Ok(unsafe { OwnedFd::from_raw_fd(duped) })
}

#[cfg(windows)]
#[allow(dead_code)] // Cross-platform API parity stub for Unix raw-fd duplication
pub fn dup_listener_sock(_raw_fd: i32) -> io::Result<OwnedSock> {
    Err(io::Error::new(
        io::ErrorKind::Unsupported,
        "duplicating raw integer listener descriptors is unsupported on Windows",
    ))
}

#[cfg(target_os = "linux")]
#[inline]
pub(crate) unsafe fn socket_incoming_cpu(fd: RawFd) -> i32 {
    let mut cpu: c_int = -1;
    let mut len = std::mem::size_of::<c_int>() as libc::socklen_t;
    if libc::getsockopt(
        fd,
        libc::SOL_SOCKET,
        libc::SO_INCOMING_CPU,
        (&mut cpu as *mut c_int).cast(),
        &mut len,
    ) == 0
    {
        cpu
    } else {
        -1
    }
}

#[cfg(unix)]
#[inline]
pub(crate) unsafe fn set_nosigpipe_if_supported(fd: RawFd) {
    #[cfg(any(
        target_os = "macos",
        target_os = "freebsd",
        target_os = "openbsd",
        target_os = "netbsd",
        target_os = "dragonfly"
    ))]
    {
        let one: c_int = 1;
        libc::setsockopt(
            fd,
            libc::SOL_SOCKET,
            libc::SO_NOSIGPIPE,
            (&one as *const c_int).cast(),
            std::mem::size_of::<c_int>() as libc::socklen_t,
        );
    }
    #[cfg(not(any(
        target_os = "macos",
        target_os = "freebsd",
        target_os = "openbsd",
        target_os = "netbsd",
        target_os = "dragonfly"
    )))]
    let _ = fd;
}

/// Generational O(1) slab replacing `HashMap<u32, Conn>` on the socket hot path.
pub(crate) struct ConnSlab<T> {
    slots: Vec<SlabSlot<T>>,
    free: Vec<u32>,
    live: Vec<u32>,
}

struct SlabSlot<T> {
    gen: u16,
    live_index: u32,
    entry: Option<T>,
}

impl<T> ConnSlab<T> {
    pub fn with_capacity(cap: usize) -> Self {
        Self {
            slots: Vec::with_capacity(cap),
            free: Vec::with_capacity(cap),
            live: Vec::with_capacity(cap),
        }
    }

    #[inline]
    pub fn len(&self) -> usize {
        self.live.len()
    }

    #[inline]
    pub fn alloc_with(&mut self, f: impl FnOnce(u32) -> T) -> Option<u32> {
        let idx = if let Some(idx) = self.free.pop() {
            idx
        } else {
            if self.slots.len() >= MAX_SLOTS {
                return None;
            }
            let idx = self.slots.len() as u32;
            self.slots.push(SlabSlot {
                gen: 1,
                live_index: 0,
                entry: None,
            });
            idx
        };
        let gen = self.slots[idx as usize].gen;
        let id = ((gen as u32) << SLOT_BITS) | idx;
        self.slots[idx as usize].entry = Some(f(id));
        self.slots[idx as usize].live_index = self.live.len() as u32;
        self.live.push(idx);
        Some(id)
    }

    #[inline]
    pub fn get(&self, conn_id: u32) -> Option<&T> {
        let idx = conn_slot(conn_id);
        let slot = self.slots.get(idx)?;
        if u32::from(slot.gen) != (conn_id >> SLOT_BITS) {
            return None;
        }
        slot.entry.as_ref()
    }

    #[inline]
    pub fn get_mut(&mut self, conn_id: u32) -> Option<&mut T> {
        let idx = conn_slot(conn_id);
        let slot = self.slots.get_mut(idx)?;
        if u32::from(slot.gen) != (conn_id >> SLOT_BITS) {
            return None;
        }
        slot.entry.as_mut()
    }

    #[inline]
    pub fn remove(&mut self, conn_id: u32) -> Option<T> {
        let idx = conn_slot(conn_id);
        let slot = self.slots.get_mut(idx)?;
        if u32::from(slot.gen) != (conn_id >> SLOT_BITS) {
            return None;
        }
        let val = slot.entry.take()?;
        slot.gen = if slot.gen >= MAX_GEN { 1 } else { slot.gen + 1 };
        let live_index = slot.live_index as usize;
        self.live.swap_remove(live_index);
        if let Some(&moved) = self.live.get(live_index) {
            self.slots[moved as usize].live_index = live_index as u32;
        }
        self.free.push(idx as u32);
        Some(val)
    }

    #[inline]
    pub fn iter(&self) -> impl Iterator<Item = (u32, &T)> {
        self.live.iter().filter_map(|&idx| {
            let slot = self.slots.get(idx as usize)?;
            let value = slot.entry.as_ref()?;
            Some((((slot.gen as u32) << SLOT_BITS) | idx, value))
        })
    }

    pub fn drain(&mut self) -> Vec<T> {
        let mut out = Vec::with_capacity(self.live.len());
        for idx in self.live.drain(..) {
            let slot = &mut self.slots[idx as usize];
            if let Some(val) = slot.entry.take() {
                slot.gen = if slot.gen >= MAX_GEN { 1 } else { slot.gen + 1 };
                self.free.push(idx);
                out.push(val);
            }
        }
        out
    }
}

pub(crate) trait HasConnCore {
    fn core(&self) -> &ConnCore;
    fn core_mut(&mut self) -> &mut ConnCore;
}

impl HasConnCore for ConnCore {
    #[inline]
    fn core(&self) -> &ConnCore {
        self
    }

    #[inline]
    fn core_mut(&mut self) -> &mut ConnCore {
        self
    }
}

impl<T: HasConnCore> ConnSlab<T> {
    #[inline]
    pub fn remote_addr(&self, conn_id: u32) -> Option<String> {
        self.get(conn_id).map(|c| c.core().remote_addr())
    }

    #[inline]
    pub fn has_read_ended(&self, conn_id: u32) -> bool {
        self.get(conn_id).is_some_and(|c| c.core().has_read_ended())
    }

    #[inline]
    pub fn alpn_protocol(&self, conn_id: u32) -> Option<Vec<u8>> {
        self.get(conn_id).and_then(|c| c.core().alpn_protocol())
    }

    #[inline]
    pub fn peer_certs_der(&self, conn_id: u32) -> Option<Vec<Vec<u8>>> {
        self.get(conn_id).and_then(|c| c.core().peer_certs_der())
    }

    #[inline]
    pub fn cork_begin(&mut self, conn_id: u32) -> bool {
        let Some(conn) = self.get_mut(conn_id) else {
            return false;
        };
        let core = conn.core_mut();
        core.cork_depth = core.cork_depth.saturating_add(1);
        true
    }

    #[inline]
    pub fn close_within(&mut self, conn_id: u32, at: Instant) {
        if let Some(conn) = self.get_mut(conn_id) {
            conn.core_mut().close_deadline = Some(at);
        }
    }

    #[inline]
    pub fn any_queued(&self, deferred: &DeferredBuf) -> bool {
        !deferred.bytes.is_empty() || self.iter().any(|(_, c)| c.core().queued_bytes() > 0)
    }

    #[inline]
    pub fn queued_bytes_for(
        &self,
        conn_id: u32,
        dispatching: Option<u32>,
        deferred: &DeferredBuf,
        include_corked: bool,
    ) -> usize {
        let def_len = if dispatching == Some(conn_id) {
            deferred.bytes.len()
        } else {
            0
        };
        self.get(conn_id).map_or(def_len, |c| {
            c.core()
                .queued_output(def_len, deferred.backpressured, include_corked)
        })
    }

    pub fn run_timeout_sweep(
        &mut self,
        now: Instant,
        cfg: SocketConfig,
        callbacks: Option<&mut (dyn UvCallbacks + 'static)>,
        mut on_ping_flush: impl FnMut(&mut T, u32, FlushAction) -> bool,
    ) -> (Vec<u32>, Vec<(u32, Vec<u8>)>) {
        let sweep = collect_timeouts(
            self.iter().map(|(id, c)| (id, c.core())),
            now,
            cfg,
            callbacks,
        );
        let max_write = write_buf_limit(cfg);
        let mut close = sweep.close;
        for id in sweep.ping {
            if let Some(conn) = self.get_mut(id) {
                let fa = conn.core_mut().send_ws_ping(now, max_write);
                if fa == FlushAction::Close || !on_ping_flush(conn, id, fa) {
                    close.push(id);
                }
            }
        }
        (close, sweep.replies)
    }
}

#[inline]
fn epoch_millis() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as u64)
}

/// Loop-synchronized clock built on `uv_now()` so I/O hot paths avoid `clock_gettime` syscalls.
pub(crate) struct LoopClock {
    last_uv_ms: u64,
    last_instant: Instant,
    base_uv_ms: u64,
    base_wall_ms: u64,
    last_date_sec: u64,
    last_sweep_ms: u64,
    resync_ticks: u32,
    date_lease: Option<ClockLeaseGuard>,
}

impl LoopClock {
    pub fn new(uv_ms: u64) -> Self {
        let lease = ClockLeaseGuard::new();
        let wall_ms = epoch_millis();
        let sec = wall_ms / 1000;
        date::set_cached_secs(sec);
        Self {
            last_uv_ms: uv_ms,
            last_instant: Instant::now(),
            base_uv_ms: uv_ms,
            base_wall_ms: wall_ms,
            last_date_sec: sec,
            last_sweep_ms: uv_ms,
            resync_ticks: 0,
            date_lease: Some(lease),
        }
    }

    #[inline]
    pub fn tick(&mut self, uv_ms: u64) -> Instant {
        if uv_ms > self.last_uv_ms {
            let delta = uv_ms - self.last_uv_ms;
            self.last_uv_ms = uv_ms;
            self.last_instant += Duration::from_millis(delta);
            let wall_ms = self
                .base_wall_ms
                .saturating_add(uv_ms.saturating_sub(self.base_uv_ms));
            let sec = wall_ms / 1000;
            if sec != self.last_date_sec {
                self.last_date_sec = sec;
                date::set_cached_secs(sec);
            }
        }
        self.last_instant
    }

    #[inline]
    pub fn now(&self) -> Instant {
        self.last_instant
    }

    pub fn on_timer_tick(&mut self, uv_ms: u64) -> bool {
        self.tick(uv_ms);
        self.resync_ticks = self.resync_ticks.wrapping_add(1);
        if self.resync_ticks >= 8 {
            self.resync_ticks = 0;
            let wall_ms = epoch_millis();
            self.base_uv_ms = uv_ms;
            self.base_wall_ms = wall_ms;
            self.last_instant = Instant::now();
            self.last_uv_ms = uv_ms;
            let sec = wall_ms / 1000;
            if sec != self.last_date_sec {
                self.last_date_sec = sec;
                date::set_cached_secs(sec);
            }
        }
        if uv_ms.saturating_sub(self.last_sweep_ms) >= IDLE_SWEEP_INTERVAL_MS {
            self.last_sweep_ms = uv_ms;
            true
        } else {
            false
        }
    }

    pub fn release_date_lease(&mut self) {
        self.date_lease = None;
    }
}

/// Buffers kept per thread for bodies that span several reads, so a stream of uploads does not map,
/// fault in and unmap a fresh region for every request (a buffer shrunk to scratch size and regrown
/// is exactly that cycle).
#[derive(Default)]
struct BodyBufs {
    bufs: Vec<Vec<u8>>,
    bytes: usize,
}

const BODY_BUF_MAX: usize = 1024 * 1024;
const BODY_BUFS_MAX_BYTES: usize = 16 * 1024 * 1024;

thread_local! {
    static BODY_BUFS: std::cell::RefCell<BodyBufs> = std::cell::RefCell::new(BodyBufs::default());
}

/// Park an emptied buffer for the next large body, or hand it back when the pool is full or the
/// buffer is too large to be worth keeping.
fn stash_body_buf(mut buf: Vec<u8>) -> Result<(), Vec<u8>> {
    let cap = buf.capacity();
    if cap > BODY_BUF_MAX {
        return Err(buf);
    }
    BODY_BUFS.with(|pool| {
        let mut pool = pool.borrow_mut();
        if pool.bytes + cap > BODY_BUFS_MAX_BYTES {
            return Err(std::mem::take(&mut buf));
        }
        pool.bytes += cap;
        buf.clear();
        pool.bufs.push(buf);
        Ok(())
    })
}

fn take_body_buf() -> Option<Vec<u8>> {
    BODY_BUFS.with(|pool| {
        let mut pool = pool.borrow_mut();
        let buf = pool.bufs.pop()?;
        pool.bytes -= buf.capacity();
        Some(buf)
    })
}

fn alloc_read_scratch() -> Vec<MaybeUninit<u8>> {
    let mut v = Vec::with_capacity(READ_SCRATCH_SIZE);
    // SAFETY: `MaybeUninit<u8>` requires no initialization; callers only read indices written by `recv`.
    unsafe { v.set_len(READ_SCRATCH_SIZE) };
    v
}

#[inline]
fn ensure_read_scratch(scratch: &mut Vec<MaybeUninit<u8>>) {
    if scratch.len() < READ_SCRATCH_SIZE {
        scratch.reserve(READ_SCRATCH_SIZE - scratch.len());
        // SAFETY: elements remain `MaybeUninit<u8>`.
        unsafe { scratch.set_len(READ_SCRATCH_SIZE) };
    }
}

#[inline]
pub(crate) fn recv_nonblock(fd: RawSock, ptr: *mut MaybeUninit<u8>, len: usize) -> isize {
    #[cfg(unix)]
    {
        // SAFETY: Caller provides a valid writable buffer `(ptr, len)` for this non-blocking recv.
        unsafe { libc::recv(fd, ptr.cast(), len, libc::MSG_DONTWAIT) }
    }
    #[cfg(windows)]
    {
        let max_len = len.min(c_int::MAX as usize) as c_int;
        // SAFETY: Caller provides a valid writable buffer `(ptr, max_len)` for this socket recv.
        unsafe { WinSock::recv(fd as WinSock::SOCKET, ptr.cast(), max_len, 0) as isize }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum RecvErrKind {
    WouldBlock,
    Interrupted,
    Fatal,
}

#[inline]
pub(crate) fn last_recv_error() -> RecvErrKind {
    #[cfg(unix)]
    {
        let err = io::Error::last_os_error();
        match err.kind() {
            io::ErrorKind::WouldBlock => RecvErrKind::WouldBlock,
            io::ErrorKind::Interrupted => RecvErrKind::Interrupted,
            _ => RecvErrKind::Fatal,
        }
    }
    #[cfg(windows)]
    {
        // SAFETY: `WSAGetLastError` reads thread-local Winsock error state with no pointer arguments.
        match unsafe { WinSock::WSAGetLastError() } {
            WinSock::WSAEWOULDBLOCK => RecvErrKind::WouldBlock,
            WinSock::WSAEINTR => RecvErrKind::Interrupted,
            _ => RecvErrKind::Fatal,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum SendOutcome {
    All,
    Partial(usize),
    WouldBlock,
    Closed,
}

#[inline]
pub(crate) fn send_nonblock(fd: RawSock, bytes: &[u8]) -> SendOutcome {
    #[cfg(unix)]
    {
        #[cfg(target_os = "linux")]
        const FLAGS: c_int = libc::MSG_DONTWAIT | libc::MSG_NOSIGNAL;
        #[cfg(not(target_os = "linux"))]
        const FLAGS: c_int = libc::MSG_DONTWAIT;

        loop {
            // SAFETY: `bytes` is a valid readable slice for the duration of the non-blocking send.
            let n = unsafe { libc::send(fd, bytes.as_ptr().cast(), bytes.len(), FLAGS) };
            if n > 0 {
                let written = n as usize;
                if written == bytes.len() {
                    return SendOutcome::All;
                }
                return SendOutcome::Partial(written);
            }
            if n == 0 {
                return SendOutcome::Closed;
            }
            let err = io::Error::last_os_error();
            match err.kind() {
                io::ErrorKind::WouldBlock => return SendOutcome::WouldBlock,
                io::ErrorKind::Interrupted => continue,
                _ => return SendOutcome::Closed,
            }
        }
    }
    #[cfg(windows)]
    {
        let max_len = bytes.len().min(c_int::MAX as usize) as c_int;
        loop {
            let n = {
                // SAFETY: `bytes` is a valid readable slice of at least `max_len` bytes.
                unsafe { WinSock::send(fd as WinSock::SOCKET, bytes.as_ptr().cast(), max_len, 0) }
            };
            if n > 0 {
                let written = n as usize;
                if written == bytes.len() {
                    return SendOutcome::All;
                }
                return SendOutcome::Partial(written);
            }
            if n == 0 {
                return SendOutcome::Closed;
            }
            // SAFETY: `WSAGetLastError` reads thread-local Winsock error state with no pointer arguments.
            match unsafe { WinSock::WSAGetLastError() } {
                WinSock::WSAEWOULDBLOCK => return SendOutcome::WouldBlock,
                WinSock::WSAEINTR => continue,
                _ => return SendOutcome::Closed,
            }
        }
    }
}

pub(crate) struct ConnCore {
    pub fd: RawSock,
    #[cfg(target_os = "linux")]
    pub incoming_cpu: i32,
    #[cfg(target_os = "linux")]
    pub recv_count: u32,
    pub peer_ip: Option<IpAddr>,
    pub tls: Option<ServerConnection>,
    pub read_buf: Vec<u8>,
    pub write_buf: Vec<u8>,
    pub write_pos: usize,
    pub writable_armed: bool,
    pub read_ended: bool,
    pub eof_at: Option<Instant>,
    pub dispatching: bool,
    pub close_after_write: bool,
    /// The close waits for the peer's EOF, for at most `LINGER`.
    pub linger: bool,
    pub last_activity: Instant,
    pub partial_since: Option<Instant>,
    /// When the connection is closed whether or not the peer has answered (a Close handshake's wait).
    pub close_deadline: Option<Instant>,
    pub accepted_at: Instant,
    /// Output is backed up far enough that the socket is not being read.
    pub read_paused: bool,
    /// Application-level read pause (e.g. streaming request body backpressure).
    pub app_read_paused: bool,
    /// Active `ws.cork()` nesting depth deferring socket flushes until the outer callback returns.
    pub cork_depth: u32,
    /// When unsent output last stopped making progress.
    pub stalled_since: Option<Instant>,
}

impl ConnCore {
    #[inline]
    pub fn new(
        fd: RawSock,
        peer_ip: Option<IpAddr>,
        tls: Option<ServerConnection>,
        now: Instant,
    ) -> Self {
        Self {
            fd,
            #[cfg(target_os = "linux")]
            incoming_cpu: -1,
            #[cfg(target_os = "linux")]
            recv_count: 0,
            peer_ip,
            tls,
            read_buf: Vec::new(),
            write_buf: Vec::new(),
            write_pos: 0,
            writable_armed: false,
            read_ended: false,
            eof_at: None,
            dispatching: false,
            close_after_write: false,
            linger: false,
            last_activity: now,
            partial_since: None,
            close_deadline: None,
            accepted_at: now,
            read_paused: false,
            app_read_paused: false,
            cork_depth: 0,
            stalled_since: None,
        }
    }

    #[inline]
    pub fn is_read_paused(&self) -> bool {
        self.read_paused || self.app_read_paused
    }

    #[inline]
    pub fn queued_bytes(&self) -> usize {
        self.write_buf.len().saturating_sub(self.write_pos)
    }

    pub fn queued_output(&self, deferred: usize, deferred_bp: bool, include_corked: bool) -> usize {
        if include_corked || self.cork_depth == 0 {
            return self.queued_bytes() + deferred;
        }
        let socket_backlog = if self.writable_armed {
            self.queued_bytes()
        } else {
            0
        };
        socket_backlog + if deferred_bp { deferred } else { 0 }
    }

    pub fn negotiated_h2(&self) -> bool {
        self.tls
            .as_ref()
            .is_some_and(|t| t.alpn_protocol() == Some(b"h2".as_slice()))
    }

    pub fn alpn_protocol(&self) -> Option<Vec<u8>> {
        self.tls
            .as_ref()
            .and_then(|t| t.alpn_protocol().map(|p| p.to_vec()))
    }

    pub fn peer_certs_der(&self) -> Option<Vec<Vec<u8>>> {
        self.tls
            .as_ref()?
            .peer_certificates()
            .filter(|certs| !certs.is_empty())
            .map(|certs| certs.iter().map(|c| c.as_ref().to_vec()).collect())
    }

    #[inline]
    pub fn remote_addr(&self) -> String {
        self.peer_ip.map_or_else(String::new, |ip| ip.to_string())
    }

    #[inline]
    pub fn has_read_ended(&self) -> bool {
        self.read_ended && !self.dispatching
    }

    #[inline]
    pub fn write_result(&self) -> WriteResult {
        if self.writable_armed {
            WriteResult::Backpressured
        } else {
            WriteResult::Written
        }
    }

    #[inline]
    pub fn write_direct_or_queue(
        &mut self,
        bytes: &[u8],
        now: Instant,
        max_write: usize,
        close_after: bool,
        close_if_read_ended: bool,
    ) -> (FlushAction, bool) {
        self.last_activity = now;
        let effective_close =
            close_after || (close_if_read_ended && self.read_ended && !self.dispatching);
        if self.queued_bytes() >= max_write && (self.cork_depth == 0 || self.writable_armed) {
            return (FlushAction::Close, true);
        }
        if effective_close {
            self.close_after_write = true;
        }
        let fa = write_bytes_or_queue(self, bytes, max_write);
        (fa, self.queued_bytes() > max_write)
    }

    #[inline]
    pub fn end_cork(&mut self) -> Option<FlushAction> {
        self.cork_depth = self.cork_depth.saturating_sub(1);
        if self.cork_depth > 0 || (self.queued_bytes() == 0 && !self.close_after_write) {
            return None;
        }
        Some(flush_write_buf_core(self))
    }

    #[inline]
    pub fn send_ws_ping(&mut self, now: Instant, max_write: usize) -> FlushAction {
        self.last_activity = now;
        write_bytes_or_queue(self, &WS_PING_FRAME, max_write)
    }

    #[inline]
    #[allow(clippy::too_many_arguments)] // Hot-path helper receives disjoint reactor fields directly to avoid borrow conflicts and extra wrapper structs
    pub unsafe fn apply_dispatch_output(
        &mut self,
        action: ConnAction,
        direct_len: usize,
        scratch: &[MaybeUninit<u8>],
        read_buf: Vec<u8>,
        cleartext_write: &[u8],
        max_write: usize,
        now: Instant,
        poll_writable: bool,
        deferred_bp: bool,
        mut on_flush: impl FnMut(&mut ConnCore, FlushAction),
    ) -> DispatchFlushResult {
        let direct_slice = (direct_len > 0)
            .then(|| std::slice::from_raw_parts(scratch.as_ptr().cast::<u8>(), direct_len));
        let mut remove = apply_conn_action(self, action, direct_slice, read_buf, now);
        let mut fire_writable = false;
        if !remove && !cleartext_write.is_empty() {
            let fa = write_bytes_or_queue(self, cleartext_write, max_write);
            if fa == FlushAction::Close || self.queued_bytes() > max_write {
                remove = true;
            } else if fa != FlushAction::None {
                if fa == FlushAction::DisarmWritable {
                    fire_writable = true;
                }
                on_flush(self, fa);
            }
        }
        if !remove
            && (self.close_after_write || self.write_pos < self.write_buf.len() || poll_writable)
        {
            let fa = flush_write_buf_core(self);
            if fa == FlushAction::Close {
                remove = true;
            } else {
                if fa == FlushAction::DisarmWritable {
                    fire_writable = true;
                }
                if fa != FlushAction::None {
                    on_flush(self, fa);
                }
            }
        }
        if !remove && deferred_bp && !self.writable_armed {
            fire_writable = true;
        }
        DispatchFlushResult {
            remove,
            fire_writable,
        }
    }
}

pub(crate) struct DispatchFlushResult {
    pub remove: bool,
    pub fire_writable: bool,
}

#[cfg(target_os = "linux")]
pub(crate) enum WriteStepOutcome {
    Deferred(WriteResult),
    Closed,
    Direct {
        result: WriteResult,
        read_ended: bool,
    },
    Finish {
        fa: FlushAction,
        overflow: bool,
        read_ended: bool,
    },
}

#[inline]
pub(crate) fn clone_live_tls(
    closed: bool,
    tls: &Option<Arc<TlsStore>>,
) -> Result<Option<Arc<TlsStore>>, TlsError> {
    if closed {
        return Err(TlsError::MissingMaterial);
    }
    Ok(tls.clone())
}

#[inline]
pub(crate) fn tls_reload(
    store: Result<Option<Arc<TlsStore>>, TlsError>,
    input: &TlsInput,
) -> Result<(), TlsError> {
    let Some(store) = store? else {
        return Err(TlsError::MissingMaterial);
    };
    store.reload_input(input)
}

#[inline]
pub(crate) fn tls_add_sni(
    store: Result<Option<Arc<TlsStore>>, TlsError>,
    entry: SniCertInput,
) -> Result<(), TlsError> {
    let Some(store) = store? else {
        return Err(TlsError::MissingMaterial);
    };
    store.add_server_name(entry)
}

#[inline]
pub(crate) fn tls_remove_sni(
    store: Result<Option<Arc<TlsStore>>, TlsError>,
    server_name: &str,
) -> Result<bool, TlsError> {
    let Some(store) = store? else {
        return Ok(false);
    };
    store.remove_server_name(server_name)
}

#[cfg(target_os = "linux")]
macro_rules! impl_reactor_server_common {
    ($server:ty) => {
        impl $server {
            pub fn reload_tls(
                &self,
                input: &nifra_tls::TlsInput,
            ) -> Result<(), nifra_tls::TlsError> {
                let store = {
                    let st = self.state.borrow();
                    $crate::sys::clone_live_tls(st.core.closed, &st.core.tls)
                };
                $crate::sys::tls_reload(store, input)
            }

            pub fn add_server_name(
                &self,
                entry: nifra_tls::SniCertInput,
            ) -> Result<(), nifra_tls::TlsError> {
                let store = {
                    let st = self.state.borrow();
                    $crate::sys::clone_live_tls(st.core.closed, &st.core.tls)
                };
                $crate::sys::tls_add_sni(store, entry)
            }

            pub fn remove_server_name(
                &self,
                server_name: &str,
            ) -> Result<bool, nifra_tls::TlsError> {
                let store = {
                    let st = self.state.borrow();
                    $crate::sys::clone_live_tls(st.core.closed, &st.core.tls)
                };
                $crate::sys::tls_remove_sni(store, server_name)
            }

            pub fn remote_addr(&self, conn_id: u32) -> Option<String> {
                self.state.borrow().conns.remote_addr(conn_id)
            }

            pub fn has_read_ended(&self, conn_id: u32) -> bool {
                self.state.borrow().conns.has_read_ended(conn_id)
            }

            pub fn alpn_protocol(&self, conn_id: u32) -> Option<Vec<u8>> {
                self.state.borrow().conns.alpn_protocol(conn_id)
            }

            pub fn peer_certs_der(&self, conn_id: u32) -> Option<Vec<Vec<u8>>> {
                self.state.borrow().conns.peer_certs_der(conn_id)
            }

            pub fn cork_begin(&self, conn_id: u32) -> bool {
                self.state.borrow_mut().conns.cork_begin(conn_id)
            }

            pub fn close_within(&self, conn_id: u32, wait: std::time::Duration) {
                let mut st = self.state.borrow_mut();
                let at = st.core.clock.now() + wait;
                st.conns.close_within(conn_id, at);
            }

            pub fn any_queued(&self) -> bool {
                let st = self.state.borrow();
                st.conns.any_queued(&st.core.deferred)
            }

            pub fn queued_bytes(&self, conn_id: u32) -> usize {
                self.queued_bytes_for(conn_id, true)
            }

            pub(crate) fn queued_bytes_for(&self, conn_id: u32, include_corked: bool) -> usize {
                let st = self.state.borrow();
                st.conns.queued_bytes_for(
                    conn_id,
                    st.core.dispatching,
                    &st.core.deferred,
                    include_corked,
                )
            }

            pub fn tick_now(&self) -> std::time::Instant {
                let mut st = self.state.borrow_mut();
                let in_poll = st.in_poll_loop;
                st.core.tick_now(in_poll)
            }

            pub fn write_to_conn(
                &self,
                conn_id: u32,
                bytes: &[u8],
                close_after: bool,
                close_if_read_ended: bool,
            ) -> $crate::uv::WriteResult {
                self.write_to_conn_at(conn_id, bytes, close_after, close_if_read_ended, None)
            }

            pub fn write_to_conn_at(
                &self,
                conn_id: u32,
                bytes: &[u8],
                close_after: bool,
                close_if_read_ended: bool,
                now: Option<std::time::Instant>,
            ) -> $crate::uv::WriteResult {
                let mut st = self.state.borrow_mut();
                let st_ref = &mut *st;
                let (result, read_ended) = match st_ref.core.write_to_conn_step(
                    &mut st_ref.conns,
                    conn_id,
                    bytes,
                    close_after,
                    close_if_read_ended,
                    now,
                    st_ref.in_poll_loop,
                ) {
                    $crate::sys::WriteStepOutcome::Deferred(res) => {
                        if res == $crate::uv::WriteResult::Closed {
                            st_ref.close_deferred_conn(conn_id);
                        }
                        return res;
                    }
                    $crate::sys::WriteStepOutcome::Closed => {
                        return $crate::uv::WriteResult::Closed;
                    }
                    $crate::sys::WriteStepOutcome::Direct { result, read_ended } => {
                        (result, read_ended)
                    }
                    $crate::sys::WriteStepOutcome::Finish {
                        fa,
                        overflow,
                        read_ended,
                    } => (
                        st_ref.finish_write_action(conn_id, fa, overflow),
                        read_ended,
                    ),
                };
                if result != $crate::uv::WriteResult::Closed && read_ended {
                    st_ref.core.turn_dirty = true;
                    if !st_ref.in_poll_loop {
                        st_ref.arm_check();
                    }
                }
                result
            }
        }
    };
}

#[cfg(target_os = "linux")]
pub(crate) use impl_reactor_server_common;

#[derive(Default)]
pub(crate) struct DeferredBuf {
    pub bytes: Vec<u8>,
    pub close: bool,
    pub backpressured: bool,
}

impl DeferredBuf {
    #[inline]
    pub fn queue_for_write(
        &mut self,
        bytes: &[u8],
        close_after: bool,
        close_if_read_ended: bool,
        read_ended: bool,
        max_write: usize,
    ) -> WriteResult {
        let effective_close = close_after || (close_if_read_ended && read_ended);
        let next_len = self.bytes.len().saturating_add(bytes.len());
        if next_len > max_write.max(MAX_WRITE_BUF_BYTES) {
            return WriteResult::Closed;
        }
        self.bytes.extend_from_slice(bytes);
        self.close |= effective_close;
        if next_len > (max_write / 2).max(1) {
            self.backpressured = true;
            return WriteResult::Backpressured;
        }
        WriteResult::Written
    }

    #[inline]
    pub fn clear(&mut self) {
        self.bytes.clear();
        self.close = false;
        self.backpressured = false;
    }

    #[inline]
    pub fn drain_into_dispatch(
        &mut self,
        action: ConnAction,
        cleartext_write: &mut Vec<u8>,
    ) -> (ConnAction, bool) {
        cleartext_write.extend_from_slice(&self.bytes);
        self.bytes.clear();
        let close = std::mem::take(&mut self.close);
        let bp = std::mem::take(&mut self.backpressured);
        let action = match action {
            ConnAction::Continue { consumed } if close => ConnAction::CloseAfterWrite { consumed },
            other => other,
        };
        (action, bp)
    }
}

pub(crate) struct PreparedDispatch {
    pub callbacks: Option<Box<dyn UvCallbacks>>,
    pub read_buf: Vec<u8>,
    pub cleartext_write: Vec<u8>,
    pub negotiated_h2: bool,
}

impl PreparedDispatch {
    #[inline]
    pub unsafe fn invoke(
        &mut self,
        conn_id: u32,
        direct_len: usize,
        scratch: &[MaybeUninit<u8>],
    ) -> ConnAction {
        if let Some(ref mut handler) = self.callbacks {
            let input_slice = if direct_len > 0 {
                std::slice::from_raw_parts(scratch.as_ptr().cast::<u8>(), direct_len)
            } else {
                &self.read_buf
            };
            if self.negotiated_h2 {
                handler.on_h2_negotiated(conn_id);
            }
            handler.on_data(conn_id, input_slice, &mut self.cleartext_write)
        } else {
            ConnAction::CloseNow
        }
    }
}

/// Shared backend-agnostic reactor state embedded inline inside `EpollState`, `UringState`, and `UvPollState`.
pub(crate) struct ReactorCore {
    pub uv: &'static UvApi,
    pub uv_loop: *mut c_void,
    pub is_tcp: bool,
    pub cfg: SocketConfig,
    pub tls: Option<Arc<TlsStore>>,
    pub clock: LoopClock,
    pub unix_guard: Option<crate::UnixSocketGuard>,
    pub check_handle: *mut c_void,
    pub timer_handle: *mut c_void,
    pub pending_writable: Vec<u32>,
    pub turn_dirty: bool,
    pub closed: bool,
    pub read_scratch: Vec<MaybeUninit<u8>>,
    pub scratch_write: Vec<u8>,
    pub spare_fd: RawSock,
    pub dispatching: Option<u32>,
    pub deferred: DeferredBuf,
    pub callbacks: Option<Box<dyn UvCallbacks>>,
}

impl ReactorCore {
    /// # Safety
    /// `uv_loop` must point to the live `uv_loop_t` of the calling thread and outlive this reactor.
    pub unsafe fn new(
        uv: &'static UvApi,
        uv_loop: *mut c_void,
        is_tcp: bool,
        cfg: SocketConfig,
        tls: Option<Arc<TlsStore>>,
        unix_guard: Option<crate::UnixSocketGuard>,
        callbacks: Box<dyn UvCallbacks>,
    ) -> Self {
        let initial_uv_ms = (uv.now)(uv_loop);
        Self {
            uv,
            uv_loop,
            is_tcp,
            cfg,
            tls,
            clock: LoopClock::new(initial_uv_ms),
            unix_guard,
            check_handle: std::ptr::null_mut(),
            timer_handle: std::ptr::null_mut(),
            pending_writable: Vec::new(),
            turn_dirty: false,
            closed: false,
            read_scratch: alloc_read_scratch(),
            scratch_write: Vec::with_capacity(16 * 1024),
            spare_fd: open_spare_fd(),
            dispatching: None,
            deferred: DeferredBuf::default(),
            callbacks: Some(callbacks),
        }
    }

    #[inline]
    pub fn tick_now(&mut self, in_poll_loop: bool) -> Instant {
        if in_poll_loop {
            self.clock.now()
        } else {
            // SAFETY: `ReactorCore` is only constructed with a live `uv_loop_t` pointer on the loop thread.
            let uv_ms = unsafe { (self.uv.now)(self.uv_loop) };
            self.clock.tick(uv_ms)
        }
    }

    #[inline]
    pub fn on_timer_tick(&mut self) -> Option<Instant> {
        if self.closed {
            return None;
        }
        // SAFETY: `ReactorCore` is only constructed with a live `uv_loop_t` pointer on the loop thread.
        let uv_ms = unsafe { (self.uv.now)(self.uv_loop) };
        if !self.clock.on_timer_tick(uv_ms) {
            return None;
        }
        Some(self.clock.now())
    }

    #[inline]
    pub fn try_queue_deferred_write<T: HasConnCore>(
        &mut self,
        conns: &ConnSlab<T>,
        conn_id: u32,
        bytes: &[u8],
        close_after: bool,
        close_if_read_ended: bool,
        max_write: usize,
    ) -> Option<WriteResult> {
        if self.dispatching != Some(conn_id) {
            return None;
        }
        let read_ended = conns.get(conn_id)?.core().has_read_ended();
        Some(self.deferred.queue_for_write(
            bytes,
            close_after,
            close_if_read_ended,
            read_ended,
            max_write,
        ))
    }

    #[cfg(target_os = "linux")]
    #[inline]
    #[allow(clippy::too_many_arguments)] // Shared reactor write step across epoll and io_uring backends
    pub fn write_to_conn_step<T: HasConnCore>(
        &mut self,
        conns: &mut ConnSlab<T>,
        conn_id: u32,
        bytes: &[u8],
        close_after: bool,
        close_if_read_ended: bool,
        now: Option<Instant>,
        in_poll_loop: bool,
    ) -> WriteStepOutcome {
        let now = now.unwrap_or_else(|| self.tick_now(in_poll_loop));
        let max_write = write_buf_limit(self.cfg);
        if self.dispatching == Some(conn_id) {
            if let Some(res) = self.try_queue_deferred_write(
                conns,
                conn_id,
                bytes,
                close_after,
                close_if_read_ended,
                max_write,
            ) {
                return WriteStepOutcome::Deferred(res);
            }
        }
        let Some(conn) = conns.get_mut(conn_id) else {
            return WriteStepOutcome::Closed;
        };
        let core = conn.core_mut();
        let read_ended = core.read_ended;
        let (fa, overflow) =
            core.write_direct_or_queue(bytes, now, max_write, close_after, close_if_read_ended);
        if fa == FlushAction::None && !overflow {
            WriteStepOutcome::Direct {
                result: core.write_result(),
                read_ended,
            }
        } else {
            WriteStepOutcome::Finish {
                fa,
                overflow,
                read_ended,
            }
        }
    }

    #[inline]
    pub fn take_read_scratch(&mut self) -> Vec<MaybeUninit<u8>> {
        let mut scratch = std::mem::take(&mut self.read_scratch);
        ensure_read_scratch(&mut scratch);
        scratch
    }

    #[inline]
    pub fn return_read_scratch(&mut self, scratch: Vec<MaybeUninit<u8>>) {
        if self.read_scratch.is_empty() {
            self.read_scratch = scratch;
        }
    }

    #[inline]
    pub fn prepare_dispatch(
        &mut self,
        core: &mut ConnCore,
        direct_len: usize,
        conn_id: u32,
    ) -> PreparedDispatch {
        core.dispatching = true;
        let negotiated_h2 = core.negotiated_h2();
        let read_buf = if direct_len > 0 {
            Vec::new()
        } else {
            std::mem::take(&mut core.read_buf)
        };
        let mut cleartext_write = std::mem::take(&mut self.scratch_write);
        cleartext_write.clear();
        let cb = self.callbacks.take();
        self.dispatching = Some(conn_id);
        PreparedDispatch {
            callbacks: cb,
            read_buf,
            cleartext_write,
            negotiated_h2,
        }
    }

    #[inline]
    pub fn complete_dispatch(
        &mut self,
        d: &mut PreparedDispatch,
        action: ConnAction,
    ) -> Option<(ConnAction, bool)> {
        self.dispatching = None;
        if self.closed {
            self.deferred.clear();
            return None;
        }
        let out = self
            .deferred
            .drain_into_dispatch(action, &mut d.cleartext_write);
        self.callbacks = d.callbacks.take();
        self.turn_dirty = true;
        Some(out)
    }

    #[inline]
    pub fn recycle_dispatch_buffers(
        &mut self,
        mut cleartext_write: Vec<u8>,
        scratch: Vec<MaybeUninit<u8>>,
    ) {
        cleartext_write.clear();
        if cleartext_write.capacity() > SHRINK_THRESHOLD {
            cleartext_write.shrink_to(READ_SCRATCH_SIZE);
        }
        self.scratch_write = cleartext_write;
        self.read_scratch = scratch;
    }

    #[inline]
    pub(crate) fn prepare_read_dispatch<C: HasConnCore>(
        &mut self,
        conns: &mut ConnSlab<C>,
        read: &ReadOutcome,
        conn_id: u32,
    ) -> Option<PreparedDispatch> {
        if !read.has_data() {
            return None;
        }
        conns
            .get_mut(conn_id)
            .map(|c| self.prepare_dispatch(c.core_mut(), read.direct_len, conn_id))
    }

    /// Complete a dispatch, apply its output to `conn` (when still live), and recycle the
    /// scratch/write buffers. Returns `None` if the server closed during the callback.
    #[inline]
    pub(crate) unsafe fn finish_conn_dispatch(
        &mut self,
        mut d: PreparedDispatch,
        action: ConnAction,
        run: DispatchRun,
        conn: Option<&mut ConnCore>,
        on_flush: impl FnMut(&mut ConnCore, FlushAction),
    ) -> Option<Option<DispatchFlushResult>> {
        let (action, deferred_bp) = self.complete_dispatch(&mut d, action)?;
        let max_write = write_buf_limit(self.cfg);
        let res = conn.map(|c| {
            c.apply_dispatch_output(
                action,
                run.direct_len,
                &run.scratch,
                d.read_buf,
                &d.cleartext_write,
                max_write,
                run.now,
                run.poll_writable,
                deferred_bp,
                on_flush,
            )
        });
        self.recycle_dispatch_buffers(d.cleartext_write, run.scratch);
        Some(res)
    }
}

pub(crate) struct DispatchRun {
    pub direct_len: usize,
    pub scratch: Vec<MaybeUninit<u8>>,
    pub now: Instant,
    pub poll_writable: bool,
}

impl PreparedDispatch {
    #[inline]
    pub(crate) unsafe fn invoke_run(
        &mut self,
        conn_id: u32,
        direct_len: usize,
        scratch: Vec<MaybeUninit<u8>>,
        now: Instant,
        poll_writable: bool,
    ) -> (ConnAction, DispatchRun) {
        let action = self.invoke(conn_id, direct_len, &scratch);
        (
            action,
            DispatchRun {
                direct_len,
                scratch,
                now,
                poll_writable,
            },
        )
    }
}

impl ReactorCore {
    #[inline]
    pub fn cleanup_unix_guard(&mut self) {
        if let Some(mut guard) = self.unix_guard.take() {
            guard.cleanup_now();
        }
    }

    #[inline]
    pub fn begin_close(&mut self) -> bool {
        if self.closed {
            return false;
        }
        self.closed = true;
        self.clock.release_date_lease();
        true
    }

    /// # Safety
    /// `check_handle`, `timer_handle`, and `spare_fd` must be owned by this reactor on the loop thread.
    #[inline]
    pub unsafe fn close_handles<CheckT, TimerT>(&mut self, stop_check: bool) {
        close_shared_handles::<CheckT, TimerT>(
            self.uv,
            &mut self.check_handle,
            stop_check,
            &mut self.timer_handle,
            &mut self.callbacks,
            &mut self.spare_fd,
        );
    }
}

#[inline]
pub(crate) fn restore_callbacks<S>(
    state: &std::cell::RefCell<S>,
    cb: Option<Box<dyn UvCallbacks>>,
    f: impl FnOnce(&mut dyn UvCallbacks),
    is_closed: impl FnOnce(&S) -> bool,
    put: impl FnOnce(&mut S, Box<dyn UvCallbacks>),
) {
    if let Some(mut handler) = cb {
        f(&mut *handler);
        let mut st = state.borrow_mut();
        if !is_closed(&st) {
            put(&mut st, handler);
        }
    }
}

#[inline]
pub(crate) fn notify_writable<S>(
    state: &std::cell::RefCell<S>,
    conn_id: u32,
    core_ref: impl FnOnce(&S) -> &ReactorCore,
    core_mut: impl Fn(&mut S) -> &mut ReactorCore,
) {
    let cb = core_mut(&mut state.borrow_mut()).callbacks.take();
    restore_callbacks(
        state,
        cb,
        |h| h.on_writable(conn_id),
        |s| core_ref(s).closed,
        |s, h| core_mut(s).callbacks = Some(h),
    );
}

/// How long a refused peer has to read its answer and stop sending.
const LINGER: Duration = Duration::from_secs(2);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum FlushAction {
    /// No event mask update needed; connection stays open.
    None,
    /// Arm `WRITABLE` interest.
    ArmWritable,
    /// Disarm `WRITABLE` interest (and emit `on_writable`).
    DisarmWritable,
    /// Close connection cleanly (`close_after_write` or socket error).
    Close,
}

/// Drain `core.write_buf` starting at `write_pos` directly to `core.fd`.
/// The socket took less than was queued: arm writability, and stop or resume reading by how much
/// is left. `ArmWritable` also tells the caller to re-apply the poll mask.
fn backed_up(core: &mut ConnCore, progressed: bool) -> FlushAction {
    if progressed || core.stalled_since.is_none() {
        core.stalled_since = Some(Instant::now());
    }
    let pause = core.queued_bytes() > WRITE_PAUSE_BYTES;
    let changed = pause != core.read_paused;
    core.read_paused = pause;
    if !core.writable_armed || changed {
        core.writable_armed = true;
        return FlushAction::ArmWritable;
    }
    FlushAction::None
}

#[inline]
pub(crate) fn flush_write_buf_core(core: &mut ConnCore) -> FlushAction {
    let mut progressed = false;
    while core.write_pos < core.write_buf.len() {
        let slice = &core.write_buf[core.write_pos..];
        match send_nonblock(core.fd, slice) {
            SendOutcome::All => {
                core.write_pos = core.write_buf.len();
                break;
            }
            SendOutcome::Partial(n) => {
                core.write_pos += n;
                progressed = true;
            }
            SendOutcome::WouldBlock => return backed_up(core, progressed),
            SendOutcome::Closed => return FlushAction::Close,
        }
    }

    core.write_buf.clear();
    core.write_pos = 0;
    core.stalled_since = None;
    core.read_paused = false;
    if core.write_buf.capacity() > SHRINK_THRESHOLD {
        core.write_buf.shrink_to(READ_SCRATCH_SIZE);
    }
    if core.close_after_write {
        if !core.linger || core.read_ended {
            return FlushAction::Close;
        }
        if core.close_deadline.is_none() {
            // SAFETY: `core.fd` is a live connected socket owned by this connection.
            unsafe { shutdown_write(core.fd) };
            core.close_deadline = Some(Instant::now() + LINGER);
        }
    }
    if core.writable_armed {
        core.writable_armed = false;
        FlushAction::DisarmWritable
    } else {
        FlushAction::None
    }
}

/// Drop the already-sent prefix of a partly drained queue before more is appended, so a stream that
/// always leaves a small tail does not keep every byte it ever sent.
#[inline]
fn compact_sent_prefix(core: &mut ConnCore) {
    if core.write_pos >= SENT_PREFIX_COMPACT_BYTES && core.write_pos * 2 >= core.write_buf.len() {
        core.write_buf.drain(..core.write_pos);
        core.write_pos = 0;
    }
}

/// Write `bytes` synchronously via `send_nonblock` when plaintext and queue-empty,
/// falling back to buffering the tail only on partial writes, backpressure, or TLS.
#[inline]
pub(crate) fn write_buf_limit(cfg: SocketConfig) -> usize {
    if cfg.max_write_buf_bytes > 0 {
        cfg.max_write_buf_bytes
    } else {
        MAX_WRITE_BUF_BYTES
    }
}

/// Write `bytes` synchronously via `send_nonblock` when plaintext and queue-empty,
/// falling back to buffering the tail only on partial writes, backpressure, or TLS.
#[inline]
pub(crate) fn write_bytes_or_queue(
    core: &mut ConnCore,
    bytes: &[u8],
    max_write: usize,
) -> FlushAction {
    let corked = core.cork_depth > 0;
    let queued = core.queued_bytes();
    let mut budget = max_write.saturating_sub(queued);
    let mut prior_action = FlushAction::None;
    if corked && bytes.len() > budget && queued > 0 {
        prior_action = flush_write_buf_core(core);
        if prior_action == FlushAction::Close {
            return FlushAction::Close;
        }
        budget = max_write.saturating_sub(core.queued_bytes());
    }
    if (!corked || bytes.len() > budget)
        && core.tls.is_none()
        && core.write_pos == core.write_buf.len()
        && !bytes.is_empty()
    {
        match send_nonblock(core.fd, bytes) {
            SendOutcome::All => {
                if core.close_after_write || core.writable_armed {
                    let action = flush_write_buf_core(core);
                    if action != FlushAction::None {
                        return action;
                    }
                }
                return prior_action;
            }
            SendOutcome::Partial(n) => {
                let tail = &bytes[n..];
                if tail.len() > budget {
                    return FlushAction::Close;
                }
                core.write_buf.clear();
                core.write_buf.extend_from_slice(tail);
                core.write_pos = 0;
                return backed_up(core, true);
            }
            SendOutcome::WouldBlock => {
                if bytes.len() > budget {
                    return FlushAction::Close;
                }
                core.write_buf.clear();
                core.write_buf.extend_from_slice(bytes);
                core.write_pos = 0;
                return backed_up(core, false);
            }
            SendOutcome::Closed => return FlushAction::Close,
        }
    }

    if bytes.len() > budget {
        return FlushAction::Close;
    }
    compact_sent_prefix(core);
    if let Some(ref mut tls_conn) = core.tls {
        if nifra_tls::encrypt_plaintext(tls_conn, bytes, &mut core.write_buf).is_err() {
            return FlushAction::Close;
        }
    } else {
        core.write_buf.extend_from_slice(bytes);
    }
    if corked && core.queued_bytes() <= max_write {
        return prior_action;
    }
    let action = flush_write_buf_core(core);
    if action == FlushAction::None {
        prior_action
    } else {
        action
    }
}

#[cfg(all(test, unix))]
mod write_tests {
    use super::*;

    #[test]
    fn live_connections_survive_swap_remove_and_slot_reuse() {
        let mut slab = ConnSlab::with_capacity(3);
        let first = slab.alloc_with(|_| "first").unwrap();
        let second = slab.alloc_with(|_| "second").unwrap();
        let third = slab.alloc_with(|_| "third").unwrap();
        assert_eq!(slab.remove(first), Some("first"));
        assert_eq!(slab.remove(third), Some("third"));
        let reused = slab.alloc_with(|_| "reused").unwrap();
        assert_eq!(
            slab.iter().collect::<Vec<_>>(),
            [(second, &"second"), (reused, &"reused")]
        );
        assert_eq!(slab.get(third), None);
        assert_eq!(slab.drain(), ["second", "reused"]);
        assert_eq!(slab.iter().count(), 0);
        assert_eq!(slab.get(reused), None);
    }

    use std::io::Read;
    use std::os::fd::AsRawFd;
    use std::os::unix::net::UnixStream;

    #[test]
    fn cork_overflow_preserves_the_drain_action_after_a_direct_write() {
        let (sender, mut receiver) = UnixStream::pair().unwrap();
        let mut core = ConnCore::new(sender.as_raw_fd(), None, None, Instant::now());
        core.cork_depth = 1;
        core.writable_armed = true;
        core.write_buf.extend_from_slice(b"queued");

        let action = write_bytes_or_queue(&mut core, b"direct write", 8);
        assert_eq!(action, FlushAction::DisarmWritable);
        assert_eq!(core.queued_bytes(), 0);
        let mut output = [0; 18];
        receiver.read_exact(&mut output).unwrap();
        assert_eq!(&output, b"queueddirect write");
    }
}

/// Outcome of draining a readable socket into either the direct scratch slice or `ConnCore::read_buf`.
#[derive(Default)]
pub(crate) struct ReadOutcome {
    pub direct_len: usize,
    pub has_buf_plaintext: bool,
    pub read_ended: bool,
    pub remove: bool,
}

impl ReadOutcome {
    #[inline]
    pub(crate) fn has_data(&self) -> bool {
        self.direct_len > 0 || self.has_buf_plaintext
    }
}

/// Read available bytes from `core.fd` into `scratch` (direct zero-copy path when plaintext and
/// `core.read_buf` is empty) or into `core.read_buf` (decrypting via `feed_ciphertext` when TLS is
/// active). `on_recv` runs on each non-empty recv (zero-cost no-op for `uv` and `io_uring`,
/// incoming-CPU tracking for `epoll`).
#[inline]
pub(crate) fn read_into_conn(
    core: &mut ConnCore,
    scratch: &mut [MaybeUninit<u8>],
    now: Instant,
    mut on_recv: impl FnMut(&mut ConnCore),
) -> ReadOutcome {
    let mut direct_len = 0usize;
    let mut has_buf_plaintext = false;
    let mut read_ended = false;
    let mut remove = false;

    if core.tls.is_none() && core.read_buf.is_empty() {
        loop {
            let n = recv_nonblock(core.fd, scratch.as_mut_ptr(), scratch.len());
            if n > 0 {
                let n = n as usize;
                core.last_activity = now;
                on_recv(core);
                if n < scratch.len() {
                    direct_len = n;
                    core.dispatching = true;
                } else {
                    let ptr = scratch.as_ptr().cast::<u8>();
                    // SAFETY: `recv_nonblock` initialized the first `n` bytes of `scratch`.
                    let filled = unsafe { std::slice::from_raw_parts(ptr, n) };
                    // A full scratch means the request is bigger than one read: start from a
                    // buffer that already has room, not one that doubles its way up.
                    if core.read_buf.capacity() < scratch.len() * 2 {
                        if let Some(parked) = take_body_buf() {
                            core.read_buf = parked;
                        }
                    }
                    core.read_buf.extend_from_slice(filled);
                    has_buf_plaintext = true;
                    let mut read_total = n;
                    while read_total < MAX_READ_PER_EVENT {
                        // The rest of a large request lands in `read_buf` itself when it already has
                        // room: a copy through `scratch` is a pass over every byte for nothing. A full
                        // buffer receives into `scratch` and grows only once bytes arrive, so a read
                        // that finds nothing leaves its capacity alone.
                        let direct =
                            core.read_buf.capacity() - core.read_buf.len() >= scratch.len();
                        let (m, room) = if direct {
                            let spare = core.read_buf.spare_capacity_mut();
                            let room = spare.len().min(MAX_READ_PER_EVENT - read_total);
                            (recv_nonblock(core.fd, spare.as_mut_ptr(), room), room)
                        } else {
                            let room = scratch.len().min(MAX_READ_PER_EVENT - read_total);
                            (recv_nonblock(core.fd, scratch.as_mut_ptr(), room), room)
                        };
                        if m > 0 {
                            let m = m as usize;
                            read_total += m;
                            if direct {
                                // SAFETY: `recv_nonblock` initialized `m` bytes of the spare capacity.
                                unsafe { core.read_buf.set_len(core.read_buf.len() + m) };
                            } else {
                                let ptr = scratch.as_ptr().cast::<u8>();
                                // SAFETY: `recv_nonblock` initialized the first `m` bytes of `scratch`.
                                core.read_buf.extend_from_slice(unsafe {
                                    std::slice::from_raw_parts(ptr, m)
                                });
                            }
                            if m < room {
                                break;
                            }
                        } else if m == 0 {
                            read_ended = true;
                            break;
                        } else {
                            match last_recv_error() {
                                RecvErrKind::WouldBlock => break,
                                RecvErrKind::Interrupted => continue,
                                RecvErrKind::Fatal => {
                                    remove = true;
                                    break;
                                }
                            }
                        }
                    }
                }
                break;
            } else if n == 0 {
                read_ended = true;
                break;
            } else {
                match last_recv_error() {
                    RecvErrKind::WouldBlock => break,
                    RecvErrKind::Interrupted => continue,
                    RecvErrKind::Fatal => {
                        remove = true;
                        break;
                    }
                }
            }
        }
    } else {
        let before_len = core.read_buf.len();
        let mut read_total = 0usize;
        while read_total < MAX_READ_PER_EVENT {
            let n = recv_nonblock(core.fd, scratch.as_mut_ptr(), scratch.len());
            if n > 0 {
                let n = n as usize;
                read_total += n;
                core.last_activity = now;
                on_recv(core);
                // SAFETY: `recv_nonblock` initialized the first `n` bytes of `scratch`.
                let chunk = unsafe { std::slice::from_raw_parts(scratch.as_ptr().cast::<u8>(), n) };
                if let Some(ref mut tls_conn) = core.tls {
                    match feed_ciphertext(tls_conn, chunk, &mut core.read_buf, &mut core.write_buf)
                    {
                        Ok(true) => {
                            read_ended = true;
                            break;
                        }
                        Ok(false) => {}
                        Err(_) => {
                            core.close_after_write = true;
                            break;
                        }
                    }
                } else {
                    core.read_buf.extend_from_slice(chunk);
                }
                if n < scratch.len() {
                    break;
                }
            } else if n == 0 {
                read_ended = true;
                break;
            } else {
                match last_recv_error() {
                    RecvErrKind::WouldBlock => break,
                    RecvErrKind::Interrupted => continue,
                    RecvErrKind::Fatal => {
                        remove = true;
                        break;
                    }
                }
            }
        }
        has_buf_plaintext = core.read_buf.len() > before_len;
    }

    if read_ended {
        core.read_ended = true;
        core.eof_at.get_or_insert(now);
    }

    ReadOutcome {
        direct_len,
        has_buf_plaintext,
        read_ended,
        remove,
    }
}

/// Apply a post-dispatch `ConnAction` to `core`, preserving any unconsumed bytes from either the
/// direct read scratch slice or the owned `read_buf`. Returns `true` if the connection must close
/// immediately (`ConnAction::CloseNow`).
#[inline]
pub(crate) fn apply_conn_action(
    core: &mut ConnCore,
    action: ConnAction,
    direct_slice: Option<&[u8]>,
    mut read_buf: Vec<u8>,
    now: Instant,
) -> bool {
    let mut remove = false;
    core.dispatching = false;
    core.linger |= matches!(action, ConnAction::Refuse { .. });
    if let Some(slice) = direct_slice {
        let direct_len = slice.len();
        let mut progressed = false;
        let leftover_start = match action {
            ConnAction::Continue { consumed } => {
                progressed = consumed > 0;
                consumed.min(direct_len)
            }
            ConnAction::CloseAfterWrite { consumed } | ConnAction::Refuse { consumed } => {
                core.close_after_write = true;
                progressed = consumed > 0;
                consumed.min(direct_len)
            }
            ConnAction::CloseNow => {
                remove = true;
                direct_len
            }
        };
        if !remove && leftover_start < direct_len {
            core.read_buf.extend_from_slice(&slice[leftover_start..]);
            if progressed || core.partial_since.is_none() {
                core.partial_since = Some(now);
            }
        } else {
            core.partial_since = None;
        }
    } else {
        let mut progressed = false;
        match action {
            ConnAction::Continue { consumed } => {
                if consumed > 0 {
                    read_buf.drain(..consumed);
                    progressed = true;
                }
            }
            ConnAction::CloseAfterWrite { consumed } | ConnAction::Refuse { consumed } => {
                if consumed > 0 {
                    read_buf.drain(..consumed);
                    progressed = true;
                }
                core.close_after_write = true;
            }
            ConnAction::CloseNow => {
                remove = true;
            }
        }
        if read_buf.is_empty() && read_buf.capacity() > SHRINK_THRESHOLD {
            read_buf = match stash_body_buf(read_buf) {
                Ok(()) => Vec::new(),
                Err(mut over) => {
                    over.shrink_to(READ_SCRATCH_SIZE);
                    over
                }
            };
        }
        if read_buf.is_empty() {
            core.partial_since = None;
        } else if progressed || core.partial_since.is_none() {
            core.partial_since = Some(now);
        }
        core.read_buf = read_buf;
    }
    remove
}

/// What one idle sweep decided.
#[derive(Default)]
pub(crate) struct Sweep {
    pub close: Vec<u32>,
    /// Quiet WebSockets to probe before judging them.
    pub ping: Vec<u32>,
    pub replies: Vec<(u32, Vec<u8>)>,
}

fn collect_timeouts<'a>(
    conns: impl Iterator<Item = (u32, &'a ConnCore)>,
    now: Instant,
    cfg: SocketConfig,
    mut callbacks: Option<&mut (dyn UvCallbacks + 'static)>,
) -> Sweep {
    let limit = |ms: u64| (ms > 0).then(|| Duration::from_millis(ms));
    let idle_limit = limit(cfg.idle_timeout_ms);
    let response_limit = limit(cfg.response_timeout_ms.unwrap_or(cfg.idle_timeout_ms));
    let ws_lifetime_limit = limit(cfg.ws_max_lifetime_ms);
    let request_limit = limit(cfg.request_timeout_ms);
    // A request head (and a TLS handshake before it) gets the shorter of the two budgets.
    let head_limit = limit(cfg.headers_timeout_ms)
        .into_iter()
        .chain(request_limit)
        .min();
    let past = |since: Instant, limit: Option<Duration>| {
        limit.is_some_and(|l| now.saturating_duration_since(since) >= l)
    };

    let mut idle = Vec::new();
    let mut overdue = Vec::new();
    let mut abandoned = Vec::new();
    let mut replies = Vec::new();
    let mut reply = Vec::new();

    for (id, c) in conns {
        if past(c.accepted_at, ws_lifetime_limit)
            && callbacks.as_deref().is_some_and(|cb| cb.is_websocket(id))
        {
            overdue.push(id);
        }
        if c.queued_bytes() == 0 && past(c.last_activity, idle_limit) {
            idle.push(id);
        }
        if c.partial_since.is_some_and(|at| past(at, request_limit))
            || callbacks
                .as_deref_mut()
                .is_some_and(|cb| cb.expire_requests(id, now, &mut reply))
        {
            overdue.push(id);
            reply.clear();
        } else if !reply.is_empty() {
            replies.push((id, std::mem::take(&mut reply)));
        } else if c.queued_bytes() == 0 && callbacks.as_deref().is_some_and(|cb| cb.finished(id)) {
            overdue.push(id);
        }
        if c.tls.as_ref().is_some_and(|tls| tls.is_handshaking()) && past(c.accepted_at, head_limit)
        {
            overdue.push(id);
        }
        let head_pending = c.partial_since.is_some_and(|at| past(at, head_limit))
            && callbacks.as_deref().is_some_and(|cb| cb.reads_http1(id))
            && !c.read_buf.windows(4).any(|w| w == b"\r\n\r\n");
        if head_pending
            || callbacks
                .as_deref()
                .and_then(|cb| cb.oldest_incomplete_head(id))
                .is_some_and(|at| past(at, head_limit))
        {
            overdue.push(id);
        }
        // A peer that takes none of what it asked for is gone, whatever is still owed to it.
        let stalled = [
            c.stalled_since,
            callbacks
                .as_deref()
                .and_then(|cb| cb.output_stalled_since(id)),
        ];
        if stalled
            .into_iter()
            .flatten()
            .any(|at| past(at, response_limit))
        {
            overdue.push(id);
        }
        if c.close_deadline.is_some_and(|d| now >= d) {
            overdue.push(id);
        }
        if past_grace(c.eof_at, now) {
            abandoned.push(id);
        }
    }

    let close = match callbacks.as_deref() {
        Some(cb) if !idle.is_empty() => cb.without_pending(idle),
        _ => idle,
    };
    let mut sweep = Sweep {
        close,
        ping: Vec::new(),
        replies,
    };
    if let Some(cb) = callbacks {
        sweep.close.retain(|&id| {
            let probe = cb.probe_idle(id);
            if probe {
                sweep.ping.push(id);
            }
            !probe
        });
        for id in abandoned {
            if cb.unanswered_only(id) {
                overdue.push(id);
            }
        }
    }
    sweep.close.extend(overdue);
    sweep.close.sort_unstable();
    sweep.close.dedup();
    sweep
        .ping
        .retain(|id| sweep.close.binary_search(id).is_err());
    sweep
        .replies
        .retain(|(id, _)| sweep.close.binary_search(id).is_err());
    sweep
}

fn past_grace(eof_at: Option<Instant>, now: Instant) -> bool {
    eof_at.is_some_and(|at| now.duration_since(at) >= HALF_CLOSE_GRACE)
}

#[cfg(test)]
mod body_buf_tests {
    use super::*;

    #[test]
    fn parked_buffers_are_reused_and_bounded() {
        assert!(take_body_buf().is_none());
        let mut big = Vec::with_capacity(256 * 1024);
        big.extend_from_slice(b"stale");
        assert!(stash_body_buf(big).is_ok());
        let again = take_body_buf().expect("the parked buffer comes back");
        assert!(again.is_empty() && again.capacity() >= 256 * 1024);
        assert!(take_body_buf().is_none());

        let huge = Vec::with_capacity(BODY_BUF_MAX + 1);
        assert!(stash_body_buf(huge).is_err());

        let mut parked = 0;
        while stash_body_buf(Vec::with_capacity(BODY_BUF_MAX)).is_ok() {
            parked += 1;
        }
        assert_eq!(parked, BODY_BUFS_MAX_BYTES / BODY_BUF_MAX);
        while take_body_buf().is_some() {}
    }
}
