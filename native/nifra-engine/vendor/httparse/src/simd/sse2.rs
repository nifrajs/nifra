//! Nifra: SSE2 is part of the x86_64 baseline, so the first 16 bytes of a token are matched inline,
//! with no run-time feature check or call. Longer runs go on to AVX2 where the CPU has it.

use core::arch::x86_64::*;

use crate::iter::Bytes;

const BLOCK: usize = 16;

/// Leading bytes of the block that `allowed` marked, 16 when it marked them all.
#[inline(always)]
fn leading(allowed: __m128i) -> usize {
    // SAFETY: SSE2 is baseline on x86_64.
    let mask = unsafe { _mm_movemask_epi8(allowed) };
    (!mask).trailing_zeros() as usize
}

/// %x21-%x7e %x80-%xff
#[inline(always)]
fn uri_run(block: &[u8; BLOCK]) -> usize {
    // SAFETY: SSE2 is baseline on x86_64, and the unaligned load reads the 16 bytes of `block`.
    unsafe {
        let data = _mm_loadu_si128(block.as_ptr().cast());
        let low = _mm_cmpeq_epi8(_mm_max_epu8(data, _mm_set1_epi8(0x21)), data);
        let del = _mm_cmpeq_epi8(data, _mm_set1_epi8(0x7f));
        leading(_mm_andnot_si128(del, low))
    }
}

/// %x09 %x20-%x7e %x80-%xff
#[inline(always)]
fn value_run(block: &[u8; BLOCK]) -> usize {
    // SAFETY: as in `uri_run`.
    unsafe {
        let data = _mm_loadu_si128(block.as_ptr().cast());
        let low = _mm_cmpeq_epi8(_mm_max_epu8(data, _mm_set1_epi8(0x20)), data);
        let tab = _mm_cmpeq_epi8(data, _mm_set1_epi8(0x09));
        let del = _mm_cmpeq_epi8(data, _mm_set1_epi8(0x7f));
        leading(_mm_andnot_si128(del, _mm_or_si128(low, tab)))
    }
}

/// Letters, digits and `-`: the token bytes field names are made of in practice. The other token
/// bytes are left to the table.
#[inline(always)]
fn common_name_run(block: &[u8; BLOCK]) -> usize {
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
        leading(_mm_or_si128(_mm_or_si128(alpha, digit), hyphen))
    }
}

/// Advance over the run in the next 16 bytes. `None` when fewer than 16 are left.
#[inline(always)]
fn step(bytes: &mut Bytes<'_>, run: impl FnOnce(&[u8; BLOCK]) -> usize) -> Option<usize> {
    let block: &[u8; BLOCK] = core::convert::TryInto::try_into(bytes.as_ref().get(..BLOCK)?).ok()?;
    let n = run(block);
    // SAFETY: `n <= BLOCK`, and `BLOCK` bytes are left.
    unsafe { bytes.advance(n) };
    Some(n)
}

#[inline(always)]
pub fn match_uri_vectored(bytes: &mut Bytes<'_>) {
    match step(bytes, uri_run) {
        Some(BLOCK) => long_uri(bytes),
        Some(_) => {}
        None => super::swar::match_uri_vectored(bytes),
    }
}

#[inline(never)]
fn long_uri(bytes: &mut Bytes<'_>) {
    if is_x86_feature_detected!("avx2") {
        // SAFETY: the CPU has AVX2.
        unsafe { super::avx2::match_uri_vectored(bytes) };
        return;
    }
    loop {
        match step(bytes, uri_run) {
            Some(BLOCK) => {}
            Some(_) => return,
            None => return super::swar::match_uri_vectored(bytes),
        }
    }
}

#[inline(always)]
pub fn match_header_value_vectored(bytes: &mut Bytes<'_>) {
    match step(bytes, value_run) {
        Some(BLOCK) => long_value(bytes),
        Some(_) => {}
        None => super::swar::match_header_value_vectored(bytes),
    }
}

#[inline(never)]
fn long_value(bytes: &mut Bytes<'_>) {
    if is_x86_feature_detected!("avx2") {
        // SAFETY: the CPU has AVX2.
        unsafe { super::avx2::match_header_value_vectored(bytes) };
        return;
    }
    loop {
        match step(bytes, value_run) {
            Some(BLOCK) => {}
            Some(_) => return,
            None => return super::swar::match_header_value_vectored(bytes),
        }
    }
}

#[inline(always)]
pub fn match_header_name_vectored(bytes: &mut Bytes<'_>) {
    // A name ends at `:`. Anything else is a rarer token byte, a longer name or an error, and the
    // table carries on from here.
    if matches!(step(bytes, common_name_run), Some(n) if n < BLOCK) && bytes.peek() == Some(b':') {
        return;
    }
    super::swar::match_header_name_vectored(bytes);
}

#[cfg(test)]
mod tests {
    use super::*;

    fn check(run: fn(&[u8; BLOCK]) -> usize, allowed: impl Fn(u8) -> bool) {
        for byte in 0..=u8::MAX {
            for at in 0..BLOCK {
                let mut block = [b'a'; BLOCK];
                block[at] = byte;
                let expected = if allowed(byte) { BLOCK } else { at };
                assert_eq!(run(&block), expected, "byte {byte:#04x} at {at}");
            }
        }
    }

    #[test]
    fn runs_match_the_tables() {
        check(uri_run, crate::is_uri_token);
        check(value_run, crate::is_header_value_token);
        check(common_name_run, |b| b.is_ascii_alphanumeric() || b == b'-');
    }

    #[test]
    fn every_common_name_byte_is_a_token() {
        for byte in (0..=u8::MAX).filter(|b| b.is_ascii_alphanumeric() || *b == b'-') {
            assert!(crate::is_header_name_token(byte), "{byte:#04x}");
        }
    }
}
