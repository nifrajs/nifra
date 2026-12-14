//! Static string interning table for zero-copy runtime references (`u16` IDs).

use alloc::string::String;
use alloc::vec::Vec;

/// Interns static strings into `u16` IDs (`0` is reserved for `""`).
#[derive(Default, Debug)]
pub struct StringTable {
    entries: Vec<String>,
}

impl StringTable {
    /// Creates a new string table with slot `0` reserved for the empty string.
    pub fn new() -> Self {
        Self {
            entries: Vec::new(),
        }
    }

    /// Interns `s` and returns its `u16` string ID (`0` for `""`, `1..` for non-empty strings).
    pub fn intern(&mut self, s: &str) -> u16 {
        if s.is_empty() {
            return 0;
        }
        if let Some(pos) = self.entries.iter().position(|e| e == s) {
            return (pos + 1) as u16;
        }
        assert!(
            self.entries.len() < (u16::MAX as usize),
            "string intern table exceeded 65,535 entries"
        );
        self.entries.push(String::from(s));
        self.entries.len() as u16
    }

    /// Looks up a previously interned string by ID.
    pub fn get(&self, sid: u16) -> Option<&str> {
        if sid == 0 {
            Some("")
        } else {
            self.entries.get((sid - 1) as usize).map(String::as_str)
        }
    }

    /// Encodes all non-empty entries into the startup wire blob `[u16 len_le, utf8 bytes...]`
    /// consumed once by `bridge.initStrings(ptr, len)`.
    pub fn encode_init_blob(&self) -> Vec<u8> {
        let total: usize = self.entries.iter().map(|s| 2 + s.len()).sum();
        let mut out = Vec::with_capacity(total);
        for s in &self.entries {
            let bytes = s.as_bytes();
            assert!(
                bytes.len() <= u16::MAX as usize,
                "interned string exceeds 65,535 bytes"
            );
            out.extend_from_slice(&(bytes.len() as u16).to_le_bytes());
            out.extend_from_slice(bytes);
        }
        out
    }

    pub fn len(&self) -> usize {
        self.entries.len() + 1
    }

    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }
}
