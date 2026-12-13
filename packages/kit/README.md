# @nifrajs/kit

Shared HTTP primitives for Nifra servers. This package has no runtime dependencies.

Use `MaybePromise<T>` for a callback that can return a value synchronously or asynchronously.

```ts
import type { MaybePromise } from "@nifrajs/kit/types"

type LoadName = (id: string) => MaybePromise<string>
```

The package root also exports `MaybePromise`. Both imports are type-only.

See the [package contract](./LLM.md) for the export list and the
[framework reference](https://github.com/nifrajs/nifra/blob/main/llms-full.txt) for the full Nifra documentation.
