---
"@nifrajs/a2a": patch
"@nifrajs/ag-ui": patch
"@nifrajs/agent": patch
"@nifrajs/cli": patch
---

Scope agent durable state stores by owner across agent, AG-UI, and A2A mounts (`scopeAgentStateStore` / `stateOwner`) and redact leaked secrets from MCP project child/worker execution errors (`redactProjectError`).
