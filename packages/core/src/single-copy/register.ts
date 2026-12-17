import { dirname, resolve, sep } from "node:path"
import { codeUnitOrder } from "../internal/code-unit-order.ts"
import {
  readSingleCopyStrict,
  realpathOrSelf,
  SINGLE_COPY_STRICT_ENV,
  type SingleCopyOptions,
  type SingleCopyPlan,
  type SingleCopySkip,
  singleCopyProjectRoot,
} from "./declaration.ts"
import type { SingleCopyPlugin } from "./plugin.ts"

/** Set once the runtime plugin is installed, so a checker can tell "one copy" from "deduplicated". */
export const SINGLE_COPY_ACTIVE = Symbol.for("nifra.single-copy.active")

/** Packages already warned about in this process, so a second registrar (or file) stays quiet. */
const WARNED = Symbol.for("nifra.single-copy.warned")

/** Plans already installed in this process. A second identical plugin only adds a competing hook. */
const INSTALLED = Symbol.for("nifra.single-copy.installed")

const processSet = (key: symbol): Set<string> => {
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: These private registry keys store only the installer sets.
  const holder = globalThis as Record<symbol, Set<string> | undefined>
  let set = holder[key]
  if (set === undefined) {
    set = new Set()
    holder[key] = set
  }
  return set
}

const copyLine = (label: string, path: string | undefined, version: string | undefined): string =>
  `  ${label}: ${path ?? "(not installed for the app)"}${version === undefined ? "" : ` (${version})`}`

/** One report per package: both copies, both versions, the reason, and the fix. */
const describeSkips = (name: string, skips: readonly SingleCopySkip[]): string => {
  const first = skips[0]
  const reason = first?.reason ?? "version-skew"
  const effect =
    reason === "version-skew"
      ? "a second copy is installed at another version, and whatever loads it does not share this copy's module state."
      : "a second copy loads, so its module state is not shared."
  const lines = [
    `[nifra] single-copy: ${name} is NOT deduplicated (${reason}) - ${effect}`,
    copyLine("app copy", first?.to, first?.toVersion),
  ]
  for (const skip of skips) {
    lines.push(copyLine("linked copy", skip.from, skip.fromVersion))
    lines.push(`  ${skip.detail}`)
  }
  lines.push(
    reason === "version-skew"
      ? "  Fix: align the dependency ranges so both trees install one version, then reinstall. nifra never redirects across versions."
      : "  Fix: install the same build of the package in both trees (the file layouts differ), then reinstall.",
  )
  return lines.join("\n")
}

/** The `node_modules` folder a copy was installed into: `/kit/node_modules/@scope/pkg` -> `/kit/node_modules`. */
const modulesDirOf = (copy: string): string => {
  const marker = `${sep}node_modules${sep}`
  const at = copy.lastIndexOf(marker)
  return at === -1 ? dirname(copy) : copy.slice(0, at + marker.length - 1)
}

/** Version skews that share both trees and both versions, as one report: a linked repository on another release skews every declared package at once, and a block per package said the same thing eighteen times. */
const describeSkewGroup = (skips: readonly SingleCopySkip[]): string => {
  const [first] = skips
  if (first === undefined || skips.length === 1) return describeSkips(first?.package ?? "", skips)
  const names = skips.map((skip) => skip.package).sort(codeUnitOrder)
  return [
    `[nifra] single-copy: ${names.length} packages are NOT deduplicated (version-skew) - a second copy of each is installed at another version, and whatever loads one does not share the app copy's module state.`,
    copyLine(
      "app copies",
      first.to === undefined ? undefined : modulesDirOf(first.to),
      first.toVersion,
    ),
    copyLine("linked copies", modulesDirOf(first.from), first.fromVersion),
    `  packages: ${names.join(", ")}`,
    `  ${first.fromVersion ?? "another version"} there, ${first.toVersion ?? "another version"} here - redirecting would serve a version those copies did not ask for`,
    "  Fix: align the dependency ranges so both trees install one version, then reinstall. nifra never redirects across versions.",
  ].join("\n")
}

const strictFromEnv = (): boolean => {
  const value = typeof process === "undefined" ? undefined : process.env[SINGLE_COPY_STRICT_ENV]
  return value === "1" || value === "true"
}

/** Install the plugin into the Bun RUNTIME. */
export function registerPlugin(
  options: SingleCopyOptions,
  singleCopyPlugin: (options: SingleCopyOptions) => SingleCopyPlugin,
  install: (plugin: SingleCopyPlugin) => void,
): SingleCopyPlan {
  // Bun runs `--filter` scripts from the workspace package directory. Resolve the declaration root
  // first so the preload still pins packages against the application tree that owns bunfig.toml.
  const root = realpathOrSelf(resolve(options.cwd ?? singleCopyProjectRoot(process.cwd())))
  const strict = options.strict ?? (readSingleCopyStrict(root) || strictFromEnv())
  const warned = processSet(WARNED)
  const emit = (key: string, message: string): void => {
    if (strict)
      throw new Error(`${message}\n  Strict mode is on, so this process refuses to start.`)
    if (warned.has(key)) return
    warned.add(key)
    console.warn(message)
  }
  const report = (name: string, skips: readonly SingleCopySkip[]): void =>
    emit(`${skips[0]?.reason ?? ""}\0${name}`, describeSkips(name, skips))
  const plugin = singleCopyPlugin({
    ...options,
    cwd: root,
    onSkip: (skip) => {
      options.onSkip?.(skip)
      report(skip.package, [skip])
    },
  })
  const byPackage = new Map<string, SingleCopySkip[]>()
  const bySkew = new Map<string, SingleCopySkip[]>()
  for (const skip of plugin.plan.skipped) {
    options.onSkip?.(skip)
    const skew =
      skip.reason === "version-skew"
        ? [
            modulesDirOf(skip.from),
            skip.to === undefined ? "" : modulesDirOf(skip.to),
            skip.fromVersion ?? "",
            skip.toVersion ?? "",
          ].join("\0")
        : undefined
    const groups = skew === undefined ? byPackage : bySkew
    const key = skew ?? skip.package
    const group = groups.get(key) ?? []
    group.push(skip)
    groups.set(key, group)
  }
  for (const [name, skips] of byPackage) report(name, skips)
  for (const skips of bySkew.values()) {
    if (skips.length === 1) report(skips[0]?.package ?? "", skips)
    else
      emit(
        `version-skew\0${skips.map((skip) => skip.package).join("\0")}`,
        describeSkewGroup(skips),
      )
  }
  // Installing twice (a preload listed twice, or an explicit call on top of the preload) would register
  // two `onLoad` hooks for the same foreign files, and two hooks both answering one file stall the
  // runtime loader. One install per root and declaration is the whole effect anyway.
  const installed = processSet(INSTALLED)
  const key = `${plugin.plan.root}\0${plugin.plan.declared.join("\0")}`
  if (plugin.plan.declared.length > 0 && !installed.has(key)) {
    installed.add(key)
    install(plugin)
  }
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: The Bun plugin publishes its plan under the shared registration symbol.
  ;(globalThis as Record<symbol, unknown>)[SINGLE_COPY_ACTIVE] = plugin.plan
  return plugin.plan
}
