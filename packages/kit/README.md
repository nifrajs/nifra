# @nifrajs/kit

Shared HTTP primitives for Nifra servers, with no runtime dependencies.

Use `@nifrajs/kit/router` for method and path lookup and `@nifrajs/kit/pattern`
for compiling, matching and filling route patterns.

```ts
import { compileRoutePattern, fillRoutePath } from "@nifrajs/kit/pattern"

const user = compileRoutePattern("/users/:id")
const result = fillRoutePath(user, { id: "Ada Lovelace" })
if (result.ok) console.log(result.path) // /users/Ada%20Lovelace
```

The `edge-kit` subpath provides bounded body readers, form origin checks, query
parsing and response rendering. The `budget`, `errors` and `mount` subpaths
provide request deadlines, framework errors and integration points for adapters.

Import shared types from the root or `@nifrajs/kit/types`.

```ts
import type { MaybePromise } from "@nifrajs/kit/types"

type LoadName = (id: string) => MaybePromise<string>
```

A plugin that only needs to handle requests can accept a `PluginHost`. Keep the
host generic so callers retain their server's route and context types.

```ts
import type { PluginHost } from "@nifrajs/kit"

function identity<Host extends PluginHost>(app: Host): Host {
  return app
}
```

Keep one installation per application so request readers and response hooks
share the same state. See the [package contract](./LLM.md) for the export list
and the [framework reference](https://github.com/nifrajs/nifra/blob/main/llms-full.txt)
for the full Nifra documentation.
