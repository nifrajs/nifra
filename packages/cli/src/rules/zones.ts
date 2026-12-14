/**
 * NF-C028 and NF-C029: the frontend/backend zone rules, checked from source.
 *
 * Every browser build and dev server enforces these already; this reports them without building,
 * with the same classifier (`@nifrajs/web/zones`) so the three can never disagree. NF-C004 owns
 * browser code reaching server code (with the chain); NF-C028 owns the other directions: a zoned
 * file importing one in no zone, backend code importing frontend code, and shared code importing
 * anything but shared code. NF-C029 owns private environment reads in browser code.
 */
import { existsSync, readFileSync } from "node:fs"
import { isAbsolute, join, relative } from "node:path"
import {
  browserDenial,
  type Classification,
  createZoneClassifier,
  importAllowed,
  importRuleMessage,
  privateEnvReads,
  privateEnvReason,
  specifierPackage,
  type ZoneClassifier,
  ZoneConfigError,
} from "@nifrajs/web/zones"
import { CONFIG_FILE, FRAMEWORK_FILE } from "../app-files.ts"
import { COMPONENT_FILE, importSites, isServerOnlySink, stripComments } from "../check-scan.ts"
import { appDirs, clientModuleRoot } from "../client-module.ts"
import { componentCheckReceipts } from "../component-check.ts"
import { type Diagnostic, diagnostic } from "../diagnostics.ts"
import { codeUnitOrder } from "../internal/code-unit-order.ts"
import { installedManifest } from "../internal/installed-package.ts"
import {
  createApiOnlyProbe,
  createKindProbe,
  createNifraProjectProbe,
  createWebAppProbe,
  hasWebConfig,
  withApiKindHint,
} from "../internal/nifra-project.ts"
import { createSpecifierResolver } from "../internal/project-specifiers.ts"
import { realpathOrSelf } from "../internal/realpath-or-self.ts"
import { createSourceFacts } from "../internal/source-facts.ts"
import type { CheckRule, RuleContext } from "./index.ts"
import { loadRuleTypeScript } from "./typescript.ts"

const ZONE_FOLDER = new Set(["routes", "frontend", "backend", "shared"])
const FRONTEND = new Set(["route-frontend", "frontend"])
const SERVER = new Set(["backend", "route-backend", "fn"])
const BACKEND = new Set(["backend", "route-backend"])
const BROWSER_CODE = new Set(["route-frontend", "frontend", "shared"])
const CODE_FILE = /\.(?:[cm]?[jt]sx?|svelte|vue|mdx)$/

/**
 * The app a project file belongs to: the path before its first zone folder, else the deepest app in
 * `apps` that encloses it, since a folder `nifra.zones` declares or a `.frontend`-style suffix zones a
 * file anywhere in its app. `undefined` for a file in no app.
 */
function appOf(file: string, apps: readonly string[]): string | undefined {
  const parts = file.split("/")
  const at = parts.findIndex((part, i) => i < parts.length - 1 && ZONE_FOLDER.has(part))
  if (at !== -1) return parts.slice(0, at).join("/")
  let nearest: string | undefined
  for (const app of apps) {
    if (app !== "" && !file.startsWith(`${app}/`)) continue
    if (nearest === undefined || app.length > nearest.length) nearest = app
  }
  return nearest
}

/**
 * A file's text as the build compiles it. The source index holds a `.svelte`/`.vue` file as its script
 * blocks only, for the parsers; its markup carries expressions the build compiles too, so a rule that
 * reads components itself gets the whole file.
 */
export function buildText(ctx: RuleContext, file: string): string | undefined {
  if (!COMPONENT_FILE.test(file)) return ctx.sources.read(file)
  try {
    return readFileSync(join(ctx.root, file), "utf8")
  } catch {
    return undefined
  }
}

interface ZonedFile {
  readonly file: string
  readonly app: string
  readonly classification: Classification
}

/** Every scanned source file that belongs to an app, classified once per app classifier. */
export function zonedFiles(ctx: RuleContext): {
  readonly files: readonly ZonedFile[]
  readonly classifierFor: (app: string) => ZoneClassifier
  /** Settings that cannot be applied (`nifra.zones`, `nifra.kind`); their apps' files are left out. */
  readonly configErrors: ReadonlyArray<{ readonly file: string; readonly message: string }>
} {
  const classifiers = new Map<string, ZoneClassifier | ZoneConfigError>()
  const load = (app: string): ZoneClassifier | ZoneConfigError => {
    let classifier = classifiers.get(app)
    if (classifier === undefined) {
      const appRoot = join(ctx.root, app)
      try {
        classifier = createZoneClassifier({
          appRoot,
          generatedFiles: [join(appRoot, "server-manifest.ts")],
        })
      } catch (error) {
        if (!(error instanceof ZoneConfigError)) throw error
        classifier = error
      }
      classifiers.set(app, classifier)
    }
    return classifier
  }
  const classifierFor = (app: string): ZoneClassifier => {
    const classifier = load(app)
    if (classifier instanceof ZoneConfigError) throw classifier
    return classifier
  }
  const files: ZonedFile[] = []
  const configErrors: Array<{ file: string; message: string }> = []
  const reportOnce = (file: string, message: string): void => {
    if (!configErrors.some((entry) => entry.message === message))
      configErrors.push({ file, message })
  }
  // Another framework's app keeps folders named `routes/` too; nifra builds none of it.
  const inNifraProject = createNifraProjectProbe(ctx.root)
  const kindOf = createKindProbe(ctx.root)
  const apiOnly = createApiOnlyProbe(ctx.root)
  const apps = appDirs(ctx.sources.files)
  for (const file of ctx.sources.files) {
    if (!CODE_FILE.test(file)) continue
    const app = appOf(file, apps)
    if (app === undefined || !inNifraProject(app)) continue
    const declared = kindOf(app)
    if (declared.invalid !== undefined) {
      reportOnce(declared.manifest ?? "package.json", declared.invalid)
      continue
    }
    // An API-only project has no browser, so nothing in it is zoned.
    if (apiOnly(app)) continue
    const classifier = load(app)
    if (classifier instanceof ZoneConfigError) {
      reportOnce(app === "" ? "package.json" : `${app}/package.json`, classifier.message)
      continue
    }
    files.push({ file, app, classification: classifier.classify(join(ctx.root, file)) })
  }
  return { files, classifierFor, configErrors }
}

/** Where a resolved import lands, as the project names it. Both sides are real paths: a checkout
 * reached through a symlink (`/var` -> `/private/var` on macOS) still names files project-relative. */
function display(root: string, file: string): string {
  const rel = relative(realpathOrSelf(root), realpathOrSelf(file)).replaceAll("\\", "/")
  return rel.startsWith("../") || isAbsolute(rel) ? file : rel
}

// The unzoned files one check follows through, at most: each is a build refusal of its own.
const MAX_UNZONED = 5000

interface Importer {
  readonly file: string
  readonly app: string
  /** `"error"` for a file in no zone, reached from code a build loads. */
  readonly zone: Classification["zone"]
}

export const zoneImportRule: CheckRule = {
  code: "NF-C028",
  title: "Zone import check",
  async scan(ctx) {
    const { files, classifierFor, configErrors } = zonedFiles(ctx)
    const { receipts } = await componentCheckReceipts(ctx.root, ctx.sources)
    const findings: Diagnostic[] = configErrors.map(({ file, message }) =>
      diagnostic({
        code: "NF-C028",
        severity: "error",
        file,
        message,
        verify: "nifra check",
      }),
    )
    // Outside any web app, a finding may only mean the project serves no pages: say how to declare it.
    const inWebApp = createWebAppProbe(ctx.root)
    const resolveSpecifier = createSpecifierResolver()
    // Without a compiler nothing proves an import erased, so every import stays an edge.
    const { compiler } = await loadRuleTypeScript(ctx)
    const facts =
      compiler === undefined
        ? undefined
        : createSourceFacts(compiler, {
            keepsTypeOnlyImports: (file) =>
              resolveSpecifier.keepsTypeOnlyImports(isAbsolute(file) ? file : join(ctx.root, file)),
          })
    const queue: Importer[] = []
    const queued = new Set<string>()
    const follow = (importer: Importer): void => {
      if (queued.has(importer.file) || queued.size >= MAX_UNZONED + files.length) return
      queued.add(importer.file)
      queue.push(importer)
    }
    for (const { file, app, classification } of files) {
      const zone = classification.zone
      if (zone !== "error" && zone !== "library" && zone !== "generated")
        follow({ file, app, zone })
    }
    // The browser entry imports the app's `clientModule`, so the build classifies it like any file it
    // loads, and loads what it imports.
    for (const app of appDirs(ctx.sources.files)) {
      const entry = clientModuleRoot(ctx.root, app, resolveSpecifier, compiler)
      if (entry === undefined) continue
      let classification: Classification
      try {
        classification = classifierFor(app).classify(entry.file)
      } catch (error) {
        if (error instanceof ZoneConfigError) continue
        throw error
      }
      const name = display(ctx.root, entry.file)
      const denial = browserDenial(classification)
      if (denial !== undefined) {
        findings.push(
          diagnostic({
            code: "NF-C028",
            severity: "error",
            file: entry.config,
            line: entry.line,
            message: `clientModule ${JSON.stringify(entry.specifier)} puts ${name} in the browser bundle: ${denial}`,
            evidence: [`clientModule: ${entry.specifier}`, `zone: ${classification.zone}`],
            verify: "nifra check",
          }),
        )
      }
      if (classification.zone === "error" && classification.package === undefined)
        follow({ file: name, app, zone: "error" })
    }

    /**
     * What backend code that imports frontend module `target` can do about it. The module may be
     * declared shared in place when what it imports and reads is shared-safe, which is exactly what
     * the shared rules then hold it to; otherwise the first import or read that stops it is named.
     */
    const shareRemedy = (target: string, targetName: string, app: string): string => {
      const content = ctx.sources.read(targetName)
      if (content === undefined) return ""
      let blocker: string | undefined
      for (const { specifier } of importSites(content, targetName, facts)) {
        // By name first, as NF-C004 judges shared code: an alias resolving it to a project file
        // does not stop that rule from refusing it.
        if (isServerOnlySink(specifier)) {
          blocker = `it imports ${specifier}, a server package`
          break
        }
        const resolved = resolveSpecifier(target, specifier)
        if (resolved !== undefined) {
          const zone = classifierFor(app).classify(resolved, specifier).zone
          if (zone === "error" || !importAllowed("shared", zone))
            blocker = `it imports ${display(ctx.root, resolved)} (${zone === "error" ? "in no zone" : `${zone} code`})`
        }
        if (blocker !== undefined) break
      }
      const reads =
        blocker === undefined
          ? privateEnvReads(targetName, content, publicPrefix(ctx.root, app))
          : []
      if (reads.length > 0) blocker = `it reads ${reads[0]}, which the browser may not`
      if (blocker !== undefined)
        return `. ${targetName} cannot be shared as it is: ${blocker}; move what both sides need into shared/`
      const inApp = app === "" ? targetName : targetName.slice(app.length + 1)
      const dot = inApp.lastIndexOf(".")
      const renamed =
        dot === -1 ? `${inApp}.shared` : `${inApp.slice(0, dot)}.shared${inApp.slice(dot)}`
      return (
        `. ${targetName} imports only shared code and packages, so it can be shared where it is: ` +
        `rename it ${renamed.slice(renamed.lastIndexOf("/") + 1)}, or list "${inApp}" under ` +
        `"nifra": { "zones": { "shared": [...] } } in ${app === "" ? "" : `${app}/`}package.json`
      )
    }
    // An undeclared package is one fact, however many files import it.
    const reportedPackages = new Set<string>()
    // An array iterator reads the length on every step, so files `follow` appends are visited too.
    for (const { file, app, zone: from } of queue) {
      const content = ctx.sources.read(file)
      if (content === undefined) continue
      for (const { specifier, line } of importSites(content, file, facts)) {
        let target = resolveSpecifier(join(ctx.root, file), specifier)
        let to: Classification
        if (target === undefined) {
          // An installed package is judged here only by the entry it names, when it gives each
          // entry its own side; a package-wide side is NF-C004's in browser code.
          const name = specifierPackage(specifier)
          const manifest =
            name === undefined ? undefined : installedManifest(join(ctx.root, file), name)
          if (manifest === undefined) continue
          to = classifierFor(app).classify(manifest, specifier)
          if (to.entry === undefined) continue
          target = manifest
        } else to = classifierFor(app).classify(target, specifier)
        const targetName = to.entry === undefined ? display(ctx.root, target) : specifier
        if (
          ["frontend", "route-frontend", "shared"].includes(from) &&
          (receipts.has(target) || receipts.has(targetName))
        )
          continue
        let message: string
        if (to.zone === "error") {
          if (to.package !== undefined) {
            if (reportedPackages.has(to.package)) continue
            reportedPackages.add(to.package)
          } else if (to.entry === undefined) {
            // A file in no zone loads what it imports too: the build refuses each one it reaches.
            follow({ file: targetName, app, zone: "error" })
          }
          message = `${file} imports ${targetName}: ${to.reason}`
        } else if (
          from !== "error" &&
          ((SERVER.has(from) && FRONTEND.has(to.zone)) ||
            // Shared code reaching backend code is NF-C004's, reported there with the chain.
            (from === "shared" && !importAllowed(from, to.zone) && !BACKEND.has(to.zone)))
        ) {
          message = importRuleMessage(file, from, targetName, to.zone)
          if (SERVER.has(from) && to.zone === "frontend" && to.entry === undefined)
            message += shareRemedy(target, targetName, app)
        } else continue
        if (!inWebApp(app)) message = withApiKindHint(message)
        findings.push(
          diagnostic({
            code: "NF-C028",
            severity: "error",
            file,
            line,
            message,
            evidence: [`import: ${specifier}`, `from zone: ${from}`, `to zone: ${to.zone}`],
            verify: "nifra check",
          }),
        )
      }
    }
    return findings.sort(
      (a, b) => codeUnitOrder(a.file ?? "", b.file ?? "") || (a.line ?? 0) - (b.line ?? 0),
    )
  },
}

/** NF-C037: `"nifra": { "kind": "api" }` governing a directory that holds web config. */
export const apiKindRule: CheckRule = {
  code: "NF-C037",
  title: "API-only declaration over a web app",
  async scan(ctx) {
    const kindOf = createKindProbe(ctx.root)
    const findings: Diagnostic[] = []
    for (const app of appDirs(ctx.sources.files)) {
      const declared = kindOf(app)
      if (declared.kind !== "api" || !hasWebConfig(ctx.root, app)) continue
      const where = app === "" ? "the project root" : `${app}/`
      findings.push(
        diagnostic({
          code: "NF-C037",
          severity: "error",
          file: declared.manifest ?? "package.json",
          message: `"nifra": { "kind": "api" } in ${declared.manifest ?? "package.json"} governs ${where}, which has web config (${app === "" ? "" : `${app}/`}${existsSync(join(ctx.root, app, FRAMEWORK_FILE)) ? FRAMEWORK_FILE : CONFIG_FILE}). An app that serves pages keeps its zone checks; remove "kind", or give the web app its own package.json`,
          verify: "nifra check",
        }),
      )
    }
    return findings
  },
}

const PREFIX_EXPORT =
  /\bexport\s+const\s+publicEnvPrefix\s*(?::\s*string\s*)?=\s*(?:"([^"\\\r\n]*)"|'([^'\\\r\n]*)')/

/** The app's public-env prefix when its config declares it as a string literal, else the default.
 * nifra.config.ts is read first, as `loadApp` does. */
function publicPrefix(root: string, app: string): string {
  for (const config of [CONFIG_FILE, FRAMEWORK_FILE]) {
    const path = join(root, app, config)
    if (!existsSync(path)) continue
    const match = PREFIX_EXPORT.exec(stripComments(readFileSync(path, "utf8")))
    if (match !== null) return match[1] ?? match[2] ?? "PUBLIC_"
  }
  return "PUBLIC_"
}

export const privateEnvRule: CheckRule = {
  code: "NF-C029",
  title: "Private environment read in browser code",
  async scan(ctx) {
    const { files } = zonedFiles(ctx)
    const prefixes = new Map<string, string>()
    const findings: Diagnostic[] = []
    for (const { file, app, classification } of files) {
      if (!BROWSER_CODE.has(classification.zone)) continue
      const content = buildText(ctx, file)
      if (content === undefined) continue
      let prefix = prefixes.get(app)
      if (prefix === undefined) {
        prefix = publicPrefix(ctx.root, app)
        prefixes.set(app, prefix)
      }
      const reads = privateEnvReads(file, content, prefix)
      if (reads.length === 0) continue
      const first = reads[0] ?? ""
      const name = /[.[(]["']?([A-Za-z_$][\w$]*)["']?[)\]]?$/.exec(first)?.[1]
      const index = name === undefined ? -1 : content.indexOf(name)
      findings.push(
        diagnostic(
          (() => {
            const obj: {
              message: string
              evidence: string[]
              verify: string
              line?: number
              code: string
              severity: "error"
              file: string
            } = {
              code: "NF-C029",
              severity: "error",
              file,
              message: `${file} ${privateEnvReason(reads, prefix)}`,
              evidence: reads.map((read) => `read: ${read}`),
              verify: "nifra check",
            }
            if (!(index === -1)) obj.line = content.slice(0, index).split("\n").length
            return obj
          })(),
        ),
      )
    }
    return findings
  },
}

export const zoneRules = Object.freeze([zoneImportRule, privateEnvRule, apiKindRule])
