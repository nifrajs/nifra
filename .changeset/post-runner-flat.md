---
"@nifrajs/core": patch
---

Lower server CPU per POST on the body route: the synchronous path no longer sets up storage for its asynchronous branches.
