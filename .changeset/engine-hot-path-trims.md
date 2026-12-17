---
"@nifrajs/node-engine": patch
---

Fewer lookups and borrows per request on the HTTP/1 path: connection state is read once for plain traffic, headers the parser ignores are no longer checked for UTF-8, a batch of replies shares one clock reading, and an `application/json` content type is not decoded again.
