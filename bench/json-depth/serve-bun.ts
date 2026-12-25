import { resolve } from "node:path"
import { makeApp } from "./app.ts"

// Bun maps `@nifrajs/*` by the tsconfig of the working directory, which can be the other tree.
const tree = resolve(import.meta.dir, "../..")
const core = Bun.resolveSync("@nifrajs/core/server", import.meta.dir)
const kit = Bun.resolveSync("@nifrajs/kit/server/body-lane", `${tree}/packages/core/src`)
for (const path of [core, kit])
  if (!path.startsWith(`${tree}/packages/`)) throw new Error(`${path} is outside ${tree}`)

makeApp(process.argv[3] === "off").listen(Number(process.argv[2]))
