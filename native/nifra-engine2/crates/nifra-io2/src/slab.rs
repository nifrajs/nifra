//! O(1) generational connection slab for `nifra-io2`.

use std::collections::VecDeque;

pub const SLOT_BITS: u32 = 18;
pub const SLOT_MASK: u32 = (1 << SLOT_BITS) - 1;
const MAX_SLOTS: usize = 1 << SLOT_BITS;
const MAX_GEN: u16 = 4095;

struct SlabSlot<T> {
    gen: u16,
    value: Option<T>,
}

/// O(1) generational connection slab.
///
/// A slot whose generation is spent is retired, never recycled, so an id that has been handed out
/// cannot name a later connection while any other slot can still be used. Only when every
/// addressable slot is live or retired is the one retired longest ago taken back, with its
/// generation restarted: an id then repeats only after the whole id space has been used up.
pub struct ConnSlab<T> {
    slots: Vec<SlabSlot<T>>,
    free: Vec<u32>,
    retired: VecDeque<u32>,
    active: usize,
}

impl<T> ConnSlab<T> {
    pub fn with_capacity(cap: usize) -> Self {
        Self {
            slots: Vec::with_capacity(cap),
            free: Vec::with_capacity(cap),
            retired: VecDeque::new(),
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
        } else if self.slots.len() < MAX_SLOTS {
            let idx = self.slots.len();
            self.slots.push(SlabSlot {
                gen: 1,
                value: None,
            });
            idx
        } else {
            let idx = self.retired.pop_front()? as usize;
            self.slots[idx].gen = 1;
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
        self.release(idx);
        self.active -= 1;
        Some(val)
    }

    pub fn drain_all(&mut self) -> Vec<(u32, T)> {
        let mut out = Vec::with_capacity(self.active);
        let mut released = Vec::with_capacity(self.active);
        for (idx, slot) in self.slots.iter_mut().enumerate() {
            if let Some(val) = slot.value.take() {
                let id = ((u32::from(slot.gen)) << SLOT_BITS) | (idx as u32);
                out.push((id, val));
                released.push(idx as u32);
            }
        }
        for idx in released {
            self.release(idx as usize);
        }
        self.active = 0;
        out
    }

    /// Return an emptied slot: recyclable with a newer generation, or retired once spent.
    #[inline]
    fn release(&mut self, idx: usize) {
        let slot = &mut self.slots[idx];
        if slot.gen < MAX_GEN {
            slot.gen += 1;
            self.free.push(idx as u32);
        } else {
            self.retired.push_back(idx as u32);
        }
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
    fn a_spent_slot_is_retired_and_its_ids_never_name_another_connection() {
        let mut slab = ConnSlab::with_capacity(2);
        let mut seen = std::collections::HashSet::new();
        let mut spent_id = 0;
        for _ in 0..usize::from(MAX_GEN) {
            let id = slab.insert(1u32).expect("slot");
            assert_eq!(id & SLOT_MASK, 0, "the same slot is reused while it can be");
            assert!(seen.insert(id), "an id was handed out twice");
            spent_id = id;
            assert_eq!(slab.remove(id), Some(1));
        }
        assert_eq!((spent_id >> SLOT_BITS) as u16, MAX_GEN);

        let next = slab.insert(2u32).expect("another slot is still available");
        assert_ne!(
            next & SLOT_MASK,
            0,
            "the spent slot is not handed out again"
        );
        assert!(seen.insert(next));
        assert!(slab.get_mut(spent_id).is_none(), "a spent id stays invalid");
    }

    #[test]
    fn retired_slots_are_taken_back_oldest_first_only_when_the_id_space_is_used_up() {
        let mut slab = ConnSlab::with_capacity(MAX_SLOTS);
        let ids: Vec<u32> = (0..MAX_SLOTS)
            .map(|i| slab.insert(i as u32).expect("slot"))
            .collect();
        assert!(slab.insert(0).is_none(), "nothing is free or retired");

        for idx in [7usize, 3] {
            slab.slots[idx].gen = MAX_GEN;
            let spent = (u32::from(MAX_GEN) << SLOT_BITS) | idx as u32;
            assert_eq!(slab.remove(spent), Some(idx as u32));
        }
        let first = slab
            .insert(70)
            .expect("the oldest retired slot is reclaimed");
        let second = slab.insert(30).expect("then the next one");
        assert_eq!((first & SLOT_MASK, second & SLOT_MASK), (7, 3));
        assert_eq!((first >> SLOT_BITS, second >> SLOT_BITS), (1, 1));
        assert!(slab.insert(0).is_none());
        assert_eq!(slab.get_mut(first).copied(), Some(70));
        assert!(slab.get_mut(ids[7]).is_some(), "an id from the new epoch");
    }
}
