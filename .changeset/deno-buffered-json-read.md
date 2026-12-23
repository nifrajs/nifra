---
"@nifrajs/core": patch
"@nifrajs/kit": patch
---

Lower server CPU per JSON `POST` on Deno: a body that has fully arrived is read in one step through
Deno's buffered reader. A body still arriving is read with `text()` as before, and a leading byte
order mark is accepted either way.
