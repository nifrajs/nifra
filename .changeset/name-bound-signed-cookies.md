---
"@nifrajs/core": minor
---

Add `signCookie(name, value, secret)` and `unsignCookie(name, signed, secret)`. The signature covers the cookie name, so a value signed for one cookie does not verify as another that shares the secret. `signValue` and `unsignValue` are unchanged.
