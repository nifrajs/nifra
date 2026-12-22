/**
 * `@nifrajs/verify` — Nifra L5 formal verification adapter built on `@nifrajs/verify-core`.
 *
 * Re-exports the entire framework-agnostic `@nifrajs/verify-core` engine while pre-configuring
 * Nifra's closed-world server-only package boundaries (`@nifrajs/node`, `@nifrajs/mcp-db`,
 * `@nifrajs/core/db`) and providing `nifraPreset(...)` implementing `VerifyPreset`.
 */

import { existsSync } from "node:fs"
import { readFile } from "node:fs/promises"
import { resolve } from "node:path"
import { type AssuranceRouteSelector, matchesAssuranceSelector } from "@nifrajs/core/assurance"
import type { CapabilityDefinition } from "@nifrajs/core/capabilities"
import { parseNifraManifest } from "@nifrajs/core/manifest"
import { reflectRoutes } from "@nifrajs/core/reflection"
import {
  checkVerifiedSubset as checkVerifiedSubsetCore,
  type SubsetCheckOptions,
  type SubsetCheckResult,
  type VerifyDiagnostic,
  type VerifyPreset,
  verifyDiagnostic,
} from "@nifrajs/verify-core"

export * from "@nifrajs/verify-core"
export * from "./auto/index.ts"

/** Nifra-specific server-only packages forbidden inside verified frontend modules. */
export const NIFRA_SERVER_ONLY_PACKAGES: readonly string[] = Object.freeze([
  "@nifrajs/node",
  "@nifrajs/mcp-db",
  "@nifrajs/core/db",
])

export interface NifraPresetOptions {
  /** Nifra app instance used for route reflection when `requireRouteProofs` is enabled. */
  readonly source?: unknown
  /** Relative path to the L3 `nifra.manifest.json`. Default: `"nifra.manifest.json"`. */
  readonly manifestPath?: string
}

/**
 * Create a `@nifrajs/verify-core` `VerifyPreset` configured for Nifra apps:
 * - directive: `"use nifra-verified"`
 * - server-only packages: `NIFRA_SERVER_ONLY_PACKAGES`
 * - route discovery via `@nifrajs/core/reflection` (`reflectRoutes`)
 * - subject hash binding to L3 `nifra.manifest.json` when present
 */
export function nifraPreset(options: NifraPresetOptions = {}): VerifyPreset {
  const manifestRel = options.manifestPath ?? "nifra.manifest.json"
  return Object.freeze({
    name: "nifra",
    directive: "use nifra-verified",
    serverOnlyPackages: NIFRA_SERVER_ONLY_PACKAGES,
    // biome-ignore lint/plugin/noConditionalEmptyObjectSpread: preserves exactOptionalPropertyTypes without emitting undefined keys.
    ...(options.source === undefined
      ? {}
      : {
          discoverRoutes: () =>
            reflectRoutes(options.source).map((route) =>
              Object.freeze({ method: route.method, path: route.path }),
            ),
        }),
    resolveSubjectHash: async (cwd: string) => {
      const abs = resolve(cwd, manifestRel)
      if (!existsSync(abs)) return undefined
      const manifest = await parseNifraManifest(await readFile(abs, "utf8"), abs)
      return manifest.contentHash
    },
  })
}

/**
 * Nifra-aware wrapper over `@nifrajs/verify-core`'s `checkVerifiedSubset` that automatically
 * includes `NIFRA_SERVER_ONLY_PACKAGES` in the frontend closed-world boundary.
 */
export function checkVerifiedSubset(
  file: string,
  sourceText: string,
  options: SubsetCheckOptions = {},
): SubsetCheckResult {
  const extra = new Set<string>(NIFRA_SERVER_ONLY_PACKAGES)
  if (options.extraServerOnlyPackages !== undefined) {
    for (const pkg of options.extraServerOnlyPackages) extra.add(pkg)
  }
  return checkVerifiedSubsetCore(file, sourceText, {
    ...options,
    extraServerOnlyPackages: extra,
  })
}

/**
 * Verify that every reflected Nifra route matching `selectors` is covered by a discharged
 * policy or contract proof (`METHOD /path`). Returns `NF-V301` diagnostics for any gaps.
 */
export function checkNifraRouteProofCoverage(
  source: unknown,
  selectors: readonly AssuranceRouteSelector[],
  provedRoutes: ReadonlySet<string>,
  definitions?: ReadonlyMap<string, CapabilityDefinition>,
): readonly VerifyDiagnostic[] {
  const diagnostics: VerifyDiagnostic[] = []
  for (const route of reflectRoutes(source)) {
    const required = selectors.some((selector) =>
      matchesAssuranceSelector(route, selector, definitions),
    )
    if (!required) continue
    const routeKey = `${route.method.toUpperCase()} ${route.path}`
    if (!provedRoutes.has(routeKey)) {
      diagnostics.push(
        verifyDiagnostic({
          code: "NF-V301",
          severity: "error",
          message: `Route ${routeKey} matches \`verification.requireRouteProofs\` but has no discharged policy or contract proof.`,
          evidence: [`uncovered-route:${routeKey}`],
          fix: {
            recipe: `Bind a \`definePolicyProof\` or \`defineContractProof\` with \`route: { method: "${route.method}", path: "${route.path}" }\` in \`verification.proofs\`.`,
          },
        }),
      )
    }
  }
  return Object.freeze(diagnostics)
}
