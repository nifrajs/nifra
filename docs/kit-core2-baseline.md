# Kit extraction baseline

Fork `297a165011ff29576ed8335b270af3130b47db3e` on 2026-12-12. Phase 0 verified on 2026-12-13. The untouched fork passed the full suite on the CI pin after two local failures on Bun 1.4.5. See the recovery matrix below. Do not use local performance readings for layout decisions or public numbers. Compare on a matching CI CPU model.

## Local commands

Bun 1.4.5, macOS arm64, frozen install. Logs are local under `.git/phase0/`. A dash means timing was not captured. Durations include concurrent work and are for diagnostics only. Each mutation gate runs in its own clean copy of the fork.

| Command | Exit | Seconds | Local log |
|---|---:|---:|---|
| `bun install --frozen-lockfile` | 0 | - | `install.log` |
| `bun run build` | 0 | - | `build.log` |
| `bun run typecheck` | 0 | 27.70 | `typecheck.log` |
| `bun test packages/edge/test` | 0 | 0.06 | `edge.log` |
| `bun test packages/core/test` | 0 | 38.86 | `core.log` |
| `bun run check:security-invariants` | 0 | 0.02 | `check-security-invariants.log` |
| `bun run check:changesets` | 0 | 0.24 | `check-changesets.log` |
| `bun run check:anti-slop` | 0 | 3.22 | `check-anti-slop.log` |
| `bun run check:clones` | 0 | 1.87 | `check-clones.log` |
| `bun run check:public-boundary` | 0 | 0.38 | `check-public-boundary.log` |
| `bun run check:publish` | 0 | 80.82 | `check-publish.log` |
| `bun run check:cold-start` | 0 | 9.96 | `check-cold-start.log` |
| `bun run check:size` | 0 | 0.12 | `check-size.log` |
| `bun run check:core-performance` | 0 | 4.89 | `check-core-performance.log` |
| `bun run check:middleware-overhead` | 0 | 0.23 | `check-middleware-overhead.log` |
| `bun run check:output-guard` | 0 | 0.56 | `check-output-guard.log` |
| `bun run check:edge-startup` | 0 | 0.17 | `check-edge-startup.log` |
| `bun run check:release-tree` | 0 | 0.07 | `check-release-tree.log` |
| `bun run check:public-release-freshness` | 0 | 0.02 | `check-public-release-freshness.log` |
| `bun run check:agent-boundary` | 0 | 0.06 | `check-agent-boundary.log` |
| `bun run check:verification-parity` | 0 | 0.02 | `check-verification-parity.log` |
| `bun run check:public-manifest` | 0 | 0.03 | `check-public-manifest.log` |
| `bun run check:plugin` | 0 | 0.05 | `check-plugin.log` |
| `bun run check:openai-plugin` | 0 | 0.04 | `check-openai-plugin.log` |
| `bun run check:api` | 0 | 2.96 | `check-api.log` |
| `bun run check:cards` | 0 | 2.72 | `check-cards.log` |
| `bun run check:llms` | 0 | 0.51 | `check-llms.log` |
| `bun run check:node-outcome` | 0 | 0.08 | `check-node-outcome.log` |
| `bun run check:vendored` | 0 | 0.19 | `check-vendored.log` |
| `bun run check:sitemap` | 0 | 0.03 | `check-sitemap.log` |
| `bun run check:error-codes` | 0 | 0.68 | `check-error-codes.log` |
| `bun run check:errors-skill` | 0 | 0.03 | `check-errors-skill.log` |
| `bun run check:corpus` | 1 | 6.63 | `check-corpus.log` |
| `bun scripts/mutate.ts --target core-ledger --gate --bail` | 0 | 51.93 | `core-ledger.log` |
| `bun scripts/mutate.ts --target core-durable-execution --gate --bail` | 0 | 72.82 | `core-durable-execution.log` |
| `bun scripts/mutate.ts --target core-capabilities --gate --bail` | 0 | 88.31 | `core-capabilities.log` |
| `bun run test` | 1 | 317.70 | `test.log` |
| `bun run check:corpus` | 0 | 5.65 | `corpus-repeat.log` |
| `bun test packages/web/test/leaks.test.ts` | 0 | 0.10 | `cache-probe.log` |
| `bun scripts/mutate.ts --target core-idempotency --gate --bail` | 0 | 533.61 | `core-idempotency.log` |
| `bun scripts/mutate.ts --target core-body-boundary --gate --bail` | 0 | 565.11 | `core-body-boundary.log` |
| `bun run test` | 1 | 330.26 | `suite-repeat.log` |

## Recovery matrix, 2026-12-13

Local logs under `.git/resume/`. The original test ran in an isolated copy of `297a16501` on Bun 1.4.4. The other reruns used `f26e50a39` on Bun 1.4.5. Core and edge were unchanged throughout. All durations are local diagnostics.

| Command | Exit | Evidence |
|---|---:|---|
| `bun install --frozen-lockfile`, `bun run build`, `bun run test` on the original fork | 0 | `test-pinned.log` (13915 passed, 11 skipped and 1028 passed, 43 skipped) |
| `bun run test` with the cache test adjustment | 0 | `test.log`, 603.78 s |
| `bun run check:release --group core --json` | 0 | `core-2.log`, 649.16 s including coverage and remaining suites |
| `bun run check:release --group artifacts --json` | 0 | `artifacts-release.log`, 126.52 s |
| `bun run check:release --group packages --json` | 0 | `packages-release.log`, 409.60 s |
| `bun run check:release --group pipelines --json` | 0 | `pipelines-release.log`, 49.95 s |
| `bun run check:release --group runtimes --json` | 0 | `runtimes-4.log`, 151.74 s including live PostgreSQL |
| `bun run check:release --group server-components --json` | 1 | `components-2.log`, matrix and packaged consumers passed before the missing archive |
| `bun run check:server-components:performance` | 0 | `performance-3.log`, disabled mode and all five adapters |
| `bun run check:server-components:contracts` | 0 | `check-server-components-contracts.log`, 189 tests |
| `bun run check:server-components:types` | 0 | `check-server-components-types.log` |
| `bun run check:packed`, `bun run check:public-boundary:release` | 0 | `check-packed.log`, `check-public-boundary-release.log` |
| `bun run check:agent-isolation`, `bun run check:workbench-agent` | 0 | `check-agent-isolation.log`, `check-workbench-agent.log` |
| `bun run bench:size` in an isolated copy | 0 | `size.log` |
| `bun packages/cli/src/cli.ts check --json` | 0 | `nifra-base.log` |

The server-components group stopped before measuring because its historical source was missing. Fetch the exact object with `git fetch --no-tags origin a19402be504144c81f8935545cd4d6612f68e903:refs/baselines/server-components`. The two remaining gates passed individually. Verification used release groups and standalone commands, without a single aggregate release run.

The cache test adjustment measures 12 evicted pages and separately checks the evicted and retained keys. An intentional retention probe failed on the first iteration. The original assertion also passed in the pinned full suite. This does not establish a runtime-specific cause for the earlier failures.

## Starting measurements

- Core passed 3,007 tests in 178 files. Edge passed 38 in four files. The core test directory has 215 files in total.
- Typecheck passed 56 projects. Three independent `tsc --extendedDiagnostics` runs exited 0. Each config extends the root, sets `files` to the individual test, clears `include` and disables incremental caching.
- The security ledger has 10 invariants. Anti-slop recorded 4,594 findings. Clones recorded 6,397 tokens. Neither exceeded its baseline.
- Publishing checks and both fresh application scaffolds passed. The local public boundary scan covered 68 packages without private markers.
- The generated API inventory has 4,761 exports and 68 package cards. The error catalog classifies 1,637 of 1,648 throws, with 11 existing rule exclusions.

| Type test | Instantiations |
|---|---:|
| `many-routes.test-d.ts` | 155189 |
| `plugins.test-d.ts` | 78801 |
| `server.registry.test-d.ts` | 74425 |

## Mutation gates

Scores exclude equivalents and unrun mutants. The runner counts crashes and timeouts as kills. Compare identical file sets before changing ownership.

| Target | Killed | Known survivors | Equivalent | Not run | Score |
|---|---:|---:|---:|---:|---:|
| `core-capabilities` | 361 | 0 | 5 | 0 | 100.0% |
| `core-idempotency` | 532 | 23 | 17 | 0 | 95.9% |
| `core-ledger` | 224 | 0 | 4 | 0 | 100.0% |
| `core-durable-execution` | 771 | 63 | 9 | 0 | 92.4% |
| `core-body-boundary` | 854 | 86 | 10 | 0 | 90.9% |

## Local bundle measurements

| Row | Minified KB | Gzip KB |
|---|---:|---:|
| `bun-raw` | 0.2 | 0.2 |
| `hono` | 20.3 | 8.4 |
| `nifra` | 145.5 | 42.3 |
| `elysia` | 364.7 | 101.0 |
| `nifra-i18n` | 10.4 | 4.3 |
| `nifra-agent-review` | 15.8 | 5.0 |
| `nifra-web-client` | 81.7 | 28.2 |
| `nifra-bare` | 145.5 | 42.3 |
| `nifra-mcp` | 146.1 | 42.6 |
| `nifra-sse` | 147.3 | 43.2 |
| `nifra-valibot` | 148.2 | 43.3 |
| `nifra-effect-ledger` | 151.2 | 44.3 |
| `nifra-idempotency` | 159.4 | 47.0 |
| `nifra-typebox-t` | 256.2 | 71.0 |
| `nifra-typebox-form` | 268.3 | 75.8 |

Local diagnostics only. GET /, parameter route and parity fast/general measured 332, 466 and 432/443 ns per operation. Middleware measured 19.5% (55 ns per request). The output guard ratio was 0.51. Edge and Workers fresh import medians were 3.6 and 1.6 ms.

## Initial verification notes before recovery

The first local corpus run returned 1. The Node outcome socket law expected 200 from GET /json and received 401 while the root suite was running. The standalone Node gate had passed, as did three immediate probes. The [documentation job](https://github.com/nifrajs/nifra/actions/runs/49007138112/job/150737302697) passed the full corpus on the fork. No assertions were changed.

The [static job](https://github.com/nifrajs/nifra/actions/runs/49007138112/job/150737302857) passed the main push public boundary scan with release mode enabled. The release wrapper requires private marker configuration, which is absent locally.

The runtime import graph from `edge-kit.ts`, `router/router.ts` and `router/pattern.ts` reached 29 files and 5,795 lines using `buildImportGraph` from `scripts/mutate.ts`. This excludes type-only imports. Validate those separately before deciding on the kit boundary. No dedicated closure script was found at the fork.

The isolated corpus rerun passed in full. The first full root suite exited 1 with 13,914 passed, 11 skipped and one failure in `packages/web/test/leaks.test.ts:25` (pages past max are released). All five tests in that file passed independently. The check stores 12 pages with a limit of four and requires collection of eight. A single additional live weak reference can fail it. No cause is assumed.

The second full `bun run test` also exited 1 with the same 13,914 passes, 11 skips and one failure at the same line. No other tests ran in that clone during the repeat. Mutation jobs were running in separate clones. Both failures are on unchanged upstream source. This triggered the Phase 0.4 hold resolved in the recovery matrix.

The [coverage job](https://github.com/nifrajs/nifra/actions/runs/49007138112/job/150737302923) ran `test:coverage` and `check:coverage` successfully. [Remaining suites](https://github.com/nifrajs/nifra/actions/runs/49007138112/job/150737302747) passed `test:rest`. The [package job](https://github.com/nifrajs/nifra/actions/runs/49007138112/job/150737302897) passed. These are CI results on Bun 1.4.4. The local `check:publish` also ran the packed-content check.

All five mutation gates passed with no unrun mutants or unexpected survivors. All 86 known body-boundary survivors are in multipart. Body-parser and body-lane scored 100% after excluding equivalents. Keep multipart covered in core if it stays there.

The [Windows job](https://github.com/nifrajs/nifra/actions/runs/49007138112/job/150737302494) passed, including the extension path fix. Windows groups test directories into bounded child processes. The server-components job was skipped in this CI run.
