---
"@nifrajs/kit": minor
"@nifrajs/core": patch
---

The router matches through a compressed prefix tree and writes params while matching, so a path it has not seen costs less, and its match cache stands aside while paths rarely repeat. What matches, and what `find` returns, is unchanged.

`@nifrajs/kit/router` no longer exports `matchNode`, and `RouteNode` has a new shape.
