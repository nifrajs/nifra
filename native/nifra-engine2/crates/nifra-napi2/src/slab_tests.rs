use super::*;

fn req() -> PendingReq {
    PendingReq {
        conn_id: 1,
        keep_alive: true,
        raw_head: HeadStorage::Owned(Vec::new()),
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

#[test]
fn staged_output_precedes_the_response_it_was_staged_ahead_of() {
    let mut conn = ConnH1State::new(1);
    conn.preface.extend_from_slice(b"earlier;");
    let mut upgrade = Vec::new();
    conn.take_preface_into(&mut upgrade);
    upgrade.extend_from_slice(b"101");
    assert_eq!(upgrade, b"earlier;101");
    assert!(conn.preface.is_empty(), "a preface is written once");

    conn.preface.extend_from_slice(b"earlier;");
    let mut response = b"200".to_vec();
    conn.prepend_preface(&mut response);
    assert_eq!(response, b"earlier;200");
    assert!(conn.preface.is_empty());
}
