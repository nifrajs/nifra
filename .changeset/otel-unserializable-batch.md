---
"@nifrajs/otel": patch
---

An OTLP batch that cannot be serialized is dropped and reported to `onError`; `flush()` and `shutdown()` still settle.
