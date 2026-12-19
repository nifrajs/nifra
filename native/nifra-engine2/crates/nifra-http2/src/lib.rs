//! Zero-allocation HTTP/1.1 & HTTP/2 protocol core for Nifra engine v2.

pub mod abi;
pub mod compress;
pub mod date;
pub mod h1;
pub mod h2;

/// Engine v2 ABI version tag.
pub const ABI_VERSION: u32 = 2;
