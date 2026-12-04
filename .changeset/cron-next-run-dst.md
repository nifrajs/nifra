---
"@nifrajs/cron": patch
---

`nextRun` steps in elapsed time, so across a DST change it no longer returns an instant before `from` or skips the repeated hour.
