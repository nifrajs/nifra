# @nifrajs/edge2

Private edge candidate for the side-by-side rewrite. Routing, bounded body parsing, origin checks, validation errors and the Workers adapter use @nifrajs/kit.

```ts
import { server, toFetchHandler } from "@nifrajs/edge2"

const app = server().get("/users/:id", ({ params }) => ({ id: params.id }))
export default toFetchHandler(app)
```

Body-bearing routes accept a Standard Schema and a handler. Registration fails immediately if the handler is missing. Use `bun scripts/swap-rehearsal.ts --edge2` to run the original tests in a disposable checkout.

## Platform bindings

Use `server<Env>()` to type `c.env`. The optional second argument to `app.fetch` supplies `env`, `waitUntil` and `clientIp` for one request. The Workers adapter forwards bindings and background work. Only a trusted adapter can supply the peer address. With no platform, bindings and address are undefined and background rejections are handled locally.

## Typed client

Pass the chained app to `inProcessClient(app)` or use `client<typeof app>(baseUrl)`. The client infers path parameters, the schema input sent on the wire and the resolved handler output. Transformed bodies use the schema output inside the handler. The registry exists only in types.

## Request and response validation

Import `inputs` from `@nifrajs/edge2/inputs` and pass `inputs({ query, params, headers, cookies, response }, handler)` as the route handler. Only declare the Standard Schemas the route needs. Validated fields appear under `c.input`. The route's `{ body }` schema still validates the bounded body before the wrapper runs. Invalid input returns 422. Response validation failures return a generic 500.
