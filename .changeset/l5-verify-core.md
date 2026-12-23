---
"@nifrajs/verify-core": minor
"@nifrajs/middleware": patch
---

Add `@nifrajs/verify-core`: a verifiable TypeScript subset checker, Z3 SMT policy, contract and
equivalence proofs, state-machine, predictive-UI and saga model checkers, and signed proof
certificates.

`cors()` now throws for an origin array that contains `"*"` when `credentials: true`, as it already
did for the plain `"*"` origin. List the allowed origins instead.
