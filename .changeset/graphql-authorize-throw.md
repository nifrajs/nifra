---
"@nifrajs/graphql": patch
---

An `authorize` hook that throws answers a masked `500` GraphQL envelope instead of rejecting. The cause reaches `formatError` as `originalError`, and a thrown `Response` is sent as is. The error is logged with `console.error`, as is one thrown by `authorize` or `onConnect` while admitting a subscription socket.
