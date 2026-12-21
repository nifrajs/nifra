//! Keeps a panic in protocol or handler code contained to the connection that raised it.
//!
//! Even when the release profile unwinds, an unwind crossing libuv's `extern "C"` frame aborts
//! the Node.js process. Wrapping `UvCallbacks` in `Contained` catches every unwind at the
//! transport boundary and returns a fail-closed fallback action.

use std::panic::{catch_unwind, AssertUnwindSafe};

use crate::uv::{ConnAction, UvCallbacks};

pub(crate) struct Contained(pub(crate) Box<dyn UvCallbacks>);

#[inline]
fn contain<R>(fallback: R, run: impl FnOnce() -> R) -> R {
    catch_unwind(AssertUnwindSafe(run)).unwrap_or(fallback)
}

// Forward every `UvCallbacks` method explicitly so no trait default silently bypasses containment.
impl UvCallbacks for Contained {
    fn on_data(&mut self, conn_id: u32, read_buf: &[u8], write_buf: &mut Vec<u8>) -> ConnAction {
        contain(ConnAction::CloseNow, || {
            self.0.on_data(conn_id, read_buf, write_buf)
        })
    }

    fn on_turn_end(&mut self) {
        contain((), || self.0.on_turn_end());
    }

    fn on_eof(&mut self, conn_id: u32) -> bool {
        contain(true, || self.0.on_eof(conn_id))
    }

    fn on_writable(&mut self, conn_id: u32) {
        contain((), || self.0.on_writable(conn_id));
    }

    fn is_conn_idle(&mut self, conn_id: u32) -> bool {
        contain(true, || self.0.is_conn_idle(conn_id))
    }

    fn is_awaiting_response(&mut self, conn_id: u32) -> bool {
        contain(false, || self.0.is_awaiting_response(conn_id))
    }

    fn body_receiving_id(&mut self, conn_id: u32) -> Option<u32> {
        contain(None, || self.0.body_receiving_id(conn_id))
    }

    fn body_head_fresh(&mut self, conn_id: u32) -> bool {
        contain(false, || self.0.body_head_fresh(conn_id))
    }

    fn is_header_complete(&mut self, conn_id: u32) -> bool {
        contain(false, || self.0.is_header_complete(conn_id))
    }

    fn expire_h2_streams(
        &mut self,
        conn_id: u32,
        now_ms: u64,
        req_ms: u64,
        header_ms: u64,
        out_reply: &mut Vec<u8>,
        out_aborted: &mut Vec<u32>,
    ) -> bool {
        contain(false, || {
            self.0
                .expire_h2_streams(conn_id, now_ms, req_ms, header_ms, out_reply, out_aborted)
        })
    }

    fn notify_aborted(&mut self, req_id: u32) {
        contain((), || self.0.notify_aborted(req_id));
    }

    fn on_conn_tick_blocked(
        &mut self,
        conn_id: u32,
        now_ms: u64,
        last_active_ms: u64,
        stalled_ms: u64,
        idle_ms: u64,
        out_reply: &mut Vec<u8>,
    ) -> bool {
        contain(true, || {
            self.0.on_conn_tick_blocked(
                conn_id,
                now_ms,
                last_active_ms,
                stalled_ms,
                idle_ms,
                out_reply,
            )
        })
    }

    fn on_conn_tick(
        &mut self,
        conn_id: u32,
        now_ms: u64,
        last_active_ms: u64,
        idle_ms: u64,
        out_reply: &mut Vec<u8>,
    ) -> bool {
        contain(true, || {
            self.0
                .on_conn_tick(conn_id, now_ms, last_active_ms, idle_ms, out_reply)
        })
    }

    fn on_disconnect(&mut self, conn_id: u32) {
        contain((), || self.0.on_disconnect(conn_id));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    struct AlwaysPanics;

    impl UvCallbacks for AlwaysPanics {
        fn on_data(&mut self, _: u32, _: &[u8], _: &mut Vec<u8>) -> ConnAction {
            panic!("on_data panic")
        }
        fn on_turn_end(&mut self) {
            panic!("on_turn_end panic")
        }
        fn on_eof(&mut self, _: u32) -> bool {
            panic!("on_eof panic")
        }
        fn on_writable(&mut self, _: u32) {
            panic!("on_writable panic")
        }
        fn is_conn_idle(&mut self, _: u32) -> bool {
            panic!("is_conn_idle panic")
        }
        fn body_receiving_id(&mut self, _: u32) -> Option<u32> {
            panic!("body_receiving_id panic")
        }
        fn is_header_complete(&mut self, _: u32) -> bool {
            panic!("is_header_complete panic")
        }
        fn expire_h2_streams(
            &mut self,
            _: u32,
            _: u64,
            _: u64,
            _: u64,
            _: &mut Vec<u8>,
            _: &mut Vec<u32>,
        ) -> bool {
            panic!("expire_h2_streams panic")
        }
        fn on_conn_tick(&mut self, _: u32, _: u64, _: u64, _: u64, _: &mut Vec<u8>) -> bool {
            panic!("on_conn_tick panic")
        }
        fn on_disconnect(&mut self, _: u32) {
            panic!("on_disconnect panic")
        }
    }

    #[test]
    fn panicking_callbacks_return_safe_fallbacks_and_stay_usable() {
        let mut handler = Contained(Box::new(AlwaysPanics));
        let mut out = Vec::new();
        for _ in 0..2 {
            assert_eq!(handler.on_data(1, b"GET /", &mut out), ConnAction::CloseNow);
        }
        handler.on_turn_end();
        assert!(handler.on_eof(1));
        handler.on_writable(1);
        assert!(handler.is_conn_idle(1));
        assert_eq!(handler.body_receiving_id(1), None);
        assert!(!handler.is_header_complete(1));
        assert!(!handler.expire_h2_streams(1, 1000, 500, 500, &mut out, &mut Vec::new()));
        handler.notify_aborted(1);
        assert!(handler.on_conn_tick(1, 1000, 500, 1000, &mut out));
        handler.on_disconnect(1);
    }
}
