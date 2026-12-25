---
"@nifrajs/kit": minor
"@nifrajs/core": patch
"@nifrajs/middleware": patch
"@nifrajs/node": patch
"@nifrajs/deno": patch
---

`parseByteRange`, the logger (`jsonLogger`, `redactLogFields`), `attachCapabilityJournal`,
`routeTemplateOf` and the admission types now live in `@nifrajs/kit`; `@nifrajs/core` re-exports them
from the same paths. `@nifrajs/middleware` imports them from kit.
