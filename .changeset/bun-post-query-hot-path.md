---
"@nifrajs/core": patch
---

Fix the unencoded `queryObjectOf` `try/catch` regression from PR #404 and reduce per-request overhead on Bun native `search`, flat JSON `proto-guard` sweeps, and fused `Response` returns.
