import { canonicalJson } from "../canonical-json.ts"
import { hasControlCharacter } from "../internal/control-character.ts"
import { fromBase64Url } from "./encoding.ts"
import type { NifraManifest, NifraManifestRoute, NifraManifestSignature } from "./types.ts"

/** Encode canonical manifest text as UTF-8. */
export const encoder = new TextEncoder()

function manifestBody(manifest: Pick<NifraManifest, "manifestVersion" | "routes">): {
  readonly manifestVersion: 1
  readonly routes: readonly NifraManifestRoute[]
} {
  return { manifestVersion: 1, routes: manifest.routes }
}

/** Canonical bytes are stable across runtime, object-key order, and route registration order. */
export function canonicalManifest(
  manifest: Pick<NifraManifest, "manifestVersion" | "routes">,
): string {
  return canonicalJson(manifestBody(manifest))
}

/** Byte-stable artifact serialization (including `contentHash`). */
export function serializeNifraManifest(manifest: NifraManifest): string {
  return canonicalJson(manifest)
}

/** Byte-stable serialization for the detached signature sidecar. */
export function serializeNifraManifestSignature(signature: NifraManifestSignature): string {
  return canonicalJson(signature)
}

/** Parse the detached sidecar before selecting its operator-controlled public key. */
export function parseNifraManifestSignature(
  content: string,
  source = "manifest signature",
): NifraManifestSignature {
  let parsed: unknown
  try {
    parsed = JSON.parse(content)
  } catch {
    throw new Error(`nifra manifest: ${source} is not valid JSON`)
  }
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: Treat every field as optional until the signature checks below.
  const candidate = parsed as Partial<NifraManifestSignature> | null
  let signatureLength = -1
  if (typeof candidate?.signature === "string") {
    try {
      signatureLength = fromBase64Url(candidate.signature).byteLength
    } catch {
      signatureLength = -1
    }
  }
  if (
    candidate === null ||
    typeof candidate !== "object" ||
    candidate.nifraManifestSignature !== 1 ||
    candidate.algorithm !== "Ed25519" ||
    typeof candidate.keyId !== "string" ||
    candidate.keyId.trim() !== candidate.keyId ||
    candidate.keyId.length === 0 ||
    candidate.keyId.length > 255 ||
    hasControlCharacter(candidate.keyId) ||
    typeof candidate.contentHash !== "string" ||
    !/^[0-9a-f]{64}$/.test(candidate.contentHash) ||
    typeof candidate.signature !== "string" ||
    signatureLength !== 64
  ) {
    throw new Error(`nifra manifest: ${source} is not a valid Ed25519 manifest signature`)
  }
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: All mandatory signature fields were checked above.
  return Object.freeze(candidate as NifraManifestSignature)
}
