---
"@nifrajs/node-engine": patch
---

Preserve repeated response trailer fields and `__proto__` trailer keys by normalizing them as `[name, value]` tuples internally.
