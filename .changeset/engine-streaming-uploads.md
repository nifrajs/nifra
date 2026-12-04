---
"@nifrajs/node-engine": patch
---

Fix `engine.streamRequestBodies` and HTTP/2 memory limits.

- `c.req.text()`, `json()`, `arrayBuffer()`, `bytes()`, `blob()` and `formData()` return the whole
  body when it arrives after the request head. They could return an empty body, or never settle.
- A streamed HTTP/1.1 upload is held to `requestTimeoutMs`.
- The request's own body readers hold at most `maxBodySize` where no route limit applies, and answer
  413 past it. Reading `req.body` has no such cap.
- An HTTP/2 stream whose peer sends past its flow-control window while reading is paused is reset
  with `FLOW_CONTROL_ERROR`.
- WebSocket replies queued behind a closed HTTP/2 window stop at `maxSendBuffer`, and the stream is
  reset.
- Nothing sent after a request that ends its connection reaches a handler, including after a
  streamed body.
- An HTTP/1.0 request with `Transfer-Encoding` ends its connection, and header values that frame a
  request are trimmed of spaces and tabs only.

On Linux with the `epoll` transport, a read paused for backpressure (a streamed body, a CONNECT tunnel or a WebSocket) now resumes instead of stalling.

Response header values are written as latin-1, one byte per character, as request headers are read and as Bun and Deno write them. A value such as `café` was written as UTF-8, so an echoed header came back changed. Characters above U+00FF are refused, now also in informational responses and trailers.
