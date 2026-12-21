//! Non-blocking TCP, Unix domain socket, and inherited-fd listener helpers.

#![cfg(unix)]

use std::ffi::CString;
use std::io;
use std::net::{SocketAddr, TcpListener, ToSocketAddrs};
use std::os::fd::{AsRawFd, FromRawFd, IntoRawFd, OwnedFd};
use std::os::unix::ffi::OsStrExt;
use std::os::unix::fs::{FileTypeExt, MetadataExt};
use std::path::{Path, PathBuf};

use socket2::{Domain, Protocol, SockAddr, Socket, Type};

/// Source describing how a server listener socket is acquired.
pub enum ListenerSource<'a> {
    Tcp { host: &'a str, port: u16 },
    Unix(&'a str),
    InheritedFd(i32),
}

/// Absolute Unix socket path and optional `(dev, ino)` identity captured at bind time.
pub type UnixSocketCleanup = (PathBuf, Option<(u64, u64)>);

/// Advisory flock on a per-socket lock file (`.<name>.lock` beside the socket) serializing Unix
/// socket bind, stale-removal, and shutdown unlink. The lock file is never removed, so every
/// process locks the same inode.
#[allow(dead_code)]
struct UnixDirLock(OwnedFd);

impl UnixDirLock {
    /// Non-blocking exclusive lock on the socket's lock file; fails fast with `WouldBlock` when busy.
    fn try_acquire(path: &Path) -> io::Result<Self> {
        Self::acquire(path, libc::LOCK_EX | libc::LOCK_NB)
    }

    /// Waits for the lock; only for threads that are not the event loop.
    fn acquire_blocking(path: &Path) -> io::Result<Self> {
        Self::acquire(path, libc::LOCK_EX)
    }

    fn acquire(path: &Path, operation: libc::c_int) -> io::Result<Self> {
        let dir = match path.parent() {
            Some(p) if !p.as_os_str().is_empty() => p,
            _ => Path::new("."),
        };
        let name = path.file_name().ok_or_else(|| {
            io::Error::new(
                io::ErrorKind::InvalidInput,
                "unix socket path has no file name",
            )
        })?;
        // The lock file sits beside the socket and needs only the write and search permission a
        // bind already requires; a read-only open of the directory would demand read permission.
        let mut lock_name = std::ffi::OsString::from(".");
        lock_name.push(name);
        lock_name.push(".lock");
        let clock = CString::new(dir.join(lock_name).as_os_str().as_bytes()).map_err(|_| {
            io::Error::new(io::ErrorKind::InvalidInput, "unix socket path contains NUL")
        })?;
        // SAFETY: `clock` is a valid NUL-terminated path; `O_NOFOLLOW` refuses a planted symlink.
        let fd = unsafe {
            libc::open(
                clock.as_ptr(),
                libc::O_RDWR | libc::O_CREAT | libc::O_NOFOLLOW | libc::O_CLOEXEC,
                0o600 as libc::c_uint,
            )
        };
        if fd < 0 {
            return Err(io::Error::last_os_error());
        }
        // SAFETY: `fd` is a newly opened descriptor owned by `owned`.
        let owned = unsafe { OwnedFd::from_raw_fd(fd) };
        loop {
            // SAFETY: `flock` on an owned lock-file descriptor serializes pathname changes.
            if unsafe { libc::flock(owned.as_raw_fd(), operation) } == 0 {
                return Ok(Self(owned));
            }
            let err = io::Error::last_os_error();
            if err.kind() != io::ErrorKind::Interrupted {
                return Err(err);
            }
        }
    }
}

/// Remove a Unix domain socket file only if it still refers to the socket created by bind.
/// Never blocks the event loop or unlinks without holding the socket lock.
pub fn remove_owned_unix_socket(cleanup: UnixSocketCleanup) -> Option<std::thread::JoinHandle<()>> {
    match UnixDirLock::try_acquire(&cleanup.0) {
        Ok(_lock) => {
            unlink_if_owned(&cleanup);
            None
        }
        Err(err) if err.kind() == io::ErrorKind::WouldBlock => {
            // A concurrent bind or unlink holds the lock only briefly: finish off the event loop.
            std::thread::Builder::new()
                .name("nifra-unix-cleanup".into())
                .spawn(move || {
                    if let Ok(_lock) = UnixDirLock::acquire_blocking(&cleanup.0) {
                        unlink_if_owned(&cleanup);
                    }
                })
                .ok()
        }
        Err(_) => None,
    }
}

/// The caller holds the socket's lock. The identity is checked again before unlinking.
fn unlink_if_owned((path, expected): &UnixSocketCleanup) {
    let Ok(meta) = std::fs::symlink_metadata(path) else {
        return;
    };
    if !meta.file_type().is_socket() {
        return;
    }
    if let Some((dev, ino)) = expected {
        if meta.dev() != *dev || meta.ino() != *ino {
            return;
        }
    }
    let _ = std::fs::remove_file(path);
}

/// Open a listener from `source` and return `(fd, actual_port, unix_socket_cleanup)`.
pub fn open_listener(
    source: ListenerSource<'_>,
    backlog: i32,
    reuse_port: bool,
) -> io::Result<(OwnedFd, u16, Option<UnixSocketCleanup>)> {
    match source {
        ListenerSource::Tcp { host, port } => {
            let (fd, actual_port) = bind_tcp_listener(host, port, backlog, reuse_port)?;
            Ok((fd, actual_port, None))
        }
        ListenerSource::Unix(path) => {
            if !path.starts_with('\0') {
                let abs = std::path::absolute(path).unwrap_or_else(|_| PathBuf::from(path));
                let _lock = UnixDirLock::try_acquire(&abs)?;
                let fd = bind_unix_listener_unlocked(path, backlog)?;
                let ident = std::fs::symlink_metadata(&abs)
                    .ok()
                    .map(|m| (m.dev(), m.ino()));
                Ok((fd, 0, Some((abs, ident))))
            } else {
                let fd = bind_unix_listener_unlocked(path, backlog)?;
                Ok((fd, 0, None))
            }
        }
        ListenerSource::InheritedFd(raw_fd) => {
            let (fd, actual_port) = adopt_listener_fd(raw_fd)?;
            Ok((fd, actual_port, None))
        }
    }
}

/// Bind a non-blocking TCP listener and return `(fd, actual_port)`.
pub fn bind_tcp_listener(
    host: &str,
    port: u16,
    backlog: i32,
    reuse_port: bool,
) -> io::Result<(OwnedFd, u16)> {
    // Resolves a name such as `localhost` and takes an IPv6 literal with or without brackets.
    let bare = host
        .strip_prefix('[')
        .and_then(|rest| rest.strip_suffix(']'))
        .unwrap_or(host);
    let addrs = (bare, port)
        .to_socket_addrs()
        .map_err(|err| io::Error::new(io::ErrorKind::InvalidInput, err))?;
    let mut failure = io::Error::new(
        io::ErrorKind::InvalidInput,
        format!("`{host}` resolves to no address"),
    );
    // A name may resolve to several addresses; the first that binds is served.
    for addr in addrs {
        match bind_one(addr, backlog, reuse_port) {
            Ok(bound) => return Ok(bound),
            Err(err) => failure = err,
        }
    }
    Err(failure)
}

fn bind_one(addr: SocketAddr, backlog: i32, reuse_port: bool) -> io::Result<(OwnedFd, u16)> {
    let domain = if addr.is_ipv6() {
        Domain::IPV6
    } else {
        Domain::IPV4
    };
    let sock = Socket::new(domain, Type::STREAM, Some(Protocol::TCP))?;
    sock.set_reuse_address(true)?;
    if reuse_port {
        let _ = sock.set_reuse_port(true);
    }
    sock.set_nonblocking(true)?;
    sock.bind(&addr.into())?;
    sock.listen(backlog.max(128))?;
    let listener: TcpListener = sock.into();
    let actual_port = listener.local_addr()?.port();
    let owned: OwnedFd = listener.into();
    Ok((owned, actual_port))
}

/// Bind a passive TCP listener and return its raw descriptor and bound port for cluster IPC.
pub fn bind_shared_listener(host: &str, port: u16, backlog: i32) -> io::Result<(i32, u16)> {
    let (owned, actual_port) = bind_tcp_listener(host, port, backlog, false)?;
    Ok((owned.into_raw_fd(), actual_port))
}

/// Duplicate a listener descriptor (`F_DUPFD_CLOEXEC`) for handing off across IPC boundaries.
pub fn dup_listener_fd(raw_fd: i32) -> io::Result<i32> {
    if raw_fd < 0 {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "listener fd must be non-negative",
        ));
    }
    // SAFETY: `fcntl(F_DUPFD_CLOEXEC)` safely duplicates a live descriptor or returns -1 (EBADF).
    let dup = unsafe { libc::fcntl(raw_fd, libc::F_DUPFD_CLOEXEC, 0) };
    if dup < 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(dup)
}

fn probe_unix_socket_in_use(path: &str) -> io::Result<bool> {
    let addr = SockAddr::unix(path)?;
    let sock = Socket::new(Domain::UNIX, Type::STREAM, None)?;
    sock.set_nonblocking(true)?;
    match sock.connect(&addr) {
        Ok(()) => Ok(true),
        Err(e)
            if e.kind() == io::ErrorKind::ConnectionRefused
                || e.kind() == io::ErrorKind::NotFound =>
        {
            Ok(false)
        }
        Err(e)
            if e.kind() == io::ErrorKind::WouldBlock
                || e.raw_os_error() == Some(libc::EINPROGRESS) =>
        {
            Ok(true)
        }
        Err(_) => Ok(true),
    }
}

/// Bind a non-blocking Unix domain stream socket at `path`, removing any stale socket file first.
pub fn bind_unix_listener(path: &str, backlog: i32) -> io::Result<OwnedFd> {
    if !path.starts_with('\0') && !path.is_empty() {
        let abs = std::path::absolute(path).unwrap_or_else(|_| PathBuf::from(path));
        let _lock = UnixDirLock::try_acquire(&abs)?;
        return bind_unix_listener_unlocked(path, backlog);
    }
    bind_unix_listener_unlocked(path, backlog)
}

fn bind_unix_listener_unlocked(path: &str, backlog: i32) -> io::Result<OwnedFd> {
    if path.is_empty() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "unix socket path must not be empty",
        ));
    }
    if !path.starts_with('\0') {
        if let Ok(meta) = std::fs::symlink_metadata(path) {
            if meta.file_type().is_socket() {
                if probe_unix_socket_in_use(path)? {
                    return Err(io::Error::new(
                        io::ErrorKind::AddrInUse,
                        "unix socket address already in use",
                    ));
                }
                let _ = std::fs::remove_file(path);
            }
        }
    }
    let addr = SockAddr::unix(path)?;
    let sock = Socket::new(Domain::UNIX, Type::STREAM, None)?;
    sock.set_nonblocking(true)?;
    sock.bind(&addr)?;
    sock.listen(backlog.max(128))?;
    Ok(sock.into())
}

/// Duplicate an inherited listener fd, mark it non-blocking, and inspect its bound port if IP.
pub fn adopt_listener_fd(raw_fd: i32) -> io::Result<(OwnedFd, u16)> {
    let dup = dup_listener_fd(raw_fd)?;
    // SAFETY: `dup` is a freshly duplicated owned descriptor.
    let owned = unsafe { OwnedFd::from_raw_fd(dup) };
    if !is_listening_stream_socket(owned.as_raw_fd()) {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "inherited descriptor is not a listening stream socket",
        ));
    }
    set_nonblocking(owned.as_raw_fd());
    let port = query_socket_port(owned.as_raw_fd());
    Ok((owned, port))
}

/// A pipe, file or datagram socket would otherwise pass startup and then fail every `accept`.
fn is_listening_stream_socket(fd: libc::c_int) -> bool {
    let option = |name: libc::c_int| -> io::Result<libc::c_int> {
        let mut value: libc::c_int = 0;
        let mut len = std::mem::size_of::<libc::c_int>() as libc::socklen_t;
        // SAFETY: `value` and `len` describe a valid `c_int` buffer for `getsockopt` to fill.
        let rc = unsafe {
            libc::getsockopt(
                fd,
                libc::SOL_SOCKET,
                name,
                (&raw mut value).cast(),
                &raw mut len,
            )
        };
        if rc == 0 {
            Ok(value)
        } else {
            Err(io::Error::last_os_error())
        }
    };
    if option(libc::SO_TYPE).ok() != Some(libc::SOCK_STREAM) {
        return false;
    }
    match option(libc::SO_ACCEPTCONN) {
        Ok(v) => v != 0,
        // macOS cannot report this option: a stream socket there is accepted as given.
        Err(e) => e.raw_os_error() == Some(libc::ENOPROTOOPT),
    }
}

fn query_socket_port(fd: libc::c_int) -> u16 {
    // SAFETY: `sockaddr_storage` is a plain C struct safe to zero-initialize.
    let mut storage: libc::sockaddr_storage = unsafe { std::mem::zeroed() };
    let mut len = std::mem::size_of::<libc::sockaddr_storage>() as libc::socklen_t;
    // SAFETY: `getsockname` writes into `storage` bounded by `len`.
    let rc = unsafe { libc::getsockname(fd, (&raw mut storage).cast(), &mut len) };
    if rc != 0 {
        return 0;
    }
    match libc::c_int::from(storage.ss_family) {
        libc::AF_INET => {
            // SAFETY: `ss_family == AF_INET` guarantees `sockaddr_in` layout.
            let addr = unsafe { *(&raw const storage).cast::<libc::sockaddr_in>() };
            u16::from_be(addr.sin_port)
        }
        libc::AF_INET6 => {
            // SAFETY: `ss_family == AF_INET6` guarantees `sockaddr_in6` layout.
            let addr = unsafe { *(&raw const storage).cast::<libc::sockaddr_in6>() };
            u16::from_be(addr.sin6_port)
        }
        _ => 0,
    }
}

/// Accept one non-blocking client socket, setting `FD_CLOEXEC`, `O_NONBLOCK`, and `TCP_NODELAY`.
pub fn accept_nonblocking(listener_fd: &OwnedFd) -> io::Result<Option<OwnedFd>> {
    let fd = listener_fd.as_raw_fd();
    loop {
        #[cfg(any(target_os = "linux", target_os = "android"))]
        // SAFETY: `fd` is a valid listening socket; null addr pointers ignore peer address.
        let client = unsafe {
            libc::accept4(
                fd,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                libc::SOCK_NONBLOCK | libc::SOCK_CLOEXEC,
            )
        };
        #[cfg(not(any(target_os = "linux", target_os = "android")))]
        // SAFETY: `fd` is a valid listening socket; null addr pointers ignore peer address.
        let client = unsafe { libc::accept(fd, std::ptr::null_mut(), std::ptr::null_mut()) };
        if client >= 0 {
            // SAFETY: `client` is a newly accepted valid file descriptor.
            let owned = unsafe { OwnedFd::from_raw_fd(client) };
            #[cfg(not(any(target_os = "linux", target_os = "android")))]
            set_cloexec(owned.as_raw_fd())?;
            set_nonblocking_and_nodelay(owned.as_raw_fd());
            return Ok(Some(owned));
        }
        let err = io::Error::last_os_error();
        if err.kind() == io::ErrorKind::Interrupted {
            continue;
        }
        if err.kind() == io::ErrorKind::WouldBlock {
            return Ok(None);
        }
        return Err(err);
    }
}

#[cfg(not(any(target_os = "linux", target_os = "android")))]
fn set_cloexec(fd: libc::c_int) -> io::Result<()> {
    // SAFETY: Standard `fcntl` on a valid descriptor.
    unsafe {
        let flags = libc::fcntl(fd, libc::F_GETFD, 0);
        if flags < 0 {
            return Err(io::Error::last_os_error());
        }
        if libc::fcntl(fd, libc::F_SETFD, flags | libc::FD_CLOEXEC) < 0 {
            return Err(io::Error::last_os_error());
        }
    }
    Ok(())
}

fn set_nonblocking(fd: libc::c_int) {
    // SAFETY: Standard `fcntl` on a valid descriptor.
    unsafe {
        let flags = libc::fcntl(fd, libc::F_GETFL, 0);
        if flags >= 0 {
            libc::fcntl(fd, libc::F_SETFL, flags | libc::O_NONBLOCK);
        }
    }
}

fn set_nonblocking_and_nodelay(fd: libc::c_int) {
    set_nonblocking(fd);
    // SAFETY: Standard `setsockopt` on an accepted client descriptor (EOPNOTSUPP on Unix sockets is harmless).
    unsafe {
        let one: libc::c_int = 1;
        libc::setsockopt(
            fd,
            libc::IPPROTO_TCP,
            libc::TCP_NODELAY,
            (&raw const one).cast(),
            std::mem::size_of::<libc::c_int>() as libc::socklen_t,
        );
        #[cfg(target_os = "macos")]
        libc::setsockopt(
            fd,
            libc::SOL_SOCKET,
            libc::SO_NOSIGPIPE,
            (&raw const one).cast(),
            std::mem::size_of::<libc::c_int>() as libc::socklen_t,
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_hostname_and_a_bracketed_ipv6_literal_resolve_before_binding() {
        let (fd, port) = bind_tcp_listener("localhost", 0, 16, false).expect("localhost");
        assert!(port > 0);
        drop(fd);
        // The host may have no IPv6 loopback; the literal must still parse, not be refused as invalid.
        match bind_tcp_listener("[::1]", 0, 16, false) {
            Ok((fd, port)) => {
                assert!(port > 0);
                drop(fd);
            }
            Err(err) => assert_ne!(err.kind(), io::ErrorKind::InvalidInput, "{err}"),
        }
    }

    fn temp_sock_path(tag: &str) -> std::path::PathBuf {
        std::path::PathBuf::from(format!("/tmp/nifra-io2-{tag}-{}.sock", std::process::id()))
    }

    #[test]
    fn open_listener_resolves_absolute_unix_cleanup_path_and_protects_live_or_replaced_socket() {
        let path = temp_sock_path("unix-guard");
        let _ = std::fs::remove_file(&path);
        let rel = path.to_string_lossy().into_owned();

        let (fd1, port, cleanup1) =
            open_listener(ListenerSource::Unix(&rel), 16, false).expect("bind unix");
        assert_eq!(port, 0);
        let (abs_path, ident1) = cleanup1.clone().expect("cleanup metadata");
        assert!(std::path::Path::new(&abs_path).is_absolute());
        assert!(ident1.is_some());

        let err = bind_unix_listener(&rel, 16).unwrap_err();
        assert_eq!(err.kind(), io::ErrorKind::AddrInUse);
        assert!(path.exists());

        drop(fd1);
        let _ = std::fs::remove_file(&path);
        let (fd2, _, cleanup2) =
            open_listener(ListenerSource::Unix(&rel), 16, false).expect("rebind unix");
        remove_owned_unix_socket((abs_path, ident1));
        assert!(
            path.exists(),
            "old cleanup must not unlink replacement socket"
        );

        drop(fd2);
        if let Some(c2) = cleanup2 {
            remove_owned_unix_socket(c2);
        }
        assert!(!path.exists());
    }

    #[test]
    fn cleanup_waits_off_the_caller_when_the_socket_lock_is_busy() {
        // A private directory keeps the lock file out of the other tests' way.
        let dir = std::path::PathBuf::from(format!("/tmp/nifra-io2-busy-{}", std::process::id()));
        std::fs::create_dir_all(&dir).expect("private directory");
        let path = dir.join("busy.sock");
        let _ = std::fs::remove_file(&path);
        let rel = path.to_string_lossy().into_owned();
        let (fd, _, cleanup) =
            open_listener(ListenerSource::Unix(&rel), 16, false).expect("bind unix");
        let cleanup = cleanup.expect("cleanup metadata");
        drop(fd);

        let held = UnixDirLock::try_acquire(&cleanup.0).expect("hold the socket lock");
        let pending = remove_owned_unix_socket(cleanup).expect("deferred cleanup");
        assert!(path.exists(), "the socket stays while the lock is held");
        drop(held);
        pending.join().expect("cleanup thread");
        assert!(!path.exists(), "the deferred cleanup removes the socket");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn only_a_listening_stream_socket_can_be_adopted() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").expect("bind");
        let (fd, port) = adopt_listener_fd(listener.as_raw_fd()).expect("a listener is adopted");
        assert_eq!(port, listener.local_addr().expect("addr").port());
        drop(fd);

        let mut pipe = [0 as libc::c_int; 2];
        // SAFETY: `pipe` is a valid two-element buffer for `pipe(2)`.
        assert_eq!(unsafe { libc::pipe(pipe.as_mut_ptr()) }, 0);
        for end in pipe {
            let err = adopt_listener_fd(end).expect_err("a pipe is not a socket");
            assert_eq!(err.kind(), io::ErrorKind::InvalidInput);
            // SAFETY: `end` came from `pipe(2)` above and is closed once.
            unsafe { libc::close(end) };
        }

        // macOS cannot report `SO_ACCEPTCONN`, so a stream socket that is not listening is only
        // distinguishable elsewhere.
        #[cfg(any(target_os = "linux", target_os = "android"))]
        {
            let unbound = socket2::Socket::new(socket2::Domain::IPV4, socket2::Type::STREAM, None)
                .expect("socket");
            let err = adopt_listener_fd(unbound.as_raw_fd()).expect_err("not listening");
            assert_eq!(err.kind(), io::ErrorKind::InvalidInput);
        }

        let datagram = std::net::UdpSocket::bind("127.0.0.1:0").expect("udp");
        let err = adopt_listener_fd(datagram.as_raw_fd()).expect_err("not a stream socket");
        assert_eq!(err.kind(), io::ErrorKind::InvalidInput);
    }

    #[test]
    fn binding_needs_no_read_permission_on_the_parent_directory() {
        use std::os::unix::fs::PermissionsExt;
        let dir = std::path::PathBuf::from(format!("/tmp/nifra-io2-wx-{}", std::process::id()));
        std::fs::create_dir_all(&dir).expect("private directory");
        std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o300)).expect("chmod");
        let rel = dir.join("wx.sock").to_string_lossy().into_owned();
        let bound = open_listener(ListenerSource::Unix(&rel), 16, false);
        std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o700)).expect("chmod back");
        let (fd, _, cleanup) = bound.expect("write+search is enough to bind and lock");
        drop(fd);
        if let Some(c) = cleanup {
            remove_owned_unix_socket(c);
        }
        let _ = std::fs::remove_dir_all(&dir);
    }
}
