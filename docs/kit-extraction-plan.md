# Plan: build `@nifrajs/kit` + `core2` + `edge2` side by side, then one flat cutover

Status - **STOP under section 3.5**. [CI run 49127360003](https://github.com/nifrajs/nifra/actions/runs/49127360003) on 2026-12-13 found one timing miss in each layout. [CI run 49227142991](https://github.com/nifrajs/nifra/actions/runs/49227142991) on 2026-12-14 stopped at A's absolute middleware limit before measuring B. The earlier comparisons selected A. Hold permanent Server adoption and Phase 6 pending a resolution. See the [baseline](kit-core2-baseline.md) and [port log](core2-port-log.md).
Executor: follow phases in order. Every phase ends on a green gate matrix. If a stop condition fires, stop and report; do not improvise.

## 0. Goal, shape, decisions

Goal: a modular, leaf-layered rewrite proven equal or better than today on behavior, security, types, plugin compatibility, speed and bytes, then landed on `main` as ONE commit in which `packages/core2` becomes `packages/core` and `packages/edge2` becomes `packages/edge`. No commit on `main` ever contains the names `core2` or `edge2`.

```
@nifrajs/kit    NEW leaf package (no old counterpart): body framing, proto guard, 404/405, response render,
   |            query, router/pattern, errors, shared types, toFetchHandler
   |-- core2    new Server; becomes @nifrajs/core
   '-- edge2    kit + feature modules via use(); no dependency on core; becomes @nifrajs/edge
```

Old `core` and `edge` stay byte-for-byte untouched during the whole project. They are the oracle and the benchmark baseline.

Decisions already taken (do not reopen):
- D1. Package names: `@nifrajs/kit` (final name from day one), `@nifrajs/core2`, `@nifrajs/edge2` (renamed at cutover).
- D2. Work happens in a SEPARATE CLONE, not the main checkout: `git clone /Users/a2/Desktop/apps/nifra /Users/a2/Desktop/apps/nifra-next`, branch `next/kit-core2`. WIP commits there are throwaway. The main checkout, its hooks, baselines and concurrent sessions are never touched.
- D3. Cutover = one squashed commit onto `main` (see Phase 8). History of unchanged-or-moved files follows git rename detection; split files lose line-level history, same as any refactor.
- D4. `edge2` keeps the current bare-row ceiling (10,530 B gzip) as a hard gate. A separate tiny package is created only if measurement proves the ceiling cannot hold (Phase 6).
- D5. `Server` layout is NOT assumed. The 8,356-line class split was tried and rejected on 2026-08-19 for hot-path coupling; a rewrite does not remove that coupling. Phase 3 is a benchmarked go/no-go. If it fails, core2 keeps core's `Server` layout and only the cold files are restructured.
- D6. Minor release, no breaking changes, no shims (nothing public is removed).

Hard rules (violating any = stop):
- Never push, publish, deploy, or migrate without explicit same-turn user authorization. Commit locally only. The cutover commit is prepared, never pushed, by the executor.
- Never touch `/Users/a2/Desktop/apps/nifra` (main checkout). Read it only to fetch/merge into the clone.
- In the clone, stage explicit paths only; never `git stash`, `git reset --hard` on shared refs, `git clean -fdx`, `pkill` by pattern, `git gc --expire=now`.
- Never edit a baseline in the loosening direction to make a gate pass (`coverage-baseline.json`, `anti-slop-baseline.json`, `clones-baseline.json`, `mutation-baseline.json`, `mutation-equivalents.json`, size caps, packed-files). New packages start with zero baseline entries.
- Never skip, narrow, or disable a test or gate; never add an exclusion.
- Never copy-paste boundary logic: body framing, proto guard, origin check, envelope building exist once, in kit.
- No AI/co-author trailer in commit messages. ASCII hyphens only. Only run scripts that exist; if a name here is missing, say so.

## 1. Ground truth (verified 2026-12-09; re-verify before acting)

| Fact | Value |
|---|---|
| `core` source | 149 files, ~44k lines; `server/server.ts` 8,356 lines; 63 package subpath exports; 215 test directory files (178 matching `*.test.*`) |
| `edge` source | one file, 313 lines; imports `@nifrajs/core/{edge,edge-kit,pattern,router}`; peer-depends on core; bare bundle ceiling `CEILING_GZIP_BYTES = 10_530` (measured 10,499) |
| `core/src/edge-kit.ts` | 51 lines re-exporting 12 `server/*` modules |
| Kit candidate closure | edge-kit + router + pattern: 29 runtime files, 5,795 lines at the Phase 0 fork, no value import of `server/server.ts`; type imports of `MaybePromise`, `RequestSource` (server.ts:261, 276), `CtxSet` (server.ts:891), `RawContext` |
| `server/plugin.ts` | 221 lines but type closure is 101 files (~32k lines); typed against `Server`/`AnyServer`/`Registry` |
| Module-scoped identity | `respond.ts` (WeakSet/WeakMap response ownership), `body.ts` (`TRANSPORT_CAPPED`, `CLIENT_BODY_ERRORS`), `query.ts` intern map, `mount.ts`; global `Symbol.for` keys in `request-local.ts`, `body.ts`, `body-lane.ts`, `runtime-core.ts`, `mount.ts`, `client-ip.ts`, bridge markers |
| Path-bound repo config naming core files | `mutation-targets.json`, `coverage-baseline.json`, `anti-slop-baseline.json`, `clones-baseline.json`, `scripts/gen-vendored.ts` (sources `respond.ts`, `runtime-core.ts`), `internal/invariants/test/source-contracts.test.ts`, root `tsconfig.json` paths, `packed-files.json`, `scripts/check-edge-startup.ts`, `bench/size/run.ts`, `nifra.check.json` |
| Versioning | changesets, `fixed: [["@nifrajs/*", ...]]` lockstep; core version literal rewritten by `scripts/version.ts`, asserted by `check:publish` |
| Existing gates (all exist as scripts) | `check:anti-slop`, `check:clones`, `check:security-invariants`, `check:core-performance`, `check:middleware-overhead`, `check:output-guard`, `check:edge-startup`, `check:cold-start`, `check:size`, `bench:size`, `check:workerd`, `check:runtime-differential`, `test:node`, `test:deno`, `test:coverage`, `check:coverage`, `check:vendored`, `check:publish`, `check:packed`, `check:release`, `check:docs`, `check:corpus`, `gen:llms`, `gen:api`, `gen:cards` |

## 2. Standards for every new file in kit / core2 / edge2

1. Anti-slop: all 5 Grit rules in `scripts/anti-slop/` (no chained assertions, no conditional-empty-object spread, no helper copies of `isRecord`/`escapeRegExp`/`canonicalJson`/`sha256Hex`/`concatBytes`/`concatChunks`, no widen-then-assert, every unavoidable `as T` has a `biome-ignore` safety comment). 0 baseline entries.
2. `check:clones`: 0 cloned tokens in new packages.
3. Biome clean at `--diagnostic-level=warn`; no `any`; `import type` for types.
4. Size: target <= 350 lines per file, hard cap 400. Hot-path files up to 500 only if a benchmark shows the split costs. A hot-path file is split only when the split benchmarks neutral or better. One named exception: the `Server` facade file (`packages/core2/src/server/server.ts`) may reach ~2,000 lines because TypeScript cannot split a class across files and it must hold every overload signature and the `this`-returning generic chain (the old class has 262 members, 177 methods). Its rule is structural, not a line count: signatures and one-line delegating bodies only (`return fn(this, ...args)`); no logic, no per-request code, no body over ~5 lines. Everything else in `server/` stays under the normal cap.
5. Comments: only a non-obvious why, invariant, trap, or spec/bug reference; 1-2 lines. No banners, no restating code, no change narration. One-sentence TSDoc on every export.
6. Barrels and entry files: single-hop named re-exports only (so `single-copy` rewrites never drop bindings). Strictly acyclic graph; kit imports nothing from core2/edge2.
7. Optional features behind `Symbol.for` install seams or `use()`-applied modules; no top-level side effects; `"sideEffects": false`.
8. Hot paths: specialize at registration time; no per-request allocation, closure, or branch added without a measurement.
9. Public API, subpath exports (all 63), `Symbol.for` key strings, error codes and envelopes, and `__nifraCoreVersion` stay identical to old core.

## 3. Phase 0 - fork and baseline

0.1 `git clone` main checkout to `/Users/a2/Desktop/apps/nifra-next`, install (`bun install`), branch `next/kit-core2` from clean `main`. Record the fork SHA in `docs/core2-port-log.md`.
0.2 In the clone, run the full gate matrix on untouched code and save results to `docs/kit-core2-baseline.md`: tests, `test:rest`, `typecheck` (record wall time), `test:coverage`, every `check:*` and `bench:size` row, `check:core-performance`, `check:edge-startup`, mutation scores for all `core-*` targets.
0.3 Numbers that gate a decision come from CI on the same runner CPU model. Local runs are for fast relative feedback only (a macOS A/B understates real gaps); never quote them as results.
0.4 Stop if any baseline gate is red.

## 4. Phase 1 - the oracle and the rehearsal harness (before writing product code)

1.1 Oracle tests: core2 and edge2 are verified by the ORIGINAL `packages/core/test` and `packages/edge/test`, not by hand-copied tests. Add `scripts/swap-rehearsal.ts` that, in a throwaway copy of the clone (`cp -cR`, repoint workspace symlinks), removes `core`/`edge`, renames `core2 -> core`, `edge2 -> edge`, rewrites package names, and runs the chosen gate set. Every milestone ends with a rehearsal. This is the same transformation as the final cutover, so cutover has no surprises.
In the disposable copy, use an independent Git index. Preserve both original test trees including fixtures and verify their hashes after the swap. Stage only the explicit transformed paths, then verify that `git ls-files` agrees with the files under test. Remove temporary package privacy flags only in the transformed manifests. Regenerate the transformed lockfile, then run a frozen install and `bun run scripts/link-for-node.ts`. Reject workspace links resolving outside the disposable copy. Until replacement packages exist, prove the transform using throwaway renamed oracle copies. Test each available candidate against its original tests and keep the other original package intact. A missing required candidate must fail. Record which packages each run actually exercised.

1.2 Drift control: record the fork SHA. Core/edge/kit-candidate source on `main` is frozen except security fixes during the project. Add `scripts/core2-drift.ts`: `git diff <fork-sha> origin/main -- packages/core packages/edge packages/middleware ...` must be empty or every hunk listed in `docs/core2-port-log.md` as ported. Cutover is blocked while any hunk is unported.
1.3 Differential harness `internal/invariants/test/core2-parity.test.ts`, written now, run at every milestone: runs old core and core2 (and edge vs edge2) in SEPARATE processes (two copies in one process share `Symbol.for` seams and cross-talk), over a scenario table generated from axes, not hand-picked: routing incl. optional/constrained params, 404/405/400/403/413/415/422/500 envelopes, `formOrigins`, `protoPoisoning`, streaming body caps, hook ordering, group/mount/merge, cookies, Date/bigint serialization, `notFound`, SSE, WS, idempotency, capabilities, `Platform<Env>`. Asserts byte-identical status, headers (`allow`, `content-type`, `set-cookie`) and body bytes; intentional differences are an allow-list with a reason each. Prove the harness bites: it must fail against a deliberately broken core2.
1.4 Benchmark harness: `bench/http/_fetch-micro.ts` and `bench/size/run.ts` get a `--target core|core2` and `edge|edge2` switch (new targets are additive; old rows unchanged). Runs are separate processes, interleaved, same machine; verdicts come from CI.

## 5. Phase 2 - kit

2.1 Scaffold `packages/kit` (modeled on `packages/edge/package.json`): `sideEffects: false`, per-subpath `exports` with `bun`/`types`/`default`, `files`, README, LLM.md, LICENSE, `publishConfig.public`. Wire into workspaces, root `tsconfig.json` paths, `build` order, `scripts/typecheck.ts`, `scripts/link-for-node.ts`.
Register kit in `LIBRARY_PACKAGE_DIRS` and include its changeset when public source first appears. Wire root test and coverage scripts, package-specific paths and `TYPECHECK_PROJECTS` for every added tsconfig. Keep core2 and edge2 private until the transform. Update exact-path checks when files first move, preserving coverage of the originals.

2.2 Port the Phase-1 candidate closure from old core by COPY into kit (old core untouched). Re-run `buildImportGraph` from `scripts/mutate.ts` with the three entry files in section 1 and review type-only imports separately. The runtime graph output is authoritative for value imports. Anything extra the closure pulls: stop and report before including it.
2.3 Types: move `MaybePromise`, `RequestSource`, `CtxSet`, `RawContext` and their type dependencies into kit as minimal structural types. If one drags in `Server` generics, define the structural minimum in kit and let core2's richer type extend it; stop and report if this exceeds ~100 lines.
2.4 Restructure while porting, under Standards: split files over the cap (e.g. `respond.ts` 916, `body.ts` 570, `pattern.ts` 813, `body-lane.ts` 436) into cohesive modules; keep hot-path files whole unless the benchmark says otherwise. Tests: kit gets its own tests for every module; plus it must pass the old core test files that exercise those modules via the rehearsal.
2.5 Identity: kit module state (response-ownership sets, body caps, intern map) must be single-copy. Add a loaded-twice detector (`Symbol.for("nifra.kit.copies")` + version literal asserted by `check:publish`), maintain the literal in `scripts/version.ts`, and register kit wherever core is registered in `single-copy.ts` / `nifra check`. A test asserts every `Symbol.for` key string is unchanged from old core.
2.6 Add `scripts/check-kit-leaf.ts` / `check:kit-leaf`: fails if anything under `packages/kit/src` imports a non-kit workspace package or the graph has a cycle; extended in Phase 6 so `packages/edge2` imports nothing from core.
2.7 Acceptance: kit tests + oracle subset green; `check:anti-slop`, `check:clones`, biome, typecheck, `check:kit-leaf` green; mutation target `kit-boundary` (covering body/body-lane/proto-guard/query/not-found/http) at or above old `core-body-boundary` score with 0 unbaselined survivors; hostile suites green: `attack-replay`, `proto-poisoning`, `form-origin`, `body-parser`, `input-scaling`, `linear-regex`, `slow-consumers`, `source-contracts`.

Compare scores over matching files as well as the full target. The original body target covers body-parser, body-lane and multipart. Retain mutation coverage and security evidence for files staying in core. Establish same-scope pre-port scores for newly included files before moving them.

## 6. Phase 3 - core2 Server milestone (benchmarked go/no-go)

Purpose: decide the `Server` layout with evidence, not belief.

3.1 Build the smallest vertical slice in `packages/core2`: `server().get().post()` with JSON body, fused runner, `listen`/`fetch`, over kit. Two variants: (A) the proposed split (facade + `registration`, `dispatch`, `matched-runner`, `fused-stages`, `fused-runners`, ...), (B) core's current layout ported as-is.
3.2 Race both against old core on CI same-CPU: `bench/http/_fetch-micro.ts` (median ns/op, fast/general ratio), `check:middleware-overhead`, Bun-native path, `bench:size` bare row.
3.3 Decision rule (mechanical): variant A proceeds only if every metric is within noise of or better than old core AND bare bundle bytes are not larger. Otherwise variant B proceeds and A is recorded as TRIED-and-REJECTED with numbers in `docs/core2-port-log.md` and the user's memory notes (ask the user to record it).
3.4 Registration-time specialization rules for A: `0`/`1`/`N` hook stages; one shared factory only where the spike shows no regression; `createCtx` and `validateSyncOrAsync` helpers must inline (verify in the benchmark, not by reading).
3.4a Facade mechanics for A (measured on old `server.ts`: 6,787-line class, 85 fields all TS `private` not `#private`, 4,314 lines in private methods, largest member 233 lines): the class keeps fields, overload signatures and the `this`-returning generic chain; private-method bodies become free functions `(state: KernelState, ...args)` in sibling modules, called from one-line delegating methods. Engines inline across module boundaries, so the file split itself is free; the only measurable cost is a per-request path that reads state through a new indirection, so no per-request code may move behind an extra object hop without the benchmark. State access: the fields free functions need become `/** @internal */` members; keep exactly one genuinely `private` marker member on `Server` so the class stays nominal and two copies of core still fail typechecking (this is the single-copy safety net). Verify with a type test that a `Server` from a second copy is rejected by `.merge()`. `stripInternal` must not leak the fields into the public `.d.ts`, checked by `check:api`.
3.5 Stop condition: neither variant meets the rule: stop and report.

## 7. Phase 4 - core2 full port

Order: leaf-ward to root-ward; each step ends with the milestone rehearsal (1.1) and the parity harness (1.3).
1. Non-server subpaths: `capabilities`, `idempotency`, `ledger`, `durable-*`, `assurance`, `reflection`, `tool-*`, `static-file`, `wire`, `transport-codec`, `single-copy`, `contract`, `diff`, etc. Split every file over 400 lines into cohesive parts; each subpath entry stays a thin barrel so external imports never change.
2. `Server` per the Phase 3 decision, with every option, install seam and plugin definer preserved: `Server<R, Ctx, HookOutput>`, `__nifraCoreVersion`, `server()`, `AnyServer`, `definePlugin`, `defineContextPlugin`, `defineIdentityPlugin`, `defineRouterPlugin`, `MethodRoutesPlugin`, and every `Symbol.for` seam (`INSTALL_*`, `GET_WS_RUNTIME`, `REPORT_ERROR`, `RESOLVE_NODE_MOUNT`, `SERVER_LIFECYCLE`, `NODE_NATIVE_MOUNT`, `TRUSTED_ORIGINS`, `nifra.body.trustedFraming`, `nifra.request.authenticated`).
3. Optional lanes (idempotency, effect ledger, mcp, sse, ws, node-direct, response contract/observer, notFound) behind install seams so bare bundles stay exact.
4. `gen-vendored` sources updated for new paths; `check:vendored` green.
Acceptance per step: oracle tests green via rehearsal; `.test-d.ts` (`many-routes`, `server.registry`, `plugins`, etc.) green with `typecheck` wall time within +10% of baseline and `tsc --extendedDiagnostics` instantiations within +5% on the three heavy type files; parity harness green; `check:size` rows <= old core per row; perf gates no regression on CI same-CPU; `mutate.ts --gate` on every `core-*` target pointing at core2 paths: 0 new unbaselined survivors, scores equal or better.

## 8. Phase 5 - plugin contract (decision gate)

`plugin.ts` type closure reaches `Server` (101 files). In core2, define a minimal structural host in kit (`PluginHost`) that both `Server` and `EdgeServer` satisfy, with `definePlugin<In extends PluginHost>` keeping every existing plugin's inferred types identical. Add a negative type test for `ServerTypeUnpinned` and verify that a downstream client retains concrete route types. Proof: all plugin consumers (`@nifrajs/{middleware,auth,authjs,better-auth,web,graphql,mcp,testing}`) typecheck and pass their tests through the rehearsal with zero source edits; type budgets as in Phase 4. If this cannot meet budgets: edge2 gets its own structural hook API and plugins stay core-typed; report to the user.

## 9. Phase 6 - edge2

Each feature is its own module, applied by `use()` or explicit import; nothing is attached to a class prototype that imports it. Features, in order, each with unit tests, type tests where typed, parity-harness rows, hostile-input test if it touches input, a pinned size row in `edge2/test/bundle-size.test.ts`, TSDoc, README section:
1. `Platform<Env>`: `fetch(request, platform?)`, `c.env`, `c.waitUntil`, `c.clientIp` (compatible with `toFetchHandler`, `@nifrajs/aws-lambda`, `@nifrajs/deno`).
2. Registry/Treaty typing (phantom `R`, `AddRoute`); `@nifrajs/client` `RegistryOf` works for `EdgeServer`; 0 runtime bytes.
3. Ordinary inputs `{ body, query, params, headers, cookies, response }`; each route compiles only the validators it uses.
4. Lifecycle: `use`, `derive`, `decorate`, `authenticate`, `beforeHandle`, `afterHandle`, `onRequest`, `onError`, `around`; ordering equal to core2.
5. `group`, `mount`, `merge`.
6. `c.set` (status, headers, cookie), allocated lazily.
7. `logger` / `errorLogDetail` through kit's `emitRequestErrorLog`; `notFound()`.
Rules: bare 2-route JSON/body row <= 10,530 B gzip (hard). Per-feature rows pinned before the next feature starts. If a feature cannot fit through seam wiring, stop and report measured bytes: that triggers the tiny-package decision (D4), which is the user's. `@nifrajs/middleware` (`cors`, `csrf`, `rateLimit`, `securityHeaders`, `bodyLimit`) run on edge2 in tests. `check:kit-leaf` extended: `packages/edge2` imports nothing from core/core2.
Acceptance: oracle (old edge tests via rehearsal) green; edge parity rows green; mutation target `edge2-boundary` over `packages/edge2/src/*` with 0 unbaselined survivors; `check:edge-startup` median <= 25 ms; workerd, Deno, AWS Lambda adapter tests green.

## 10. Phase 7 - full verification in the rehearsal copy

Run in a fresh rehearsal copy (1.1), everything, on CI same-CPU where perf matters:
- `bun run test`, `test:rest`, `test:all` consumers: `middleware`, `auth`, `authjs`, `better-auth`, `client`, `web`, `web-*`, `workers`, `aws-lambda`, `deno`, `node`, `node-uws`, `node-engine`, `graphql`, `a2a`, `ag-ui`, `mcp`, `testing`, `cli`.
- `typecheck` (+ `.test-d.ts`), `test:coverage` and `check:coverage` (>= 0.9 per file, no new exclusions), `test:node`, `test:deno`, `check:workerd`, `check:runtime-differential`, `check:consumers`, `check:pipeline-parity`.
- Perf and size: `check:core-performance`, `check:middleware-overhead`, `check:output-guard`, `check:edge-startup`, `check:cold-start`, `bench:size --check` (every row <= old; bare core aims lower).
- Security: `check:security-invariants`, `check:anti-slop`, `check:clones`, all hostile suites, `auth-before-work`, `mutate.ts --gate` on every target, parity harness full run.
- Docs: `gen:llms`, `gen:api`, `gen:cards`, `check:docs`, `check:corpus`, `check:api`, `check:cards`, `check:llms`, `check:errors-skill`, `check:error-codes`.
- Drift: `scripts/core2-drift.ts` reports zero unported hunks.
Any red gate blocks Phase 8.

## 11. Phase 8 - cutover commit (prepared, not pushed)

8.1 In the clone, `git fetch` and merge latest `main`; resolve; re-run `core2-drift` and the full Phase 7 matrix on the merged result.
8.2 Build the final tree: delete old `packages/core`, `packages/edge`; `git mv packages/core2 packages/core`, `packages/edge2 packages/edge`; restore package names `@nifrajs/core`, `@nifrajs/edge`, version literals, `repository.directory`; remove every `core2`/`edge2` string in the repo (verify with a repo-wide search including configs, docs, scripts, lockfile).
8.3 Re-key ALL path-bound config to final paths with the numbers produced by the new code, never loosened: `mutation-targets.json` (+ `kit-boundary`, `edge-boundary`), `coverage-baseline.json`, `anti-slop-baseline.json` (should shrink), `clones-baseline.json` (core 4,717 -> lower; kit 0; edge 0), `packed-files.json` (fresh build), `scripts/gen-vendored.ts`, `source-contracts.test.ts`, `tsconfig.json` paths, `bench/size/run.ts` caps (lowered only with measured bytes), `nifra.check.json`, `check-edge-startup`.
Also check `security-invariants.json`, public boundary paths, publish and version literals, node outcome conformance, oracle, workerd, server component and Windows scripts, test preload, Bun configuration, typecheck and public package inventory.

8.4 Changeset: minor for all `@nifrajs/*` (fixed group): new `@nifrajs/kit`, `@nifrajs/edge` features. Describe the public surface only, not the edit process. `check:changesets` green.
8.5 Regenerate docs; `bun run build`; run `check:release`, `check:release-tree`, `check:packed` (no `--update` on a stale dist), `check:publish`, `check:public-boundary`, `check:public-boundary:release`, `bench:size --check`.
Use ordinary verification for the pre-commit rehearsal. The explicit release boundary command requires real marker configuration. Certify a clean, versioned release commit separately with `RELEASE_MODE=1` after release preparation under repository policy. Keep all release checks in force.

8.6 Produce ONE squashed commit on a branch cut from current `main` (tree = final tree). Message: `refactor(core,edge): modular kit/core/edge layout` plus a short body. Verify: `git log --oneline main..HEAD` shows one commit; `git diff -M --stat main..HEAD` shows renames for unchanged and moved files; no `core2`/`edge2` anywhere.
8.7 Stop and report. Push, PR, publish and deploy only on the user's explicit same-turn go-ahead. Public benchmark numbers come only from the CI benchmark-accuracy artifact.

## 12. Report format after each phase

1. Commits in the clone (hashes, subjects). 2. Gate matrix: each command, exit code (never read through a pipe), and the number compared with Phase 0. 3. Anything skipped or not run, said plainly. 4. Open decisions for the user. No narration of successful steps.

## 13. Risks and mitigations

| Risk | Mitigation |
|---|---|
| Rewrite repeats the hot-path coupling that killed the Server split | Phase 3 benchmarked go/no-go with a mechanical decision rule and fall-back to core's layout |
| Weeks of divergence from `main` | frozen core/edge scope, `core2-drift.ts`, port log, merge `main` at every milestone |
| Behavior drift hidden by hand-copied tests | oracle = original test dirs run via rehearsal; out-of-process differential harness that is proven to fail on a broken build |
| Two copies of kit/core in one process | harnesses run each side in separate processes; kit loaded-twice detector; single-copy registration |
| Path-bound gates stop covering moved files | Phase 8.3 re-key list; run each gate against a deliberately broken file to prove it still bites |
| Type instantiation blow-up | Phase 4/5 `tsc --extendedDiagnostics` budgets |
| edge2 bare row creeps over 10,530 B | per-feature pinned rows; stop and let the user decide the tiny package |
| Loss of work (uncommitted-only) | work lives in a clone with WIP commits and a `git bundle` backup at every milestone |
| Loosened baseline to pass a gate | hard rule; reviewer diffs every baseline file for any number moving the wrong way |
