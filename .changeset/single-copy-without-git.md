---
"@nifrajs/core": patch
---

Single-copy resolution reaches dependencies hoisted to a linked workspace's root when there is no
`.git` directory, as in a container image. The nearest ancestor declaring `workspaces` bounds the
lookup.
