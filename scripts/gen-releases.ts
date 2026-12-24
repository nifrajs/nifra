/**
 * Write `site/shared/data/releases.json`, the data behind `/blog/releases`, from the published
 * packages' CHANGELOGs. `release:prepare` runs it, so a release pull request carries its own post.
 *
 *   bun scripts/gen-releases.ts                  # rewrite the file
 *   bun scripts/gen-releases.ts --print 5.20.0   # one release as markdown, to post elsewhere
 *
 * A version keeps the date it already has in the file. A new one takes the date its heading first
 * reached a CHANGELOG in git, or today when it is not committed yet.
 */
import { execFileSync } from "node:child_process"
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import type { ChangeKind, Release } from "../site/shared/data/releases.ts"
import { releaseSlug } from "../site/shared/data/releases.ts"
import { codeUnitOrder } from "./code-unit-order.ts"
import { publishedPackages } from "./public-package-manifest.ts"
import { ownChanges, versionSection } from "./release-notes.ts"

const ROOT = join(import.meta.dir, "..")
export const RELEASES_FILE = "site/shared/data/releases.json"

const KINDS: readonly ChangeKind[] = ["major", "minor", "patch"]
/** The versions that get a release page. A prerelease has none. */
const STABLE = String.raw`\d+\.\d+\.\d+`
const HEADINGS: Record<ChangeKind, string> = {
  major: "Breaking changes",
  minor: "New",
  patch: "Fixes and improvements",
}

export interface Changelog {
  readonly name: string
  readonly changelog: string
}

export interface Change {
  readonly kind: ChangeKind
  readonly packages: string[]
  readonly markdown: string
}

/** A package's own entries under one version, each with its change type and without its commit hash. */
const entriesOf = (section: string): { kind: ChangeKind; markdown: string }[] => {
  const entries: { kind: ChangeKind; lines: string[] }[] = []
  let kind: ChangeKind = "patch"
  let open: string[] | undefined
  for (const line of section.split("\n")) {
    const heading = /^### (Major|Minor|Patch) Changes/.exec(line)
    if (heading !== null) {
      const named = heading[1]?.toLowerCase()
      kind = KINDS.find((candidate) => candidate === named) ?? kind
      open = undefined
    } else if (line.startsWith("- ")) {
      open = [line.slice(2).replace(/^[0-9a-f]{7,40}: /, "")]
      entries.push({ kind, lines: open })
    } else open?.push(line.replace(/^ {1,2}/, ""))
  }
  return entries.map((entry) => ({ kind: entry.kind, markdown: entry.lines.join("\n").trim() }))
}

/** One version's changes. An entry that several packages carry is listed once, naming all of them. */
export const changesOf = (version: string, packages: readonly Changelog[]): Change[] => {
  const byText = new Map<string, Change>()
  for (const pkg of [...packages].sort((a, b) => codeUnitOrder(a.name, b.name))) {
    const own = ownChanges(versionSection(pkg.changelog, version) ?? "")
    if (own === undefined) continue
    for (const { kind, markdown } of entriesOf(own)) {
      const seen = byText.get(markdown)
      if (seen === undefined) {
        byText.set(markdown, { kind, packages: [pkg.name], markdown })
        continue
      }
      if (!seen.packages.includes(pkg.name)) seen.packages.push(pkg.name)
      // One entry can be a patch to one package and new in another: the larger change names it.
      if (KINDS.indexOf(kind) < KINDS.indexOf(seen.kind)) byText.set(markdown, { ...seen, kind })
    }
  }
  return [...byText.values()].sort((a, b) => KINDS.indexOf(a.kind) - KINDS.indexOf(b.kind))
}

const summaryOf = (markdown: string): string => {
  const text = (markdown.split("\n\n")[0] ?? "")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[`*]/g, "")
    .replace(/\s+/g, " ")
    .trim()
  const sentence = /^.*?[.!?](?= |$)/.exec(text)?.[0] ?? text
  return sentence.length <= 200 ? sentence : `${sentence.slice(0, 197).replace(/\s+\S*$/, "")}...`
}

const render = (markdown: string): string =>
  Bun.markdown.html(markdown, { noHtmlBlocks: true, noHtmlSpans: true, tagFilter: true }).trim()

const newestFirst = (a: string, b: string): number => Bun.semver.order(b, a)

export const releasesFrom = (
  packages: readonly Changelog[],
  dateOf: (version: string) => string,
): Release[] => {
  const versions = new Set(
    packages.flatMap((pkg) =>
      [...pkg.changelog.matchAll(new RegExp(`^## (${STABLE})\\r?$`, "gm"))].flatMap((match) =>
        match.slice(1),
      ),
    ),
  )
  return [...versions].sort(newestFirst).flatMap((version) => {
    const changes = changesOf(version, packages)
    const lead = changes[0]
    if (lead === undefined) return []
    return [
      {
        version,
        date: dateOf(version),
        summary: summaryOf(lead.markdown),
        changes: changes.map(({ kind, packages: names, markdown }) => ({
          kind,
          packages: names,
          html: render(markdown),
        })),
      },
    ]
  })
}

export const publishedChangelogs = (root: string = ROOT): Changelog[] =>
  publishedPackages(root).flatMap((pkg) => {
    const path = join(root, "packages", pkg.dir, "CHANGELOG.md")
    return existsSync(path) ? [{ name: pkg.name, changelog: readFileSync(path, "utf8") }] : []
  })

export const readReleases = (root: string = ROOT): Release[] => {
  const path = join(root, RELEASES_FILE)
  if (!existsSync(path)) return []
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: this script is the only writer of the file.
  return JSON.parse(readFileSync(path, "utf8")) as Release[]
}

/** The date each version heading first appeared in a CHANGELOG, by git history. */
const historyDates = (root: string): Map<string, string> => {
  const log = execFileSync(
    "git",
    ["log", "--reverse", "-p", "-U0", "--format=@@date %cs", "--", "packages/*/CHANGELOG.md"],
    { cwd: root, encoding: "utf8", maxBuffer: 512 * 1024 * 1024 },
  )
  const dates = new Map<string, string>()
  let date = ""
  for (const line of log.split("\n")) {
    if (line.startsWith("@@date ")) date = line.slice(7)
    const version = /^\+## (\d+\.\d+\.\d+)$/.exec(line)?.[1]
    if (version !== undefined && !dates.has(version)) dates.set(version, date)
  }
  return dates
}

export const releaseMarkdown = (version: string, changes: readonly Change[]): string => {
  const sections = KINDS.flatMap((kind) => {
    const entries = changes.filter((change) => change.kind === kind)
    if (entries.length === 0) return []
    const list = entries.map(
      (entry) => `- ${entry.markdown.replaceAll("\n", "\n  ")}\n  (${entry.packages.join(", ")})`,
    )
    return [`## ${HEADINGS[kind]}\n\n${list.join("\n\n")}`]
  })
  const url = `https://nifra.dev/blog/releases/${releaseSlug(version)}`
  return `${[`# Nifra ${version}`, ...sections, url].join("\n\n")}\n`
}

if (import.meta.main) {
  const packages = publishedChangelogs()
  const printAt = process.argv.indexOf("--print")
  if (printAt !== -1) {
    const version = process.argv[printAt + 1] ?? ""
    if (!new RegExp(`^${STABLE}$`).test(version))
      throw new Error(`gen-releases: "${version}" has no release page; pass a stable version`)
    const changes = changesOf(version, packages)
    if (changes.length === 0) throw new Error(`gen-releases: no changes recorded for "${version}"`)
    process.stdout.write(releaseMarkdown(version, changes))
  } else {
    const known = new Map(readReleases().map((release) => [release.version, release.date]))
    const history = historyDates(ROOT)
    const today = new Date().toISOString().slice(0, 10)
    const releases = releasesFrom(
      packages,
      (version) => known.get(version) ?? history.get(version) ?? today,
    )
    writeFileSync(join(ROOT, RELEASES_FILE), `${JSON.stringify(releases, null, 2)}\n`)
    console.log(`${RELEASES_FILE}: ${releases.length} releases, newest ${releases[0]?.version}`)
  }
}
