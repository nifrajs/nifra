# Core2 source port

This directory contains the layout-independent portion of Phase 4. There is no package manifest yet. The parity harness overlays these sources on a disposable copy of core. Both layout rehearsals supply the remaining modules from frozen core and use kit's private subpaths in the temporary checkout.

Run `bun scripts/swap-rehearsal.ts --layout-a` and `bun scripts/swap-rehearsal.ts --layout-b` for the full original tests. The standalone package swap requires the completed private manifest. Remove this marker when the package is complete.
