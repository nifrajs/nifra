//! Non-blocking TCP listener binding and accept helpers.

#![cfg(unix)]

use std::io;
use std::net::{IpAddr, SocketAddr, TcpListener};
use std::os::fd::{AsRawFd, FromRawFd, OwnedFd};

use socket2::{Domain, Protocol, Socket, Type};

/// Bind a non-blocking TCP listener and return `(fd, actual_port)`.
pub fn bind_tcp_listener(
    host: &str,
    port: u16,
    backlog: i32,
    reuse_port: bool,
) -> io::Result<(OwnedFd, u16)> {
    let ip: IpAddr = host
        .parse()
        .map_err(|_| io::Error::new(io::ErrorKind::InvalidInput, "invalid bind host"))?;
    let addr = SocketAddr::new(ip, port);
    let domain = if addr.is_ipv6() {
        Domain::IPV6
    } else {
        Domain::IPV4
    };
    let sock = Socket::new(domain, Type::STREAM, Some(Protocol::TCP))?;
    sock.set_reuse_address(true)?;
    #[cfg(unix)]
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

/// Accept one non-blocking client socket, setting `O_NONBLOCK` and `TCP_NODELAY`.
pub fn accept_nonblocking(listener_fd: &OwnedFd) -> io::Result<Option<OwnedFd>> {
    let fd = listener_fd.as_raw_fd();
    loop {
        // SAFETY: `fd` is a valid listening socket; null addr pointers ignore peer address.
        let client = unsafe { libc::accept(fd, std::ptr::null_mut(), std::ptr::null_mut()) };
        if client >= 0 {
            // SAFETY: `client` is a newly accepted valid file descriptor.
            let owned = unsafe { OwnedFd::from_raw_fd(client) };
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

fn set_nonblocking_and_nodelay(fd: libc::c_int) {
    // SAFETY: Standard `fcntl` and `setsockopt` calls on an owned TCP socket descriptor.
    unsafe {
        let flags = libc::fcntl(fd, libc::F_GETFL, 0);
        if flags >= 0 {
            libc::fcntl(fd, libc::F_SETFL, flags | libc::O_NONBLOCK);
        }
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
