//! HTTP/1.1 pipelined response framing, parking, and refusal helpers.

use super::*;

/// Most unanswered pipelined requests one HTTP/1.1 connection may have in flight.
pub(crate) const MAX_PIPELINED: usize = 1024;

pub(crate) const CONTINUE: &[u8] = b"HTTP/1.1 100 Continue\r\n\r\n";

/// Send the `100 Continue` request `req_id` is still owed, ahead of its first response bytes.
#[inline]
pub(crate) fn send_owed_continue(
    server: &UvServer,
    st: &mut UvHttpShared,
    conn_id: u32,
    req_id: u32,
) {
    if st.continue_owed == req_id {
        st.continue_owed = 0;
        let _ = server.write_to_conn(conn_id, CONTINUE, false);
    }
}

/// Write to an HTTP/1.1 connection. While the connection is inside `on_data`, `write_to_conn` parks
/// the bytes and appends them after what the handler already queued.
#[inline]
pub(crate) fn h1_write(
    server: &UvServer,
    _st: &mut UvHttpShared,
    conn_id: u32,
    bytes: &[u8],
    close: bool,
) -> WriteResult {
    server.write_to_conn(conn_id, bytes, close)
}

/// Send `bytes` of request `req_id`'s HTTP/1.1 response in request order. `finish` marks the response
/// complete; `keep_alive` is the request's own keep-alive. Returns `Closed` once the socket is gone.
#[allow(clippy::too_many_arguments)] // Hot-path HTTP/1.1 response sender; avoids wrapping disjoint borrow arguments per flush
pub(crate) fn h1_send(
    server: &UvServer,
    st: &mut UvHttpShared,
    conn_id: u32,
    req_id: u32,
    bytes: &[u8],
    finish: bool,
    keep_alive: bool,
) -> WriteResult {
    h1_send_at(server, st, conn_id, req_id, bytes, finish, keep_alive, None)
}

// nifra-allow(unjustifiedAllow): one more argument than `h1_send`, the batch clock; a parameter struct would add a copy per reply
#[allow(clippy::too_many_arguments)]
pub(crate) fn h1_send_at(
    server: &UvServer,
    st: &mut UvHttpShared,
    conn_id: u32,
    req_id: u32,
    bytes: &[u8],
    finish: bool,
    keep_alive: bool,
    now: Option<std::time::Instant>,
) -> WriteResult {
    send_owed_continue(server, st, conn_id, req_id);
    let mut taken_order = {
        let Some(slot) = st.conn_meta.get_mut(conn_id) else {
            return server.write_to_conn_h1_at(conn_id, bytes, finish && !keep_alive, finish, now);
        };
        if let Some(order) = slot.h1_overflow.take() {
            order
        } else if slot.h1_head == req_id {
            if finish {
                slot.h1_head = 0;
                return server.write_to_conn_h1_at(conn_id, bytes, !keep_alive, true, now);
            }
            return server.write_to_conn(conn_id, bytes, false);
        } else {
            return server.write_to_conn_h1_at(conn_id, bytes, finish && !keep_alive, finish, now);
        }
    };

    let ended = finish && server.has_read_ended(conn_id);
    let result = 'send: {
        if taken_order.queue.front() != Some(&req_id) {
            if !taken_order.queue.contains(&req_id) {
                break 'send h1_write(server, st, conn_id, bytes, finish && (!keep_alive || ended));
            }
            let held = taken_order.held.entry(req_id).or_default();
            held.bytes.extend_from_slice(bytes);
            held.done |= finish;
            held.keep_alive = keep_alive;
            taken_order.held_bytes += bytes.len();
            if finish {
                // The request id returns to the slab now: the queue keeps the answer under its own.
                let own = next_placeholder(st);
                if let Some(held) = taken_order.held.remove(&req_id) {
                    taken_order.held.insert(own, held);
                }
                if let Some(id) = taken_order.queue.iter_mut().find(|id| **id == req_id) {
                    *id = own;
                }
            }
            if taken_order.held_bytes > st.max_held_bytes {
                server.close_conn(conn_id);
                return WriteResult::Closed;
            }
            break 'send WriteResult::Written;
        }
        if finish {
            taken_order.queue.pop_front();
        }
        let close = finish && (!keep_alive || (ended && taken_order.queue.is_empty()));
        let mut result = h1_write(server, st, conn_id, bytes, close);
        if finish && !close {
            // Answers that finished (or started) while this one held the socket go out now.
            while result != WriteResult::Closed {
                let Some(&next) = taken_order.queue.front() else {
                    break;
                };
                let Some(held) = taken_order.held.get_mut(&next) else {
                    break;
                };
                let chunk = std::mem::take(&mut held.bytes);
                taken_order.held_bytes -= chunk.len();
                if !held.done {
                    // It is the head now: what it has so far goes out, the rest streams live.
                    if !chunk.is_empty() {
                        result = h1_write(server, st, conn_id, &chunk, false);
                    }
                    break;
                }
                let keep = held.keep_alive;
                taken_order.held.remove(&next);
                taken_order.queue.pop_front();
                let close = !keep || (ended && taken_order.queue.is_empty());
                result = h1_write(server, st, conn_id, &chunk, close);
                if close {
                    break;
                }
            }
        }
        result
    };
    if result != WriteResult::Closed && !taken_order.queue.is_empty() {
        if let Some(slot) = st.conn_meta.get_mut(conn_id) {
            slot.h1_overflow = Some(taken_order);
        }
    }
    result
}

/// Set on every queued-answer id: slab ids count the requests in flight and never reach it.
pub(crate) const PLACEHOLDER_BIT: u32 = 1 << 31;

/// An id for a queued answer that no request owns.
pub(crate) fn next_placeholder(st: &mut UvHttpShared) -> u32 {
    st.placeholder_seq = st.placeholder_seq.wrapping_add(1);
    PLACEHOLDER_BIT | st.placeholder_seq
}

/// Queue a finished answer behind the connection's earlier unanswered requests, so it leaves in
/// request order. Returns `true` when more than `MAX_HELD_BYTES` now wait on this connection.
pub(crate) fn park_behind_pending(
    st: &mut UvHttpShared,
    conn_id: u32,
    frame: Vec<u8>,
    keep_alive: bool,
) -> bool {
    let id = next_placeholder(st);
    let slot = st.conn_meta.ensure(conn_id);
    if slot.h1_overflow.is_none() {
        let mut order = Box::new(H1Order::default());
        if slot.h1_head != 0 {
            order.queue.push_back(slot.h1_head);
            slot.h1_head = 0;
        }
        slot.h1_overflow = Some(order);
    }
    let Some(order) = slot.h1_overflow.as_deref_mut() else {
        return false;
    };
    order.queue.push_back(id);
    order.held_bytes += frame.len();
    let over = order.held_bytes > st.max_held_bytes;
    order.held.insert(
        id,
        Held {
            bytes: frame,
            done: true,
            keep_alive,
        },
    );
    over
}

/// Answer a request the parser refused and end the connection. A request still being handled on the
/// connection owns the next bytes the client reads, so the error waits its turn behind it.
pub(crate) fn refuse_request(
    st: &mut UvHttpShared,
    conn_id: u32,
    template: u32,
    body: &[u8],
    write_buf: &mut Vec<u8>,
    consumed: usize,
) -> ConnAction {
    if st
        .conn_meta
        .get(conn_id)
        .is_some_and(|s| s.has_h1_pending())
    {
        let mut frame = Vec::new();
        st.templates.write_prepared(template, body, &mut frame);
        if park_behind_pending(st, conn_id, frame, false) {
            return ConnAction::CloseNow;
        }
        st.conn_meta.ensure(conn_id).refuse_input = true;
        return ConnAction::Continue { consumed };
    }
    st.templates.write_prepared(template, body, write_buf);
    // What the peer sends from here on is not another request.
    st.conn_meta.ensure(conn_id).refuse_input = true;
    ConnAction::Refuse { consumed }
}
