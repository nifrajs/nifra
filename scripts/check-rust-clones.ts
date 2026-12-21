/**
 * Rust clone ratchet: no Rust crate's own production sources may gain duplicated code.
 *
 * Mirrors `scripts/check-clones.ts` for Rust crates (`native/nifra-engine/crates/<crate>/src/**`
 * and `examples/web-rust/counter-crate/src/**`). Every tracked `.rs` file is tokenized without
 * `use` imports, attributes, comments, or `#[cfg(test)]` blocks, and every run of at least
 * {@link WINDOW} identical tokens appearing twice inside one crate is a clone. A crate's count is
 * its tokens that lie inside a clone, every copy included. No count may rise above the committed
 * `rust-clones-baseline.json`, freezing existing duplication while keeping new code DRY.
 *
 * ## Usage
 *
 *   bun run check:rust-clones                             # verify no crate gained cloned tokens
 *   bun run check:rust-clones --update                    # lower the baseline to current counts
 *   bun run check:rust-clones --update --accept-increase  # ...and raise entries that grew
 */

import { spawnSync } from "node:child_process"
import { readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { codeUnitOrder } from "./code-unit-order.ts"
import { lexRust } from "./rust-lexer.ts"

const ROOT = join(import.meta.dirname, "..")
const DEFAULT_BASELINE = join(ROOT, "rust-clones-baseline.json")

/** Tokens a run must share to count: shorter repeats are idiom, not copies. */
export const WINDOW = 60
// A window seen more often than this is shared boilerplate, not one copied block.
const BUCKET_CAP = 24
// Clones listed per crate that grew; longest first.
const REPORTED = 20

export interface SourceText {
  readonly path: string
  readonly text: string
}

interface Token {
  readonly id: number
  readonly line: number
}

/**
 * Tokenize a Rust file for clone detection: strips comments, `#[cfg(test)]` blocks, attributes
 * (`#[...]` / `#![...]`), and `use ...;` import items, interning each remaining token via `ids`.
 */
export function tokenizeRust(file: SourceText, ids: Map<string, number>): Token[] {
  const lexed = lexRust(file.text)
  const tokens: Token[] = []

  for (let i = 0; i < lexed.length; i++) {
    const tok = lexed[i]
    if (tok === undefined) continue
    if (tok.kind === "comment" || tok.inTest) continue

    // Skip attributes: `#[...]` and `#![...]`
    if (tok.kind === "punct" && tok.text === "#") {
      const next = lexed[i + 1]
      const offset = next?.text === "!" ? 2 : 1
      if (lexed[i + offset]?.text === "[") {
        let depth = 0
        for (let k = i + offset; k < lexed.length; k++) {
          const cur = lexed[k]
          if (cur === undefined) break
          if (cur.kind === "punct" && cur.text === "[") depth++
          else if (cur.kind === "punct" && cur.text === "]") {
            depth--
            if (depth === 0) {
              i = k
              break
            }
          }
        }
        continue
      }
    }

    // Skip `use ...;` import statements (and `pub use ...;`)
    if (tok.kind === "ident" && tok.text === "use") {
      while (i < lexed.length && lexed[i]?.text !== ";") i++
      continue
    }

    let id = ids.get(tok.text)
    if (id === undefined) {
      id = ids.size + 1
      ids.set(tok.text, id)
    }
    tokens.push({ id, line: tok.line })
  }

  return tokens
}

export interface CloneSite {
  readonly path: string
  readonly firstLine: number
  readonly lastLine: number
}

/** One run of at least WINDOW tokens that two places in a Rust crate share. */
export interface Clone {
  readonly crateName: string
  readonly tokens: number
  readonly a: CloneSite
  readonly b: CloneSite
}

export function crateOf(path: string): string {
  const parts = path.split("/")
  const cratesIdx = parts.indexOf("crates")
  if (cratesIdx >= 0 && parts[cratesIdx + 1] !== undefined) {
    return parts[cratesIdx + 1] ?? path
  }
  const srcIdx = parts.indexOf("src")
  if (srcIdx > 0 && parts[srcIdx - 1] !== undefined) {
    return parts[srcIdx - 1] ?? path
  }
  return parts[0] ?? path
}

interface Diagonal {
  readonly fileA: number
  readonly fileB: number
  readonly offset: number
  readonly starts: number[]
}

/** Tokens inside a clone, every copy included, per crate. */
export type Counts = Record<string, number>

/** The clones inside each Rust crate, and each crate's tokens that lie inside one. */
export function findRustClones(files: readonly SourceText[]): {
  readonly clones: Clone[]
  readonly counts: Counts
} {
  const ids = new Map<string, number>()
  const streams = files.map((file) => tokenizeRust(file, ids))

  const buckets = new Map<string, Array<readonly [number, number]>>()
  streams.forEach((tokens, file) => {
    for (let at = 0; at + WINDOW <= tokens.length; at++) {
      let h1 = 2166136261
      let h2 = 5381
      for (let k = at; k < at + WINDOW; k++) {
        const id = tokens[k]?.id ?? 0
        h1 = Math.imul(h1 ^ id, 16777619)
        h2 = (Math.imul(h2, 33) + id) | 0
      }
      const key = `${h1}:${h2}`
      const bucket = buckets.get(key)
      if (bucket === undefined) buckets.set(key, [[file, at]])
      else if (bucket.length <= BUCKET_CAP) bucket.push([file, at])
    }
  })

  const diagonals = new Map<string, Diagonal>()
  for (const bucket of buckets.values()) {
    if (bucket.length < 2 || bucket.length > BUCKET_CAP) continue
    bucket.forEach(([fileA, atA], x) => {
      for (const [fileB, atB] of bucket.slice(x + 1)) {
        if (crateOf(files[fileA]?.path ?? "") !== crateOf(files[fileB]?.path ?? "")) continue
        if (fileA === fileB && Math.abs(atA - atB) < WINDOW) continue
        const offset = atA - atB
        const key = `${fileA}:${fileB}:${offset}`
        const diagonal = diagonals.get(key)
        if (diagonal === undefined) diagonals.set(key, { fileA, fileB, offset, starts: [atA] })
        else diagonal.starts.push(atA)
      }
    })
  }

  const covered = streams.map((tokens) => new Uint8Array(tokens.length))
  const site = (file: number, start: number, end: number): CloneSite => {
    covered[file]?.fill(1, start, end + 1)
    const tokens = streams[file] ?? []
    return {
      path: files[file]?.path ?? "",
      firstLine: tokens[start]?.line ?? 0,
      lastLine: tokens[end]?.line ?? 0,
    }
  }

  const clones: Clone[] = []
  for (const { fileA, fileB, offset, starts } of diagonals.values()) {
    starts.sort((x, y) => x - y)
    let first = starts[0] ?? 0
    let last = first
    const flush = (): void => {
      clones.push({
        crateName: crateOf(files[fileA]?.path ?? ""),
        tokens: last - first + WINDOW,
        a: site(fileA, first, last + WINDOW - 1),
        b: site(fileB, first - offset, last - offset + WINDOW - 1),
      })
    }
    for (const at of starts.slice(1)) {
      if (at === last + 1) {
        last = at
        continue
      }
      flush()
      first = at
      last = at
    }
    flush()
  }

  const counts: Counts = {}
  covered.forEach((marks, file) => {
    const inside = marks.reduce((sum, mark) => sum + mark, 0)
    if (inside === 0) return
    const name = crateOf(files[file]?.path ?? "")
    counts[name] = (counts[name] ?? 0) + inside
  })

  const order = (x: Clone, y: Clone): number =>
    y.tokens - x.tokens ||
    codeUnitOrder(x.a.path, y.a.path) ||
    x.a.firstLine - y.a.firstLine ||
    codeUnitOrder(x.b.path, y.b.path) ||
    x.b.firstLine - y.b.firstLine

  return {
    clones: clones.sort(order),
    counts: Object.fromEntries(Object.entries(counts).sort(([x], [y]) => codeUnitOrder(x, y))),
  }
}

export interface Change {
  readonly crateName: string
  readonly was: number
  readonly now: number
}

export function compareCounts(
  baseline: Counts,
  current: Counts,
): { readonly increased: Change[]; readonly decreased: Change[] } {
  const increased: Change[] = []
  const decreased: Change[] = []
  for (const crateName of new Set([...Object.keys(baseline), ...Object.keys(current)])) {
    const was = baseline[crateName] ?? 0
    const now = current[crateName] ?? 0
    if (now > was) increased.push({ crateName, was, now })
    else if (now < was) decreased.push({ crateName, was, now })
  }
  const order = (a: Change, b: Change): number => codeUnitOrder(a.crateName, b.crateName)
  return { increased: increased.sort(order), decreased: decreased.sort(order) }
}

async function rustSources(cwd: string): Promise<SourceText[]> {
  const result = spawnSync(
    "git",
    [
      "ls-files",
      "-z",
      "native/nifra-engine/crates/*/src/**",
      "native/nifra-engine2/crates/*/src/**",
      "examples/web-rust/counter-crate/src/**",
    ],
    { cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  )
  if (result.error !== undefined) throw result.error
  if (result.status !== 0) throw new Error(`git ls-files failed:\n${result.stderr}`)
  const paths = result.stdout
    .split("\0")
    .filter((p) => p.endsWith(".rs"))
    .sort(codeUnitOrder)
  return Promise.all(
    paths.map(async (path) => ({ path, text: await readFile(join(cwd, path), "utf8") })),
  )
}

export interface RatchetOutcome {
  readonly code: 0 | 1 | 2
  readonly report: readonly string[]
}

export interface RatchetPaths {
  readonly cwd?: string
  readonly baseline?: string
}

export async function run(
  argv: readonly string[] = process.argv,
  paths: RatchetPaths = {},
): Promise<RatchetOutcome> {
  const update = argv.includes("--update")
  const acceptIncrease = argv.includes("--accept-increase")
  const baselinePath = paths.baseline ?? DEFAULT_BASELINE
  if (acceptIncrease && !update) {
    return {
      code: 2,
      report: [
        "[rust-clones] --accept-increase does nothing without --update. Nothing was written.",
      ],
    }
  }

  let found: ReturnType<typeof findRustClones>
  try {
    found = findRustClones(await rustSources(paths.cwd ?? ROOT))
  } catch (error) {
    return {
      code: 2,
      report: [`[rust-clones] could not run: ${error instanceof Error ? error.message : error}`],
    }
  }
  const current = found.counts
  const total = Object.values(current).reduce((sum, count) => sum + count, 0)
  const write = (counts: Counts): Promise<void> =>
    writeFile(baselinePath, `${JSON.stringify(counts, null, 2)}\n`)

  const baselineText = await readFile(baselinePath, "utf8").catch(() => undefined)
  if (baselineText === undefined) {
    if (!update) {
      return {
        code: 2,
        report: [
          `[rust-clones] no ${baselinePath}. Create it once with: bun run check:rust-clones --update`,
        ],
      }
    }
    await write(current)
    return { code: 0, report: [`[rust-clones] baseline created: ${total} cloned tokens`] }
  }

  const baseline: Counts = JSON.parse(baselineText)
  const { increased, decreased } = compareCounts(baseline, current)
  if (increased.length > 0 && !acceptIncrease) {
    const report = [`[rust-clones] cloned tokens increased in ${increased.length} crate(s):`, ""]
    for (const change of increased) {
      report.push(`  ${change.crateName}: ${change.was} -> ${change.now}`)
      const own = found.clones.filter((clone) => clone.crateName === change.crateName)
      for (const { tokens, a, b } of own.slice(0, REPORTED)) {
        report.push(
          `    ${tokens} tokens: ${a.path}:${a.firstLine}-${a.lastLine} = ${b.path}:${b.firstLine}-${b.lastLine}`,
        )
      }
      if (own.length > REPORTED) report.push(`    ...and ${own.length - REPORTED} more`)
    }
    report.push(
      "",
      "Reuse the existing code instead of copying it. If the copy only moved, say so explicitly:",
      "  bun run check:rust-clones --update --accept-increase",
    )
    return { code: 1, report }
  }

  if (update) {
    const next: Counts = { ...baseline }
    for (const change of decreased) next[change.crateName] = change.now
    for (const change of acceptIncrease ? increased : []) next[change.crateName] = change.now
    for (const [name, count] of Object.entries(next)) if (count === 0) delete next[name]
    await write(Object.fromEntries(Object.entries(next).sort(([a], [b]) => codeUnitOrder(a, b))))
    const raised = acceptIncrease
      ? increased.map((c) => `  raised ${c.crateName}: ${c.was} -> ${c.now}`)
      : []
    return {
      code: 0,
      report: [`[rust-clones] baseline updated: ${total} cloned tokens`, ...raised],
    }
  }

  const below =
    decreased.length > 0
      ? ` (${decreased.length} crate(s) below it - lock them in with --update)`
      : ""
  return {
    code: 0,
    report: [`[rust-clones] ok - ${total} cloned tokens, no crate above baseline${below}`],
  }
}

const isEntrypoint =
  typeof process !== "undefined" &&
  process.argv[1] !== undefined &&
  (process.argv[1].endsWith("check-rust-clones.ts") ||
    process.argv[1].endsWith("check-rust-clones"))

if (isEntrypoint) {
  const outcome = await run()
  for (const line of outcome.report) {
    if (outcome.code === 0) console.log(line)
    else console.error(line)
  }
  process.exit(outcome.code)
}
