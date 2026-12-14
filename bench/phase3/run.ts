import { execFileSync, spawnSync } from "node:child_process"
import { cpSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { measurement, type Round, sample, verdict } from "./decision.ts"
import { prepare } from "./prepare.ts"

const root = resolve(import.meta.dir, "../..")
const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8" }).trim()

export function declarations(dir: string, layout: "A" | "B") {
  const dist = join(dir, "packages/core2/dist")
  const facade = readFileSync(join(dist, "server/server.d.ts"), "utf8")
  if (layout === "A") {
    const server = readFileSync(join(dist, "server/server.js"), "utf8")
    const dispatch = readFileSync(join(dist, "server/dispatch.js"), "utf8")
    if (
      !server.includes("kernelFetchSource(this,") ||
      !dispatch.includes("kernelDispatch(state,") ||
      !dispatch.includes("kernelRouteAndRun(state,")
    )
      throw Error("Expected direct receiver calls on the web dispatch path")
    const fused = readFileSync(join(dist, "server/fused-body.js"), "utf8")
    if (
      !fused.includes('bodySchema["~standard"].validate(parsed)') ||
      !fused.includes("new RequestContext(") ||
      !fused.includes("RequestContext.native(")
    )
      throw Error("Fused JSON no longer constructs the context and validates inline")
    const markers = facade.match(/\bprivate\b/g)
    if (markers?.length !== 1 || !facade.includes("private readonly serverIdentity;"))
      throw Error("Missing nominal marker")
    const original = readFileSync(join(dir, "packages/core/src/server/server.ts"), "utf8")
    for (const match of original.matchAll(
      /^ {2}(?:declare )?private (?:readonly |async )?(\w+)/gm,
    )) {
      if (new RegExp(`^    (?:readonly )?${match[1]}\\b`, "m").test(facade))
        throw Error(`Leaked field ${match[1]}`)
    }
  }
  cpSync(dist, join(dir, "second-dist"), { recursive: true })
  writeFileSync(
    join(dir, "merge.ts"),
    `import {server} from "./packages/core2/dist/server.js"
import {server as other} from "./second-dist/server.js"
const app=server().get("/users/:id", c=>({id:c.params.id}))
app.merge(server().get("/second",()=>true))
app.merge(other())`,
  )
  const result = spawnSync(
    process.execPath,
    [
      "node_modules/typescript/bin/tsc",
      "--ignoreConfig",
      "--strict",
      "--noEmit",
      "--module",
      "esnext",
      "--target",
      "esnext",
      "--moduleResolution",
      "bundler",
      "--types",
      "bun",
      "--skipLibCheck",
      "merge.ts",
    ],
    { cwd: dir, encoding: "utf8" },
  )
  if (
    result.status !== 2 ||
    (result.stdout.match(/error TS/g) ?? []).length !== 1 ||
    !result.stdout.includes("merge.ts(5,11): error TS2345") ||
    (layout === "A" &&
      !result.stdout.includes("separate declarations of a private property 'serverIdentity'"))
  )
    throw Error(result.stdout + result.stderr)
  console.log(layout, "cross-copy merge rejected", result.stdout.trim().split("\n").at(-1))
}

function build(dir: string, layout: "A" | "B") {
  git(root, "clone", "--quiet", "--no-hardlinks", "--single-branch", root, dir)
  const run = (...args: string[]) =>
    execFileSync(process.execPath, args, { cwd: dir, stdio: "inherit" })
  run("install", "--frozen-lockfile")
  prepare(dir, layout)
  for (const pkg of ["kit", "core", "core2"]) run("run", "--cwd", `packages/${pkg}`, "build")
  declarations(dir, layout)
  run("test", "internal/invariants/test/core2-parity.test.ts")
  git(dir, "diff", "--exit-code", "HEAD", "--", "packages/core", "packages/edge")
}

export function measure(dir: string, target: "core" | "core2", failures: string[], slot: string) {
  const metrics: Record<string, unknown> = {}
  for (const [script, ...flags] of [
    ["bench/http/_fetch-micro.ts", "--check", "--metrics"],
    ["bench/http/middleware-overhead.ts", "--check", "--metrics"],
    ["bench/phase3/native.ts"],
    ["bench/size/run.ts", "--bare-bytes"],
  ] as const) {
    const output = spawnSync(process.execPath, [script, "--target", target, ...flags], {
      cwd: dir,
      encoding: "utf8",
      env: { ...process.env, NODE_ENV: "production" },
    })
    if (output.error) throw output.error
    const { metrics: values, failure } = measurement(script, output)
    if (failure) {
      const reason = `${slot} ${failure}`
      failures.push(reason)
      console.error(reason)
    }
    Object.assign(metrics, values)
  }
  const result = sample(metrics)
  console.log(dir, target, JSON.stringify(result))
  return result
}

if (import.meta.main) {
  if (git(root, "status", "--porcelain"))
    throw Error("Commit the race inputs in the isolated checkout first")
  const temp = realpathSync(mkdtempSync(join(tmpdir(), "nifra-race-")))
  try {
    const a = join(temp, "A")
    const b = join(temp, "B")
    build(a, "A")
    build(b, "B")
    const rounds: Round[] = []
    const failures: string[] = []
    for (let i = 0; i < 6; i++) {
      const read = (slot: keyof Round, dir: string) =>
        measure(
          dir,
          slot === "A" || slot === "B" ? "core2" : "core",
          failures,
          `round ${i + 1} ${slot}`,
        )
      const first = read("first", i % 2 ? a : b)
      const candidates =
        i % 2 ? { B: read("B", b), A: read("A", a) } : { A: read("A", a), B: read("B", b) }
      const last = read("last", i % 2 ? b : a)
      rounds.push({ first, ...candidates, last })
    }
    const result = verdict(rounds, failures)
    const evidence = {
      commit: git(root, "rev-parse", "HEAD"),
      bun: Bun.version,
      platform: process.platform,
      arch: process.arch,
      rounds,
      ...result,
    }
    const out = process.env.NIFRA_LAYOUT_REPORT ?? join(root, ".git", "phase3-results.json")
    writeFileSync(out, `${JSON.stringify(evidence, null, 2)}\n`)
    console.log(JSON.stringify(result))
    if (result.layout === "STOP") process.exitCode = 1
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
}
