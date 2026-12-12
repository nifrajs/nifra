# Kit extraction baseline

Fork `297a165011ff29576ed8335b270af3130b47db3e` on 2026-12-12. Phase 0 stopped under section 0.4. Two full local test runs failed the same cache-retention assertion. Do not use local performance readings for layout decisions or public numbers. Compare on a matching CI CPU model.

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

## Unrecorded local commands

`bun run test:rest`, `bun run check:packed`, `bun run check:public-boundary:release`, `bun run check:agent-isolation`, `bun run check:workbench-agent`, `bun run check:deno-tarball`, `bun run check:consumers`, `bun run check:server-components`, `bun run check:server-components:contracts`, `bun run check:server-components:types`, `bun run check:server-components:performance`, `bun run check:server-components:consumers`, `bun run check:workerd`, `bun run check:runtime-differential`, `bun run check:pipeline-parity`, `bun run check:leak-matrix`, `bun run check:cli-isolation`, `bun run bench:size`, `bun run check:docs`, `bun run check:release`, `bun run check:site`, `bun run test:coverage`, `bun run check:coverage`.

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

## Verification notes

The first local corpus run returned 1. The Node outcome socket law expected 200 from GET /json and received 401 while the root suite was running. The standalone Node gate had passed, as did three immediate probes. The [documentation job](https://github.com/nifrajs/nifra/actions/runs/49007138112/job/150737302697) passed the full corpus on the fork. No assertions were changed.

The [static job](https://github.com/nifrajs/nifra/actions/runs/49007138112/job/150737302857) passed the main push public boundary scan with release mode enabled. The release wrapper requires private marker configuration, which is absent locally.

The runtime import graph from `edge-kit.ts`, `router/router.ts` and `router/pattern.ts` reached 29 files and 5,795 lines using `buildImportGraph` from `scripts/mutate.ts`. This excludes type-only imports. Validate those separately before deciding on the kit boundary. No dedicated closure script was found at the fork.

The isolated corpus rerun passed in full. The first full root suite exited 1 with 13,914 passed, 11 skipped and one failure in `packages/web/test/leaks.test.ts:25` (pages past max are released). All five tests in that file passed independently. The check stores 12 pages with a limit of four and requires collection of eight. A single additional live weak reference can fail it. No cause is assumed.

The second full `bun run test` also exited 1 with the same 13,914 passes, 11 skips and one failure at the same line. No other tests ran in that clone during the repeat. Mutation jobs were running in separate clones. Both failures are on unchanged upstream source. The Phase 0.4 stop is active. Investigate the full-suite retention failure before taking another baseline. Preserve the original assertions and compare the local runtime with the CI pin.

The [coverage job](https://github.com/nifrajs/nifra/actions/runs/49007138112/job/150737302923) ran `test:coverage` and `check:coverage` successfully. [Remaining suites](https://github.com/nifrajs/nifra/actions/runs/49007138112/job/150737302747) passed `test:rest`. The [package job](https://github.com/nifrajs/nifra/actions/runs/49007138112/job/150737302897) passed. These are CI results on Bun 1.4.4. Standalone local commands still outstanding are listed above. The local `check:publish` also ran the packed-content check.

All five mutation gates passed with no unrun mutants or unexpected survivors. All 86 known body-boundary survivors are in multipart. Body-parser and body-lane scored 100% after excluding equivalents. Keep multipart covered in core if it stays there.

The [Windows job](https://github.com/nifrajs/nifra/actions/runs/49007138112/job/150737302494) passed, including the extension path fix. Windows groups test directories into bounded child processes. The server-components job was skipped in this CI run.
