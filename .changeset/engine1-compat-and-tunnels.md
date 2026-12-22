---
"@nifrajs/node-engine": patch
---

Fix Node compatibility, CONNECT tunnel and HTTP/2 WebSocket bugs:

- A rejected `async` Node handler or middleware now rejects the response instead of going unhandled.
- `fromNodeMiddleware` keeps a response whose head was committed before the chain ended, and keeps
  running middleware after the head is published.
- `req.socket.remoteAddress` is `undefined` when no peer is known, no longer `127.0.0.1`.
- A tunnel whose peer resets now emits `close`.
- `socket.end()` on an HTTP/1.1 tunnel ends only the server's side; the peer's bytes still arrive.
- An HTTP/2 WebSocket frame split across DATA frames is reassembled.
