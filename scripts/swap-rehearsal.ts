import { execFileSync } from "node:child_process"
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve, sep } from "node:path"
import { isRecord } from "@nifrajs/utils"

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

function main(args: string[]) {
  const mirror = args.includes("--self-test")
  const names = packages.filter((name) => args.includes(`--${name}2`))
  for (const arg of args)
    if (!["--core2", "--edge2", "--self-test", "--full"].includes(arg))
      throw new Error(`Unknown option: ${arg}`)
  const targets = names.length ? names : packages
  if (git(root, "status", "--porcelain").trim())
    throw new Error("Commit the rehearsal inputs in the isolated clone first")
  for (const name of targets) {
    if (!mirror && !existsSync(join(root, "packages", `${name}2`, "src")))
      throw new Error(`Missing candidate ${name}2`)
  }
  run(root, "test", "internal/invariants/test/core2-parity.test.ts")
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), "nifra-swap-")))
  try {
    git(root, "clone", "--quiet", "--single-branch", "--no-hardlinks", root, cwd)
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
    run(cwd, "test", "packages/core/test")
    run(cwd, "test", "packages/edge/test")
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
