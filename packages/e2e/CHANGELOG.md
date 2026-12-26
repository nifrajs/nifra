# @nifrajs/e2e

## 5.22.0

### Patch Changes

- Updated dependencies [036ec64]
- Updated dependencies [193bf37]
- Updated dependencies [4b12731]
- Updated dependencies [ea12580]
- Updated dependencies [a5e4d38]
- Updated dependencies [cdeea12]
  - @nifrajs/core@5.22.0
  - @nifrajs/node@5.22.0
  - @nifrajs/testing@5.22.0

## 5.21.0

### Patch Changes

- Updated dependencies [e422a47]
- Updated dependencies [bc1f9fd]
- Updated dependencies [f3069ac]
- Updated dependencies [98526da]
- Updated dependencies [eeb9e00]
- Updated dependencies [11c0754]
- Updated dependencies [532f1e1]
- Updated dependencies [889b840]
- Updated dependencies [7cc6ec3]
  - @nifrajs/core@5.21.0
  - @nifrajs/testing@5.21.0
  - @nifrajs/node@5.21.0

## 5.20.0

### Minor Changes

- 84f5670: Add `nifra browse` and the `nifra_browse` MCP tool: build the app, serve it on a loopback port, run `goto`/`tap`/`fill`/`press`/`expect` steps in a real browser and report the page, browser errors and server errors, with no dev server. `playwrightEngine({ onProblem })` reports console errors, uncaught errors, failed requests and 4xx/5xx answers.

### Patch Changes

- Updated dependencies [59783af]
- Updated dependencies [5a62dab]
- Updated dependencies [c4eab72]
- Updated dependencies [725b079]
- Updated dependencies [c4eab72]
- Updated dependencies [4a149f1]
  - @nifrajs/node@5.20.0
  - @nifrajs/testing@5.20.0
  - @nifrajs/core@5.20.0

## 5.19.0

### Patch Changes

- Updated dependencies [15e8c22]
- Updated dependencies [34342fd]
- Updated dependencies [a6a912a]
- Updated dependencies [14f6b4a]
  - @nifrajs/core@5.19.0
  - @nifrajs/node@5.19.0
  - @nifrajs/testing@5.19.0

## 5.18.1

### Patch Changes

- Updated dependencies [6566eb8]
  - @nifrajs/core@5.18.1
  - @nifrajs/testing@5.18.1
  - @nifrajs/node@5.18.1

## 5.18.0

### Patch Changes

- Updated dependencies [f1e842e]
- Updated dependencies [36e5760]
- Updated dependencies [b54a11d]
- Updated dependencies [0bb38ba]
- Updated dependencies [833fc80]
- Updated dependencies [833fc80]
- Updated dependencies [833fc80]
- Updated dependencies [62743d9]
- Updated dependencies [0d64af8]
- Updated dependencies [24fef16]
- Updated dependencies [233d58a]
- Updated dependencies [c87a1db]
- Updated dependencies [b7c4eca]
- Updated dependencies [800b3f7]
- Updated dependencies [0d6ac7f]
- Updated dependencies [1d693f4]
- Updated dependencies [d807ad7]
  - @nifrajs/core@5.18.0
  - @nifrajs/node@5.18.0
  - @nifrajs/testing@5.18.0

## 5.17.0

### Patch Changes

- Updated dependencies [a6d0e89]
  - @nifrajs/core@5.17.0
  - @nifrajs/testing@5.17.0
  - @nifrajs/node@5.17.0

## 5.16.0

### Patch Changes

- Updated dependencies [50718d5]
- Updated dependencies [50718d5]
- Updated dependencies [50718d5]
- Updated dependencies [0d6faf6]
- Updated dependencies [2096f4c]
  - @nifrajs/core@5.16.0
  - @nifrajs/node@5.16.0
  - @nifrajs/testing@5.16.0

## 5.15.1

### Patch Changes

- @nifrajs/core@5.15.1
  - @nifrajs/node@5.15.1
  - @nifrajs/testing@5.15.1

## 5.15.0

### Patch Changes

- Updated dependencies [d3d7b35]
- Updated dependencies [e24956f]
- Updated dependencies [5dfb947]
- Updated dependencies [1d956e6]
  - @nifrajs/core@5.15.0
  - @nifrajs/testing@5.15.0
  - @nifrajs/node@5.15.0

## 5.14.0

### Patch Changes

- ec5ac0d: No behavior change for consumers. Tooling moves to Biome 2.6; `@nifrajs/web` now throws a named error, not a bare TypeError, if an error render is asked for an `_error` module its manifest does not list.
- Updated dependencies [b87c76c]
- Updated dependencies [afba797]
- Updated dependencies [b8e98c0]
- Updated dependencies [b1ae79d]
- Updated dependencies [ae57f24]
  - @nifrajs/core@5.14.0
  - @nifrajs/node@5.14.0
  - @nifrajs/testing@5.14.0

## 5.13.0

### Minor Changes

- 2e7a043: Add `@nifrajs/e2e`: browser end-to-end tests for Nifra apps. `e2e(app)` serves the app on an ephemeral port and drives it through a browser engine (Playwright by default, an in-memory engine at `@nifrajs/e2e/fake`). `open()` takes only paths the app declares and requires their `:params`. Locators (`getByRole`, `getByLabel`, `getByText`, `getByTestId`, `filter`) and retrying assertions (`toBeVisible`, `toHaveText`, `toHaveCount`, `toHaveURL` and more, each with `.not`) run in any test runner. On a page that loads a module script, actions wait for `data-nifra-hydrated`. `t.agent` adds goal-driven steps over a model you supply: `act`, `assert`, `waitFor` and `extract`, with call, action and time budgets, `Secret` params the model never reads, and a pruned page outline. A replay cache makes the second run of an `act` model-free: it is written only after a later check passes, replays only when each control still matches exactly, and hands off to the model from where it stopped. Modes are `read-write`, `read-only`, `strict` and `off`; `unique()` keeps run-varying data from missing.

### Patch Changes

- Updated dependencies [591f74e]
- Updated dependencies [b427443]
- Updated dependencies [3b39e39]
- Updated dependencies [16023e9]
- Updated dependencies [d75437b]
- Updated dependencies [9c8a464]
  - @nifrajs/core@5.13.0
  - @nifrajs/node@5.13.0
  - @nifrajs/testing@5.13.0

## 5.12.1

- Initial release: browser end-to-end tests for Nifra apps, with typed paths, locators, retrying assertions, agent steps and a replay cache.
