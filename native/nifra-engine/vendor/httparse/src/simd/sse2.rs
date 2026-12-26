//! Nifra: SSE2 is part of the x86_64 baseline, so targets and fields are matched inline, with no
//! run-time feature check, call or switch to wider registers. Request heads are short runs, where
//! that costs more than a 32-byte step saves.

use core::arch::x86_64::*;

use crate::iter::Bytes;

const BLOCK: usize = 16;
/// `_mm_movemask_epi8` of a block in which every byte was allowed.
const ALL: u32 = 0xffff;

/// One bit per byte of the block, set where `allowed` marked it.
#[inline(always)]
fn bits(allowed: __m128i) -> u32 {
    // SAFETY: SSE2 is baseline on x86_64.
    unsafe { _mm_movemask_epi8(allowed) as u32 }
}

/// %x21-%x7e %x80-%xff
#[inline(always)]
fn uri_mask(block: &[u8; BLOCK]) -> u32 {
    // SAFETY: SSE2 is baseline on x86_64, and the unaligned load reads the 16 bytes of `block`.
    unsafe {
        let data = _mm_loadu_si128(block.as_ptr().cast());
        let low = _mm_cmpeq_epi8(_mm_max_epu8(data, _mm_set1_epi8(0x21)), data);
        let del = _mm_cmpeq_epi8(data, _mm_set1_epi8(0x7f));
        bits(_mm_andnot_si128(del, low))
    }
}

/// %x09 %x20-%x7e %x80-%xff
#[inline(always)]
fn value_mask(block: &[u8; BLOCK]) -> u32 {
    // SAFETY: as in `uri_run`.
    unsafe {
        let data = _mm_loadu_si128(block.as_ptr().cast());
        let low = _mm_cmpeq_epi8(_mm_max_epu8(data, _mm_set1_epi8(0x20)), data);
        let tab = _mm_cmpeq_epi8(data, _mm_set1_epi8(0x09));
        let del = _mm_cmpeq_epi8(data, _mm_set1_epi8(0x7f));
        bits(_mm_andnot_si128(del, _mm_or_si128(low, tab)))
    }
}

/// Letters, digits and `-`: the token bytes field names are made of in practice. The other token
/// bytes are left to the table.
#[inline(always)]
fn common_name_mask(block: &[u8; BLOCK]) -> u32 {
    // SAFETY: as in `uri_run`.
    unsafe {
        let data = _mm_loadu_si128(block.as_ptr().cast());
        // `x - first <= span`, unsigned.
        let within = |x: __m128i, first: u8, span: u8| {
            let offset = _mm_sub_epi8(x, _mm_set1_epi8(first as i8));
            _mm_cmpeq_epi8(_mm_min_epu8(offset, _mm_set1_epi8(span as i8)), offset)
        };
        let alpha = within(_mm_or_si128(data, _mm_set1_epi8(0x20)), b'a', 25);
        let digit = within(data, b'0', 9);
        let hyphen = _mm_cmpeq_epi8(data, _mm_set1_epi8(b'-' as i8));
        bits(_mm_or_si128(_mm_or_si128(alpha, digit), hyphen))
    }
}

#[inline(always)]
fn peek<'a>(bytes: &Bytes<'a>) -> Option<&'a [u8; BLOCK]> {
    // SAFETY: only the first `BLOCK` bytes past the cursor are borrowed, after checking they exist,
    // and they live as long as the buffer `bytes` reads.
    (bytes.len() >= BLOCK).then(|| unsafe { &*bytes.as_ptr().cast::<[u8; BLOCK]>() })
}

#[inline(always)]
pub fn match_uri_vectored(bytes: &mut Bytes<'_>) {
    while let Some(block) = peek(bytes) {
        let found = uri_mask(block);
        if found != ALL {
            // SAFETY: the run is shorter than the block, which is readable.
            unsafe { bytes.advance((!found).trailing_zeros() as usize) };
            return;
        }
        // A constant step: the next load does not wait for this block's compare.
        // SAFETY: the block is readable.
        unsafe { bytes.advance(BLOCK) };
    }
    super::swar::match_uri_vectored(bytes);
}

#[inline(always)]
pub fn match_header_value_vectored(bytes: &mut Bytes<'_>) {
    while let Some(block) = peek(bytes) {
        let found = value_mask(block);
        if found != ALL {
            // SAFETY: the run is shorter than the block, which is readable.
            unsafe { bytes.advance((!found).trailing_zeros() as usize) };
            return;
        }
        // A constant step: the next load does not wait for this block's compare.
        // SAFETY: the block is readable.
        unsafe { bytes.advance(BLOCK) };
    }
    super::swar::match_header_value_vectored(bytes);
}

#[inline(always)]
pub fn match_header_name_vectored(bytes: &mut Bytes<'_>) {
    // A name ends at `:`. Anything else is a rarer token byte, a longer name or an error, and the
    // table carries on from here.
    if let Some(block) = peek(bytes) {
        let found = common_name_mask(block);
        // SAFETY: the run is at most the block, which is readable.
        unsafe { bytes.advance((!found).trailing_zeros() as usize) };
        if found != ALL && bytes.peek() == Some(b':') {
            return;
        }
    }
    super::swar::match_header_name_vectored(bytes);
}

#[cfg(test)]
mod tests {
    use super::*;

    fn check(mask: fn(&[u8; BLOCK]) -> u32, allowed: impl Fn(u8) -> bool) {
        for byte in 0..=u8::MAX {
            for at in 0..BLOCK {
                let mut block = [b'a'; BLOCK];
                block[at] = byte;
                let expected = if allowed(byte) { BLOCK } else { at };
                let run = (!mask(&block)).trailing_zeros() as usize;
                assert_eq!(run, expected, "byte {byte:#04x} at {at}");
            }
        }
    }

    #[test]
    fn runs_match_the_tables() {
        check(uri_mask, crate::is_uri_token);
        check(value_mask, crate::is_header_value_token);
        check(common_name_mask, |b| b.is_ascii_alphanumeric() || b == b'-');
    }

    #[test]
    fn every_common_name_byte_is_a_token() {
        for byte in (0..=u8::MAX).filter(|b| b.is_ascii_alphanumeric() || *b == b'-') {
            assert!(crate::is_header_name_token(byte), "byte {:#04x}", byte);
        }
    }
}
