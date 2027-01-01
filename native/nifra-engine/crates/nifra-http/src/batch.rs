//! Packs parsed HTTP/1.1 requests into the persistent `inMeta` (`u32`) and `inData` (`u8`) shared buffers.

use crate::{abi, ParsedRequest};

/// Packs parsed requests into the persistent `inMeta` (`u32`) and `inData` (`u8`) shared buffers.
pub struct BatchPacker<'a> {
    meta: &'a mut [u32],
    data: &'a mut [u8],
    count: usize,
    data_pos: usize,
}

impl<'a> BatchPacker<'a> {
    pub fn new(meta: &'a mut [u32], data: &'a mut [u8]) -> Self {
        Self {
            meta,
            data,
            count: 0,
            data_pos: 0,
        }
    }

    pub fn count(&self) -> usize {
        self.count
    }

    pub fn push(&mut self, req_id: u32, req: &ParsedRequest<'_>) -> bool {
        let slot_base = self.count * abi::IN_SLOT_U32S;
        if slot_base + abi::IN_SLOT_U32S > self.meta.len() {
            return false;
        }
        let path_bytes = req.path.as_bytes();
        let query_bytes = req.query.as_bytes();
        let body_slice = req.body.as_ref();
        let inline_body = body_slice.len() <= abi::INLINE_BODY_MAX;
        let ct_bytes = req.content_type.unwrap_or_default();
        let inline_host = req.host.filter(|h| h.is_ascii());
        let host_bytes = inline_host.map_or(&[][..], str::as_bytes);
        let needed = path_bytes.len()
            + query_bytes.len()
            + ct_bytes.len()
            + host_bytes.len()
            + if inline_body { body_slice.len() } else { 0 };
        if self.data_pos + needed > self.data.len() {
            return false;
        }

        let path_off = self.data_pos as u32;
        self.data[self.data_pos..self.data_pos + path_bytes.len()].copy_from_slice(path_bytes);
        self.data_pos += path_bytes.len();

        let query_off = self.data_pos as u32;
        self.data[self.data_pos..self.data_pos + query_bytes.len()].copy_from_slice(query_bytes);
        self.data_pos += query_bytes.len();

        let ct_off = self.data_pos as u32;
        self.data[self.data_pos..self.data_pos + ct_bytes.len()].copy_from_slice(ct_bytes);
        self.data_pos += ct_bytes.len();

        let host_off = self.data_pos as u32;
        self.data[self.data_pos..self.data_pos + host_bytes.len()].copy_from_slice(host_bytes);
        self.data_pos += host_bytes.len();

        let (body_off, body_len) = if inline_body {
            let off = self.data_pos as u32;
            self.data[self.data_pos..self.data_pos + body_slice.len()].copy_from_slice(body_slice);
            self.data_pos += body_slice.len();
            (off, body_slice.len() as u32)
        } else {
            (abi::LARGE_BODY_SENTINEL, body_slice.len() as u32)
        };

        let mut flags = (req.method_idx as u32) & abi::METHOD_MASK;
        if !body_slice.is_empty() {
            flags |= abi::FLAG_HAS_BODY;
            // Only an inline body is decoded from the batch, so only that one is worth scanning.
            if inline_body && body_slice.is_ascii() {
                flags |= abi::FLAG_IS_ASCII_BODY;
            }
        }
        if req.is_ws_upgrade {
            flags |= abi::FLAG_IS_WS_UPGRADE;
        }
        if req.host_valid {
            flags |= abi::FLAG_HOST_VALID;
        }
        if req.over_max_body {
            flags |= abi::FLAG_OVER_MAX_BODY;
        }
        if !inline_body {
            flags |= abi::FLAG_LARGE_BODY;
        }
        if req.is_json_ct {
            flags |= abi::FLAG_CT_JSON;
        }
        if req.content_type.is_some() {
            flags |= abi::FLAG_HAS_CT;
        }
        if req.is_chunked {
            flags |= abi::FLAG_CHUNKED;
        }
        if inline_host.is_some() {
            flags |= abi::FLAG_HAS_HOST;
        }
        if req.has_query {
            flags |= abi::FLAG_HAS_QUERY;
        }

        self.meta[slot_base] = req_id;
        self.meta[slot_base + 1] = flags;
        self.meta[slot_base + 2] = path_off;
        self.meta[slot_base + 3] = path_bytes.len() as u32;
        self.meta[slot_base + 4] = query_off;
        self.meta[slot_base + 5] = query_bytes.len() as u32;
        self.meta[slot_base + 6] = body_off;
        self.meta[slot_base + 7] = body_len;
        self.meta[slot_base + 8] = ct_off;
        self.meta[slot_base + 9] = ct_bytes.len() as u32;
        self.meta[slot_base + 10] = host_off;
        self.meta[slot_base + 11] = host_bytes.len() as u32;

        self.count += 1;
        true
    }
}
