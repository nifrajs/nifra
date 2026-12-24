---
"@nifrajs/kit": patch
"@nifrajs/core": patch
---

The router matches through a compressed prefix tree, so a path it has not seen costs less, and its match cache stands aside while paths rarely repeat. What matches, and what `find` returns, is unchanged. `RouteNode` has a new shape.
