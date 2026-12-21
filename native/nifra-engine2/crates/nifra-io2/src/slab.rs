//! O(1) generational connection slab for `nifra-io2`.

pub const SLOT_BITS: u32 = 18;
pub const SLOT_MASK: u32 = (1 << SLOT_BITS) - 1;
const MAX_SLOTS: usize = 1 << SLOT_BITS;
const MAX_GEN: u16 = 4095;

struct SlabSlot<T> {
    gen: u16,
    value: Option<T>,
}

/// O(1) generational connection slab.
pub struct ConnSlab<T> {
    slots: Vec<SlabSlot<T>>,
    free: Vec<u32>,
    active: usize,
}

impl<T> ConnSlab<T> {
    pub fn with_capacity(cap: usize) -> Self {
        Self {
            slots: Vec::with_capacity(cap),
            free: Vec::with_capacity(cap),
            active: 0,
        }
    }

    #[inline]
    pub fn len(&self) -> usize {
        self.active
    }

    #[inline]
    pub fn is_empty(&self) -> bool {
        self.active == 0
    }

    pub fn insert(&mut self, value: T) -> Option<u32> {
        let idx = if let Some(idx) = self.free.pop() {
            idx as usize
        } else {
            if self.slots.len() >= MAX_SLOTS {
                return None;
            }
            let idx = self.slots.len();
            self.slots.push(SlabSlot {
                gen: 1,
                value: None,
            });
            idx
        };
        let slot = &mut self.slots[idx];
        slot.value = Some(value);
        self.active += 1;
        Some(((u32::from(slot.gen)) << SLOT_BITS) | (idx as u32))
    }

    #[inline]
    pub fn get_mut(&mut self, conn_id: u32) -> Option<&mut T> {
        let idx = (conn_id & SLOT_MASK) as usize;
        let gen = (conn_id >> SLOT_BITS) as u16;
        let slot = self.slots.get_mut(idx)?;
        if slot.gen == gen {
            slot.value.as_mut()
        } else {
            None
        }
    }

    pub fn remove(&mut self, conn_id: u32) -> Option<T> {
        let idx = (conn_id & SLOT_MASK) as usize;
        let gen = (conn_id >> SLOT_BITS) as u16;
        let slot = self.slots.get_mut(idx)?;
        if slot.gen != gen {
            return None;
        }
        let val = slot.value.take()?;
        slot.gen = if slot.gen >= MAX_GEN { 1 } else { slot.gen + 1 };
        self.free.push(idx as u32);
        self.active -= 1;
        Some(val)
    }

    pub fn drain_all(&mut self) -> Vec<(u32, T)> {
        let mut out = Vec::with_capacity(self.active);
        for (idx, slot) in self.slots.iter_mut().enumerate() {
            if let Some(val) = slot.value.take() {
                let id = ((u32::from(slot.gen)) << SLOT_BITS) | (idx as u32);
                slot.gen = if slot.gen >= MAX_GEN { 1 } else { slot.gen + 1 };
                self.free.push(idx as u32);
                out.push((id, val));
            }
        }
        self.active = 0;
        out
    }

    pub fn any(&self, pred: impl FnMut(&T) -> bool) -> bool {
        self.slots.iter().filter_map(|s| s.value.as_ref()).any(pred)
    }

    pub fn iter(&self) -> impl Iterator<Item = (u32, &T)> {
        self.slots.iter().enumerate().filter_map(|(idx, s)| {
            let val = s.value.as_ref()?;
            let id = ((u32::from(s.gen)) << SLOT_BITS) | (idx as u32);
            Some((id, val))
        })
    }

    pub fn iter_mut(&mut self) -> impl Iterator<Item = (u32, &mut T)> {
        self.slots.iter_mut().enumerate().filter_map(|(idx, s)| {
            let val = s.value.as_mut()?;
            let id = ((u32::from(s.gen)) << SLOT_BITS) | (idx as u32);
            Some((id, val))
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn slab_rejects_stale_generation_ids() {
        let mut slab = ConnSlab::with_capacity(4);
        let id1 = slab.insert(10u32).unwrap();
        assert_eq!(slab.remove(id1), Some(10));
        let id2 = slab.insert(20u32).unwrap();
        assert_ne!(id1, id2);
        assert!(slab.get_mut(id1).is_none());
        assert_eq!(slab.get_mut(id2).copied(), Some(20));
    }

    #[test]
    fn conn_slab_wraps_generation_and_recycles_slot_past_max_gen() {
        let mut slab = ConnSlab::with_capacity(2);
        let mut last_id = 0;
        for _ in 0..usize::from(MAX_GEN) {
            let id = slab.insert(1u32).expect("slot must stay reusable");
            assert_eq!(id & SLOT_MASK, 0, "slot 0 must be recycled");
            last_id = id;
            assert_eq!(slab.remove(id), Some(1));
        }
        assert_eq!((last_id >> SLOT_BITS) as u16, MAX_GEN);

        let wrapped = slab
            .insert(2u32)
            .expect("slot 0 must wrap generation instead of retiring");
        assert_eq!(wrapped & SLOT_MASK, 0);
        assert_eq!((wrapped >> SLOT_BITS) as u16, 1);
        assert_eq!(slab.get_mut(wrapped).copied(), Some(2));
    }
}
