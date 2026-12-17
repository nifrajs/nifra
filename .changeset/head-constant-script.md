---
"@nifrajs/web": minor
---

A route or layout `meta` can declare `constantScript: [{ content }]`: an inline script with a fixed body, such as a theme bootstrap that sets a class before first paint. It carries no nonce and the `createCspPolicy` header lists its sha256, so the document stays identical for every visitor. A partially prerendered shell's header lists them too, resolved from the route's `meta` and never read back from the shell's bytes. A body that would close the element (`</script`, `<!--`) or a policy holding more than 32 distinct bodies is refused.
