#![allow(unsafe_op_in_unsafe_fn)]
//! Outgoing WebSocket framing, shared-compressor frame caching, and topic pub/sub fan-out.

use std::cell::RefCell;
use std::rc::Rc;

use nifra_io::uv::{UvServer, WriteResult};
use nifra_ws::{write_server_frame, SharedCompressorPool};

use crate::{call_js_ws_close, H2_WS_ID_BIT, UvHttpShared, WsConnState};

#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum SendWsOutcome {
    Sent,
    Backpressured,
    Closed,
}

pub(crate) fn close_h2_ws_stream_on_bp(
    server: &UvServer,
    shared: &Rc<RefCell<UvHttpShared>>,
    conn_id: u32,
    stream_id: u32,
    socket_id: u32,
) {
    let close_notify = {
        let mut st = shared.borrow_mut();
        let UvHttpShared {
            ref mut conn_meta,
            ref mut h2_ws_map,
            ref mut ws_topics,
            ref mut scratch_frame,
            raw_env,
            on_ws_close_ref,
            ..
        } = *st;
        h2_ws_map.remove(&socket_id);
        let removed = conn_meta
            .get_mut(conn_id)
            .and_then(|s| s.h2_ws.remove(&stream_id));
        if let Some(slot) = conn_meta.get_mut(conn_id) {
            if let Some(h2) = slot.h2.as_deref_mut() {
                scratch_frame.clear();
                h2.reset_stream(stream_id, 0x8, scratch_frame);
                let _ = server.write_to_conn(conn_id, scratch_frame, false);
            }
        }
        if let Some((_, mut ws)) = removed {
            for topic in std::mem::take(&mut ws.topics) {
                if let Some(list) = ws_topics.get_mut(&topic) {
                    list.retain(|&id| id != socket_id);
                    if list.is_empty() {
                        ws_topics.remove(&topic);
                    }
                }
            }
            if !ws.close_emitted && !on_ws_close_ref.is_null() {
                Some((raw_env, on_ws_close_ref))
            } else {
                None
            }
        } else {
            None
        }
    };
    if let Some((raw_env, close_ref)) = close_notify {
        // SAFETY: `shared` borrow ended above and `raw_env`/`close_ref` are live on the loop thread.
        unsafe { call_js_ws_close(raw_env, close_ref, socket_id, 1006, "") };
    }
}

pub(crate) type PublishedFrames = [Option<Vec<u8>>; 8];

pub(crate) fn published_deflate_frame<'a>(
    frames: &'a mut PublishedFrames,
    ws: &mut WsConnState,
    pool: &mut Option<SharedCompressorPool>,
    opcode: u8,
    bytes: &[u8],
) -> Option<&'a [u8]> {
    let bits = ws.conn.shared_deflate_window(bytes.len())?;
    let frame = frames.get_mut(usize::from(bits.checked_sub(8)?))?;
    Some(frame.get_or_insert_with(|| {
        let mut encoded = Vec::new();
        ws.conn.encode_server_message(
            opcode,
            bytes,
            pool.as_mut().map(|pool| pool.get_mut(bits)),
            &mut encoded,
        );
        encoded
    }))
}

pub(crate) fn send_ws_frame(
    server: &UvServer,
    shared: &Rc<RefCell<UvHttpShared>>,
    socket_id: u32,
    opcode: u8,
    bytes: &[u8],
) -> SendWsOutcome {
    send_ws_frame_with_cache(server, shared, socket_id, opcode, bytes, None)
}

pub(crate) fn send_ws_frame_with_cache(
    server: &UvServer,
    shared: &Rc<RefCell<UvHttpShared>>,
    socket_id: u32,
    opcode: u8,
    bytes: &[u8],
    frames: Option<&mut PublishedFrames>,
) -> SendWsOutcome {
    let mut close_h2_stream: Option<(u32, u32)> = None;
    let outcome = {
        let mut st = shared.borrow_mut();
        let max_bp = st.ws_max_backpressure;
        let close_on_bp = st.ws_close_on_backpressure_limit;
        if socket_id >= H2_WS_ID_BIT {
            let Some(&(conn_id, stream_id)) = st.h2_ws_map.get(&socket_id) else {
                return SendWsOutcome::Closed;
            };
            let stream_queued = st
                .conn_meta
                .get(conn_id)
                .and_then(|s| s.h2.as_deref())
                .map_or(0, |h2| h2.stream_queued_bytes(stream_id));
            if max_bp > 0
                && (stream_queued >= max_bp || server.backpressured_bytes(conn_id) >= max_bp)
            {
                if close_on_bp {
                    close_h2_stream = Some((conn_id, stream_id));
                }
                SendWsOutcome::Closed
            } else {
                let UvHttpShared {
                    ref mut conn_meta,
                    ref mut ws_shared_pool,
                    ref mut scratch_frame,
                    ..
                } = *st;
                let Some(slot) = conn_meta.get_mut(conn_id) else {
                    return SendWsOutcome::Closed;
                };
                let mut encoded = Vec::new();
                let Some((_, ws)) = slot.h2_ws.get_mut(&stream_id) else {
                    return SendWsOutcome::Closed;
                };
                let cached = frames.and_then(|frames| {
                    published_deflate_frame(frames, ws, ws_shared_pool, opcode, bytes)
                });
                let frame = match cached {
                    Some(frame) => frame,
                    None => {
                        let shared_comp = ws.conn.deflate_server_window_bits().and_then(|bits| {
                            ws_shared_pool.as_mut().map(|pool| pool.get_mut(bits))
                        });
                        ws.conn
                            .encode_server_message(opcode, bytes, shared_comp, &mut encoded);
                        &encoded
                    }
                };
                let Some(h2) = slot.h2.as_deref_mut() else {
                    return SendWsOutcome::Closed;
                };
                scratch_frame.clear();
                let room = h2.write_stream_data(stream_id, frame, false, scratch_frame);
                let after_stream = h2.stream_queued_bytes(stream_id);
                let res = server.write_to_conn(conn_id, scratch_frame, false);
                let hit_bp = !room
                    || res == WriteResult::Backpressured
                    || (max_bp > 0 && after_stream > max_bp);
                if res == WriteResult::Closed {
                    SendWsOutcome::Closed
                } else if hit_bp {
                    if close_on_bp {
                        close_h2_stream = Some((conn_id, stream_id));
                        SendWsOutcome::Closed
                    } else {
                        SendWsOutcome::Backpressured
                    }
                } else {
                    SendWsOutcome::Sent
                }
            }
        } else if max_bp > 0 && server.backpressured_bytes(socket_id) >= max_bp {
            if close_on_bp {
                server.close_conn(socket_id);
            }
            SendWsOutcome::Closed
        } else {
            let UvHttpShared {
                ref mut conn_meta,
                ref mut ws_shared_pool,
                ref mut scratch_frame,
                ..
            } = *st;
            let Some(ws) = conn_meta
                .get_mut(socket_id)
                .filter(|s| s.ws_sendable())
                .and_then(|s| s.ws.as_deref_mut())
            else {
                return SendWsOutcome::Closed;
            };
            let shared_comp = ws
                .conn
                .deflate_server_window_bits()
                .and_then(|bits| ws_shared_pool.as_mut().map(|pool| pool.get_mut(bits)));
            scratch_frame.clear();
            ws.conn
                .encode_server_message(opcode, bytes, shared_comp, scratch_frame);
            let res = server.write_to_conn(socket_id, scratch_frame, false);
            match res {
                WriteResult::Written => SendWsOutcome::Sent,
                WriteResult::Backpressured => {
                    if close_on_bp {
                        server.close_conn(socket_id);
                        SendWsOutcome::Closed
                    } else {
                        SendWsOutcome::Backpressured
                    }
                }
                WriteResult::Closed => SendWsOutcome::Closed,
            }
        }
    };
    if let Some((conn_id, stream_id)) = close_h2_stream {
        close_h2_ws_stream_on_bp(server, shared, conn_id, stream_id, socket_id);
    }
    outcome
}

pub(crate) fn publish_ws_topic(
    server: &UvServer,
    shared: &Rc<RefCell<UvHttpShared>>,
    topic: &str,
    opcode: u8,
    bytes: &[u8],
    exclude_socket_id: Option<u32>,
) -> u32 {
    let targets: Vec<u32> = {
        let st = shared.borrow();
        let Some(list) = st.ws_topics.get(topic) else {
            return 0;
        };
        list.iter()
            .copied()
            .filter(|&id| Some(id) != exclude_socket_id)
            .collect()
    };
    if targets.is_empty() {
        return 0;
    }

    let mut delivered = 0u32;
    let mut frames: PublishedFrames = Default::default();
    for socket_id in targets {
        let st = shared.borrow_mut();
        let max_bp = st.ws_max_backpressure;
        let close_on_bp = st.ws_close_on_backpressure_limit;
        if socket_id >= H2_WS_ID_BIT {
            drop(st);
            if send_ws_frame_with_cache(server, shared, socket_id, opcode, bytes, Some(&mut frames))
                != SendWsOutcome::Closed
            {
                delivered += 1;
            }
            continue;
        }
        let mut st = st;
        if max_bp > 0 && server.backpressured_bytes(socket_id) >= max_bp {
            if close_on_bp {
                server.close_conn(socket_id);
            }
            continue;
        }
        let UvHttpShared {
            ref mut conn_meta,
            ref mut ws_shared_pool,
            ..
        } = *st;
        let Some(ws) = conn_meta
            .get_mut(socket_id)
            .filter(|s| s.ws_sendable())
            .and_then(|s| s.ws.as_deref_mut())
        else {
            continue;
        };
        let frame_slice =
            match published_deflate_frame(&mut frames, ws, ws_shared_pool, opcode, bytes) {
                Some(frame) => frame,
                None => frames[0].get_or_insert_with(|| {
                    let mut frame = Vec::new();
                    write_server_frame(opcode, bytes, &mut frame);
                    frame
                }),
            };
        let res = server.write_to_conn(socket_id, frame_slice, false);
        if res == WriteResult::Backpressured && close_on_bp {
            server.close_conn(socket_id);
        } else if res != WriteResult::Closed {
            delivered += 1;
        }
    }
    delivered
}

