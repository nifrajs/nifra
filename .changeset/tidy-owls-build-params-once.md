---
"@nifrajs/kit": patch
---

The router builds a matched route's `params` once, after the match, instead of filling the keys with placeholders first. Lookups for routes with several params do less work.
