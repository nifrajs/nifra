---
"@nifrajs/proxy": minor
---

`x-http-method-override`, `x-method-override` and `x-http-method` are no longer forwarded upstream, so an upstream that honors them cannot run a different method than the one the proxy received. An upstream that needs one can be given a fixed value through the `headers` option.
