//! Request pending slab, per-connection metadata table, and validated header accessors.

use super::*;

pub(crate) enum HeadStorage {
    Empty,
    /// Zero-alloc slice into `UvHttpShared::batch_heads` for the duration of the current batch.
    /// Automatically promoted to `Owned` if the request remains in-flight after `onBatch` returns.
    BatchSlice {
        off: u32,
        len: u32,
    },
    Owned(Box<[u8]>),
}

impl HeadStorage {
    #[inline]
    pub(crate) fn as_bytes<'a>(&'a self, arena: &'a [u8]) -> &'a [u8] {
        match self {
            Self::Empty => &[],
            Self::BatchSlice { off, len } => {
                let start = *off as usize;
                let end = start + (*len as usize);
                arena.get(start..end).unwrap_or(&[])
            }
            Self::Owned(b) => b,
        }
    }

    pub(crate) fn into_owned(self, arena: &[u8]) -> Box<[u8]> {
        match self {
            Self::Empty => Box::new([]),
            Self::BatchSlice { off, len } => {
                let start = off as usize;
                let end = start + (len as usize);
                arena.get(start..end).unwrap_or(&[]).into()
            }
            Self::Owned(b) => b,
        }
    }
}

pub(crate) const PENDING_KEEP_ALIVE: u8 = 1 << 0;
pub(crate) const PENDING_STREAMING: u8 = 1 << 1;
pub(crate) const PENDING_CHUNKED: u8 = 1 << 2;
pub(crate) const PENDING_H2: u8 = 1 << 3;
/// The request was HTTP/1.0, which has no chunked framing to answer with.
pub(crate) const PENDING_HTTP10: u8 = 1 << 4;
pub(crate) const PENDING_CONNECT: u8 = 1 << 5;

#[derive(Default)]
pub(crate) struct PendingCold {
    pub(crate) compression_ticket: u64,
    pub(crate) parsed_head: OnceCell<Vec<String>>,
    pub(crate) custom_method: Option<Box<str>>,
    pub(crate) h2_stream_id: Option<u32>,
    pub(crate) h2_headers: Option<Vec<(HeaderStr, HeaderStr)>>,
    pub(crate) trailers: Option<Vec<(String, String)>>,
    pub(crate) query: Option<Box<str>>,
    pub(crate) body: Option<Vec<u8>>,
    pub(crate) connect_peer_ended: bool,
    pub(crate) connect_pending_frames: u16,
}

impl Drop for PendingCold {
    fn drop(&mut self) {
        if let Some(headers) = self.h2_headers.take() {
            nifra_http::h2::stash_headers_buf(headers);
        }
    }
}

pub(crate) struct PendingReq {
    pub(crate) conn_id: u32,
    pub(crate) prev_on_conn: u32,
    pub(crate) next_on_conn: u32,
    pub(crate) stream_token: u64,
    pub(crate) flags: u8,
    pub(crate) raw_head: HeadStorage,
    pub(crate) cold: Option<Box<PendingCold>>,
}

impl PendingReq {
    #[inline]
    pub(crate) fn new(
        conn_id: u32,
        keep_alive: bool,
        raw_head: HeadStorage,
        cold: Option<Box<PendingCold>>,
    ) -> Self {
        let mut flags = if keep_alive { PENDING_KEEP_ALIVE } else { 0 };
        if cold.as_ref().is_some_and(|c| c.h2_stream_id.is_some()) {
            flags |= PENDING_H2;
        }
        Self {
            conn_id,
            prev_on_conn: 0,
            next_on_conn: 0,
            stream_token: 0,
            flags,
            raw_head,
            cold,
        }
    }

    #[inline]
    pub(crate) fn keep_alive(&self) -> bool {
        (self.flags & PENDING_KEEP_ALIVE) != 0
    }

    /// A streamed HTTP/1.0 response of unknown length ends where the connection does.
    pub(crate) fn close_delimits(&mut self) {
        self.flags &= !PENDING_KEEP_ALIVE;
    }

    #[inline]
    pub(crate) fn streaming(&self) -> bool {
        (self.flags & PENDING_STREAMING) != 0
    }

    #[inline]
    pub(crate) fn set_streaming(&mut self) {
        self.flags |= PENDING_STREAMING;
    }

    #[inline]
    pub(crate) fn chunked(&self) -> bool {
        (self.flags & PENDING_CHUNKED) != 0
    }

    #[inline]
    pub(crate) fn set_chunked(&mut self, chunked: bool) {
        if chunked {
            self.flags |= PENDING_CHUNKED;
        } else {
            self.flags &= !PENDING_CHUNKED;
        }
    }

    #[inline]
    pub(crate) fn h2_stream_id(&self) -> Option<u32> {
        if (self.flags & PENDING_H2) == 0 {
            return None;
        }
        self.cold.as_ref().and_then(|c| c.h2_stream_id)
    }

    #[inline]
    pub(crate) fn is_connect(&self) -> bool {
        (self.flags & PENDING_CONNECT) != 0
    }

    #[inline]
    pub(crate) fn h2_headers(&self) -> Option<&Vec<(HeaderStr, HeaderStr)>> {
        self.cold.as_ref().and_then(|c| c.h2_headers.as_ref())
    }

    #[inline]
    pub(crate) fn custom_method(&self) -> Option<&str> {
        self.cold.as_ref().and_then(|c| c.custom_method.as_deref())
    }

    pub(crate) fn parsed_head(&mut self, arena: &[u8]) -> &[String] {
        let raw = &self.raw_head;
        let cold = self.cold.get_or_insert_with(Default::default);
        cold.parsed_head
            .get_or_init(|| collect_validated_headers(raw.as_bytes(arena)))
    }
}

pub(crate) fn collect_validated_headers(head: &[u8]) -> Vec<String> {
    validated_headers(head)
        .flat_map(|(name, value)| {
            [
                latin1_text(name).to_ascii_lowercase(),
                latin1_text(value).into_owned(),
            ]
        })
        .collect()
}

/// Every validated field as `name\nvalue\nname\nvalue...`, names lowercased. A validated field holds no
/// LF, so one string crosses the boundary where a `Vec<String>` makes a JS string per element.
pub(crate) fn joined_validated_headers(head: &[u8]) -> String {
    let mut out = String::with_capacity(head.len());
    for (name, value) in validated_headers(head) {
        if !out.is_empty() {
            out.push('\n');
        }
        out.extend(name.iter().map(|b| b.to_ascii_lowercase() as char));
        out.push('\n');
        out.push_str(&latin1_text(value));
    }
    out
}

pub(crate) fn validated_header(head: &[u8], name: &str) -> Option<String> {
    let mut values = validated_headers(head)
        .filter(|(key, _)| key.eq_ignore_ascii_case(name.as_bytes()))
        .map(|(_, value)| latin1_text(value));
    let mut value = values.next()?.into_owned();
    if !name.eq_ignore_ascii_case("content-type") {
        for next in values {
            value.push_str(field_separator(name));
            value.push_str(&next);
        }
    }
    Some(value)
}

/// What joins a repeated field: cookie pairs split on `;` (RFC 9113 section 8.2.3), the rest on `,`.
pub(crate) fn field_separator(name: &str) -> &'static str {
    if name.eq_ignore_ascii_case("cookie") {
        "; "
    } else {
        ", "
    }
}

pub(crate) type ClearedConn = (
    Option<Box<WsConnState>>,
    Vec<(u32, Box<WsConnState>)>,
    Vec<u32>,
);

pub(crate) fn header_from_head(fields: &[String], name: &str) -> Option<String> {
    let mut values = fields
        .as_chunks::<2>()
        .0
        .iter()
        .filter(|pair| pair[0].eq_ignore_ascii_case(name))
        .map(|pair| pair[1].as_str());
    let mut value = values.next()?.to_owned();
    if !name.eq_ignore_ascii_case("content-type") {
        for next in values {
            value.push_str(field_separator(name));
            value.push_str(next);
        }
    }
    Some(value)
}

/// One response that is waiting its turn behind an earlier request on the same connection.
#[derive(Default)]
pub(crate) struct Held {
    pub(crate) bytes: Vec<u8>,
    pub(crate) done: bool,
    pub(crate) keep_alive: bool,
}

/// The requests an HTTP/1.1 connection owes responses to, in the order they must be answered.
///
/// A handler can finish out of order (async, or a native route next to a JS one), but a client matches
/// responses to requests by position, so an answer that finishes early waits in `held`.
#[derive(Default)]
pub(crate) struct H1Order {
    pub(crate) queue: VecDeque<u32>,
    pub(crate) held: HashMap<u32, Held>,
    pub(crate) held_bytes: usize,
}

/// O(1) direct-indexed per-connection metadata indexed by `nifra_io::conn_slot(conn_id)`.
/// Keeps non-pipelined HTTP/1.1 keep-alive requests completely free of heap allocations and hashing.
pub(crate) struct H1StreamBody {
    pub(crate) req_id: u32,
    pub(crate) token: u64,
    pub(crate) decoder: H1BodyDecoder,
    /// The request ends its connection: nothing after its body is another request.
    pub(crate) last: bool,
    /// When the head was dispatched: the request deadline for a body still arriving.
    pub(crate) started: std::time::Instant,
}

#[derive(Default)]
pub(crate) struct ConnectTunnel {
    pub(crate) id: u32,
    pub(crate) peer_ended: bool,
    pub(crate) local_ended: bool,
    pub(crate) waiting_window: bool,
    pub(crate) waiting_socket: bool,
}

#[derive(Clone, Copy)]
pub(crate) enum TunnelLoc {
    H1 { conn_id: u32 },
    H2 { conn_id: u32, stream_id: u32 },
}

#[derive(Default)]
pub(crate) struct ConnMetaSlot {
    pub(crate) gen_id: u32,
    pub(crate) pending_head: u32,
    pub(crate) h1_head: u32,
    pub(crate) h1_overflow: Option<Box<H1Order>>,
    pub(crate) chunk_resume: Option<Box<ChunkResume>>,
    pub(crate) h1_body_stream: Option<H1StreamBody>,
    pub(crate) h1_connect_pending: bool,
    pub(crate) h1_connect_req_id: u32,
    pub(crate) h1_connect_head: Vec<u8>,
    pub(crate) h1_tunnel: Option<ConnectTunnel>,
    pub(crate) ws: Option<Box<WsConnState>>,
    pub(crate) h2: Option<Box<H2Conn>>,
    pub(crate) h2_ws: HashMap<u32, (u32, Box<WsConnState>)>,
    pub(crate) h2_tunnels: HashMap<u32, ConnectTunnel>,
    /// A terminal parse error is queued behind earlier answers: whatever the peer sends next is dropped.
    pub(crate) refuse_input: bool,
    /// The request being received was already looked at for `Expect: 100-continue`.
    pub(crate) continue_checked: bool,
}

impl ConnMetaSlot {
    #[inline(always)]
    pub(crate) fn is_special_mode(&self) -> bool {
        self.refuse_input
            || self.ws.is_some()
            || self.h1_tunnel.is_some()
            || self.h1_connect_pending
            || self.h2.is_some()
            || self.h1_body_stream.is_some()
    }

    #[inline]
    pub(crate) fn clear_for(&mut self, new_gen_id: u32) {
        self.gen_id = new_gen_id;
        self.pending_head = 0;
        self.h1_head = 0;
        self.h1_overflow = None;
        self.chunk_resume = None;
        self.h1_body_stream = None;
        self.h1_connect_pending = false;
        self.h1_connect_req_id = 0;
        self.h1_connect_head.clear();
        self.h1_tunnel = None;
        self.ws = None;
        self.h2 = None;
        self.h2_ws.clear();
        self.h2_tunnels.clear();
        self.refuse_input = false;
        self.continue_checked = false;
    }

    pub(crate) fn take_tunnel_ids(&mut self) -> Vec<u32> {
        let mut tunnels: Vec<_> = self.h2_tunnels.drain().map(|(_, t)| t.id).collect();
        if let Some(tunnel) = self.h1_tunnel.take() {
            tunnels.push(tunnel.id);
        }
        tunnels
    }

    /// An open WebSocket that has not sent its Close.
    pub(crate) fn ws_sendable(&self) -> bool {
        self.ws.as_ref().is_some_and(|ws| !ws.conn.close_sent())
    }

    #[inline]
    pub(crate) fn has_h1_pending(&self) -> bool {
        self.h1_head != 0
            || self
                .h1_overflow
                .as_ref()
                .is_some_and(|o| !o.queue.is_empty())
    }

    #[inline]
    pub(crate) fn h1_len(&self) -> usize {
        if let Some(ref o) = self.h1_overflow {
            o.queue.len()
        } else if self.h1_head != 0 {
            1
        } else {
            0
        }
    }

    #[inline]
    pub(crate) fn push_h1(&mut self, req_id: u32) {
        if let Some(ref mut order) = self.h1_overflow {
            order.queue.push_back(req_id);
        } else if self.h1_head == 0 {
            self.h1_head = req_id;
        } else {
            let mut order = Box::new(H1Order::default());
            order.queue.push_back(self.h1_head);
            order.queue.push_back(req_id);
            self.h1_head = 0;
            self.h1_overflow = Some(order);
        }
    }
}

#[derive(Default)]
pub(crate) struct ConnMetaTable {
    pub(crate) slots: Vec<ConnMetaSlot>,
    // A driver can reuse a connection slot before delivering its old disconnect callback.
    pub(crate) retired_pending: HashMap<u32, u32>,
    pub(crate) retired_tunnels: HashMap<u32, Vec<u32>>,
}

impl ConnMetaTable {
    pub(crate) fn with_capacity(cap: usize) -> Self {
        Self {
            slots: Vec::with_capacity(cap),
            retired_pending: HashMap::new(),
            retired_tunnels: HashMap::new(),
        }
    }

    #[inline]
    pub(crate) fn ensure(&mut self, conn_id: u32) -> &mut ConnMetaSlot {
        let idx = conn_slot(conn_id);
        if idx >= self.slots.len() {
            self.slots.resize_with(idx + 1, ConnMetaSlot::default);
        }
        let slot = &mut self.slots[idx];
        if slot.gen_id != conn_id {
            if slot.pending_head != 0 {
                self.retired_pending.insert(slot.gen_id, slot.pending_head);
            }
            if slot.h1_tunnel.is_some() || !slot.h2_tunnels.is_empty() {
                self.retired_tunnels
                    .insert(slot.gen_id, slot.take_tunnel_ids());
            }
            slot.clear_for(conn_id);
        }
        slot
    }

    #[inline]
    pub(crate) fn get(&self, conn_id: u32) -> Option<&ConnMetaSlot> {
        let slot = self.slots.get(conn_slot(conn_id))?;
        (slot.gen_id == conn_id).then_some(slot)
    }

    #[inline]
    pub(crate) fn get_mut(&mut self, conn_id: u32) -> Option<&mut ConnMetaSlot> {
        let slot = self.slots.get_mut(conn_slot(conn_id))?;
        (slot.gen_id == conn_id).then_some(slot)
    }

    pub(crate) fn pending_head(&self, conn_id: u32) -> u32 {
        match self.get(conn_id) {
            Some(slot) => slot.pending_head,
            None => self.retired_pending.get(&conn_id).copied().unwrap_or(0),
        }
    }

    pub(crate) fn set_pending_head_and_clear_h1(
        &mut self,
        conn_id: u32,
        head: u32,
        clear_h1_req_id: Option<u32>,
    ) -> bool {
        if let Some(slot) = self.get_mut(conn_id) {
            slot.pending_head = head;
            if clear_h1_req_id == Some(slot.h1_head)
                && slot.h1_head != 0
                && slot.h1_overflow.is_none()
            {
                slot.h1_head = 0;
                return true;
            }
        } else if head == 0 {
            self.retired_pending.remove(&conn_id);
        } else {
            self.retired_pending.insert(conn_id, head);
        }
        false
    }

    pub(crate) fn clear_conn(&mut self, conn_id: u32) -> ClearedConn {
        let Some(slot) = self.slots.get_mut(conn_slot(conn_id)) else {
            return (None, Vec::new(), Vec::new());
        };
        if slot.gen_id != conn_id {
            return (
                None,
                Vec::new(),
                self.retired_tunnels.remove(&conn_id).unwrap_or_default(),
            );
        }
        slot.gen_id = 0;
        slot.pending_head = 0;
        slot.h1_head = 0;
        slot.h1_overflow = None;
        slot.chunk_resume = None;
        slot.h1_body_stream = None;
        slot.h1_connect_pending = false;
        slot.h1_connect_req_id = 0;
        slot.h1_connect_head.clear();
        slot.h2 = None;
        let h2_ws: Vec<(u32, Box<WsConnState>)> = slot.h2_ws.drain().map(|(_, v)| v).collect();
        let tunnels = slot.take_tunnel_ids();
        (slot.ws.take(), h2_ws, tunnels)
    }

    pub(crate) fn clear_all(&mut self) {
        self.slots.clear();
        self.retired_pending.clear();
        self.retired_tunnels.clear();
    }
}

/// Most bytes one connection may park behind an unanswered earlier request before it is closed.
pub(crate) const MAX_HELD_BYTES: usize = 8 * 1024 * 1024;
/// Direct-indexed O(1) free-list slab replacing `HashMap<u32, PendingReq>` on the hot path.
pub(crate) struct PendingSlab {
    pub(crate) slots: Vec<Option<PendingReq>>,
    pub(crate) free: Vec<u32>,
    pub(crate) active: usize,
}

impl PendingSlab {
    pub(crate) fn with_capacity(cap: usize) -> Self {
        Self {
            slots: Vec::with_capacity(cap),
            free: Vec::with_capacity(cap),
            active: 0,
        }
    }

    #[inline]
    pub(crate) fn is_empty(&self) -> bool {
        self.active == 0
    }

    #[inline]
    pub(crate) fn insert(&mut self, conn_meta: &mut ConnMetaTable, mut req: PendingReq) -> u32 {
        let slot = conn_meta.ensure(req.conn_id);
        req.next_on_conn = slot.pending_head;
        self.active += 1;
        let id = if let Some(idx) = self.free.pop() {
            self.slots[idx as usize] = Some(req);
            idx + 1
        } else {
            let idx = self.slots.len() as u32;
            self.slots.push(Some(req));
            idx + 1
        };
        if let Some(previous_head) = self.get_mut(slot.pending_head) {
            previous_head.prev_on_conn = id;
        }
        slot.pending_head = id;
        id
    }

    #[inline]
    pub(crate) fn get(&self, id: u32) -> Option<&PendingReq> {
        if id == 0 {
            return None;
        }
        self.slots.get((id - 1) as usize)?.as_ref()
    }

    #[inline]
    pub(crate) fn get_mut(&mut self, id: u32) -> Option<&mut PendingReq> {
        if id == 0 {
            return None;
        }
        self.slots.get_mut((id - 1) as usize)?.as_mut()
    }

    #[inline]
    pub(crate) fn remove(&mut self, conn_meta: &mut ConnMetaTable, id: u32) -> Option<PendingReq> {
        self.remove_with_h1_head(conn_meta, id, false)
            .map(|(v, _)| v)
    }

    /// Remove `id` and, when `clear_h1_head` is true, also clear `slot.h1_head` in the same
    /// `conn_meta` lookup when this request is the sole in-flight HTTP/1.1 head on its connection.
    #[inline]
    pub(crate) fn remove_with_h1_head(
        &mut self,
        conn_meta: &mut ConnMetaTable,
        id: u32,
        clear_h1_head: bool,
    ) -> Option<(PendingReq, bool)> {
        if id == 0 {
            return None;
        }
        let idx = (id - 1) as usize;
        let slot = self.slots.get_mut(idx)?;
        let val = slot.take()?;
        let clear_h1 = (clear_h1_head && val.h2_stream_id().is_none()).then_some(id);
        let direct_h1 = if let Some(prev) = self.get_mut(val.prev_on_conn) {
            prev.next_on_conn = val.next_on_conn;
            clear_h1.is_some_and(|req_id| {
                conn_meta.get_mut(val.conn_id).is_some_and(|meta| {
                    if meta.h1_overflow.is_none() && meta.h1_head == req_id {
                        meta.h1_head = 0;
                        true
                    } else {
                        false
                    }
                })
            })
        } else {
            conn_meta.set_pending_head_and_clear_h1(val.conn_id, val.next_on_conn, clear_h1)
        };
        if let Some(next) = self.get_mut(val.next_on_conn) {
            next.prev_on_conn = val.prev_on_conn;
        }
        self.free.push(idx as u32);
        self.active -= 1;
        Some((val, direct_h1))
    }

    pub(crate) fn remove_connection(
        &mut self,
        conn_meta: &mut ConnMetaTable,
        conn_id: u32,
    ) -> Vec<u32> {
        let mut ids = Vec::new();
        let mut id = conn_meta.pending_head(conn_id);
        while let Some(req) = self.remove(conn_meta, id) {
            ids.push(id);
            id = req.next_on_conn;
        }
        // Preserve the slab order used to deliver abort notifications.
        ids.sort_unstable();
        ids
    }

    pub(crate) fn iter_connection(&self, mut id: u32) -> impl Iterator<Item = (u32, &PendingReq)> {
        std::iter::from_fn(move || {
            let request = self.get(id)?;
            let entry = (id, request);
            id = request.next_on_conn;
            Some(entry)
        })
    }

    pub(crate) fn iter(&self) -> impl Iterator<Item = (u32, &PendingReq)> {
        self.slots
            .iter()
            .enumerate()
            .filter_map(|(i, s)| s.as_ref().map(|r| ((i as u32) + 1, r)))
    }

    pub(crate) fn clear(&mut self) {
        self.slots.clear();
        self.free.clear();
        self.active = 0;
    }
}

#[cfg(test)]
mod pending_tests {
    use super::*;

    #[test]
    fn disconnect_drains_only_the_retired_generation() {
        let retired = 0x40005;
        let replacement = 0x80005;
        assert_eq!(conn_slot(retired), conn_slot(replacement));
        let mut connections = ConnMetaTable::default();
        let mut pending = PendingSlab::with_capacity(4);
        let request = |conn_id| PendingReq::new(conn_id, true, HeadStorage::Empty, None);

        let first = pending.insert(&mut connections, request(retired));
        let finished = pending.insert(&mut connections, request(retired));
        let last = pending.insert(&mut connections, request(retired));
        assert!(pending.remove(&mut connections, finished).is_some());
        let current = pending.insert(&mut connections, request(replacement));
        assert_eq!(current, finished);
        assert!(connections.get(retired).is_none());

        let aborted = pending.remove_connection(&mut connections, retired);
        connections.clear_conn(retired);
        assert_eq!(aborted, vec![first, last]);
        assert!(pending.get(first).is_none());
        assert!(pending.get(last).is_none());
        assert_eq!(connections.pending_head(retired), 0);
        assert_eq!(connections.pending_head(replacement), current);
        assert_eq!(pending.get(current).unwrap().conn_id, replacement);
        assert_eq!(
            pending.remove_connection(&mut connections, replacement),
            vec![current]
        );
        assert!(pending.is_empty());
    }
}
