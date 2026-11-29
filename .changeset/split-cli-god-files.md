---
"@nifrajs/cli": patch
"@nifrajs/coding-agent": patch
"@nifrajs/core": patch
"@nifrajs/i18n": patch
---

Internal cleanup with no behavior change to routes: split the largest CLI modules, build project evidence without temporary spread objects, share the in-memory evidence store with the file store (a `FileEvidenceStore` is now also an `instanceof MemoryEvidenceStore`), and compare duplicate cookie names without slicing each one.
