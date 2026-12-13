import { isDataClassification } from "../classification.ts"
import { validCapabilityId } from "../internal/capability-runtime.ts"
import { sha256Hex } from "../internal/hex.ts"
import { routeKey } from "./build.ts"
import { canonicalManifest } from "./format.ts"
import type { NifraManifest, NifraManifestRoute } from "./types.ts"

/** Parse and hash-verify an emitted manifest before it is trusted by diff/codegen tooling. */
export async function parseNifraManifest(
  content: string,
  source = "manifest",
): Promise<NifraManifest> {
  let parsed: unknown
  try {
    parsed = JSON.parse(content)
  } catch {
    throw new Error(`nifra manifest: ${source} is not valid JSON`)
  }
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: Read only the optional envelope fields before validating their types.
  const candidate = parsed as Partial<NifraManifest> | null
  if (
    candidate === null ||
    typeof candidate !== "object" ||
    candidate.manifestVersion !== 1 ||
    !Array.isArray(candidate.routes) ||
    typeof candidate.contentHash !== "string" ||
    !/^[0-9a-f]{64}$/.test(candidate.contentHash)
  ) {
    throw new Error(`nifra manifest: ${source} is not a version 1 Nifra manifest`)
  }
  const seen = new Set<string>()
  for (const route of candidate.routes) {
    if (
      route === null ||
      typeof route !== "object" ||
      typeof route.method !== "string" ||
      typeof route.path !== "string" ||
      !route.path.startsWith("/")
    ) {
      throw new Error(`nifra manifest: ${source} contains an invalid route`)
    }
    const typed: Partial<NifraManifestRoute> = route
    if (!/^[A-Z]+$/.test(route.method)) {
      throw new Error(`nifra manifest: ${source} contains an invalid route method`)
    }
    const key = routeKey(route.method, route.path)
    if (seen.has(key)) throw new Error(`nifra manifest: ${source} contains a duplicate route`)
    seen.add(key)
    if (typed.assurance !== undefined) {
      if (
        typed.assurance === null ||
        typeof typed.assurance !== "object" ||
        !Array.isArray(typed.assurance.evidence) ||
        (typed.assurance.rule !== undefined && typeof typed.assurance.rule !== "string") ||
        typed.assurance.evidence.some(
          (item) =>
            item === null ||
            typeof item !== "object" ||
            typeof item.id !== "string" ||
            typeof item.source !== "string",
        )
      ) {
        throw new Error(`nifra manifest: ${source} contains invalid assurance material`)
      }
    }
    if (typed.capabilities !== undefined) {
      const capabilities = typed.capabilities
      if (
        capabilities === null ||
        typeof capabilities !== "object" ||
        !Array.isArray(capabilities.declared) ||
        !Array.isArray(capabilities.evidenced) ||
        !Array.isArray(capabilities.unproven) ||
        typeof capabilities.covered !== "boolean" ||
        [...capabilities.declared, ...capabilities.evidenced, ...capabilities.unproven].some(
          (value) => typeof value !== "string" || !validCapabilityId(value),
        )
      ) {
        throw new Error(`nifra manifest: ${source} contains invalid capability material`)
      }
    }
    if (typed.classification !== undefined) {
      const classification = typed.classification
      if (
        classification === null ||
        typeof classification !== "object" ||
        !isDataClassification(classification.max) ||
        classification.fields === null ||
        typeof classification.fields !== "object" ||
        Array.isArray(classification.fields) ||
        Object.values(classification.fields).some((value) => !isDataClassification(value))
      ) {
        throw new Error(`nifra manifest: ${source} contains invalid response classification`)
      }
    }
  }
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: Version, route entries and hash format are checked before verifying the digest.
  const manifest = candidate as NifraManifest
  if ((await sha256Hex(canonicalManifest(manifest))) !== manifest.contentHash) {
    throw new Error(`nifra manifest: ${source} contentHash mismatch`)
  }
  return manifest
}
