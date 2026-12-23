import type { BunPlugin } from "bun"
import { aot } from "elysia/plugin/aot/bun"

// The generated manifest imports these by name, which would resolve from the working directory and
// find the root install's Elysia 1.
const from = (specifier: string): string => Bun.resolveSync(specifier, import.meta.dir)

/** `elysia/plugin/aot/bun` bound to this package's Elysia, wherever the build is started. */
export const aotPlugin = (entry: string, options: Parameters<typeof aot>[1]): BunPlugin =>
  aot(entry, {
    registerFrom: from("elysia"),
    reconstructFrom: from("elysia/reconstruct"),
    routeShapeFrom: from("elysia/route-shape"),
    ...options,
  })
