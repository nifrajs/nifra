# Kit extraction port log

## Fork on 2026-12-12

Fork commit `297a165011ff29576ed8335b270af3130b47db3e`

- Upstream main and the branch started at PR #410.
- The isolated clone uses `origin/main` for upstream drift checks and `next/kit-core2` for local work. Fetch upstream before every comparison. The local main ref alone can be stale.
- The previous attempt at `269d9ef8d` is historical only. The fork already includes inherited array validation, mutation ratchet changes, name-bound cookie signing and Windows extension path normalization.
- Original core and edge are the oracle. No production files have been ported.

## Drift

At fork, the diff against upstream main was empty. Record each later upstream commit, affected paths, hunk identifiers, port commit and verification result here before marking it resolved.
