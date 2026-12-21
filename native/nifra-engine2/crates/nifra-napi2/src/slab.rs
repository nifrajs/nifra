//! Shared zero-copy ArrayBuffer slabs, O(1) pending request slab, and per-connection H1 FIFO state.

use std::alloc::{alloc_zeroed, dealloc, Layout};
use std::collections::VecDeque;
use std::sync::Arc;

use nifra_http2::h1::ChunkResume;

/// Aligned heap memory shared zero-copy with a JS `ArrayBuffer` / `Uint32Array` / `Buffer`.
pub(crate) struct SharedSlab {
    ptr: *mut u8,
    len: usize,
    layout: Layout,
}

// SAFETY: `SharedSlab` is owned by `Arc` and only accessed on the single Node.js event-loop thread.
unsafe impl Send for SharedSlab {}
// SAFETY: `SharedSlab` is owned by `Arc` and only accessed on the single Node.js event-loop thread.
unsafe impl Sync for SharedSlab {}

impl SharedSlab {
    pub fn new(len: usize, align: usize) -> Arc<Self> {
        let Ok(layout) = Layout::from_size_align(len.max(align), align) else {
            std::process::abort();
        };
        // SAFETY: `layout` has non-zero size and power-of-two alignment.
        let ptr = unsafe { alloc_zeroed(layout) };
        assert!(!ptr.is_null(), "oom allocating shared slab");
        Arc::new(Self { ptr, len, layout })
    }

    #[inline]
    pub fn as_mut_ptr(&self) -> *mut u8 {
        self.ptr
    }

    #[inline]
    pub fn len(&self) -> usize {
        self.len
    }

    /// # Safety
    /// Caller must ensure exclusive access on the event-loop thread.
    #[inline]
    #[allow(clippy::mut_from_ref)]
    pub unsafe fn as_bytes_mut(&self) -> &mut [u8] {
        // SAFETY: Valid allocation of `self.len` bytes.
        unsafe { std::slice::from_raw_parts_mut(self.ptr, self.len) }
    }

    /// # Safety
    /// Caller must ensure exclusive access and 4-byte alignment.
    #[inline]
    #[allow(clippy::mut_from_ref)]
    pub unsafe fn as_u32_mut(&self) -> &mut [u32] {
        // SAFETY: Slab is 16-byte aligned and holds `self.len / 4` u32 words.
        unsafe { std::slice::from_raw_parts_mut(self.ptr.cast::<u32>(), self.len / 4) }
    }
}

impl Drop for SharedSlab {
    fn drop(&mut self) {
        // SAFETY: `self.ptr` was allocated with `self.layout`.
        unsafe { dealloc(self.ptr, self.layout) };
    }
}

/// Storage for a request's raw HTTP/1.1 head bytes.
pub(crate) enum HeadStorage {
    /// Zero-alloc slice into `SharedState::batch_heads` for the duration of `onBatch`.
    BatchSlice { off: u32, len: u32 },
    /// Promoted heap buffer for requests that stay async past `onBatch` or come from HTTP/2.
    Owned(Vec<u8>),
}

impl HeadStorage {
    #[inline]
    pub fn as_bytes<'a>(&'a self, batch_heads: &'a [u8]) -> &'a [u8] {
        match *self {
            Self::BatchSlice { off, len } => {
                let start = off as usize;
                batch_heads.get(start..start + len as usize).unwrap_or(&[])
            }
            Self::Owned(ref b) => b,
        }
    }
}

#[derive(Clone, Copy, Debug)]
pub(crate) struct StreamState {
    pub chunked: bool,
    pub head_written: bool,
    pub close_delimited: bool,
}

#[derive(Default)]
pub(crate) struct PendingCold {
    pub custom_method: Option<Box<str>>,
    pub body: Option<Vec<u8>>,
    pub stream: Option<StreamState>,
    pub h2_stream_id: Option<u32>,
    pub req_trailers: Option<Vec<(String, String)>>,
    pub res_trailers: Option<Vec<(String, String)>>,
    /// True when a pipelined HTTP/1.1 streaming `writeHead` is waiting for FIFO promotion.
    pub waiting_head: bool,
}

pub(crate) struct PendingReq {
    pub conn_id: u32,
    pub keep_alive: bool,
    pub raw_head: HeadStorage,
    pub cold: Option<Box<PendingCold>>,
}

impl PendingReq {
    #[inline]
    pub fn h2_stream_id(&self) -> Option<u32> {
        self.cold.as_ref().and_then(|c| c.h2_stream_id)
    }

    #[inline]
    pub fn take_res_trailers(&mut self) -> Vec<(String, String)> {
        self.cold
            .as_mut()
            .and_then(|c| c.res_trailers.take())
            .unwrap_or_default()
    }
}

const REQ_SLOT_BITS: u32 = 18;
const REQ_SLOT_MASK: u32 = (1 << REQ_SLOT_BITS) - 1;
const REQ_MAX_GEN: u16 = 0x3FFF;
/// Slots addressable by the index bits of a request id; more would alias into the generation.
const REQ_MAX_SLOTS: usize = 1 << REQ_SLOT_BITS;

struct PendingSlot {
    gen: u16,
    req: Option<PendingReq>,
}

/// Direct-indexed O(1) generational free-list slab for in-flight requests (never 0).
///
/// A slot whose generation is spent is retired, never recycled, so a request id that is still held
/// somewhere (a pipeline queue, a parked response) cannot name a later request while any other slot
/// can be used. Only when every addressable slot is live or retired is the one retired longest ago
/// taken back, with its generation restarted.
pub(crate) struct PendingSlab {
    slots: Vec<PendingSlot>,
    free: Vec<u32>,
    retired: VecDeque<u32>,
}

impl PendingSlab {
    pub fn with_capacity(cap: usize) -> Self {
        Self {
            slots: Vec::with_capacity(cap),
            free: Vec::with_capacity(cap),
            retired: VecDeque::new(),
        }
    }

    /// Stores `req`, or returns `None` when every addressable slot holds an in-flight request.
    #[inline]
    pub fn insert(&mut self, req: PendingReq) -> Option<u32> {
        let idx = if let Some(idx) = self.free.pop() {
            idx as usize
        } else if self.slots.len() < REQ_MAX_SLOTS {
            let idx = self.slots.len();
            self.slots.push(PendingSlot { gen: 1, req: None });
            idx
        } else {
            let idx = self.retired.pop_front()? as usize;
            self.slots[idx].gen = 1;
            idx
        };
        let slot = &mut self.slots[idx];
        slot.req = Some(req);
        Some((u32::from(slot.gen) << REQ_SLOT_BITS) | (idx as u32))
    }

    #[inline]
    pub fn get(&self, req_id: u32) -> Option<&PendingReq> {
        let idx = (req_id & REQ_SLOT_MASK) as usize;
        let gen = (req_id >> REQ_SLOT_BITS) as u16;
        let slot = self.slots.get(idx)?;
        (slot.gen == gen).then_some(slot.req.as_ref()).flatten()
    }

    #[inline]
    pub fn get_mut(&mut self, req_id: u32) -> Option<&mut PendingReq> {
        let idx = (req_id & REQ_SLOT_MASK) as usize;
        let gen = (req_id >> REQ_SLOT_BITS) as u16;
        let slot = self.slots.get_mut(idx)?;
        (slot.gen == gen).then_some(slot.req.as_mut()).flatten()
    }

    #[inline]
    pub fn remove(&mut self, req_id: u32) -> Option<PendingReq> {
        let idx = (req_id & REQ_SLOT_MASK) as usize;
        let gen = (req_id >> REQ_SLOT_BITS) as u16;
        let slot = self.slots.get_mut(idx)?;
        if slot.gen != gen {
            return None;
        }
        let val = slot.req.take()?;
        if slot.gen < REQ_MAX_GEN {
            slot.gen += 1;
            self.free.push(idx as u32);
        } else {
            self.retired.push_back(idx as u32);
        }
        Some(val)
    }

    pub fn clear(&mut self) {
        self.slots.clear();
        self.free.clear();
        self.retired.clear();
    }
}

/// Entry in a connection's HTTP/1.1 FIFO pipeline queue.
pub(crate) struct H1QueueEntry {
    pub req_id: u32,
    pub ready_frame: Option<(Vec<u8>, bool)>,
}

/// Per-connection HTTP/1.1 state indexed directly by `conn_slot(conn_id)`.
/// Keeps `queue` and `ws` completely unallocated for normal (non-pipelined) HTTP/1.1 requests.
pub(crate) struct ConnH1State {
    pub conn_id: u32,
    pub resume: ChunkResume,
    pub refuse_input: bool,
    /// The streamed body now arriving belongs to a head that began in the read that delivered it.
    pub body_head_fresh: bool,
    pub eof_close: bool,
    pub tunnel: bool,
    pub h1_started: bool,
    pub pending_connect_req_id: Option<u32>,
    /// Single-in-flight head request ID (`0` when idle); avoids `VecDeque` allocation unless pipelined.
    pub head_req_id: u32,
    pub queue: VecDeque<H1QueueEntry>,
    /// Output staged while `head_req_id` was already admitted: it precedes that request's response.
    pub preface: Vec<u8>,
    /// Boxed on-demand WebSocket state (`None` on HTTP connections: zero allocation).
    pub ws: Option<Box<nifra_ws2::WsConn>>,
    /// Boxed on-demand HTTP/2 state (`None` on HTTP/1.1 connections: zero allocation).
    pub h2: Option<Box<crate::h2::H2State>>,
    /// Boxed on-demand streaming request body state (`None` unless `streamRequestBodies` is active).
    pub body_stream: Option<Box<crate::req_body::ReqBodyStream>>,
    /// Trailing bytes already read after an HTTP/1.1 `CONNECT` header (passed as `head` to JS).
    pub tunnel_head: Option<Vec<u8>>,
}

impl ConnH1State {
    pub fn new(conn_id: u32) -> Self {
        Self {
            conn_id,
            resume: ChunkResume::default(),
            refuse_input: false,
            body_head_fresh: false,
            eof_close: false,
            tunnel: false,
            h1_started: false,
            pending_connect_req_id: None,
            head_req_id: 0,
            queue: VecDeque::new(),
            preface: Vec::new(),
            ws: None,
            h2: None,
            body_stream: None,
            tunnel_head: None,
        }
    }

    #[inline]
    pub fn is_empty(&self) -> bool {
        self.head_req_id == 0 && self.queue.is_empty()
    }

    #[inline]
    pub fn in_flight_len(&self) -> usize {
        usize::from(self.head_req_id != 0) + self.queue.len()
    }

    #[inline]
    pub fn front_req_id(&self) -> Option<u32> {
        if self.head_req_id != 0 {
            Some(self.head_req_id)
        } else {
            self.queue.front().map(|e| e.req_id).filter(|&id| id > 0)
        }
    }

    #[inline]
    pub fn is_head(&self, req_id: u32) -> bool {
        self.head_req_id == req_id
    }

    #[inline]
    pub fn push_req(&mut self, req_id: u32) {
        if self.head_req_id == 0 && self.queue.is_empty() {
            self.head_req_id = req_id;
        } else {
            self.queue.push_back(H1QueueEntry {
                req_id,
                ready_frame: None,
            });
        }
    }

    /// Move the staged preface to the end of `frame`, a frame about to be written for the head
    /// request that holds nothing yet.
    #[inline]
    pub fn take_preface_into(&mut self, frame: &mut Vec<u8>) {
        if !self.preface.is_empty() {
            frame.extend_from_slice(&self.preface);
            self.preface.clear();
        }
    }

    /// Put the staged preface in front of `frame`, the head request's own response bytes.
    #[inline]
    pub fn prepend_preface(&mut self, frame: &mut Vec<u8>) {
        if !self.preface.is_empty() {
            frame.splice(0..0, self.preface.drain(..));
        }
    }

    pub fn push_parked(&mut self, frame: Vec<u8>, close_after: bool) {
        self.queue.push_back(H1QueueEntry {
            req_id: 0,
            ready_frame: Some((frame, close_after)),
        });
    }

    pub fn park_frame(&mut self, req_id: u32, frame: Vec<u8>, close_after: bool) {
        if let Some(entry) = self.queue.iter_mut().find(|e| e.req_id == req_id) {
            entry.ready_frame = Some((frame, close_after));
        }
    }

    #[inline]
    pub fn finish_head(&mut self, frame: &mut Vec<u8>, should_close: &mut bool) {
        self.head_req_id = 0;
        if self.queue.is_empty() {
            return;
        }
        self.advance_pipeline(frame, should_close);
    }

    #[cold]
    fn advance_pipeline(&mut self, frame: &mut Vec<u8>, should_close: &mut bool) {
        while let Some(front) = self.queue.front() {
            if front.ready_frame.is_none() {
                if let Some(next) = self.queue.pop_front() {
                    self.head_req_id = next.req_id;
                }
                return;
            }
            if *should_close {
                return;
            }
            if let Some(entry) = self.queue.pop_front() {
                if let Some((parked, parked_close)) = entry.ready_frame {
                    frame.extend_from_slice(&parked);
                    if parked_close {
                        *should_close = true;
                        return;
                    }
                }
            }
        }
    }

    pub fn drain_req_ids(&mut self, out: &mut Vec<u32>) {
        if self.head_req_id > 0 {
            out.push(self.head_req_id);
            self.head_req_id = 0;
        }
        for entry in self.queue.drain(..) {
            if entry.req_id > 0 {
                out.push(entry.req_id);
            }
        }
        if let Some(h2) = self.h2.as_mut() {
            for (_, req_id) in h2.active_streams.drain() {
                out.push(req_id);
            }
        }
    }
}

/// Direct-indexed per-connection metadata table keyed by `conn_id & SLOT_MASK`.
pub(crate) struct ConnMetaTable {
    slots: Vec<Option<ConnH1State>>,
}

impl ConnMetaTable {
    pub fn with_capacity(cap: usize) -> Self {
        Self {
            slots: Vec::with_capacity(cap),
        }
    }

    #[inline]
    pub fn ensure(&mut self, conn_id: u32) -> &mut ConnH1State {
        let idx = (conn_id & nifra_io2::conn::SLOT_MASK) as usize;
        if idx >= self.slots.len() {
            self.slots.resize_with(idx + 1, || None);
        }
        let slot = &mut self.slots[idx];
        if slot.as_ref().is_some_and(|s| s.conn_id != conn_id) {
            *slot = None;
        }
        slot.get_or_insert_with(|| ConnH1State::new(conn_id))
    }

    #[inline]
    pub fn get(&self, conn_id: u32) -> Option<&ConnH1State> {
        let idx = (conn_id & nifra_io2::conn::SLOT_MASK) as usize;
        self.slots
            .get(idx)?
            .as_ref()
            .filter(|s| s.conn_id == conn_id)
    }

    #[inline]
    pub fn get_mut(&mut self, conn_id: u32) -> Option<&mut ConnH1State> {
        let idx = (conn_id & nifra_io2::conn::SLOT_MASK) as usize;
        self.slots
            .get_mut(idx)?
            .as_mut()
            .filter(|s| s.conn_id == conn_id)
    }

    pub fn remove(&mut self, conn_id: u32) -> Option<ConnH1State> {
        let slot = self
            .slots
            .get_mut((conn_id & nifra_io2::conn::SLOT_MASK) as usize)?;
        slot.as_ref()
            .is_some_and(|s| s.conn_id == conn_id)
            .then(|| slot.take())
            .flatten()
    }

    pub fn clear(&mut self) {
        self.slots.clear();
    }

    pub fn iter(&self) -> impl Iterator<Item = &ConnH1State> {
        self.slots.iter().filter_map(|s| s.as_ref())
    }
}

#[cfg(test)]
#[path = "slab_tests.rs"]
mod tests;
