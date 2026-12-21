//! `UvPollState`, connection table, write/flush/cork, and TLS/pause operations.

use super::callbacks::{
    on_check_event, on_client_close, on_client_event, on_listener_close, on_listener_event,
    on_timer_event,
};
use super::*;

pub(super) struct UvConn {
    pub(super) core: ConnCore,
    pub(super) poll_handle: *mut c_void,
}

impl HasConnCore for UvConn {
    #[inline]
    fn core(&self) -> &ConnCore {
        &self.core
    }

    #[inline]
    fn core_mut(&mut self) -> &mut ConnCore {
        &mut self.core
    }
}

pub(super) struct ListenerCtx {
    pub(super) state: Rc<RefCell<UvPollState>>,
    pub(super) fd: RawSock,
}

pub(super) struct ClientCtx {
    pub(super) state: Rc<RefCell<UvPollState>>,
    pub(super) conn_id: u32,
    pub(super) fd: RawSock,
}

pub(super) struct CheckCtx {
    pub(super) state: Rc<RefCell<UvPollState>>,
}

pub(super) struct TimerCtx {
    pub(super) state: Rc<RefCell<UvPollState>>,
}

pub(super) struct UvPollState {
    pub(super) core: ReactorCore,
    pub(super) listener_handle: *mut c_void,
    pub(super) conns: ConnSlab<UvConn>,
    pub(super) read_ended: HashSet<u32>,
}

impl UvPollState {
    pub(super) unsafe fn start_sock_with_tls(
        uv_loop: *mut c_void,
        listener: OwnedSock,
        is_tcp: bool,
        unix_guard: Option<crate::UnixSocketGuard>,
        cfg: SocketConfig,
        tls: Option<Arc<TlsStore>>,
        callbacks: Box<dyn UvCallbacks>,
    ) -> io::Result<Rc<RefCell<Self>>> {
        if uv_loop.is_null() {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "null uv_loop_t pointer",
            ));
        }
        let uv = uv_api()?;
        let listener_fd = as_raw_sock(&listener);
        if is_tcp && cfg.tcp_nodelay {
            set_tcp_nodelay(listener_fd);
        }

        let core = ReactorCore::new(uv, uv_loop, is_tcp, cfg, tls, unix_guard, callbacks);
        let state = Rc::new(RefCell::new(Self {
            core,
            listener_handle: std::ptr::null_mut(),
            conns: ConnSlab::with_capacity(256),
            read_ended: HashSet::new(),
        }));

        let poll_handle = alloc_handle(uv.poll_size);
        let rc = (uv.poll_init_socket)(uv_loop, poll_handle, to_uv_os_sock(listener_fd));
        if rc != 0 {
            free_handle(poll_handle, uv.poll_size);
            close_spare_fd(&state);
            return Err(io::Error::other(format!(
                "uv_poll_init_socket failed: {rc}"
            )));
        }

        let check_handle = alloc_handle(uv.check_size);
        let rc = (uv.check_init)(uv_loop, check_handle);
        if rc != 0 {
            free_handle(check_handle, uv.check_size);
            (uv.close)(poll_handle, free_raw_poll_handle);
            close_spare_fd(&state);
            return Err(io::Error::other(format!("uv_check_init failed: {rc}")));
        }

        let timer_handle = init_timer_handle(
            uv,
            uv_loop,
            TimerCtx {
                state: Rc::clone(&state),
            },
            on_timer_event,
        );

        let fd_owned = into_raw_sock(listener);
        let l_ctx = Box::into_raw(Box::new(ListenerCtx {
            state: Rc::clone(&state),
            fd: fd_owned,
        }));
        (uv.handle_set_data)(poll_handle, l_ctx.cast());

        let c_ctx = Box::into_raw(Box::new(CheckCtx {
            state: Rc::clone(&state),
        }));
        (uv.handle_set_data)(check_handle, c_ctx.cast());

        {
            let mut st = state.borrow_mut();
            st.listener_handle = poll_handle;
            st.core.check_handle = check_handle;
            st.core.timer_handle = timer_handle;
        }

        let rc = (uv.poll_start)(poll_handle, UV_READABLE, on_listener_event);
        if rc != 0 {
            Self::close_all(&state);
            return Err(io::Error::other(format!(
                "uv_poll_start(listener) failed: {rc}"
            )));
        }
        let rc = (uv.check_start)(check_handle, on_check_event);
        if rc != 0 {
            Self::close_all(&state);
            return Err(io::Error::other(format!("uv_check_start failed: {rc}")));
        }

        Ok(state)
    }

    pub(super) fn reload_tls(state: &Rc<RefCell<Self>>, input: &TlsInput) -> Result<(), TlsError> {
        let store = {
            let st = state.borrow();
            clone_live_tls(st.core.closed, &st.core.tls)
        };
        tls_reload(store, input)
    }

    pub(super) fn add_server_name(
        state: &Rc<RefCell<Self>>,
        entry: nifra_tls::SniCertInput,
    ) -> Result<(), TlsError> {
        let store = {
            let st = state.borrow();
            clone_live_tls(st.core.closed, &st.core.tls)
        };
        tls_add_sni(store, entry)
    }

    pub(super) fn remove_server_name(
        state: &Rc<RefCell<Self>>,
        server_name: &str,
    ) -> Result<bool, TlsError> {
        let store = {
            let st = state.borrow();
            clone_live_tls(st.core.closed, &st.core.tls)
        };
        tls_remove_sni(store, server_name)
    }

    pub(super) fn remote_addr(state: &Rc<RefCell<Self>>, conn_id: u32) -> Option<String> {
        state.borrow().conns.remote_addr(conn_id)
    }

    pub(super) fn has_read_ended(state: &Rc<RefCell<Self>>, conn_id: u32) -> bool {
        state.borrow().conns.has_read_ended(conn_id)
    }

    pub(super) fn alpn_protocol(state: &Rc<RefCell<Self>>, conn_id: u32) -> Option<Vec<u8>> {
        state.borrow().conns.alpn_protocol(conn_id)
    }

    pub(super) fn peer_certs_der(state: &Rc<RefCell<Self>>, conn_id: u32) -> Option<Vec<Vec<u8>>> {
        state.borrow().conns.peer_certs_der(conn_id)
    }

    pub(super) fn write_to_conn(
        state: &Rc<RefCell<Self>>,
        conn_id: u32,
        bytes: &[u8],
        close_after: bool,
        close_if_read_ended: bool,
    ) -> WriteResult {
        Self::write_to_conn_at(
            state,
            conn_id,
            bytes,
            close_after,
            close_if_read_ended,
            None,
        )
    }

    pub(super) fn write_to_conn_at(
        state: &Rc<RefCell<Self>>,
        conn_id: u32,
        bytes: &[u8],
        close_after: bool,
        close_if_read_ended: bool,
        now: Option<std::time::Instant>,
    ) -> WriteResult {
        let mut st = state.borrow_mut();
        let st_ref = &mut *st;
        let uv = st_ref.core.uv;
        let now = now.unwrap_or_else(|| st_ref.core.tick_now(false));
        if !st_ref.read_ended.is_empty() && st_ref.read_ended.contains(&conn_id) {
            st_ref.core.turn_dirty = true;
        }
        let max_write = write_buf_limit(st_ref.core.cfg);
        if st_ref.core.dispatching == Some(conn_id) {
            if let Some(res) = st_ref.core.try_queue_deferred_write(
                &st_ref.conns,
                conn_id,
                bytes,
                close_after,
                close_if_read_ended,
                max_write,
            ) {
                if res == WriteResult::Closed {
                    if let Some(c) = st_ref.conns.remove(conn_id) {
                        close_client_handle(uv, c.poll_handle);
                    }
                }
                return res;
            }
        }
        let Some(conn) = st_ref.conns.get_mut(conn_id) else {
            return WriteResult::Closed;
        };
        let (action, overflow) = conn.core.write_direct_or_queue(
            bytes,
            now,
            max_write,
            close_after,
            close_if_read_ended,
        );
        if action == FlushAction::Close || overflow {
            if let Some(c) = st_ref.conns.remove(conn_id) {
                close_client_handle(uv, c.poll_handle);
            }
            return WriteResult::Closed;
        }
        let result = conn.core.write_result();
        if action != FlushAction::None {
            let poll_handle = conn.poll_handle;
            let no_read = conn.core.read_ended || conn.core.is_read_paused();
            apply_uv_flush_action(uv, poll_handle, no_read, action);
            if action == FlushAction::DisarmWritable {
                // A producer waiting for the queue to drain is woken at the turn's end.
                st_ref.core.pending_writable.push(conn_id);
                st_ref.core.turn_dirty = true;
            }
        }
        result
    }

    pub(super) fn set_read_paused(state: &Rc<RefCell<Self>>, conn_id: u32, paused: bool) -> bool {
        let mut st = state.borrow_mut();
        let uv = st.core.uv;
        let Some(conn) = st.conns.get_mut(conn_id) else {
            return false;
        };
        if conn.core.app_read_paused == paused {
            return true;
        }
        conn.core.app_read_paused = paused;
        let events = if conn.core.writable_armed {
            UV_WRITABLE
        } else {
            0
        } | if conn.core.read_ended || conn.core.is_read_paused() {
            0
        } else {
            UV_READABLE
        };
        // SAFETY: `conn.poll_handle` is a live initialized libuv poll handle on the loop thread.
        unsafe {
            if events == 0 {
                (uv.poll_stop)(conn.poll_handle);
            } else {
                (uv.poll_start)(conn.poll_handle, events, on_client_event);
            }
        }
        true
    }

    pub(super) fn close_conn(state: &Rc<RefCell<Self>>, conn_id: u32) -> bool {
        let mut st = state.borrow_mut();
        let uv = st.core.uv;
        if let Some(c) = st.conns.remove(conn_id) {
            close_client_handle(uv, c.poll_handle);
            return true;
        }
        false
    }

    pub(super) fn cork_begin(state: &Rc<RefCell<Self>>, conn_id: u32) -> bool {
        state.borrow_mut().conns.cork_begin(conn_id)
    }

    pub(super) fn cork_end(state: &Rc<RefCell<Self>>, conn_id: u32) -> WriteResult {
        let mut st = state.borrow_mut();
        let uv = st.core.uv;
        let Some(conn) = st.conns.get_mut(conn_id) else {
            return WriteResult::Closed;
        };
        let Some(fa) = conn.core.end_cork() else {
            return conn.core.write_result();
        };
        finish_uv_write_action(&mut st, conn_id, uv, fa, false)
    }

    pub(super) fn stop_listening(state: &Rc<RefCell<Self>>) {
        let mut st = state.borrow_mut();
        let uv = st.core.uv;
        // SAFETY: `listener_handle` is an initialized libuv poll handle owned by this reactor.
        unsafe { close_poll_handle(uv, &mut st.listener_handle, on_listener_close) };
        st.core.cleanup_unix_guard();
    }

    pub(super) fn close_all(state: &Rc<RefCell<Self>>) {
        Self::stop_listening(state);
        let mut st = state.borrow_mut();
        if !st.core.begin_close() {
            return;
        }
        let uv = st.core.uv;
        let drained = st.conns.drain();
        st.read_ended.clear();
        for c in drained {
            close_client_handle(uv, c.poll_handle);
        }
        // SAFETY: `check_handle`, `timer_handle`, and `spare_fd` are owned by this reactor.
        unsafe { st.core.close_handles::<CheckCtx, TimerCtx>(true) };
    }
}

#[inline(always)]
fn finish_uv_write_action(
    st: &mut UvPollState,
    conn_id: u32,
    uv: &UvApi,
    action: FlushAction,
    overflow: bool,
) -> WriteResult {
    if action == FlushAction::Close || overflow {
        if let Some(c) = st.conns.remove(conn_id) {
            close_client_handle(uv, c.poll_handle);
        }
        return WriteResult::Closed;
    }
    let Some(conn) = st.conns.get(conn_id) else {
        return WriteResult::Closed;
    };
    let result = conn.core.write_result();
    let poll_handle = conn.poll_handle;
    let no_read = conn.core.read_ended || conn.core.is_read_paused();
    apply_uv_flush_action(uv, poll_handle, no_read, action);
    if action == FlushAction::DisarmWritable {
        // A producer waiting for the queue to drain is woken at the turn's end.
        st.core.pending_writable.push(conn_id);
        st.core.turn_dirty = true;
    }
    result
}

#[inline(always)]
pub(super) fn flush_uv_poll_write(
    uv: &UvApi,
    conn: &mut UvConn,
    events: c_int,
    remove: &mut bool,
    fire_writable: &mut bool,
) {
    if conn.core.close_after_write
        || conn.core.write_pos < conn.core.write_buf.len()
        || (events & UV_WRITABLE) != 0
    {
        let fa = flush_write_buf_core(&mut conn.core);
        if fa == FlushAction::Close {
            *remove = true;
        } else {
            if fa == FlushAction::DisarmWritable {
                *fire_writable = true;
            }
            apply_uv_flush_action(
                uv,
                conn.poll_handle,
                conn.core.read_ended || conn.core.is_read_paused(),
                fa,
            );
        }
    }
}

#[inline]
pub(super) fn apply_uv_flush_action(
    uv: &UvApi,
    handle: *mut c_void,
    no_read: bool,
    action: FlushAction,
) {
    // SAFETY: `handle` is a live initialized libuv poll handle on the loop thread.
    unsafe {
        match action {
            FlushAction::ArmWritable => {
                let events = UV_WRITABLE | if no_read { 0 } else { UV_READABLE };
                (uv.poll_start)(handle, events, on_client_event);
            }
            FlushAction::DisarmWritable => {
                if no_read {
                    (uv.poll_stop)(handle);
                } else {
                    (uv.poll_start)(handle, UV_READABLE, on_client_event);
                }
            }
            FlushAction::None | FlushAction::Close => {}
        }
    }
}

pub(super) fn close_spare_fd(state: &Rc<RefCell<UvPollState>>) {
    let mut st = state.borrow_mut();
    if is_valid_sock(st.core.spare_fd) {
        // SAFETY: `st.core.spare_fd` is owned by this reactor and invalidated immediately below.
        unsafe { close_sock(st.core.spare_fd) };
        st.core.spare_fd = INVALID_SOCK;
    }
}

pub(super) fn close_client_handle(uv: &UvApi, handle: *mut c_void) {
    // SAFETY: Nullity and closing state are checked before calling libuv poll_stop/close on the loop thread.
    unsafe {
        if !handle.is_null() && (uv.is_closing)(handle) == 0 {
            (uv.poll_stop)(handle);
            (uv.close)(handle, on_client_close);
        }
    }
}
