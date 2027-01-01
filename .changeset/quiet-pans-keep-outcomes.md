---
"@nifrajs/coding-agent": patch
"@nifrajs/core": patch
"@nifrajs/agent-protocol": patch
---

- A run paused during its last layer stays `paused` until `resume()` or `cancel()`, instead of finishing as `succeeded`.
- The durable effect journal's `failed()` now refuses a record that is already `committed`, `failed` or `unknown`, so a lost commit acknowledgement leaves the effect `committed`.
- A saga step whose commit acknowledgement was lost stays `committed`, so the saga compensates instead of stopping at `manual-review`.
- `BOUNDARY_COMMANDS` includes `accept` and `decline`.
