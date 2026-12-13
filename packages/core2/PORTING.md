# Core2 source port

This directory contains the layout-independent portion of Phase 4. There is no package manifest yet. The parity harness overlays these sources on a disposable copy of core. The layout rehearsals take only the Server implementation and the mount type declarations from frozen core. They generate the 29 kit entries in a temporary checkout. A missing implementation elsewhere fails the build.

Run `bun scripts/swap-rehearsal.ts --layout-a` and `bun scripts/swap-rehearsal.ts --layout-b` for the full original tests. The standalone package swap requires the completed private manifest. Remove this marker when the package is complete.
