//! Modular event-loop and socket transport backends for Nifra engine v2.

pub mod conn;
mod contain;
pub mod listener;
pub mod slab;
pub mod transport;
pub mod uv;
mod uv_close;
pub mod uv_events;
pub mod uv_ffi;
mod uv_work;
mod uv_write;

pub use conn::{ConnCore, FlushAction, ReadOutcome, WriteResult};
pub use listener::{bind_shared_listener, dup_listener_fd, ListenerSource};
pub use slab::ConnSlab;
pub use transport::{
    detect_transport, probe_uring_available, EpollTuning, TransportKind, UringConfig,
};
pub use uv::{ConnAction, SocketConfig, UvBatchWriter, UvCallbacks, UvServer};
#[cfg(unix)]
pub use uv_events::monotonic_ms;

/// Engine v2 IO transport marker.
pub const IO_ABI_VERSION: u32 = 2;
