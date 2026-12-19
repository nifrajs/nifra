//! Modular event-loop and socket transport backends for Nifra engine v2.

pub mod conn;
pub mod listener;
pub mod slab;
pub mod uv;
pub mod uv_events;
pub mod uv_ffi;

pub use conn::{ConnCore, FlushAction, ReadOutcome, WriteResult};
pub use slab::ConnSlab;
pub use uv::{ConnAction, SocketConfig, UvCallbacks, UvServer};

/// Engine v2 IO transport marker.
pub const IO_ABI_VERSION: u32 = 2;
