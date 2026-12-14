import { execFileSync } from "node:child_process"
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve, sep } from "node:path"
import { isRecord } from "@nifrajs/utils"

import { prepare } from "../bench/phase3/prepare.ts"
import { kitClosure } from "./kit-closure.ts"

const root = resolve(import.meta.dir, "..")
const packages = ["core", "edge"] as const
type Package = (typeof packages)[number]

function git(cwd: string, ...args: string[]) {
  return execFileSync("git", args, { cwd, encoding: "utf8", maxBuffer: 32 * 1024 * 1024 })
}

function run(cwd: string, ...args: string[]) {
  execFileSync(process.execPath, args, { cwd, stdio: "inherit" })
}

function manifest(path: string): Record<string, unknown> & { repository: Record<string, unknown> } {
  const value: unknown = JSON.parse(readFileSync(path, "utf8"))
  if (!isRecord(value) || !isRecord(value.repository))
    throw new Error(`Invalid workspace manifest: ${path}`)
  return { ...value, repository: value.repository }
}

function renamePackage(path: string, from: string, to: string, preview: boolean) {
  const file = join(path, "package.json")
  const pkg = manifest(file)
  if (
    pkg.name !== `@nifrajs/${from}` ||
    pkg.repository.directory !== `packages/${from}` ||
    (!preview && pkg.private !== true)
  )
    throw new Error(`Unexpected package identity: ${from}`)
  pkg.name = `@nifrajs/${to}`
  pkg.repository.directory = `packages/${to}`
  if (preview) pkg.private = true
  else delete pkg.private
  writeFileSync(file, `${JSON.stringify(pkg, null, 2)}\n`)
}

/** Apply the candidate swap in a disposable repository and retain the tracked oracle tests. */
function swap(cwd: string, name: Package, mirror: boolean) {
  const old = join(cwd, "packages", name)
  const next = `${old}2`
  if (mirror) {
    if (existsSync(next)) throw new Error(`Refusing to replace real ${name}2 with a mirror`)
    cpSync(old, next, { recursive: true, filter: (file) => file !== join(old, "test") })
    renamePackage(next, name, `${name}2`, true)
  }
  if (!existsSync(join(next, "src"))) throw new Error(`Missing candidate ${name}2`)
  renamePackage(next, `${name}2`, name, false)
  const original = join(cwd, ".git", `${name}-oracle`)
  renameSync(old, original)
  renameSync(next, old)
  const tests = join(old, "test")
  if (existsSync(tests)) {
    // Keep candidate-only tests alongside the original suite. Overlaps must be identical.
    for (const file of new Bun.Glob("**/*").scanSync({ cwd: tests, dot: true, onlyFiles: true })) {
      const before = join(original, "test", file)
      if (existsSync(before) && !readFileSync(before).equals(readFileSync(join(tests, file))))
        throw new Error(`Oracle test collision: ${name}/${file}`)
    }
  }
  cpSync(join(original, "test"), tests, { recursive: true })
}

function rekey(cwd: string, targets: readonly Package[]) {
  const moved = targets.map((name) => `packages/${name}`)
  const tracked = git(cwd, "ls-files", "-z").split("\0").filter(Boolean)
  const paths = new Set(moved)
  const oracleTests = new Set(tracked.filter((file) => /^packages\/(core|edge)\/test\//.test(file)))
  for (const dir of moved)
    if (tracked.some((path) => path.startsWith(`${dir}2/`))) paths.add(`${dir}2`)
  const configs = tracked.filter((file) =>
    /^(?:package\.json|tsconfig.*\.json|bunfig\.toml|packages\/[^/]+\/(?:package|tsconfig[^/]*)\.json)$/.test(
      file,
    ),
  )
  const files = new Set([
    ...configs,
    ...moved.flatMap((dir) =>
      Array.from(new Bun.Glob(`${dir}/**/*.{ts,tsx,js,mjs,json,md}`).scanSync({ cwd })),
    ),
  ])
  for (const file of files) {
    if (!existsSync(join(cwd, file)) || oracleTests.has(file) || file.includes("/node_modules/"))
      continue
    const path = join(cwd, file)
    const before = readFileSync(path, "utf8")
    let after = before
    for (const name of targets)
      after = after.replace(
        new RegExp(`(@nifrajs/|packages/)${name}2(?=[/"'\\s]|$)`, "g"),
        `$1${name}`,
      )
    if (file === "package.json") {
      for (const name of targets) {
        const suite = `packages/${name}/test`
        after = after.replaceAll(`${suite} ${suite} `, `${suite} `)
      }
    }
    if (after === before) continue
    writeFileSync(path, after)
    paths.add(file)
  }
  git(cwd, "add", "--", ...paths)
  for (const name of packages) {
    git(
      cwd,
      "diff",
      "--exit-code",
      "--cached",
      "--no-renames",
      "--diff-filter=DMT",
      "HEAD",
      "--",
      `packages/${name}/test`,
    )
    const files = git(cwd, "ls-files", "-z", "--", `packages/${name}/src`)
      .split("\0")
      .filter(Boolean)
    if (!files.length || files.some((file) => !existsSync(join(cwd, file))))
      throw new Error(`Stale index for ${name}`)
    const indexed = new Set(files)
    for (const file of new Bun.Glob(`packages/${name}/src/**/*`).scanSync({
      cwd,
      dot: true,
      onlyFiles: true,
    })) {
      if (!indexed.has(file)) throw new Error(`Untracked source: ${file}`)
    }
  }
}

function install(cwd: string) {
  run(cwd, "install", "--lockfile-only")
  git(cwd, "add", "--", "bun.lock")
  run(cwd, "install", "--frozen-lockfile")
  run(cwd, "run", "scripts/link-for-node.ts")
  for (const file of new Bun.Glob("packages/*/package.json").scanSync({ cwd })) {
    const pkg = manifest(join(cwd, file))
    if (typeof pkg.name !== "string") throw new Error(`Invalid name: ${file}`)
    const path = join(cwd, "node_modules", pkg.name)
    if (pkg.private === true && !existsSync(path)) continue
    const link = realpathSync(path)
    if (!link.startsWith(cwd + sep) || link !== resolve(cwd, file, ".."))
      throw new Error(`External or stale workspace link: ${file}`)
  }
}

function rehearseKit(cwd: string) {
  // Static path contracts inspect both real source trees before forwarding replaces the oracle files.
  run(
    cwd,
    "test",
    "internal/invariants/test/linear-regex.test.ts",
    "internal/invariants/test/source-contracts.test.ts",
  )
  const files = kitClosure(cwd)
  const capture = (lane: Package) =>
    execFileSync(process.execPath, ["scripts/kit-worker.ts", lane, join(cwd, "packages", lane)], {
      cwd,
      encoding: "utf8",
    })
  const original = packages.map(capture)
  for (const file of files) {
    const path = join(cwd, "packages/core/src", file)
    const target = join(cwd, "packages/kit/src", file)
    if (!existsSync(target)) throw Error(`Missing kit module ${file}`)
    // A core test copies src elsewhere. Absolute links keep that copy on the same kit instance.
    const link = target.split(sep).join("/")
    // Preserve query-based re-evaluation of the body lane's runtime probe.
    if (file === "server/body-lane.ts") {
      const code = readFileSync(target, "utf8")
      writeFileSync(
        path,
        code.replaceAll('from "./', `from "${dirname(link).split(sep).join("/")}/`),
      )
    } else writeFileSync(path, `export * from "${link}"\n`)
  }
  git(cwd, "add", "--", ...files.map((file) => `packages/core/src/${file}`))
  git(cwd, "diff", "--exit-code", "HEAD", "--", "packages/core/test", "packages/edge/test")
  packages.forEach((lane, i) => {
    const output = capture(lane)
    if (!output.trim() || output !== original[i]) throw Error(`Kit parity failed for ${lane}`)
    console.log(`kit parity: ${lane} ${output.trim().split("\n").length} rows identical`)
  })
  for (const name of packages) run(cwd, "test", `packages/${name}/test`)
  run(
    cwd,
    "test",
    "packages/middleware/test/attack-replay.test.ts",
    "packages/web/test/attack-replay.test.ts",
    "internal/invariants/test/input-scaling.test.ts",
    "internal/invariants/test/slow-consumers.test.ts",
  )
}

function checkTypeBudgets(cwd: string) {
  const config = join(cwd, ".git", "core2-types.json")
  writeFileSync(
    config,
    JSON.stringify({
      extends: "../tsconfig.json",
      files: ["../internal/invariants/test/server-layout.test.ts"],
      include: ["../packages/core/test/**/*.test-d.ts"],
      compilerOptions: { incremental: false, tsBuildInfoFile: null },
    }),
  )
  run(cwd, "node_modules/typescript/bin/tsc", "-p", config)
  const baselines = { "many-routes": 155189, plugins: 78801, "server.registry": 74425 }
  for (const [name, baseline] of Object.entries(baselines)) {
    writeFileSync(
      config,
      JSON.stringify({
        extends: "../tsconfig.json",
        files: [`../packages/core/test/${name}.test-d.ts`],
        include: [],
        compilerOptions: { incremental: false, tsBuildInfoFile: null },
      }),
    )
    const output = execFileSync(
      process.execPath,
      ["node_modules/typescript/bin/tsc", "--extendedDiagnostics", "-p", config],
      { cwd, encoding: "utf8" },
    )
    const count = /^Instantiations:\s+(\d+)$/m.exec(output)?.[1]
    if (!count) throw Error(`Missing TypeScript instantiations for ${name}`)
    console.log(`${name}: ${count} instantiations (baseline ${baseline})`)
    if (parseInt(count, 10) * 100 > baseline * 105) throw Error(`Exceeded type budget for ${name}`)
  }
}

const pluginConsumers = [
  "middleware",
  "auth",
  "authjs",
  "better-auth",
  "web",
  "graphql",
  "mcp",
  "testing",
]

function verifyPluginConsumers(cwd: string) {
  const directories = pluginConsumers.map((name) => `packages/${name}`)
  const checkSources = () =>
    git(
      cwd,
      "diff",
      "--exit-code",
      "HEAD",
      "--",
      ...directories.flatMap((dir) => [`${dir}/src`, `${dir}/test`]),
    )
  checkSources()
  const config = join(cwd, ".git", "plugin-consumers.json")
  writeFileSync(
    config,
    JSON.stringify({
      extends: "../tsconfig.json",
      files: ["../scripts/fixtures/core2-plugin/contract.test-d.ts"],
      include: directories.flatMap((dir) => [`../${dir}/src/**/*`, `../${dir}/test/**/*`]),
      compilerOptions: { incremental: false, tsBuildInfoFile: null },
    }),
  )
  const tsc = "node_modules/typescript/bin/tsc"
  run(cwd, tsc, "-p", config)
  run(cwd, tsc, "-p", "packages/web/tsconfig.json")
  run(cwd, "scripts/tolerant-test.ts", ...directories.map((dir) => `${dir}/test/`))
  checkSources()
}

function main(args: string[]) {
  const layout = args[0] === "--layout-a" ? "A" : args[0] === "--layout-b" ? "B" : undefined
  const plugins = args.includes("--plugins")
  if (plugins && !layout && !args.includes("--core2"))
    throw Error("--plugins requires a core2 swap")
  if (layout && args.length !== (plugins ? 2 : 1))
    throw Error("Specify one layout and optionally --plugins")
  const kit = args.includes("--kit")
  if (kit && args.length !== 1) throw Error("--kit runs independently of the package swap")
  const mirror = args.includes("--self-test")
  const names = packages.filter((name) => args.includes(`--${name}2`))
  for (const arg of args)
    if (
      !layout &&
      !["--kit", "--core2", "--edge2", "--self-test", "--full", "--plugins"].includes(arg)
    )
      throw new Error(`Unknown option: ${arg}`)
  const targets: readonly Package[] = layout ? ["core"] : names.length ? names : packages
  if (git(root, "status", "--porcelain").trim())
    throw new Error("Commit the rehearsal inputs in the isolated clone first")
  for (const name of targets) {
    if (!layout && !kit && !mirror && !existsSync(join(root, "packages", `${name}2`, "src")))
      throw new Error(`Missing candidate ${name}2`)
  }
  run(root, "test", "internal/invariants/test/core2-parity.test.ts")
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), "nifra-swap-")))
  try {
    git(root, "clone", "--quiet", "--single-branch", "--no-hardlinks", root, cwd)
    if (layout) {
      run(cwd, "install", "--frozen-lockfile")
      prepare(cwd, layout)
      run(cwd, "test", "internal/invariants/test/core2-parity.test.ts")
    }
    if (kit) {
      install(cwd)
      run(cwd, "run", "build")
      return rehearseKit(cwd)
    }
    console.log(
      mirror
        ? "Rehearsal self-test with temporary oracle mirrors"
        : "Rehearsing candidate packages",
      targets.map((name) => `${name}2`),
    )
    for (const name of targets) swap(cwd, name, mirror)
    rekey(cwd, targets)
    install(cwd)
    run(cwd, "run", "build")
    git(cwd, "diff", "--exit-code", "--", "packages/core/test", "packages/edge/test")
    if (layout || args.includes("--core2")) {
      // The physical-copy test installs a second core under tmpdir. Both copies resolve one kit.
      const tmp = realpathSync(mkdtempSync(join(tmpdir(), "nifra-layout-tests-")))
      try {
        const scope = join(tmp, "node_modules", "@nifrajs")
        mkdirSync(scope, { recursive: true })
        symlinkSync(join(cwd, "packages/kit"), join(scope, "kit"), "junction")
        execFileSync(process.execPath, ["test", "packages/core/test"], {
          cwd,
          stdio: "inherit",
          env: { ...process.env, TMPDIR: tmp, TEMP: tmp, TMP: tmp },
        })
      } finally {
        rmSync(tmp, { recursive: true, force: true })
      }
    } else run(cwd, "test", "packages/core/test")
    run(cwd, "test", "packages/edge/test")
    if (layout || plugins) checkTypeBudgets(cwd)
    if (plugins) verifyPluginConsumers(cwd)
    if (args.includes("--full")) {
      execFileSync("cargo", ["build", "--release", "--locked", "-p", "nifra-napi"], {
        cwd: join(cwd, "native/nifra-engine"),
        stdio: "inherit",
      })
      run(cwd, "run", "check:release")
    }
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
}
if (import.meta.main) main(process.argv.slice(2))
