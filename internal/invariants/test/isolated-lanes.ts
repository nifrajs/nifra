import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"

/** Link every entry of `from` that `to` lacks, so the copied lane files resolve their siblings. */
function linkRest(from: string, to: string) {
  for (const name of readdirSync(from)) {
    const target = join(to, name)
    const source = join(from, name)
    if (!existsSync(target)) symlinkSync(source, target)
    else if (statSync(source).isDirectory() && statSync(target).isDirectory())
      linkRest(source, target)
  }
}

/** Load the split lane with the same private context symbols as the running oracle server. */
export function loadPortedLane(
  lane: "idempotency",
): Promise<typeof import("@nifrajs/core/idempotency-plugin")>
export function loadPortedLane(lane: "sse"): Promise<typeof import("@nifrajs/core/sse")>
export async function loadPortedLane(lane: "idempotency" | "sse"): Promise<unknown> {
  const root = resolve(import.meta.dir, "../../../packages")
  const dir = mkdtempSync(join(tmpdir(), "nifra-lane-"))
  try {
    const entry = lane === "sse" ? "server/sse.ts" : "idempotency-plugin.ts"
    const files =
      lane === "sse" ? ["server/sse"] : ["server/idempotency-lane", "server/idempotency-lane.ts"]
    for (const file of [entry, "server/install.ts", ...files])
      cpSync(join(root, "core/src", file), join(dir, file), { recursive: true })
    linkRest(join(root, "core/src"), dir)
    // The copy sits outside the workspace, so the shared kit it imports is linked beside it.
    mkdirSync(join(dir, "node_modules/@nifrajs"), { recursive: true })
    symlinkSync(join(root, "kit"), join(dir, "node_modules/@nifrajs/kit"), "junction")
    return await import(join(dir, entry))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}
