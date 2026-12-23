/**
 * Worst-case benchmark server for the DENO section, selected by CLI arg. Identical app
 * to the Bun/Node sections (see _app.ts).
 *
 *   deno run --allow-net --allow-env --no-check bench/http/worst-case/serve-deno.ts <nifra> <port>
 */
const framework = Deno.args[0]
const port = Number(Deno.args[1])

import { serveFetch } from "../deno-ingress.ts"

if (!Number.isInteger(port)) {
  throw new Error(
    "usage: deno run --allow-net --allow-env --no-check bench/http/worst-case/serve-deno.ts <nifra> <port>",
  )
}

if (framework === "nifra") {
  const { makeWorstNifraApp } = await import("./_app.ts")
  const app = makeWorstNifraApp()
  serveFetch(app.fetch.bind(app), port)
} else {
  throw new Error(`unknown framework: ${framework ?? "(none)"}`)
}
