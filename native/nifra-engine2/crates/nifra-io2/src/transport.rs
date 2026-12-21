//! Transport selection, Linux `epoll` tuning, and zero-dependency `io_uring` kernel probing.

/// Active event-loop transport backend identifier.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TransportKind {
    LibuvPoll,
    Epoll,
    IoUring,
}

impl TransportKind {
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::LibuvPoll => "libuv-poll",
            Self::Epoll => "epoll",
            Self::IoUring => "io_uring",
        }
    }
}

/// Configuration for Linux `io_uring` ring initialization and capability probing.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct UringConfig {
    pub ring_entries: u32,
    pub defer_taskrun: bool,
    pub single_issuer: bool,
}

impl Default for UringConfig {
    fn default() -> Self {
        Self {
            ring_entries: 4096,
            defer_taskrun: false,
            single_issuer: true,
        }
    }
}

/// Tuning parameters for Linux `epoll` batch draining (honors `NIFRA_EPOLL_*` env vars).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct EpollTuning {
    pub flush_chunk: usize,
    pub max_drain_rounds: usize,
    pub cpu_order: bool,
    pub cpu_flush_min: usize,
}

impl Default for EpollTuning {
    fn default() -> Self {
        Self {
            flush_chunk: 16,
            max_drain_rounds: 4,
            cpu_order: true,
            cpu_flush_min: 1,
        }
    }
}

impl EpollTuning {
    #[must_use]
    pub fn from_env() -> Self {
        let def = Self::default();
        let flush_chunk = std::env::var("NIFRA_EPOLL_CHUNK")
            .ok()
            .and_then(|s| s.parse::<usize>().ok())
            .filter(|&v| v > 0)
            .unwrap_or(def.flush_chunk);
        let max_drain_rounds = std::env::var("NIFRA_EPOLL_ROUNDS")
            .ok()
            .and_then(|s| s.parse::<usize>().ok())
            .filter(|&v| v > 0)
            .unwrap_or(def.max_drain_rounds);
        let cpu_order = std::env::var("NIFRA_EPOLL_CPU_ORDER").ok().as_deref() != Some("0");
        let cpu_flush_min = std::env::var("NIFRA_EPOLL_CPU_FLUSH")
            .ok()
            .and_then(|s| s.parse::<usize>().ok())
            .unwrap_or(def.cpu_flush_min);
        Self {
            flush_chunk,
            max_drain_rounds,
            cpu_order,
            cpu_flush_min,
        }
    }
}

/// Probe whether the host kernel supports `io_uring` + `eventfd` registration.
/// Always returns `false` on non-Linux platforms.
#[must_use]
pub fn probe_uring_available() -> bool {
    #[cfg(target_os = "linux")]
    {
        probe_uring_linux(UringConfig::default())
    }
    #[cfg(not(target_os = "linux"))]
    {
        false
    }
}

/// Return the active transport backend used by `UvServer`.
#[must_use]
pub fn detect_transport() -> TransportKind {
    TransportKind::LibuvPoll
}

#[cfg(target_os = "linux")]
fn probe_uring_linux(cfg: UringConfig) -> bool {
    // Minimal `io_uring_params` (120 bytes on Linux x86_64/aarch64) zero-initialized for setup probe.
    #[repr(C)]
    struct IoUringParams {
        sq_entries: u32,
        cq_entries: u32,
        flags: u32,
        sq_thread_cpu: u32,
        sq_thread_idle: u32,
        features: u32,
        wq_fd: u32,
        resv: [u32; 3],
        sq_off: [u32; 10],
        cq_off: [u32; 10],
    }

    const IORING_REGISTER_EVENTFD: libc::c_uint = 4;
    const IORING_SETUP_SINGLE_ISSUER: u32 = 1 << 12;
    const IORING_SETUP_DEFER_TASKRUN: u32 = 1 << 13;

    let entries = cfg.ring_entries.clamp(8, 64);
    let mut flags = 0u32;
    if cfg.single_issuer {
        flags |= IORING_SETUP_SINGLE_ISSUER;
    }
    if cfg.defer_taskrun {
        flags |= IORING_SETUP_DEFER_TASKRUN;
    }

    // SAFETY: Zeroed `IoUringParams` is valid for `SYS_io_uring_setup`.
    let mut params: IoUringParams = unsafe { std::mem::zeroed() };
    params.flags = flags;
    let mut ring_fd =
        // SAFETY: Passing valid entries count and mutable `IoUringParams` pointer to Linux syscall.
        unsafe { libc::syscall(libc::SYS_io_uring_setup, entries, &raw mut params) } as libc::c_int;
    if ring_fd < 0 && flags != 0 {
        // SAFETY: Zeroed `IoUringParams` is valid for `SYS_io_uring_setup`.
        params = unsafe { std::mem::zeroed() };
        ring_fd =
            // SAFETY: Same valid entries count and mutable `IoUringParams` pointer as above.
            unsafe { libc::syscall(libc::SYS_io_uring_setup, entries, &raw mut params) }
                as libc::c_int;
    }
    if ring_fd < 0 {
        return false;
    }

    // SAFETY: `eventfd` takes only integer flags and returns a new fd or -1.
    let evfd = unsafe { libc::eventfd(0, libc::EFD_NONBLOCK | libc::EFD_CLOEXEC) };
    if evfd < 0 {
        // SAFETY: `ring_fd >= 0` is a valid fd owned by this probe.
        unsafe { libc::close(ring_fd) };
        return false;
    }

    let mut reg_fd = evfd;
    // SAFETY: `ring_fd` and `evfd` are valid open descriptors; `IORING_REGISTER_EVENTFD` reads 1 `i32`.
    let rc = unsafe {
        libc::syscall(
            libc::SYS_io_uring_register,
            ring_fd,
            IORING_REGISTER_EVENTFD,
            (&raw mut reg_fd).cast::<libc::c_void>(),
            1u32,
        )
    };

    // SAFETY: Both descriptors are owned exclusively by this probe and closed once.
    unsafe {
        libc::close(evfd);
        libc::close(ring_fd);
    }
    rc == 0
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn transport_kind_strings_match_abi() {
        assert_eq!(TransportKind::LibuvPoll.as_str(), "libuv-poll");
        assert_eq!(TransportKind::Epoll.as_str(), "epoll");
        assert_eq!(TransportKind::IoUring.as_str(), "io_uring");
        assert_eq!(detect_transport(), TransportKind::LibuvPoll);
    }

    #[test]
    fn epoll_and_uring_defaults_are_sane() {
        let ep = EpollTuning::default();
        assert_eq!(ep.flush_chunk, 16);
        assert_eq!(ep.max_drain_rounds, 4);
        assert!(ep.cpu_order);
        let ur = UringConfig::default();
        assert_eq!(ur.ring_entries, 4096);
        assert!(ur.single_issuer);
        assert!(!ur.defer_taskrun);
    }
}
