import { cpSync, mkdtempSync, rmSync, symlinkSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"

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
      cpSync(join(root, "core2/src", file), join(dir, file), { recursive: true })
    if (lane === "idempotency") {
      for (const file of ["idempotency.ts", "internal"])
        symlinkSync(join(root, "core2/src", file), join(dir, file))
    }
    for (const name of [
      "errors",
      "server/body",
      "server/bridge-markers",
      "server/http",
      "server/json-text",
      "server/runtime-core",
      "server/request-local",
    ])
      symlinkSync(join(root, "core/src", `${name}.ts`), join(dir, `${name}.ts`))
    return await import(join(dir, entry))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}
