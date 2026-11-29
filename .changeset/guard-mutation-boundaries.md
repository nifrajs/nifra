---
"@nifrajs/cli": patch
"@nifrajs/core": patch
"@nifrajs/web": patch
---

Reject malformed origins when checking requests without a body schema. Share route-scanning logic for HTTP and WebSocket registrations, and derive common Vite server build options from the Bun build contract.
