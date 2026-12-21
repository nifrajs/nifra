//! Generational O(1) connection slab, loop-synced clock, and pooled body/read scratch buffers.

use std::collections::VecDeque;
use std::mem::MaybeUninit;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use nifra_http::date::{self, ClockLeaseGuard};

use crate::uv::UvCallbacks;
use crate::SocketConfig;
use super::{
    collect_timeouts, write_buf_limit, ConnCore, DeferredBuf, FlushAction, IDLE_SWEEP_INTERVAL_MS,
    READ_SCRATCH_SIZE,
};

/// takes 12 of the bits a 262,144-connection slab leaves free (keeping bit 30 free for virtual H2 WebSocket ids).
pub const SLOT_BITS: u32 = 18;
pub const SLOT_MASK: u32 = (1 << SLOT_BITS) - 1;
const MAX_SLOTS: usize = 1 << SLOT_BITS;
pub(super) const MAX_GEN: u16 = 4095; // keeps bits 30..31 = 0 so every conn_id stays below H2_WS_ID_BIT (1 << 30)

/// Extract the direct O(1) slot index from a `conn_id`.
#[inline]
pub const fn conn_slot(conn_id: u32) -> usize {
    (conn_id & SLOT_MASK) as usize
}


/// Generational O(1) slab replacing `HashMap<u32, Conn>` on the socket hot path.
pub(crate) struct ConnSlab<T> {
    slots: Vec<SlabSlot<T>>,
    free: Vec<u32>,
    /// Spent-generation slots held aside until every unused slot in the ID space is taken.
    retired: VecDeque<u32>,
    live: Vec<u32>,
}

struct SlabSlot<T> {
    gen: u16,
    live_index: u32,
    entry: Option<T>,
}

impl<T> ConnSlab<T> {
    pub fn with_capacity(cap: usize) -> Self {
        Self {
            slots: Vec::with_capacity(cap),
            free: Vec::with_capacity(cap),
            retired: VecDeque::new(),
            live: Vec::with_capacity(cap),
        }
    }

    #[inline]
    pub fn len(&self) -> usize {
        self.live.len()
    }

    #[inline]
    pub fn alloc_with(&mut self, f: impl FnOnce(u32) -> T) -> Option<u32> {
        let idx = if let Some(idx) = self.free.pop() {
            idx
        } else if self.slots.len() < MAX_SLOTS {
            let idx = self.slots.len() as u32;
            self.slots.push(SlabSlot {
                gen: 1,
                live_index: 0,
                entry: None,
            });
            idx
        } else if let Some(idx) = self.retired.pop_front() {
            idx
        } else {
            return None;
        };
        let gen = self.slots[idx as usize].gen;
        let id = ((gen as u32) << SLOT_BITS) | idx;
        self.slots[idx as usize].entry = Some(f(id));
        self.slots[idx as usize].live_index = self.live.len() as u32;
        self.live.push(idx);
        Some(id)
    }

    #[inline]
    pub fn get(&self, conn_id: u32) -> Option<&T> {
        let idx = conn_slot(conn_id);
        let slot = self.slots.get(idx)?;
        if u32::from(slot.gen) != (conn_id >> SLOT_BITS) {
            return None;
        }
        slot.entry.as_ref()
    }

    #[inline]
    pub fn get_mut(&mut self, conn_id: u32) -> Option<&mut T> {
        let idx = conn_slot(conn_id);
        let slot = self.slots.get_mut(idx)?;
        if u32::from(slot.gen) != (conn_id >> SLOT_BITS) {
            return None;
        }
        slot.entry.as_mut()
    }

    #[inline]
    pub fn remove(&mut self, conn_id: u32) -> Option<T> {
        let idx = conn_slot(conn_id);
        let slot = self.slots.get_mut(idx)?;
        if u32::from(slot.gen) != (conn_id >> SLOT_BITS) {
            return None;
        }
        let val = slot.entry.take()?;
        let retired = slot.gen >= MAX_GEN;
        slot.gen = if retired { 1 } else { slot.gen + 1 };
        let live_index = slot.live_index as usize;
        self.live.swap_remove(live_index);
        if let Some(&moved) = self.live.get(live_index) {
            self.slots[moved as usize].live_index = live_index as u32;
        }
        if retired {
            self.retired.push_back(idx as u32);
        } else {
            self.free.push(idx as u32);
        }
        Some(val)
    }

    #[inline]
    pub fn iter(&self) -> impl Iterator<Item = (u32, &T)> {
        self.live.iter().filter_map(|&idx| {
            let slot = self.slots.get(idx as usize)?;
            let value = slot.entry.as_ref()?;
            Some((((slot.gen as u32) << SLOT_BITS) | idx, value))
        })
    }

    pub fn drain(&mut self) -> Vec<T> {
        let mut out = Vec::with_capacity(self.live.len());
        for idx in self.live.drain(..) {
            let slot = &mut self.slots[idx as usize];
            if let Some(val) = slot.entry.take() {
                if slot.gen >= MAX_GEN {
                    slot.gen = 1;
                    self.retired.push_back(idx);
                } else {
                    slot.gen += 1;
                    self.free.push(idx);
                }
                out.push(val);
            }
        }
        out
    }
}

pub(crate) trait HasConnCore {
    fn core(&self) -> &ConnCore;
    fn core_mut(&mut self) -> &mut ConnCore;
}

impl HasConnCore for ConnCore {
    #[inline]
    fn core(&self) -> &ConnCore {
        self
    }

    #[inline]
    fn core_mut(&mut self) -> &mut ConnCore {
        self
    }
}

impl<T: HasConnCore> ConnSlab<T> {
    #[inline]
    pub fn remote_addr(&self, conn_id: u32) -> Option<String> {
        self.get(conn_id).map(|c| c.core().remote_addr())
    }

    #[inline]
    pub fn has_read_ended(&self, conn_id: u32) -> bool {
        self.get(conn_id).is_some_and(|c| c.core().has_read_ended())
    }

    #[inline]
    pub fn alpn_protocol(&self, conn_id: u32) -> Option<Vec<u8>> {
        self.get(conn_id).and_then(|c| c.core().alpn_protocol())
    }

    #[inline]
    pub fn peer_certs_der(&self, conn_id: u32) -> Option<Vec<Vec<u8>>> {
        self.get(conn_id).and_then(|c| c.core().peer_certs_der())
    }

    #[inline]
    pub fn cork_begin(&mut self, conn_id: u32) -> bool {
        let Some(conn) = self.get_mut(conn_id) else {
            return false;
        };
        let core = conn.core_mut();
        core.cork_depth = core.cork_depth.saturating_add(1);
        true
    }

    #[inline]
    pub fn close_within(&mut self, conn_id: u32, at: Instant) {
        if let Some(conn) = self.get_mut(conn_id) {
            conn.core_mut().close_deadline = Some(at);
        }
    }

    #[inline]
    pub fn any_queued(&self, deferred: &DeferredBuf) -> bool {
        !deferred.bytes.is_empty() || self.iter().any(|(_, c)| c.core().queued_bytes() > 0)
    }

    #[inline]
    pub fn queued_bytes_for(
        &self,
        conn_id: u32,
        dispatching: Option<u32>,
        deferred: &DeferredBuf,
        include_corked: bool,
    ) -> usize {
        let def_len = if dispatching == Some(conn_id) {
            deferred.bytes.len()
        } else {
            0
        };
        self.get(conn_id).map_or(def_len, |c| {
            c.core()
                .queued_output(def_len, deferred.backpressured, include_corked)
        })
    }

    pub fn run_timeout_sweep(
        &mut self,
        now: Instant,
        cfg: SocketConfig,
        callbacks: Option<&mut (dyn UvCallbacks + 'static)>,
        mut on_ping_flush: impl FnMut(&mut T, u32, FlushAction) -> bool,
    ) -> (Vec<u32>, Vec<(u32, Vec<u8>)>) {
        let sweep = collect_timeouts(
            self.iter().map(|(id, c)| (id, c.core())),
            now,
            cfg,
            callbacks,
        );
        let max_write = write_buf_limit(cfg);
        let mut close = sweep.close;
        for id in sweep.ping {
            if let Some(conn) = self.get_mut(id) {
                let fa = conn.core_mut().send_ws_ping(now, max_write);
                if fa == FlushAction::Close || !on_ping_flush(conn, id, fa) {
                    close.push(id);
                }
            }
        }
        (close, sweep.replies)
    }
}

#[inline]
pub(crate) fn epoch_millis() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as u64)
}

/// Loop-synchronized clock built on `uv_now()` so I/O hot paths avoid `clock_gettime` syscalls.
pub(crate) struct LoopClock {
    last_uv_ms: u64,
    last_instant: Instant,
    base_uv_ms: u64,
    base_wall_ms: u64,
    last_date_sec: u64,
    last_sweep_ms: u64,
    resync_ticks: u32,
    date_lease: Option<ClockLeaseGuard>,
}

impl LoopClock {
    pub fn new(uv_ms: u64) -> Self {
        let lease = ClockLeaseGuard::new();
        let wall_ms = epoch_millis();
        let sec = wall_ms / 1000;
        date::set_cached_secs(sec);
        Self {
            last_uv_ms: uv_ms,
            last_instant: Instant::now(),
            base_uv_ms: uv_ms,
            base_wall_ms: wall_ms,
            last_date_sec: sec,
            last_sweep_ms: uv_ms,
            resync_ticks: 0,
            date_lease: Some(lease),
        }
    }

    #[inline]
    pub fn tick(&mut self, uv_ms: u64) -> Instant {
        if uv_ms > self.last_uv_ms {
            let delta = uv_ms - self.last_uv_ms;
            self.last_uv_ms = uv_ms;
            self.last_instant += Duration::from_millis(delta);
            let wall_ms = self
                .base_wall_ms
                .saturating_add(uv_ms.saturating_sub(self.base_uv_ms));
            let sec = wall_ms / 1000;
            if sec != self.last_date_sec {
                self.last_date_sec = sec;
                date::set_cached_secs(sec);
            }
        }
        self.last_instant
    }

    #[inline]
    pub fn now(&self) -> Instant {
        self.last_instant
    }

    pub fn on_timer_tick(&mut self, uv_ms: u64) -> bool {
        self.tick(uv_ms);
        self.resync_ticks = self.resync_ticks.wrapping_add(1);
        if self.resync_ticks >= 8 {
            self.resync_ticks = 0;
            let wall_ms = epoch_millis();
            self.base_uv_ms = uv_ms;
            self.base_wall_ms = wall_ms;
            self.last_instant = Instant::now();
            self.last_uv_ms = uv_ms;
            let sec = wall_ms / 1000;
            if sec != self.last_date_sec {
                self.last_date_sec = sec;
                date::set_cached_secs(sec);
            }
        }
        if uv_ms.saturating_sub(self.last_sweep_ms) >= IDLE_SWEEP_INTERVAL_MS {
            self.last_sweep_ms = uv_ms;
            true
        } else {
            false
        }
    }

    pub fn release_date_lease(&mut self) {
        self.date_lease = None;
    }
}

/// Buffers kept per thread for bodies that span several reads, so a stream of uploads does not map,
/// fault in and unmap a fresh region for every request (a buffer shrunk to scratch size and regrown
/// is exactly that cycle).
#[derive(Default)]
struct BodyBufs {
    bufs: Vec<Vec<u8>>,
    bytes: usize,
}

pub(super) const BODY_BUF_MAX: usize = 1024 * 1024;
pub(super) const BODY_BUFS_MAX_BYTES: usize = 16 * 1024 * 1024;

thread_local! {
    static BODY_BUFS: std::cell::RefCell<BodyBufs> = std::cell::RefCell::new(BodyBufs::default());
}

/// Park an emptied buffer for the next large body, or hand it back when the pool is full or the
/// buffer is too large to be worth keeping.
pub(crate) fn stash_body_buf(mut buf: Vec<u8>) -> Result<(), Vec<u8>> {
    let cap = buf.capacity();
    if cap > BODY_BUF_MAX {
        return Err(buf);
    }
    BODY_BUFS.with(|pool| {
        let mut pool = pool.borrow_mut();
        if pool.bytes + cap > BODY_BUFS_MAX_BYTES {
            return Err(std::mem::take(&mut buf));
        }
        pool.bytes += cap;
        buf.clear();
        pool.bufs.push(buf);
        Ok(())
    })
}

pub(crate) fn take_body_buf() -> Option<Vec<u8>> {
    BODY_BUFS.with(|pool| {
        let mut pool = pool.borrow_mut();
        let buf = pool.bufs.pop()?;
        pool.bytes -= buf.capacity();
        Some(buf)
    })
}

pub(crate) fn alloc_read_scratch() -> Vec<MaybeUninit<u8>> {
    let mut v = Vec::with_capacity(READ_SCRATCH_SIZE);
    // SAFETY: `MaybeUninit<u8>` requires no initialization; callers only read indices written by `recv`.
    unsafe { v.set_len(READ_SCRATCH_SIZE) };
    v
}

#[inline]
pub(crate) fn ensure_read_scratch(scratch: &mut Vec<MaybeUninit<u8>>) {
    if scratch.len() < READ_SCRATCH_SIZE {
        scratch.reserve(READ_SCRATCH_SIZE - scratch.len());
        // SAFETY: elements remain `MaybeUninit<u8>`.
        unsafe { scratch.set_len(READ_SCRATCH_SIZE) };
    }
}
