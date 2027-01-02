---
"@nifrajs/agent": patch
"@nifrajs/middleware": patch
"@nifrajs/coding-agent": patch
"@nifrajs/jobs": patch
---

Fix seven ways work could run twice, stall or be lost:

- Concurrent resumes of one suspended agent step run its tool once; the others fail with `AgentResumeMismatchError`. A state store shared by several processes can implement the new optional `claim` to get the same across them.
- `idempotency()` no longer discards a successful response because one lease renewal failed; the store's `complete` decides whether the reservation still holds.
- `idempotency()` keeps the key of a request the server timed out, storing a 500 `idempotency_outcome_unknown`, instead of freeing it while the handler still runs.
- `FileSessionStore` keeps an entry appended after a write cut short, and no longer restarts the sequence after a very long last entry.
- A job retried before the reply to `retry` arrives starts its next attempt at once instead of after a full lease.
- `ApprovalManager` drops an approval whose `onRequired` failed, so it cannot be approved later.
- The run dispatch store takes over jobs a previous process left in its `JobStore` instead of failing every `lease` call.
