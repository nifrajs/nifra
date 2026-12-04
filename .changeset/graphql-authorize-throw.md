---
"@nifrajs/graphql": patch
---

An `authorize` hook that throws answers a `500` GraphQL envelope instead of rejecting. The default formatter masks the cause. `formatError` receives a thrown `Error` as `originalError`, and any other value as `originalError.cause`. A thrown `Response` is sent as is. The error is logged with `console.error`, as is one thrown by `authorize` or `onConnect` while admitting a subscription socket.
