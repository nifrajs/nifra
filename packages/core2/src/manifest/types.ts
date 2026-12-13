import type { AssuranceReport } from "../assurance.ts"
import type { CapabilityAssuranceReport } from "../capabilities.ts"
import type { ResponseClassification } from "../classification.ts"
import type { RouteSnapshotSchema } from "../diff.ts"
import type { ProjectEvidenceSnapshot } from "../evidence.ts"

/** Record the rule and evidence for a manifest route. */
export interface NifraManifestAssurance {
  readonly rule?: string
  readonly evidence: readonly { readonly id: string; readonly source: string }[]
}

/** Record declared, evidenced and unproven capabilities. */
export interface NifraManifestCapabilities {
  readonly declared: readonly string[]
  readonly evidenced: readonly string[]
  readonly unproven: readonly string[]
  readonly covered: boolean
}

/** Combine a route contract with its policy metadata. */
export interface NifraManifestRoute {
  readonly method: string
  readonly path: string
  readonly schema?: RouteSnapshotSchema
  readonly assurance?: NifraManifestAssurance
  readonly capabilities?: NifraManifestCapabilities
  readonly classification?: ResponseClassification
}

/** Bind the ordered route inventory to a content hash. */
export interface NifraManifest {
  readonly manifestVersion: 1
  readonly routes: readonly NifraManifestRoute[]
  /** SHA-256 hex of the canonical manifest body (`manifestVersion` + `routes`). */
  readonly contentHash: string
}

/** Supply signing or verification material for a manifest. */
export interface NifraManifestSigner {
  readonly algorithm: "Ed25519"
  readonly keyId: string
  sign(payload: Uint8Array): ArrayBuffer | Uint8Array | Promise<ArrayBuffer | Uint8Array>
}

/** Identify the signature and key used to authenticate a manifest. */
export interface NifraManifestSignature {
  readonly nifraManifestSignature: 1
  readonly algorithm: "Ed25519"
  readonly keyId: string
  readonly contentHash: string
  /** Base64url Ed25519 signature over the canonical manifest body. */
  readonly signature: string
}

/** Provide route and policy evidence for manifest construction. */
export interface BuildNifraManifestInput {
  /** Runtime route source, retained for compatibility with callers that have not built a snapshot. */
  readonly source?: unknown
  /** Canonical offline evidence; when supplied, no second route reflection is performed. */
  readonly evidence?: ProjectEvidenceSnapshot
  readonly assurance?: AssuranceReport
  readonly capabilities?: CapabilityAssuranceReport
}
