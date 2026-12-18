---
"@nifrajs/kit": patch
---

`capBodyBytes` keeps the capped request's `signal` tied to the source request's `signal`, for a source whose `signal` is a getter and not a field the platform copies.
