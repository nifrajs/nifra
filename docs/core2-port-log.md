# Kit extraction port log

## Fork on 2026-12-12

Fork commit `297a165011ff29576ed8335b270af3130b47db3e`

- Upstream main and the branch started at PR #410.
- The isolated clone uses `origin/main` for upstream drift checks and `next/kit-core2` for local work. Fetch upstream before every comparison. The local main ref alone can be stale.
- The previous attempt at `269d9ef8d` is historical only. The fork already includes inherited array validation, mutation ratchet changes, name-bound cookie signing and Windows extension path normalization.
- Original core and edge are the oracle. No production files have been ported.

## Drift

At fork, the diff against upstream main was empty. Record each later upstream commit, affected paths, hunk identifiers, port commit and verification result here before marking it resolved.

## Phase 1 verification, 2026-12-13

Baseline report `f33012b66`, harness `81c6764df`. The fork still matches upstream main. No upstream hunks required porting. The original core and edge trees are unchanged.

The corpus compares 77 core scenarios and 65 edge scenarios in separate Bun processes. Each row includes the status, headers, individual cookies and body bytes. A disposable replacement of the public not-found handler changed only the response body and the comparison rejected it. The drift fixtures rejected a missing hunk, a false port and an untracked oracle file.

| Command | Exit | Evidence vs Phase 0 |
|---|---:|---|
| `bun scripts/core2-drift.ts` | 0 | Zero unported hunks |
| `bun test scripts/core2-drift.test.ts scripts/kit-entry.test.ts internal/invariants/test/core2-parity.test.ts` | 0 | Five new tests, 52 assertions |
| `bun run lint` | 0 | 4,588 anti-slop findings vs 4,594, unchanged 6,397 cloned tokens and 10 security invariants. Existing unused suppression in the CLI catalog |
| `bun run typecheck` | 0 | Same 56 projects |
| `bun run check:size` | 0 | All 15 printed size rows matched |
| `bun run check:core-performance`, `bun run check:edge-startup` | 0 | Existing thresholds unchanged |
| `bun run check:verification-parity`, `bun run check:changesets`, `bun run check:release-tree` | 0 | Passed |
| `bun run test:rest` | 0 | 1,033 passed vs 1,028, same 43 skipped |
| `bun packages/cli/src/cli.ts check --json` | 0 | Typecheck passed, no errors |
| `bun scripts/swap-rehearsal.ts` with no candidates | 1 | Expected refusal before setup |
| `bun scripts/swap-rehearsal.ts --self-test` | 0 | Disposable copies passed the original 3,007 core and 38 edge tests |
| `bun scripts/swap-rehearsal.ts` with tracked private mirrors | 0 | Same 3,007 and 38 tests after swapping both packages |
| `bun bench/compare.ts --target core2` and `bun bench/compare.ts --target edge2` | 0 | Original, mirror, mirror, original in separate processes. All core size rows matched. Both edge entries measured 10,466 B gzip locally against the 10,530 B ceiling |

Logs are local under `.git/resume/phase1-*`. Both benchmark candidates were private copies of the originals in a disposable clone. These checks validate the harness only. Real replacement packages, CI performance decisions and the full release rehearsal remain for later phases.

For a single candidate use `bun scripts/swap-rehearsal.ts --core2` or `--edge2` on a clean local commit. The default requires both. The rehearsal runs parity before renaming, preserves the tracked oracle tests, checks the transformed Git index, regenerates the disposable lockfile, installs frozen dependencies, verifies workspace links and runs both suites. Build the original and selected candidate dist outputs before running `bench/compare.ts`.

## Phase 2.1 verification, 2026-12-13

`665ad4eb6` scaffolded the public kit package. `056eec21c` supplied the changelog that release-note generation reads for every public package. The current version has no kit release entry. The minor changeset describes its first release.

The corpus requires a declaration from every public code package, so the scaffold includes the planned Phase 2.3 `MaybePromise<T>` type at the root and `@nifrajs/kit/types`. Reuse that type in Phase 2.3. No runtime implementation moved. The existing workspace glob, source and test globs in the root TypeScript project, and public workspace link discovery include kit. Its only tsconfig is the build config.

| Local checks | Exit | Evidence |
|---|---:|---|
| Frozen install, workspace build, Node links | 0 | 69 packages linked vs 68 at the fork |
| Package, inventory and changeset tests | 0 | 15 passed. A packed consumer also resolved both entrypoints on Bun, Node and TypeScript |
| Typecheck, lint, public manifest, changesets, public boundary and public release freshness | 0 | 56 projects, both source files and kit test listed. Same existing CLI lint warning |
| Corpus | 0 | 69 cards, 4,763 exports vs 4,761 at the fork |
| Publish validation and final packed check | 0 | 69 packages, 15 files in kit. Release-mode snapshot and private marker checks remain for release preparation |
| Coverage tests and coverage ratchet | 0 | 14,188 passed, 40 skipped. None of 888 files fell below baseline |
| Release branch and notes tests, remaining suite | 0 | 36 focused passes. Full rerun after the changelog fix passed 1,033 with 43 skipped |
| Swap rehearsal self-test | 0 | Both parity lanes and the original 3,007 core and 38 edge tests passed |
| Drift and `nifra check --json` | 0 | No unported changes. No new checker warnings |

Local evidence is in `.git/kit21/`. Windows batch membership was updated but Windows was not run locally. Next, remeasure the runtime closure and inspect type-only imports under Phase 2.2 before copying implementation files.

## Phase 2.2-2.7 verification, 2026-12-13

`9c90660d4` - feat(kit): extract shared HTTP and router primitives with parity and boundary checks

`0b5265103` - fix(cli): prioritize distinct declarations in type search

`837d0223c` - test(kit): register leaf dependency checks in the gate inventory

The original three entries still reach 29 runtime files and 5,795 lines. The new structural types fit in 48 lines without importing Server. The port splits the closure into 46 modules including the types, public root and development copy detector. The largest implementation is 330 lines. The existing single-copy wildcard covers kit. Tests compare the shared symbol bindings and the bridge key table with the oracle.

| Local command | Exit | Evidence |
|---|---:|---|
| `bun test packages/kit/test` | 0 | 60 passed in 9 files |
| `bun test --coverage packages/kit/test` | 1 | All 60 passed. Two core preload files missed the per-file floor in isolation |
| `bun test --coverage packages/kit/test packages/core/test/single-copy.test.ts` | 0 | 95 passed. All 45 instrumented kit files reached at least 90% functions and 92.86% lines |
| `bun test` on the eight Phase 2.7 suites plus kit-leaf | 0 | 245 passed across 11 files, including attack replay in core, web and middleware |
| `bun scripts/swap-rehearsal.ts --kit` | 0 | 77 core and 65 edge rows identical. Original 3,007 core and 38 edge tests passed, plus 15 source checks and 59 further tests |
| `bun scripts/swap-rehearsal.ts --self-test` | 0 | Disposable oracle copies passed both suites again |
| `bun run lint`, `bun run check:security-invariants` | 0 | 46 modules with no external imports or cycles. Anti-slop 4,587 vs 4,594 at fork, clones unchanged at 6,397, 10 invariants. Same CLI warning |
| `bunx biome check --diagnostic-level=warn --error-on-warnings` on kit and harness files | 0 | 60 files clean |
| `bun run typecheck`, `bun run check:changesets`, `bun run check:corpus` | 0 | 56 projects, 69 package cards and 4,865 exports |
| `bun run check:publish` | 0 | Build, package and packed checks passed. Kit copy version matches 5.19.0 |
| `npm pack`, isolated Bun and Node imports, `tsc --strict` | 0 | All 8 entrypoints resolved. README example and route value type checks passed |
| `git fetch origin main`, `bun scripts/core2-drift.ts`, `git diff --exit-code 297a16501 -- packages/core packages/edge` | 0 | Zero upstream hunks and unchanged oracle trees |
| `bun packages/cli/dist/cli.js check --json` | 0 | 104 warnings, same counts by code as Phase 1 |
| `bun run test:coverage` | 1 then 0 | Duplicate declarations displaced RouteEntry for "route params". After the CLI fix, 14,247 passed and 40 skipped vs 14,188 and 40 at Phase 2.1 |
| `bun test` on types-search, types-search-collapse and retrieval-golden | 0 | Regression test failed before the fix. All 16 passed afterward. Exact lookup still lists every package |
| `bun run check:coverage` | 0 | 932 files vs 888 at Phase 2.1. No regressions |
| `bun run test:rest` | 1 then 0 | The inventory lacked the new leaf test. After registration 1,036 passed and 43 skipped vs 1,033 and 43 at Phase 2.1 |

### Mutation comparison

`bun scripts/mutate.ts --target kit-boundary --gate --bail` exited 0 in a fresh clone. The gate counts timeouts as kills. There were 842 direct kills, 27 timeouts and no equivalent, skipped or surviving mutants. No baseline changed.

| Scope | Original | Kit |
|---|---:|---:|
| Body including bounded reads | 162/252 | 250/250 |
| Body lane including form origin | 234/234 | 238/238 |
| Prototype guard | 102/164 | 160/160 |
| Query | 76/151 | 97/97 |
| Not found | 33/35 | 35/35 |
| HTTP | 72/96 | 89/89 |
| Same responsibilities | 679/932 (72.9%) | 869/869 (100%) |

The pre-port measurement in `.git/kit2/before` excluded four equivalent mutants from the denominator and found 253 survivors. The prior session saved the matrix but no exit status for that exploratory run. Refactoring changed the number of mutation sites. Phase 0's separate `core-body-boundary` gate scored 90.9% overall, including multipart. The shared body lane scored 100% in both. The original target and its evidence remain in place.

### Size and timing

The untouched edge size test passed. With the workspace tsconfig and built dependencies, Bun 1.4.4 and 1.4.5 each measured 10,466 B gzip before forwarding and 10,528 B after, leaving 2 B under 10,530. The initial standalone measurement lacked the workspace aliases and built core adapter and failed resolution. The measurement uses today's edge with kit, not a projection for edge2. The adapter `toFetchHandler` is outside the 29-file closure and remains in core.

Local `bun scripts/bench-kit.ts` and `node scripts/bench-kit.ts` exited 0. Median change in ns/op across three rounds after the suites finished, eight interleaved process pairs per round. Negative means faster. Earlier exploratory results, including rounds overlapping tests, are separate in the local logs.

| Runtime | Router | Guard | Query | JSON | Respond |
|---|---:|---:|---:|---:|---:|
| Bun 1.4.5 | +0.4% | +0.2% | -0.7% | +0.3% | -5.3% |
| Node 26.12.1 | +0.5% | -36.6% | 0.0% | -10.9% | -0.6% |

Evidence is local in `.git/phase2/` and `.git/kit2/`. Windows, the full release matrix and the Phase 3 same-CPU CI comparison were not run. No open Phase 2 decisions. Next is the Phase 3.1 Server slice. Keep the edge size check in each rehearsal.

## Phase 3 - local Server comparison, 2026-12-13

**Local result B. CI decision pending.** Layout A was TRIED-and-REJECTED locally on bytes. Its minified bundle grew by 659 B and its gzip bundle grew by 630 B. B reduced those rows by 364 B and 30 B. Neither candidate exceeded the local timing noise thresholds. The plan requires a same-CPU CI result before adopting a layout for Phase 4.

- `b941892c8` - bench(core2): race private split and original Server layouts over kit
- `acba3c036` - fix(core2): preserve caller sites through the split registration path

### Experiment

The race materializes two private `packages/core2` trees in independent clones. Generating both from the same oracle holds the rest of the framework constant, including the public overloads and code reachable by the bare bundle. Both use kit for the measured closure, with internal kit subpaths exposed only in the disposable manifests. The Deno dispatcher keeps its own runtime probe. Core retains the platform, evidence and WebSocket mount types, and the context getter returns its concrete lazy controls. Phase 4 still needs a permanent package boundary.

A moves the registration, routing, dispatch, matched execution, native compilation and fused methods under test into 15 sibling modules. Free functions receive the existing instance. The class preserves the public registration frames, Bun runtime seam and native-table policy inspected by the original tests. It keeps one private identity marker in its declaration. The generator preserves direct context creation and validation calls and the existing 0/1/N hook specialization. The experiment checks emitted calls and times the respective paths. It does not claim engine-level JIT inlining. B retains the original class layout. The cold portions outside the spike remain oracle code.

### Six rounds on macOS arm64, Bun 1.4.4

`bun bench/phase3/run.ts` exited 0 on `acba3c036`. Each round ran core, both variants in alternating order, then core again in separate processes. For each latency or ratio, the local noise allowance is twice the median absolute difference between the two core measurements. This is an implementation choice because the plan does not quantify noise. The decision compares the median paired difference against this allowance. Reported medians are shown independently, so subtracting the columns can differ from the paired deltas. Both size rows must be deterministic and may grow by zero bytes.

| Metric (ns/op unless marked) | Core | A | B | A paired delta | B paired delta | Allowance |
|---|---:|---:|---:|---:|---:|---:|
| GET / | 331.69 | 341.10 | 335.52 | 6.61 | 2.95 | 10.31 |
| GET /users/:id | 473.36 | 479.22 | 474.32 | 7.19 | -0.07 | 16.84 |
| Fast | 413.86 | 407.41 | 408.15 | -2.31 | -3.31 | 22.67 |
| General | 427.15 | 429.60 | 430.06 | -0.51 | 4.27 | 13.69 |
| Fast/general ratio | 0.9622 | 0.9543 | 0.9478 | 0.0004 | -0.0152 | 0.0332 |
| Middleware overhead | 58.94 | 62.83 | 58.78 | 4.73 | -0.49 | 5.26 |
| Middleware overhead (%) | 18.47 | 17.87 | 17.57 | -1.41 | -2.78 | 3.23 |
| Bun native GET | 171.66 | 174.64 | 173.55 | 2.45 | -0.24 | 4.35 |
| Bun native JSON | 1707.15 | 1716.14 | 1801.31 | 21.16 | 117.71 | 197.25 |
| Fetch JSON | 1906.46 | 1889.21 | 1783.57 | 10.21 | -129.81 | 149.88 |
| Three hooks per stage | 509.01 | 528.21 | 506.86 | 19.26 | -4.21 | 40.44 |
| Minified B | 148954 | 149613 | 148590 | 659 | -364 | 0 |
| Gzip B | 43328 | 43958 | 43298 | 630 | -30 | 0 |

Native JSON had the widest absolute timing allowance. B cost 117.71 ns more per operation in the paired comparison, within the observed allowance of 197.25 ns. Recheck this row on the pinned CI CPU. An exploratory middleware invocation under concurrent workspace builds exceeded its absolute budget. The serial race passed the unchanged fetch and middleware budgets in all 24 samples.

### Local verification

| Command | Exit | Result |
|---|---:|---|
| `bun scripts/swap-rehearsal.ts --layout-a` | 0 | Bun 1.4.5. Full workspace build, 3,007 core and 38 edge tests passed, matching Phase 0 |
| `bun scripts/swap-rehearsal.ts --layout-b` | 0 | Bun 1.4.4. Full workspace build, 3,007 core and 38 edge tests passed |
| `bun bench/phase3/run.ts` | 0 | Both candidates matched all 77 core rows. The 65 edge rows used a mirror. Both rejected cross-copy merge and A rejected it specifically on the private marker |
| `bun test` on gates, server-layout and core2-parity | 0 | 9 passed, including a one-byte regression, missing metrics, a tie and rejection of both layouts |
| `bun run lint` and strict Biome on changed files | 0 | Existing CLI warning only. No new anti-slop or clone baseline entries |
| `bun run typecheck`, `bun run check:api`, `bun run check:changesets`, `bun run check:size` | 0 | 56 projects, 4,865 exports unchanged from Phase 2, original size budgets intact |
| `bun run test:rest` | 0 | 1,039 passed, 43 skipped vs 1,036 and 43 in Phase 2 |
| `bun packages/cli/dist/cli.js check --json` | 0 | Typecheck passed |
| `git fetch origin main`, `bun scripts/core2-drift.ts`, `git diff --exit-code 297a16501 -- packages/core packages/edge` | 0 | Zero unported hunks and no oracle changes |

Exploratory builds caught a mismatch between lazy controls and the public setter, missing mount type exports and an incremental emit that reused the previous candidate's build cache. Early rehearsals failed on the temporary app inheriting the repository preload policy. A also reported internal frames for registration and merge sites. The final rehearsals passed with the original tests unchanged. One launch during the remaining test suite refused a transient dirty tree and was repeated after the suite finished.

### Outstanding decision

The GitHub CLI reported a failed login. No remote branch was authorized or pushed. The workflow in `.github/workflows/core2-layout.yml` is prepared for a dedicated `ci/core2-layout` branch. It runs both rehearsals, pins the serial race to one allowed CPU and saves `layouts.json`. On CI select A only if every row passes, otherwise select B if all its rows pass, otherwise stop. If CI confirms B, record the rejected split in the project memory before the full port. No Phase 4 work, full release matrix or publication was attempted.

Local logs are in `.git/phase3/`. Raw samples are in `.git/phase3-results.json`.

## Phase 3.5 - optimized Server split, 2026-12-13

**A passed both local races. Same-CPU CI is still pending.** The optimized split beat the original bundle on both size measures. It did not match or beat every original timing. Keep B available for the CI decision.

- `56da46f14` generates direct function calls for 40 private methods in 15 modules. The existing Server instance is the first argument. This removes the forwarding methods and preserves the public facade. The execution compiler still calls `runBare` and `runContextlessBare` on the instance.
- `11171a2aa` tests the module graph, direct calls, first-class references and public method protection. The race also checks the emitted web dispatch calls and private identity marker.
- Both layouts remain private experiments generated by `bench/phase3/prepare.ts`. No production package has switched layouts.

### Two six-round races

Both runs of `bun bench/phase3/run.ts` on Bun 1.4.4, macOS arm64, selected A. B also passed all 13 checks. The first run used `56da46f14`, the repeat used `11171a2aa`. The Phase 3 thresholds, measurements and tie rule are unchanged. Positive paired deltas mean A cost more. The paired delta is the median of within-round differences, so it can differ from the difference between the two medians. Times are ns per operation. Percentage deltas are percentage points.

| Metric | First delta | First allowance | Repeat core | Repeat A | Repeat delta | Repeat allowance |
|---|---:|---:|---:|---:|---:|---:|
| GET / | 0.98 | 18.55 | 337.93 | 334.66 | -8.05 | 18.88 |
| GET /users/:id | 4.45 | 25.12 | 475.10 | 478.12 | 5.51 | 14.74 |
| Fast | -1.16 | 5.42 | 422.05 | 408.69 | -7.62 | 12.54 |
| General | 5.24 | 16.44 | 429.24 | 425.25 | -6.20 | 18.07 |
| Fast/general ratio | -0.0017 | 0.0453 | 0.9674 | 0.9620 | -0.0074 | 0.0472 |
| Middleware overhead | 1.83 | 5.17 | 59.21 | 60.68 | 0.62 | 10.13 |
| Middleware overhead (%) | 0.44 | 4.94 | 18.74 | 18.46 | -0.88 | 4.39 |
| Bun native GET | -6.02 | 14.88 | 170.82 | 171.47 | -0.38 | 10.27 |
| Bun native JSON | 54.80 | 92.10 | 1736.98 | 1776.20 | 40.38 | 92.89 |
| Fetch JSON | -38.43 | 123.13 | 1940.53 | 1873.87 | -67.26 | 97.54 |
| Three hooks per stage | 14.49 | 26.26 | 517.65 | 515.45 | -2.20 | 18.10 |
| Minified B | -3478 | 0 | 148954 | 145476 | -3478 | 0 |
| Gzip B | -119 | 0 | 43328 | 43209 | -119 | 0 |

### Follow-up measurements

Three latency rows trailed core in both races. Additional process pairs alternated core/A and A/core on the same local host. Parameterized GET cost 5.99 ns more in the median paired comparison (slower in 7 of 8 pairs), middleware overhead 4.46 ns more (6 of 8) and native JSON 23.15 ns more (14 of 16). These exploratory measurements are separate from the gate.

On Bun 1.4.4 the benchmark's synthetic POST has no Content-Length. Even for the native handler it exercises the streaming cap. In a separate 16-pair probe with the correct Content-Length on that same synthetic request, native JSON was 28.32 ns faster by paired median (core median 903.85 ns, A 869.61 ns). Fetch JSON was 10.92 ns slower. The native-handler measurements exclude network time. Recheck both request shapes on the pinned CPU.

Two disposable experiments were discarded. Restoring the inline raw reader lookup added 7 gzip bytes and cost 43.05 ns on native JSON relative to A across 16 pairs. Isolating response hook work and binding the gated continuation added 25 gzip bytes relative to A. Across six pairs against core, middleware overhead improved by 1.61 ns but parameterized GET still cost 8.35 ns.

### Verification

- Both races passed core wire parity (77 cases each for A and B), the edge mirror (65 cases) and cross-copy rejection. The optimized A swap built the workspace and passed the original 3,007 core and 38 edge tests on Bun 1.4.4.
- Six layout and split tests passed. The dedicated CI workflow now runs both files. The remaining suite passed 1,042 tests with 43 skips. Lint, strict Biome, typecheck (56 projects), API (4,865 exports), size and changeset checks passed.
- Local evidence is in `.git/phase35/`, including `direct.json` and `repeat.json`. The same-CPU GitHub Actions job still requires an authorized remote run before the Phase 4 decision.

## Phase 4.1 - layout-independent modules, 2026-12-13

Local results below apply to `18249132d` on macOS arm64 with Bun 1.4.4. The same-CPU CI decision remains open. Neither Server layout has been selected for the permanent package.

### Scope

- The partial tree contains 179 TypeScript sources. The largest is the 338-line saga engine. Tests compare value and type export names at 42 entry points and reject cycles between ported modules, including type-only imports.
- The port covers wire and transport codecs, channels, single-copy resolution, static and binary responses, replay, data and classification, effect tracking, ledger, idempotency, capabilities, assurance, reflection, evidence, manifest, durable execution and storage, reconciliation, tool contracts and CLI, Standard Schema and route contracts.
- The temporary root `rootDirs` setting models missing files with the original sources. The swap harness builds each layout in a separate checkout, overlays the original test tree and checks the original files for changes. Remove the overlay and `packages/core2/PORTING.md` when the private package is self-contained.
- One typing exception remains. The public heterogeneous `CliToolContract` alias retains the original `ToolContract<any, any>` and its existing lint annotation. Replacing the input with `unknown` would reject concrete handlers under strict parameter variance. Resolve the conflict between exact public compatibility and the no-any target before cutover.

### Verification

- Both `bun scripts/swap-rehearsal.ts --layout-a` and `--layout-b` passed core parity (77 rows), the edge mirror (65 rows), the workspace build, 3,007 original core tests, four additional ledger tests and 38 edge tests. All 24 original core `.test-d.ts` files compiled in each swapped checkout.
- The 56-project root typecheck passed in 14.31 seconds with the local incremental cache. The recorded baseline was 27.70 seconds. Cache state can affect this comparison.
- `bun run test:rest` passed 1,089 tests with 43 skips. Lint, clone and anti-slop checks, API (4,865 exports), changesets, size, vendored sources (25), and `bun packages/cli/dist/cli.js check --json` passed. Biome reports its existing configuration deprecation.
- `git fetch origin main` and `bun scripts/core2-drift.ts` found zero upstream hunks. Frozen core and edge are unchanged.

| Type instantiations | Baseline | A | B |
|---|---:|---:|---:|
| many-routes | 155,189 | 153,219 | 153,373 |
| plugins | 78,801 | 76,223 | 76,985 |
| server.registry | 74,425 | 72,455 | 72,609 |

### Mutation testing

`bun bench/phase4/mutations.ts <target>` ran in disposable checkouts as the modules landed. Each recorded survivor and equivalent must match one destination. The key translation covers four exact empty object spreads now using `undefined` for the omitted branch. No baseline changed. Scores count timeouts as kills under the repository rules.

| Target | Direct kills | Timeouts | Known survivors | Equivalents | New survivors |
|---|---:|---:|---:|---:|---:|
| core-ledger | 234 | 2 | 0 | 4 | 0 |
| core-capabilities | 362 | 1 | 0 | 5 | 0 |
| core-idempotency | 510 | 22 | 23 | 17 | 0 |
| core-durable-execution | 774 | 0 | 63 | 9 | 0 |

The idempotency target still exercises the original Server lane. The body boundary and the full set of targets must be checked again on the completed Server port.

### Bundles

Run `bun bench/size/run.ts --check --feature-bytes --target core` and repeat with `core2` after materializing each layout and building utils, kit, core and web. The JSON row reports exact minified and gzip bytes. All 11 rows matched or beat the original on both measures. A's bare server dropped from 148,954 to 145,364 minified bytes.

The first browser build grew from 28,921 to 28,967 gzip bytes. Bundle attribution showed the kit installation registry and host probes surviving production minification. The entry modules now guard registration before calling it, and the symbol is created inside the development path. The browser row is 28,916 bytes. The budget is unchanged.

| Gzip bytes | Original | A | B |
|---|---:|---:|---:|
| Bare | 43,328 | 43,156 | 43,238 |
| Idempotency | 48,151 | 47,885 | 48,076 |
| Effect ledger | 45,322 | 45,092 | 45,177 |
| SSE | 44,195 | 44,005 | 44,123 |
| MCP | 43,579 | 43,412 | 43,499 |
| Valibot | 44,334 | 44,120 | 44,224 |
| TypeBox t | 72,736 | 72,596 | 72,653 |
| TypeBox form | 77,649 | 77,460 | 77,597 |
| Agent review | 5,073 | 5,073 | 5,073 |
| Web client | 28,921 | 28,916 | 28,916 |
| i18n | 4,401 | 4,401 | 4,401 |

### Local timing comparison

The first attempt stopped at round four when the unchanged core control failed its own fast-path check (1,096 ns fused versus 443 ns general). A full restart of `bun bench/phase3/run.ts` at the same commit completed six rounds. Both layouts passed all 13 checks. A won by the existing decision rule. Both rejected cross-copy merges. The control variation was large for several metrics, so this does not establish strict timing parity.

Times are ns per operation except the fast/general ratio and percentage overhead. The paired delta compares A to the average of the two core measurements in each round, then takes the median. Positive means slower. The allowance is twice the median absolute difference between those controls.

| Metric | Core | A | B | A paired delta | Allowance |
|---|---:|---:|---:|---:|---:|
| GET / | 333.58 | 334.54 | 334.28 | 1.28 | 19.05 |
| GET /users/:id | 467.45 | 479.12 | 467.35 | 7.92 | 22.44 |
| fastMedian | 410.89 | 415.37 | 413.92 | 5.17 | 11.85 |
| generalMedian | 429.55 | 428.67 | 424.87 | -5.32 | 20.19 |
| fastRatio | 0.9619 | 0.9654 | 0.9657 | 0.0027 | 0.0465 |
| overheadNs | 59.25 | 59.25 | 56.12 | -0.41 | 12.75 |
| overheadPct | 16.06 | 19.26 | 21.40 | 3.09 | 8.13 |
| nativeGet | 171.86 | 166.63 | 169.89 | -7.84 | 4.38 |
| nativeJson | 1733.51 | 1659.97 | 1728.61 | -104.49 | 305.23 |
| fetchJson | 1880.66 | 1894.94 | 1832.04 | 8.93 | 169.21 |
| manyHooks | 516.98 | 511.38 | 499.03 | -5.21 | 62.47 |

Local evidence is under `.git/phase4/`, including `contract-{a,b}.log`, `decl-{a,b}.log`, `step1-*.log`, `step1-nifra.json` and `step1-repeat.json`. Run the existing same-CPU CI workflow before committing to a Server layout. Remaining Phase 4 work includes the permanent Server, optional lanes and the vendored source migration. No remote branch was pushed.

## Phase 4 - Server dependencies and optional lanes, 2026-12-13

Local source through `6a93f10bf`. The permanent Server and private package manifest still await the same-CPU CI decision. Both rehearsals use the original Server as the input to the comparison. A applies the benchmark splitter and B retains the original layout.

- Ported the request context, route compiler and runners, body parsers, plugin definitions, optional lanes and remaining independent modules. The candidate has 281 TypeScript source files. The largest has 394 lines. All 101 checked entries retain their value and type exports. The imports including type edges are acyclic within these files.
- The layout harness copies only the Server implementation from frozen core. It takes mount declarations from the original and generates 29 kit entries. It no longer fills missing implementations with original files. Both swaps compile all original declaration tests before measuring the three type budgets.
- The original tests caught two cached runtime probes and a duplicate-cookie regression. WebSocket and multipart now select the current runtime's byte operations at their reloadable entries. Duplicate detection requires a second match. The SSE producer and idempotency lane run the same slow-reader and replay tests as core.
- The adapter generator now draws from kit and core2. It assembles the static file declarations from five sources and preserves the public option documentation. All 25 copies match. All 12 generator tests pass, including edits to secondary sources.
- The public `CliToolContract` exception from Phase 4.1 remains. The plugin registry check now infers its context type. Neither the original core and edge trees nor the mutation baselines changed.

### Verification

Both `bun scripts/swap-rehearsal.ts --layout-a` and `--layout-b` passed the workspace build, the 77 core and 65 edge transcript rows, 3,007 original core tests plus four candidate tests, 38 edge tests and 24 original core declaration files.

| Type instantiations | Baseline | A | B |
|---|---:|---:|---:|
| many-routes | 155,189 | 153,356 | 153,510 |
| plugins | 78,801 | 76,414 | 77,176 |
| server.registry | 74,425 | 72,592 | 72,746 |

The 56-project typecheck took 52.03 seconds alongside mutation tests and 28.31 seconds on a separate rerun, within 10% of the 27.70-second baseline. Incremental cache state and machine load affect this result. Lint, clone, API, changeset, size, vendored, security invariant and Nifra JSON checks passed. The remaining suite passed 1,157 tests with 49 skips. The upstream drift check found zero hunks.

Bun 1.4.4 ran 287 Node adapter tests. Deno tests require Deno globals. The native Deno 2.9.9 run passed 64 tests. Node 26.15.0 passed 553 with three skips after building the missing Rust addon. The local Rust toolchain warned that it could not strip debug info. The adapter runs used the installed Node and Deno versions, which differ from the CI pins.

### Size and mutation results

All 11 minified and gzip rows matched or improved on core for both layouts. Bare minified sizes were 148,954 bytes for core, 145,154 for A and 148,268 for B. The mutation gate counts timeouts as kills. All five targets passed with no new survivors. Body and idempotency used four shards each at `667a42733`. The other three targets ran at `6a93f10bf`.

| Bundle | Original gzip | A gzip | B gzip |
|---|---:|---:|---:|
| nifra-bare | 43,328 | 43,179 | 43,255 |
| nifra-idempotency | 48,151 | 47,942 | 48,112 |
| nifra-effect-ledger | 45,322 | 45,133 | 45,255 |
| nifra-sse | 44,195 | 44,017 | 44,121 |
| nifra-mcp | 43,579 | 43,431 | 43,515 |
| nifra-valibot | 44,334 | 44,167 | 44,242 |
| nifra-typebox-t | 72,736 | 72,612 | 72,718 |
| nifra-typebox-form | 77,649 | 77,509 | 77,633 |
| nifra-agent-review | 5,073 | 5,073 | 5,073 |
| nifra-web-client | 28,921 | 28,916 | 28,916 |
| nifra-i18n | 4,401 | 4,401 | 4,401 |

| Mutation target | Direct kills | Timeouts | Known survivors | Equivalents |
|---|---:|---:|---:|---:|
| core-body-boundary | 808 | 46 | 86 | 10 |
| core-idempotency | 510 | 22 | 23 | 17 |
| core-ledger | 234 | 2 | 0 | 4 |
| core-durable-execution | 774 | 0 | 63 | 9 |
| core-capabilities | 362 | 1 | 0 | 5 |

### Local layout comparison

The six-round run on Bun 1.4.4 selected A. Both layouts passed 13 of 13 metrics and rejected cross-copy merges. The run does not establish strict parity. For example, the paired allowance for GET / reached 174.67 ns. A's middleware overhead increased by 3.57 percentage points in the paired comparison and its many-hooks case increased by 7.93 ns. Keep the same-CPU CI prerequisite for the permanent choice.

Timing values are ns per operation except the ratio and percent rows. Size values are bytes. The paired delta uses the average of each round's bracketing core measurements as the control. Positive values mean higher cost. The allowance is twice the median absolute difference between controls for time and zero for size.

| Metric | Core | A | B | A paired delta | B paired delta | Allowance |
|---|---:|---:|---:|---:|---:|---:|
| GET / | 454.23 | 401.14 | 425.13 | -58.29 | -34.89 | 174.67 |
| GET /users/:id | 587.63 | 544.24 | 563.99 | -26.15 | -27.74 | 116.30 |
| fastMedian | 504.01 | 491.75 | 477.01 | -32.21 | -29.14 | 110.85 |
| generalMedian | 579.18 | 515.04 | 504.05 | -43.09 | -28.70 | 181.72 |
| fastRatio | 0.9536 | 0.9653 | 0.9596 | 0.0291 | -0.0352 | 0.4910 |
| overheadNs | 76.03 | 74.00 | 68.04 | -2.16 | -2.50 | 16.96 |
| overheadPct | 17.29 | 21.00 | 14.69 | 3.57 | -1.89 | 5.60 |
| nativeGet | 222.16 | 202.65 | 200.41 | -16.70 | -12.82 | 44.57 |
| nativeJson | 2180.18 | 2034.92 | 2093.51 | -177.12 | -53.30 | 535.83 |
| fetchJson | 2357.88 | 2320.50 | 2357.79 | -51.95 | -47.65 | 618.61 |
| manyHooks | 669.18 | 656.06 | 660.61 | 7.93 | -20.22 | 58.06 |
| minified | 148954.00 | 145154.00 | 148268.00 | -3800.00 | -686.00 | 0.00 |
| gzip | 43328.00 | 43179.00 | 43255.00 | -149.00 | -73.00 | 0.00 |

Local evidence is under `.git/p42/`, including `strict-{a,b}`, `strict-size-*`, `strict-test:rest`, `isolated-types`, `strict-nifra.json` and `race.json`. Mutation matrices are under `.git/phase4/`. The permanent Server, private manifest and final standalone package verification remain open. No push or deployment occurred.

## Same-CPU CI decision, 2026-12-13

[GitHub Actions run 49125404886](https://github.com/nifrajs/nifra/actions/runs/49125404886) tested `1b745720c` on Linux x64 with Bun 1.4.4, Node 26.13.0 and an Intel Xeon Platinum 8573C. Both swaps passed 3,011 core tests, 38 edge tests, the declaration checks and the three instantiation budgets. Both rejected cross-copy merges.

**Decision - A.** Recomputing the rule from the [six raw rounds](../bench/phase3/results/49125404886.json) reproduces all 13 rows and the selected layout. Both candidates passed every row. The rule chooses A when both pass. This permits timing variation within the measured control allowance. It does not show a speedup on every route.

| Metric | Core | A | B | A paired delta | B paired delta | Allowance |
|---|---:|---:|---:|---:|---:|---:|
| GET / | 682.91 | 705.85 | 679.32 | 14.60 | 0.66 | 35.83 |
| GET /users/:id | 905.91 | 920.80 | 918.82 | 19.18 | 12.76 | 44.88 |
| fastMedian | 813.83 | 811.75 | 817.44 | 0.82 | 1.13 | 46.78 |
| generalMedian | 847.35 | 844.71 | 845.49 | 7.80 | 0.99 | 26.31 |
| fastRatio | 0.9695 | 0.9613 | 0.9658 | -0.0124 | 0.0025 | 0.0250 |
| overheadNs | 168.07 | 176.35 | 165.86 | 2.77 | 0.53 | 14.22 |
| overheadPct | 26.38 | 26.35 | 23.87 | -0.55 | -2.67 | 3.44 |
| nativeGet | 300.13 | 294.62 | 295.90 | -3.20 | -2.45 | 10.14 |
| nativeJson | 3375.66 | 3383.77 | 3367.84 | 6.57 | -23.26 | 82.30 |
| fetchJson | 3836.08 | 3869.39 | 3821.97 | 45.94 | -27.79 | 180.82 |
| manyHooks | 1015.65 | 1025.17 | 1024.89 | 13.45 | 13.04 | 39.70 |
| minified | 148954.00 | 145154.00 | 148268.00 | -3800.00 | -686.00 | 0.00 |
| gzip | 43328.00 | 43179.00 | 43255.00 | -149.00 | -73.00 | 0.00 |

The comparison establishes the layout choice. The temporary generator still consumes the frozen Server source. Moving its output into the standalone candidate requires resolving its import cycles, duplicated code and oversized modules before removing the rehearsal overlay.

## Phase 5 plugin rehearsal and layout stop, 2026-12-13

**STOP under section 3.5.** The latest comparison supersedes the earlier selection of A. Recomputing each six-round report from the raw samples with the unchanged decision function reproduced all 13 rows and the recorded decision.

| CI run | Commit | A | B | Decision |
|---|---|---|---|---|
| [49125404886](https://github.com/nifrajs/nifra/actions/runs/49125404886) | [1b745720c](../bench/phase3/results/49125404886.json) | 13/13 | 13/13 | A |
| [49127190039](https://github.com/nifrajs/nifra/actions/runs/49127190039) | [f5f7f09d6](../bench/phase3/results/49127190039.json) | 13/13 | 13/13 | A |
| [49127360003](https://github.com/nifrajs/nifra/actions/runs/49127360003) | [31520a0a6](../bench/phase3/results/49127360003.json) | 12/13 | 12/13 | STOP |

The last two commits differ only in the report test and its inclusion in the rehearsal typecheck. The last run used an AMD EPYC 9V45. A's GET / paired delta was +7.431 ns/op against an allowance of 7.111. B's native JSON delta was +12.232 ns/op against 11.999. Both candidates still reduced both bundle rows. No threshold changed and no repeat was requested after the stop.

Both layouts passed 3,011 core and 38 edge tests and all three instantiation budgets. Layout A also typechecked all eight unchanged plugin consumers and passed 5,102 consumer tests with 10 skips. This evidence covers the generated swap at `31520a0a6`. The local follow-up at `da7e040b7` restores the original exported overload count and adds explicit host and registry checks. It has no hosted result. The standalone Server remains incomplete.

The fetched upstream `58a986f37` also introduced 49 unported hunks relative to the fork, five in edge and 44 in middleware. Core has no drift. No hunk has been approved for cutover.

## Phase 4 and plugin verification during the layout hold, 2026-12-14

The pinned report tests at `ac8458853` recompute every metric for all three six-round CI reports. They verify the commit, Bun version, Linux x64 target and decision of each report. The latest result remains **STOP** under section 3.5. No new performance race was run.

Across these reports A's GET / exceeded its bracketed core average in 14 of 18 rounds. Its paired median cost increased by 14.60, 4.27 and 7.43 ns/op respectively. B's native JSON paired deltas were -23.26, -10.26 and +12.23 ns/op. These comparisons are diagnostic only. The decision still uses the unchanged per-run control allowance. Between the first CI commit and this verification, the only kit and core2 source changes were in the plugin definition and kit's type and index modules. TypeScript transpilation to ESNext with comments removed produced identical JavaScript for each file at all four revisions.

Both disposable swaps ran with `--plugins` on Bun 1.4.4. A ran on `42d9c7b78` and B on `ac8458853`, which changed only the report tests. Each passed core and edge parity, the build, 3,011 core tests, 38 edge tests, the original declaration checks and 5,112 tests across the eight unchanged plugin consumers. Both exercised the single-overload plugin revision at `da7e040b7`.

| Type instantiations | Baseline | A | B |
|---|---:|---:|---:|
| many-routes | 155,189 | 153,381 | 153,535 |
| plugins | 78,801 | 76,501 | 77,263 |
| server.registry | 74,425 | 72,617 | 72,771 |

The local workspace typecheck passed 56 projects in 11.55 seconds with the existing cache. The remaining suite passed 1,161 tests with 49 skips. The focused comparison and generator suite passed 129 tests. Lint passed with an existing unused suppression warning in the CLI catalog. API, changeset, size, 25 vendored copies and `nifra check --json` passed. Evidence is in `.git/p44/`.

Frozen core and edge match the fork. Against `origin/main` at `58a986f37`, the drift check still reports five unported edge hunks and 44 middleware hunks. No adoption, standalone package or cutover is implied by these local checks.

## Phase 4 local Server comparison during the CI hold, 2026-12-14

**The section 3.5 hold remains in effect.** The latest hosted decision is [49127360003](https://github.com/nifrajs/nifra/actions/runs/49127360003). The following measurements are local diagnostics on macOS arm64 with Bun 1.4.4. They cannot select a permanent layout.

In A, `a29555a36` skips the query and fragment scans when the first path slash is the final URL character. Seven new wire cases cover the root and neighboring URL shapes. With that change alone, A passed 12 of 13 local rows. Its paired middleware percentage increased by 3.36 points against a 1.98-point allowance. B passed all 13.

At `3899e6a7b`, the single-hook runner hands the request context to four registration-time helpers only when a stage returns a promise. In a focused 32-pair probe the change reduced paired middleware overhead by a median 1.99 ns and 1.20 percentage points. The full comparison used the original six interleaved rounds and unmodified decision rule. Both layouts passed all 13 local rows. The larger control spread in this comparison limits what can be inferred about individual timings.

| Local diagnostic | Core median | A paired delta | B paired delta | Allowance |
|---|---:|---:|---:|---:|
| GET / (ns) | 353.01 | -16.34 | +2.69 | 59.88 |
| GET /users/:id (ns) | 484.34 | +15.70 | +8.50 | 56.89 |
| Middleware (ns) | 65.40 | -3.50 | -3.75 | 10.36 |
| Middleware (%, deltas in points) | 18.60 | -1.41 | -3.11 | 5.90 |
| Native GET (ns) | 178.88 | +0.52 | -2.77 | 17.57 |
| Native JSON (ns) | 1,760.46 | +3.71 | -85.24 | 199.24 |
| Fetch JSON (ns) | 1,952.86 | +19.93 | -23.02 | 267.25 |
| Many hooks (ns) | 544.74 | +3.82 | -4.32 | 76.58 |
| Bare minified (bytes) | 148,954 | -3,722 | -686 | 0 |
| Bare gzip (bytes) | 43,328 | -117 | -73 | 0 |

At `432ee8b0f` the wire comparison overlaps three requests at each of derive, beforeHandle, handler and afterHandle. The middle request rejects. The other two must retain their own headers and serialized bodies. Both generated layouts matched the 96 core cases and the 65 edge control cases. Each layout reduced nine of the 11 feature rows and tied two in both minified and gzip bytes. Both rejected a cross-copy merge in the race.

Each swap at `432ee8b0f` passed 3,011 unchanged core tests, 38 edge tests, the declaration checks and 5,112 tests across eight unchanged plugin consumers.

| Type instantiations | Baseline | A | B |
|---|---:|---:|---:|
| many-routes | 155,189 | 153,376 | 153,535 |
| plugins | 78,801 | 76,496 | 77,263 |
| server.registry | 74,425 | 72,612 | 72,771 |

The first CLI check flagged repeated root registrations in separate fixture apps. At `18fdde9ad`, only the hook fixture URLs changed. Both generated layouts passed the revised wire checks, the focused suite passed 116 tests and the CLI check passed.

The separate workspace typecheck passed 56 projects in 21.38 seconds with the existing cache against a 27.70-second baseline. The remaining suite passed 1,163 tests with 49 skips. API, changeset, size, all 25 vendored copies and `nifra check --json` passed. Lint retained the existing unused suppression warning in the CLI catalog. No mutation target changed in this pass. Raw comparisons, focused probes and swap logs are in the clone's `.git/p45/` directory.

Core and edge still match the fork. At `origin/main` revision `f3626f843`, drift remains at five unported edge hunks and 44 middleware hunks. The hosted layout comparison must be resolved before adopting a Server and completing the standalone package.

## Hosted middleware gate, 2026-12-14

**The section 3.5 hold remains.** [Run 49227142991](https://github.com/nifrajs/nifra/actions/runs/49227142991/job/151442151527) tested `1ea91c9f3` on Linux x64, Bun 1.4.4 and an AMD EPYC 7763. Both generated swaps passed wire parity, 3,011 core tests, 38 edge tests and all three type budgets. A also passed 5,102 plugin consumer tests. The hosted B job did not include plugin consumers.

The first control measured 239.86 ns of middleware overhead. A measured 257 ns (28.4%) and exceeded the absolute 250 ns limit. The process exited before B and the second control. There was no complete round, no relative verdict and no JSON artifact. The upload failure followed from the missing report. This does not show a paired slowdown or establish B as the winner.

Local follow-up `714fa6045` retains the metrics from a middleware limit failure and records the round and slot. All six rounds still run for that failure, and the report must say STOP and exit nonzero even if the relative comparison passes. Unrecognized subprocess failures still abort. The thresholds and comparison math are unchanged. The focused suite passed 117 tests, including replays of all three complete CI reports. A synthetic Bun subprocess reproduced the failed measurement format. No second hosted run was launched.

### Standalone experiment outside the decision branch

A disposable copy split the kernel, extracted request types and a structural runner interface, and separated plugin installation from runtime contracts. The build and 104 module and wire tests passed, including the type-import cycle check. Its first original-test swap identified two source attribution failures. Resolving the internal frame paths relative to the extracted hook audit module fixed both. The next swap passed 3,006 core tests with five 5-second hook timeouts under heavy host load. It stopped before the later gates.

The prototype still has 3,668 cloned tokens, type assertion findings and a 4,189-line Server with implementation bodies. No baseline changed. It has no hosted timing result. A verified local Git bundle at `.git/p46/prototype.bundle` preserves the experiment at `aef1a4fcd` on top of `1ea91c9f3`. The prototype is excluded from the CI branch and the rewrite branch. Logs are in `.git/p46/`.

## Standalone core2 and plugin rehearsal, 2026-12-14

[Hosted comparison 49237521510](https://github.com/nifrajs/nifra/actions/runs/49237521510) selected B at `4f3085681`. For manyHooks the paired allowance was 10.044 ns. A missed at +10.991 ns. B passed at +8.243 ns. The raw rounds are in `bench/phase3/results/49237521510.json`. Use that commit to reproduce the historical layout generation.

The private package now builds from its own sources and kit. Under D5 the 7,099-line Server retains the B class layout. All other kit and core2 source files are at most 394 lines. Original core, edge and middleware are unchanged. The hosted result covers the earlier layout comparison only.

### Local commits

- `f747f757c` Build the standalone private core2 package with layout B and shared request and validation paths
- `158ceec7a` Keep the status response phantom key type-only across the kit boundary
- `272399bd5` Share body validation and hook loops, trim router parsing and pin the hosted B decision
- `da1e6944f` Keep the router on shared kit leaves and preserve all emitted declarations
- `76a272548` Benchmark the standalone package against bracketed core controls and compare all built entries
- `686a91021` Exercise mounted request isolation and bounded forwarding, and parse hook frames in linear time
- `ca6d55f52` Use route arity for callable schemas and typecheck the recorded benchmark comparison
- `0468ded9b` Use the route-level body limit in the overload fixture
- `63209b40a` Build browser dependencies in the checkout used for the standalone size comparison

### Local checks with Bun 1.4.4 on macOS arm64

| Check | Exit | Evidence |
|---|---:|---|
| Focused kit, core2, module, mutation mapping, parity and layout tests | 0 | 188 passed |
| Mounted request, auth and response invariants | 0 | 92 passed |
| `bun scripts/swap-rehearsal.ts --core2 --plugins` | 0 | 3,012 core including callable schema regression, 38 edge, 5,112 consumer tests across eight unchanged consumers |
| Swap type budgets | 0 | many-routes 152,444 / 155,189, plugins 76,332 / 78,801, registry 71,680 / 74,425 |
| `bun run typecheck` | 0 | 56 projects, cached 19.08 s against 27.70 s |
| `bun run test:rest` | 0 | 1,168 passed, 49 skipped |
| `bun packages/cli/src/cli.ts check --json` | 0 | Typecheck passed |
| `bun run lint` | 0 | No new anti-slop findings or clone tokens. Existing CLI unused suppression warning. A combined scan of the 374 kit and core2 files also found zero duplicate runs at 60 tokens. |
| `check:api`, `check:vendored`, `check:changesets` | 0 each | Existing checks unchanged |
| `checkDeclarations` and cross-copy check | 0 | 63 emitted entry points match type and value export names. TypeScript rejects cross-copy merges. |
| `bun run build` and `bun bench/phase4/size.ts` | 0 | Nine rows smaller, two unchanged. Bare minified 144,239 vs 148,954 bytes, gzip 43,169 vs 43,328. |
| `bun scripts/core2-drift.ts` | 1 | 49 outstanding upstream hunks in edge and middleware at `e3a14d2e2`. Zero in core. |

An earlier consumer run failed in the web live-client watch tests. Both subsequent full consumer runs passed unchanged. The browser row requires a workspace build in the checkout measuring it. The workflow now performs that build.

### Mutation checks

Each `bun bench/phase4/mutations.ts <target>` and the isolated `bun scripts/mutate.ts --target kit-boundary --gate --bail` exited 0. No baseline or equivalent entries changed.

| Target | Killed | Known survivors | Equivalent | Unrun | Score |
|---|---:|---:|---:|---:|---:|
| kit-boundary | 869 | 0 | 0 | 0 | 100.0% |
| core-body-boundary | 854 | 86 | 10 | 0 | 90.9% |
| core-idempotency | 532 | 23 | 17 | 0 | 95.9% |
| core-capabilities | 363 | 0 | 5 | 0 | 100.0% |
| core-ledger | 236 | 0 | 4 | 0 | 100.0% |
| core-durable-execution | 774 | 63 | 9 | 0 | 92.5% |

### Pending

The standalone workflow has not run on GitHub. It brackets each candidate with original core controls for six rounds. Broader CI performance testing, edge2, upstream reconciliation and the full release and runtime matrix remain open. Keep original core and edge active.

## Upstream reconciliation at e3a14d2e2, 2026-12-14

The 20 middleware files match upstream exactly. The five edge hunks are in the private edge2 package. Original core and edge still match the fork. The edge2 candidate matched all 65 wire cases. All 618 middleware tests passed.

ported d9dd9fe5fad9ca8ef5219e842e2ab560734286945abd734b72fad8dae8777481 86a019241e8de324ec89db2f7a0e10f23d6e909b edge2 registration, handler checks and validation
ported fee096ce539f763ee870d18832f8d743c2c0ba44c3728010d352264283e124da 86a019241e8de324ec89db2f7a0e10f23d6e909b edge2 registration, handler checks and validation
ported 5bada0540d6ec124c0f20521c728228393296cabcded006872532a88c34b2676 86a019241e8de324ec89db2f7a0e10f23d6e909b edge2 registration, handler checks and validation
ported a876f75c90bad94b3d3b5e3a9dcdc23c7e1ef8f3c1533f0376a18428ef9d6a21 86a019241e8de324ec89db2f7a0e10f23d6e909b edge2 registration, handler checks and validation
ported 141faa2f325d5ab6a97a2c0384186b309d7b95d6881cf67025732161d2574cca 86a019241e8de324ec89db2f7a0e10f23d6e909b edge2 registration, handler checks and validation
ported 55762706900ba4d8a642a0b94b71c0c0dd5913072d238d24946fa34b8f697f06 5e334c71f4906f0fc955264f47fd6ffc70bba345 middleware/src/_chunks.ts matches upstream
ported e2d60e5e7c606ff5ca26076014471f49487ee2a475706007aa6344e9c68d4639 5e334c71f4906f0fc955264f47fd6ffc70bba345 middleware/src/_utils.ts matches upstream
ported 79e32124b1ddfc0b19d06d4b0854d0cadaaebbf882637d307181be153faafccc 5e334c71f4906f0fc955264f47fd6ffc70bba345 middleware/src/_utils.ts matches upstream
ported 94b1dd6cccbc61b998b12874bba057728332a1dec83002af6e86b88e0754b5cd 5e334c71f4906f0fc955264f47fd6ffc70bba345 middleware/src/_utils.ts matches upstream
ported 15d9abc4bf5f85d1bfc60b71d8b2661053da6a158b240ca4a1d7ce1bd4a84f46 5e334c71f4906f0fc955264f47fd6ffc70bba345 middleware/src/admission.ts matches upstream
ported a3c0edf6136836a7cb6453cbe0491c79784b399f9711859b3053ec6621e7b240 5e334c71f4906f0fc955264f47fd6ffc70bba345 middleware/src/admission.ts matches upstream
ported 992bbba26a0848b445eb9ad03fd354c8609da33056254dc5371e55eee1d0f8a3 5e334c71f4906f0fc955264f47fd6ffc70bba345 middleware/src/basic-auth.ts matches upstream
ported 901bdb917f6563a47af49f7704c7572c722e59f98d5fe9c84dbe62d65442893c 5e334c71f4906f0fc955264f47fd6ffc70bba345 middleware/src/cache.ts matches upstream
ported 1fcf7c3957ef103a486c8da72994ecfb5dcb28467bc16e78292aefa95d0a339d 5e334c71f4906f0fc955264f47fd6ffc70bba345 middleware/src/cache.ts matches upstream
ported 67d292d3042026bcf13442732806869c382977160a6b3feb74f1769355f05235 5e334c71f4906f0fc955264f47fd6ffc70bba345 middleware/src/combine.ts matches upstream
ported 39ba590804d6b96ab5b0ca44096569b36668d5287fa273c5fa8f50f8930c54fe 5e334c71f4906f0fc955264f47fd6ffc70bba345 middleware/src/compression.ts matches upstream
ported 7031b5879625fefabb915c43d5e52d8ec5eb22a10b564e6027349d6b1c057092 5e334c71f4906f0fc955264f47fd6ffc70bba345 middleware/src/compression.ts matches upstream
ported 30a492d22268fc0d0cc4947ff1116dc2c210032041c9c141a7187bea630199e4 5e334c71f4906f0fc955264f47fd6ffc70bba345 middleware/src/compression.ts matches upstream
ported 4202e16fbc859f160f8b9c204dc0b54565cd3cad2b7d5e304cce00371fc0b8f9 5e334c71f4906f0fc955264f47fd6ffc70bba345 middleware/src/compression.ts matches upstream
ported 910a74e08cf3bae1c2b149aed47b38dfd94b343475c75aeea6d54a5bdcb06695 5e334c71f4906f0fc955264f47fd6ffc70bba345 middleware/src/context-storage.ts matches upstream
ported 38e3329dab188637edb98d29862301d91d35e6209b9a17305be502ce878a1818 5e334c71f4906f0fc955264f47fd6ffc70bba345 middleware/src/csrf.ts matches upstream
ported 85ca5d8d8fa8685637c1bd4b537bd336aa691e3ae8fe6f1476185b4241c3c302 5e334c71f4906f0fc955264f47fd6ffc70bba345 middleware/src/csrf.ts matches upstream
ported 57bf8fbdc98b7598fe0b002f19fc882c0e1beee49eee19c52559d7eae2c5efe2 5e334c71f4906f0fc955264f47fd6ffc70bba345 middleware/src/etag.ts matches upstream
ported 1263bf515b913f6ab972bc77741b90720fb195981ad3e76b27e727d0fc5473d2 5e334c71f4906f0fc955264f47fd6ffc70bba345 middleware/src/etag.ts matches upstream
ported 21c113b773a27b3cb9ac950c6fe36dba65f9991b0e66db5e6f5c063e54e1de27 5e334c71f4906f0fc955264f47fd6ffc70bba345 middleware/src/idempotency.ts matches upstream
ported ffc8becb8e9dc94627cfcf9d4b4469d6825a9c875b1d6e1b91a4e7cde4f64eae 5e334c71f4906f0fc955264f47fd6ffc70bba345 middleware/src/jwt.ts matches upstream
ported c67dee38f1eb5b685e39a790e38b476b5bcd8fe9918d7fbefdda5ada0b8039c9 5e334c71f4906f0fc955264f47fd6ffc70bba345 middleware/src/jwt.ts matches upstream
ported 28d0ec3d3017732f52324a79e6c3cc05cd723064b3d04b094d455412ef23b752 5e334c71f4906f0fc955264f47fd6ffc70bba345 middleware/src/jwt.ts matches upstream
ported f786b5ede01b4a3d705686a7a7d2e573651b28d30f61da42d7e6e846ff52f74f 5e334c71f4906f0fc955264f47fd6ffc70bba345 middleware/src/jwt.ts matches upstream
ported 015265bc2b9dcf38b0e221a1a73cdbc644b08d927e39c0abffac3f7bbd008fbe 5e334c71f4906f0fc955264f47fd6ffc70bba345 middleware/src/jwt.ts matches upstream
ported a9a0809311dcc2da7335f3654ee002fcc86a454e3a4b066746bf131abb7c396b 5e334c71f4906f0fc955264f47fd6ffc70bba345 middleware/src/jwt.ts matches upstream
ported 6045123e84fb305d6c3487e0003d42eb43ba47c9712e7213800fd82a38a689d1 5e334c71f4906f0fc955264f47fd6ffc70bba345 middleware/src/jwt.ts matches upstream
ported bec9acb021ebe4fc4856872c754a94709579468193976a65f805a352a63604b2 5e334c71f4906f0fc955264f47fd6ffc70bba345 middleware/src/jwt.ts matches upstream
ported bdcea4b42317897263305fd5f739c633c3a9f144e8f05c60dcf4c661d5232add 5e334c71f4906f0fc955264f47fd6ffc70bba345 middleware/src/language.ts matches upstream
ported 9d873c4c712972dad91c32ac8d3b9a6b08c716926e16059d5c360b437db8fa2c 5e334c71f4906f0fc955264f47fd6ffc70bba345 middleware/src/method-override.ts matches upstream
ported bb418595e556fe3a5dd55edfa0badb40623532f73173cc0bc83e832b7aac7fa1 5e334c71f4906f0fc955264f47fd6ffc70bba345 middleware/src/multipart.ts matches upstream
ported 2ddbfdf45778e1a0e78557cd37fd0535995618eb8fe30db552ad8516ddfd9fa6 5e334c71f4906f0fc955264f47fd6ffc70bba345 middleware/src/multipart.ts matches upstream
ported acbc373b65c925495f008db99397b63c4458a2b088f475c752718c1400ab0fd4 5e334c71f4906f0fc955264f47fd6ffc70bba345 middleware/src/openapi.ts matches upstream
ported 79f735bfe69e7fae99b1c4104a0722bd12a24aa7afc828b484462e2eafb5a995 5e334c71f4906f0fc955264f47fd6ffc70bba345 middleware/src/openapi.ts matches upstream
ported 566402296581bd325030c02af0b0b92b7b9e1b73e74332e3244e128264199faf 5e334c71f4906f0fc955264f47fd6ffc70bba345 middleware/src/pretty-json.ts matches upstream
ported d3f43acee187ecf7e94687e55fd4d7863ced50901586d0e240a2acb4780a81af 5e334c71f4906f0fc955264f47fd6ffc70bba345 middleware/src/pretty-json.ts matches upstream
ported a331d8cd21f16111c38570ba3f48e6fabe7a5f114eb2bee9070241a2f4bf2737 5e334c71f4906f0fc955264f47fd6ffc70bba345 middleware/src/problem-details.ts matches upstream
ported ee20abaf7178de5573407dbe539c9a1b6d455ab855a9e89d3a61375834deb61e 5e334c71f4906f0fc955264f47fd6ffc70bba345 middleware/src/rate-limit.ts matches upstream
ported 9560521f81cc20b71c503b75c70acc71aaa67ed6a81d46317ae9141449f6096e 5e334c71f4906f0fc955264f47fd6ffc70bba345 middleware/src/rate-limit.ts matches upstream
ported b171106912738a3bf70919e55d3ee30985b2a3e6923bacac8cd8bb612fa3e4ff 5e334c71f4906f0fc955264f47fd6ffc70bba345 middleware/src/rate-limit.ts matches upstream
ported 3f8a799e45dfedc8a0bdd01cead658d683d31c5e0fba2afc80c937d60630c4e5 5e334c71f4906f0fc955264f47fd6ffc70bba345 middleware/src/rate-limit.ts matches upstream
ported ede1ef66a47215aae2b57792bc747d27d2dbc3c86ca9b601d6c02577080f4dd7 5e334c71f4906f0fc955264f47fd6ffc70bba345 middleware/src/rate-limit.ts matches upstream
ported b19bfa800c59644fd9d495a98bbdd4f358de5476604dd20aea5689c8fb68d1a7 5e334c71f4906f0fc955264f47fd6ffc70bba345 middleware/src/rate-limit.ts matches upstream
ported ce6e97897cfb1817f9467bb21f195b0c8732ea2fdb25d3cf2076bce23a7d4815 5e334c71f4906f0fc955264f47fd6ffc70bba345 middleware/src/token-auth.ts matches upstream

## Combined rehearsal on 2026-12-14

At `4c6bcbe3c`, the drift check against `e3a14d2e2` accounted for 49 hunks with zero unported. Original core and edge still match the fork. Server is 3,285 lines after separating registration, dispatch, validation and runtime handlers. The hosted layout comparison predates this split.

The local Bun 1.4.5 rehearsal with `--core2 --edge2 --plugins` passed 3,012 core, 46 edge and 5,112 plugin tests. Type instantiations were 152,255 for many-routes, 74,835 for plugins and 71,491 for server.registry. All 56 projects passed typecheck. The combined kit, core2 and edge2 scan found zero duplicate runs at 60 tokens across 411 source files. Lint and nifra check passed without baseline changes.

All 11 size comparisons passed. Bare core2 saved 444 bytes gzip. Edge2 with platform bindings and the typed registry measured 10,445 bytes gzip. The optional inputs entry measured 3,214 bytes in isolation. Its new 3,250-byte budget is checked separately from the unchanged 10,530-byte entry ceiling.

The comparison workflow now rehearses both replacements together. Before retirement, finish edge lifecycle, composition, response controls, logging, middleware and adapter verification, mutation testing, hosted same-CPU comparisons and the full release rehearsal. Recheck upstream drift at cutover.

## Main merged through cecb3c6fb on 2026-12-15

The original core and edge now track the merged main revision. Core2 removes the unused durable transition error code. The combined rehearsal runs the upstream mutation tests.

ported 440239ca9452f717cd01effc56f853e46f116c908777e95f813cbdf91fc2c54b a44e4277a68e64fd98bed7353112376e2c54b2b3 Durable transition cleanup and upstream regression tests
ported 5a1023a9ac865badd38aef33c484f8278f296e93684da78a234e3a9ab10266d4 a44e4277a68e64fd98bed7353112376e2c54b2b3 Durable transition cleanup and upstream regression tests
ported 28a1a07b83f92dae4330c54e10ae7aa51181241aee6d4f201279181895827c26 a44e4277a68e64fd98bed7353112376e2c54b2b3 Durable transition cleanup and upstream regression tests
ported 0b03e09d0718bb4b6f0f29e57f310a9ea1d0f7f9fb2dfbd5f5ada64cd9e8ca3d a44e4277a68e64fd98bed7353112376e2c54b2b3 Durable transition cleanup and upstream regression tests
