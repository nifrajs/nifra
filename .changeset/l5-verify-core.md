---
"@nifrajs/verify-core": minor
"@nifrajs/middleware": patch
---

Add `@nifrajs/verify-core`: a verifiable TypeScript subset checker, Z3 SMT policy, contract and
equivalence proofs, state-machine, predictive-UI and saga model checkers, and signed proof
certificates. Also fix `cors()` rejecting `"*"` inside origin arrays when `credentials: true`, and
`rangeResponse()` ignoring an HTTP-date `If-Range` when `ETag` is also set.
