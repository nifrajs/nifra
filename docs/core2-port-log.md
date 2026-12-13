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
