---
"@nifrajs/node-engine": patch
---

Fix Node compatibility, CONNECT tunnel and HTTP/2 WebSocket bugs:

- A rejected `async` Node handler or middleware now rejects the response instead of going unhandled.
- `fromNodeMiddleware` keeps a response whose head was committed before the chain ended, and keeps
  running middleware after the head is published.
- `req.socket.remoteAddress` is `undefined` when no peer is known, no longer `127.0.0.1`.
- A tunnel whose peer resets now emits `close`, whether or not what it sent was read.
- A CONNECT handler that returns partway through writing its own status line no longer has the engine's
  sent ahead of it. One that returns before writing any of it still gets the engine's at once.
- A rejecting non-native promise from a CONNECT or WebSocket handler is handled as a rejection.
- `socket.end()` on an HTTP/1.1 tunnel ends only the server's side; the peer's bytes still arrive. Over
  TLS it sends `close_notify`, and a peer that then goes quiet is dropped by the idle timeout.
- An HTTP/2 WebSocket frame split across DATA frames is reassembled.
- Node compatibility matches `node:http` where it did not: a request header named `constructor` is kept,
  a GET or HEAD body reaches `req`, `res` emits `close`, `setTimeout()` runs, and
  `req.socket.getPeerCertificate()` returns names as objects.
- With `compression` enabled (it is off by default), a client that sends `identity;q=0` is given a coding
  for small and non-compressible bodies too, or 406. Responses already encoded, marked `no-transform` or
  without a body are not negotiated. The unencoded small or non-compressible reply carries no
  `Vary: Accept-Encoding`; set `vary` on the response where a shared cache needs it.
- With `streamRequestBodies`, `c.req` still reads a body the framework has already read, and an
  over-limit read in a raw handler answers 413 instead of 500.
- With `streamRequestBodies`, taking a body's stream while it is being read no longer empties that read,
  and reading a body after it failed to arrive is an error, not an empty or short body.
