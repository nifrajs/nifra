//! Cross-platform non-blocking socket primitives, accept helpers, and peer address decoding.

use std::ffi::c_int;
use std::io;
use std::mem::MaybeUninit;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, TcpListener as StdTcpListener};
use std::sync::Arc;
#[cfg(unix)]
use std::os::fd::{AsRawFd, IntoRawFd, OwnedFd, RawFd};
#[cfg(windows)]
use std::os::windows::io::{AsRawSocket, FromRawSocket, IntoRawSocket, OwnedSocket, RawSocket};
#[cfg(windows)]
use windows_sys::Win32::Foundation::{SetHandleInformation, HANDLE, HANDLE_FLAG_INHERIT};
#[cfg(windows)]
use windows_sys::Win32::Networking::WinSock;

use nifra_tls::{ServerConnection, TlsStore};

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
