mod swar;

#[cfg(not(all(
    httparse_simd,
    any(
        target_arch = "x86_64",
        all(target_arch = "aarch64", httparse_simd_neon_intrinsics),
    ),
)))]
pub use self::swar::*;

#[cfg(all(httparse_simd, target_arch = "x86_64"))]
mod avx2;
#[cfg(all(httparse_simd, target_arch = "x86_64"))]
mod sse2;
#[cfg(all(httparse_simd, target_arch = "x86_64"))]
pub use self::sse2::*;

#[cfg(all(
    httparse_simd,
    target_arch = "aarch64",
    httparse_simd_neon_intrinsics,
))]
mod neon;

#[cfg(all(
    httparse_simd,
    target_arch = "aarch64",
    httparse_simd_neon_intrinsics,
))]
pub use self::neon::*;
