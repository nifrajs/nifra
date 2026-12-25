---
"@nifrajs/node-engine": patch
---

Replies on a pipelined HTTP/1.1 connection leave in request order when the engine calls into JavaScript part-way through a read, including a pending `100 Continue`. The epoll transport now orders connections by CPU only with `NIFRA_EPOLL_CPU_ORDER=1`.
