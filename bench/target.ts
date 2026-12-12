import { existsSync } from "node:fs"
import { resolve } from "node:path"

const targets = ["core", "core2", "edge", "edge2"] as const
type Target = (typeof targets)[number]

/** Validate benchmark selection before importing any framework implementation. */
export function benchmarkTarget(args: readonly string[]): Target {
  const selections = args.flatMap((arg, i) =>
    arg === "--target" ? [args[i + 1]] : arg.startsWith("--target=") ? [arg.slice(9)] : [],
  )
  if (selections.length === 0) return "core"
  const target = targets.find((t) => selections[0] === t)
  if (!target || selections.length !== 1)
    throw new Error("Expected one --target core|core2|edge|edge2")
  if (!existsSync(resolve(import.meta.dir, "../packages", target, "package.json")))
    throw new Error(`Missing benchmark target: ${target}`)
  return target
}
