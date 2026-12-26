---
"@nifrajs/web": patch
---

A visitor change now empties everything the query layer holds. A query handle kept past its eviction no longer shows the earlier visitor's data when it refetches, and a finished mutation no longer returns its data, error or variables: `snapshot()` reads as idle. A new identity epoch cookie is now honoured for up to three rounds of reloads that follow each other, after which the client takes it as the reloads' own, so a server that rotates the cookie on every response still settles.
