---
"@nifrajs/cli": minor
"@nifrajs/e2e": minor
"create-nifra": patch
---

Add `nifra browse` and the `nifra_browse` MCP tool: build the app, serve it on a loopback port, run `goto`/`tap`/`fill`/`press`/`expect` steps in a real browser and report the page, browser errors and server errors, with no dev server. `playwrightEngine({ onProblem })` reports console errors, uncaught errors, failed requests and 4xx/5xx answers.
