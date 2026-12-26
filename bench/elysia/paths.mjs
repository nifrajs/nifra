// Plain JavaScript: the Node profiling runner reads it too.
import { fileURLToPath } from "node:url"

const APPS = ["http", "realworld", "realworld-body", "worst", "realtime", "quote"]
const RUNTIMES = ["bun", "node", "deno"]

/** @returns {name is "http" | "realworld" | "realworld-body" | "worst" | "realtime" | "quote"} */
export const isElysiaApp = (name) => APPS.includes(name)

/** @typedef {"bun" | "node" | "deno"} Runtime */

/** @returns {name is Runtime} */
export const isRuntime = (name) => RUNTIMES.includes(name)

/** `BENCH_GENERIC` changes the routes of the worst-case app, so it gets its own bundle. */
export const bundleDir = (app, runtime) =>
  fileURLToPath(
    new URL(
      `../.elysia-aot/${app}-${runtime}${process.env.BENCH_GENERIC === "1" ? "-generic" : ""}`,
      import.meta.url,
    ),
  )
