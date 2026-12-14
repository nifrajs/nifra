# @nifrajs/edge2

Private edge candidate for the side-by-side rewrite. Routing, bounded body parsing, origin checks, validation errors and the Workers adapter use @nifrajs/kit.

```ts
import { server, toFetchHandler } from "@nifrajs/edge2"

const app = server().get("/users/:id", ({ params }) => ({ id: params.id }))
export default toFetchHandler(app)
```

Body-bearing routes accept a Standard Schema and a handler. Registration fails immediately if the handler is missing. Use `bun scripts/swap-rehearsal.ts --edge2` to run the original tests in a disposable checkout.
