---
"@nifrajs/a2a": patch
"@nifrajs/ag-ui": patch
"@nifrajs/agent": patch
"@nifrajs/cli": patch
---

Add opt-in owner scoping for agent durable state across agent, AG-UI, and A2A mounts through `stateOwner`, which applies `scopeAgentStateStore`. Without `stateOwner`, the mounts use the unscoped store, as before. Enabling it keys each turn under its owner (`alice/run-1`), so a record already stored as `run-1` is not found until it is migrated; migrate records only once their owners are established.

Redact secrets from the errors MCP project commands, their input validation, `nifra_verify` and project child prompt requests return. `nifra_run` and `nifra_render` results are not covered.
