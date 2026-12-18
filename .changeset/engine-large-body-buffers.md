---
"@nifrajs/node-engine": patch
---

A request body that spans several reads is received straight into its buffer, and that buffer is kept for the next large body instead of being shrunk to scratch size and regrown, which mapped and faulted in a fresh region for every upload.
