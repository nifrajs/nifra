---
"@nifrajs/kit": minor
"@nifrajs/core": patch
---

The router matches through a compressed prefix tree and no longer keeps a cache of matched paths, so a path it has not seen costs about the same as one it has. What matches, and what `find` returns, is unchanged.

`@nifrajs/kit/router` no longer exports the match cache's constants and types (`DYNAMIC_MATCH_*`, `DynamicMatchCacheEntry`, `DynamicMatchCacheState`), and `RouteNode` has a new shape.
