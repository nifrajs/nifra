---
"@nifrajs/node-engine": patch
---

A `Host` that no URL can be built on (`bad host`, `h:99999`, `999.999.999.999`) is answered 400 instead
of 500. This now applies to every route that reaches JavaScript, whether or not it reads the URL.
