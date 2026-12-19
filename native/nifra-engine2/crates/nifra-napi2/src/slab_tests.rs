use super::*;

fn req() -> PendingReq {
    PendingReq {
        conn_id: 1,
        keep_alive: true,
        raw_head: HeadStorage::Owned(Box::new([])),
        cold: None,
    }
}

#[test]
fn pending_slab_refuses_instead_of_aliasing_ids_past_capacity() {
    let mut slab = PendingSlab::with_capacity(16);
    let mut ids = Vec::with_capacity(REQ_MAX_SLOTS);
    for _ in 0..REQ_MAX_SLOTS {
        ids.push(slab.insert(req()).expect("slot available"));
    }
    assert!(slab.insert(req()).is_none(), "slab must refuse once full");
    let unique: std::collections::HashSet<u32> = ids.iter().copied().collect();
    assert_eq!(unique.len(), REQ_MAX_SLOTS, "every id is distinct");
    let first = ids[0];
    assert!(slab.remove(first).is_some());
    let reused = slab.insert(req()).expect("freed slot is reusable");
    assert_ne!(reused, first, "a reused slot gets a new generation");
    assert!(slab.get(first).is_none(), "stale id no longer resolves");
}
