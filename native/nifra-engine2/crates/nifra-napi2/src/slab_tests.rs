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

#[test]
fn a_spent_pending_slot_is_retired_so_a_held_request_id_never_names_another_request() {
    let mut slab = PendingSlab::with_capacity(2);
    let mut seen = std::collections::HashSet::new();
    let mut spent_id = 0;
    for _ in 0..usize::from(REQ_MAX_GEN) {
        let id = slab.insert(req()).expect("slot available");
        assert_eq!(
            id & REQ_SLOT_MASK,
            0,
            "the same slot is reused while it can be"
        );
        assert_ne!(id, 0);
        assert!(seen.insert(id), "an id was handed out twice");
        spent_id = id;
        assert!(slab.remove(id).is_some());
    }
    assert_eq!((spent_id >> REQ_SLOT_BITS) as u16, REQ_MAX_GEN);

    let next = slab.insert(req()).expect("another slot is available");
    assert_ne!(
        next & REQ_SLOT_MASK,
        0,
        "the spent slot is not handed out again"
    );
    assert!(seen.insert(next));
    assert!(
        slab.get(spent_id).is_none(),
        "the id a queue still holds stays invalid"
    );
    assert!(slab.remove(spent_id).is_none());
}

#[test]
fn retired_pending_slots_are_taken_back_oldest_first_when_the_id_space_is_used_up() {
    let mut slab = PendingSlab::with_capacity(REQ_MAX_SLOTS);
    for _ in 0..REQ_MAX_SLOTS {
        slab.insert(req()).expect("slot available");
    }
    assert!(slab.insert(req()).is_none(), "nothing is free or retired");
    for idx in [9usize, 4] {
        slab.slots[idx].gen = REQ_MAX_GEN;
        let spent = (u32::from(REQ_MAX_GEN) << REQ_SLOT_BITS) | idx as u32;
        assert!(slab.remove(spent).is_some());
    }
    let first = slab.insert(req()).expect("the oldest retired slot");
    let second = slab.insert(req()).expect("the next one");
    assert_eq!((first & REQ_SLOT_MASK, second & REQ_SLOT_MASK), (9, 4));
    assert_eq!((first >> REQ_SLOT_BITS, second >> REQ_SLOT_BITS), (1, 1));
    assert!(slab.insert(req()).is_none());
}
