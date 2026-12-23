/**
 * Deterministic, hash-verified, Ed25519-signable L5 Proof Certificate (`nifra.proof.json`).
 *
 * Mirrors `packages/core/src/manifest.ts`: canonical JSON serialization, SHA-256 contentHash,
 * and detached Ed25519 signatures via `NifraManifestSigner`.
 */

import { canonicalJson, sha256Hex } from "./canonical-json.ts"
import type { DischargedObligation, ObligationKind } from "./dsl.ts"

/** Framework-agnostic Ed25519 signer interface (structurally compatible with Web Crypto and NifraManifestSigner). */
export interface ProofCertificateSigner {
  readonly keyId: string
  sign(payload: Uint8Array): Promise<Uint8Array | ArrayBuffer> | Uint8Array | ArrayBuffer
}

export interface VerifiedModuleDigest {
  readonly path: string
  readonly sha256: string
}

export interface CertificateObligation {
  readonly id: string
  readonly kind: ObligationKind
  readonly module: string
  readonly specHash: string
  readonly status: "proved"
  readonly solverMs: number
  readonly exploredStates?: number
}

export interface AssumedBoundaryRecord {
  readonly id: string
  readonly module: string
  readonly runtimeSchemaEnforced: boolean
  readonly assumptions: readonly string[]
  readonly enforcedConstraints?: readonly string[]
}

export interface ProofCertificateSolvers {
  readonly smt?: {
    readonly engine: string
    readonly version: string
    readonly seed: number
    readonly rlimit: number
  }
  readonly modelChecker?: {
    readonly engine: string
    readonly version: string
    readonly maxStates: number
  }
}

export interface ProofCertificateBody {
  readonly proofCertificateVersion: 1
  readonly manifestContentHash: string
  readonly subsetVersion: "nvir-1"
  readonly solvers: ProofCertificateSolvers
  readonly verifiedModules: readonly VerifiedModuleDigest[]
  readonly obligations: readonly CertificateObligation[]
  readonly assumedBoundaries: readonly AssumedBoundaryRecord[]
}

export interface ProofCertificate extends ProofCertificateBody {
  /** SHA-256 hex of the canonical certificate body. */
  readonly contentHash: string
}

export interface ProofCertificateSignature {
  readonly nifraProofSignature: 1
  readonly algorithm: "Ed25519"
  readonly keyId: string
  readonly contentHash: string
  readonly signature: string
}

export interface BuildProofCertificateInput {
  readonly manifestContentHash: string
  readonly solvers: ProofCertificateSolvers
  readonly verifiedModules: readonly VerifiedModuleDigest[]
  readonly obligations: readonly DischargedObligation[]
  readonly assumedBoundaries?: readonly AssumedBoundaryRecord[]
}

const HEX_64 = /^[0-9a-f]{64}$/
const OBLIGATION_KINDS: Readonly<Record<ObligationKind, true>> = {
  "smt-authz": true,
  "smt-contract": true,
  "saga-interleaving": true,
  "state-machine-safety": true,
  "state-machine-liveness": true,
  "predictive-ui": true,
  "tla-model": true,
  "smt-equivalence": true,
  "sql-tenant-scope": true,
}
const encoder = new TextEncoder()

function cmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

/** A copy the caller cannot change after the content hash is taken. */
function freezeSolvers({ smt, modelChecker }: ProofCertificateSolvers): ProofCertificateSolvers {
  return Object.freeze({
    // biome-ignore lint/plugin/noConditionalEmptyObjectSpread: preserves exactOptionalPropertyTypes without emitting undefined keys.
    ...(smt === undefined ? {} : { smt: Object.freeze({ ...smt }) }),
    // biome-ignore lint/plugin/noConditionalEmptyObjectSpread: as above.
    ...(modelChecker === undefined ? {} : { modelChecker: Object.freeze({ ...modelChecker }) }),
  })
}

function certificateBody(cert: ProofCertificateBody): ProofCertificateBody {
  return {
    proofCertificateVersion: 1,
    manifestContentHash: cert.manifestContentHash,
    subsetVersion: "nvir-1",
    solvers: cert.solvers,
    verifiedModules: cert.verifiedModules,
    obligations: cert.obligations,
    assumedBoundaries: cert.assumedBoundaries,
  }
}

export function canonicalProofCertificate(cert: ProofCertificateBody): string {
  return canonicalJson(certificateBody(cert))
}

export function serializeProofCertificate(cert: ProofCertificate): string {
  return canonicalJson(cert)
}

/** Build a fail-closed Proof Certificate; refuses if any obligation is not `proved`. */
export function buildProofCertificate(input: BuildProofCertificateInput): ProofCertificate {
  if (!HEX_64.test(input.manifestContentHash)) {
    throw new Error("nifra proof: manifestContentHash must be a 64-char lowercase hex SHA-256")
  }
  const unproved = input.obligations.find((o) => o.status !== "proved")
  if (unproved !== undefined) {
    throw new Error(
      `nifra proof: refusing to emit certificate with unproved obligation "${unproved.id}"`,
    )
  }

  const verifiedModules = Object.freeze(
    [...input.verifiedModules]
      .map((m) => Object.freeze({ path: m.path.replaceAll("\\", "/"), sha256: m.sha256 }))
      .sort((a, b) => cmp(a.path, b.path)),
  )
  const obligations = Object.freeze(
    [...input.obligations]
      .map(
        (o): CertificateObligation =>
          Object.freeze({
            id: o.id,
            kind: o.kind,
            module: o.module.replaceAll("\\", "/"),
            specHash: o.specHash,
            status: "proved",
            solverMs: o.solverMs,
            // biome-ignore lint/plugin/noConditionalEmptyObjectSpread: preserves exactOptionalPropertyTypes without emitting undefined keys.
            ...(o.exploredStates === undefined ? {} : { exploredStates: o.exploredStates }),
          }),
      )
      .sort((a, b) => cmp(a.id, b.id)),
  )
  const assumedBoundaries = Object.freeze(
    [...(input.assumedBoundaries ?? [])]
      .map((b) =>
        Object.freeze({
          id: b.id,
          module: b.module.replaceAll("\\", "/"),
          runtimeSchemaEnforced: b.runtimeSchemaEnforced,
          assumptions: Object.freeze([...b.assumptions]),
          // biome-ignore lint/plugin/noConditionalEmptyObjectSpread: preserves exactOptionalPropertyTypes without emitting undefined keys.
          ...(b.enforcedConstraints === undefined
            ? {}
            : { enforcedConstraints: Object.freeze([...b.enforcedConstraints]) }),
        }),
      )
      .sort((a, b) => cmp(a.id, b.id)),
  )

  const body: ProofCertificateBody = Object.freeze({
    proofCertificateVersion: 1,
    manifestContentHash: input.manifestContentHash,
    subsetVersion: "nvir-1",
    solvers: freezeSolvers(input.solvers),
    verifiedModules,
    obligations,
    assumedBoundaries,
  })
  const contentHash = sha256Hex(canonicalProofCertificate(body))
  return Object.freeze({ ...body, contentHash })
}

const isStringList = (value: unknown): boolean =>
  Array.isArray(value) && value.every((item) => typeof item === "string")

function isBoundaryRecord(value: unknown): boolean {
  if (value === null || typeof value !== "object") return false
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: a non-null object; every member read is checked.
  const b = value as Partial<AssumedBoundaryRecord>
  return (
    typeof b.id === "string" &&
    typeof b.module === "string" &&
    typeof b.runtimeSchemaEnforced === "boolean" &&
    isStringList(b.assumptions) &&
    (b.enforcedConstraints === undefined || isStringList(b.enforcedConstraints))
  )
}

/** Absent, or an `engine` and `version` with the named numeric settings. */
function isSolverRecord(value: unknown, numbers: readonly string[]): boolean {
  if (value === undefined) return true
  if (value === null || typeof value !== "object") return false
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: a non-null object; every member read is checked.
  const record = value as Record<string, unknown>
  return (
    typeof record.engine === "string" &&
    typeof record.version === "string" &&
    numbers.every((key) => Number.isFinite(record[key]))
  )
}

/** Parse and hash-verify a serialized Proof Certificate. */
export function parseProofCertificate(
  content: string,
  source = "nifra.proof.json",
): ProofCertificate {
  let parsed: unknown
  try {
    parsed = JSON.parse(content)
  } catch {
    throw new Error(`nifra proof: ${source} is not valid JSON`)
  }
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: shape verified by preceding runtime/AST guard or local contract.
  const c = parsed as Partial<ProofCertificate> | null
  if (
    c === null ||
    typeof c !== "object" ||
    c.proofCertificateVersion !== 1 ||
    c.subsetVersion !== "nvir-1" ||
    typeof c.manifestContentHash !== "string" ||
    !HEX_64.test(c.manifestContentHash) ||
    typeof c.contentHash !== "string" ||
    !HEX_64.test(c.contentHash) ||
    !Array.isArray(c.verifiedModules) ||
    !Array.isArray(c.obligations) ||
    !Array.isArray(c.assumedBoundaries) ||
    c.solvers === null ||
    typeof c.solvers !== "object" ||
    Array.isArray(c.solvers) ||
    !isSolverRecord(c.solvers.smt, ["seed", "rlimit"]) ||
    !isSolverRecord(c.solvers.modelChecker, ["maxStates"]) ||
    !c.assumedBoundaries.every(isBoundaryRecord)
  ) {
    throw new Error(`nifra proof: ${source} is not a valid version 1 Proof Certificate`)
  }
  for (const mod of c.verifiedModules) {
    if (
      mod === null ||
      typeof mod !== "object" ||
      typeof mod.path !== "string" ||
      mod.path.trim() === "" ||
      typeof mod.sha256 !== "string" ||
      !HEX_64.test(mod.sha256)
    ) {
      throw new Error(`nifra proof: ${source} contains malformed verifiedModules entry`)
    }
  }
  for (const obligation of c.obligations) {
    if (
      obligation === null ||
      typeof obligation !== "object" ||
      typeof obligation.id !== "string" ||
      obligation.id.trim() === "" ||
      typeof obligation.kind !== "string" ||
      !Object.hasOwn(OBLIGATION_KINDS, obligation.kind) ||
      (obligation.exploredStates !== undefined && !Number.isFinite(obligation.exploredStates)) ||
      typeof obligation.module !== "string" ||
      typeof obligation.specHash !== "string" ||
      !HEX_64.test(obligation.specHash) ||
      typeof obligation.solverMs !== "number" ||
      !Number.isFinite(obligation.solverMs) ||
      obligation.status !== "proved"
    ) {
      throw new Error(
        `nifra proof: ${source} contains invalid or non-proved obligation "${obligation?.id}"`,
      )
    }
  }
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: shape verified by preceding runtime/AST guard or local contract.
  const cert = c as ProofCertificate
  const expected = sha256Hex(canonicalProofCertificate(cert))
  if (expected !== cert.contentHash) {
    throw new Error(`nifra proof: ${source} contentHash mismatch`)
  }
  return Object.freeze(cert)
}

function base64Url(bytes: Uint8Array): string {
  let binary = ""
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary)
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/={1,2}$/, "")
}

function fromBase64Url(value: string): Uint8Array<ArrayBuffer> {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) throw new TypeError("invalid base64url signature")
  const padded = value
    .replaceAll("-", "+")
    .replaceAll("_", "/")
    .padEnd(Math.ceil(value.length / 4) * 4, "=")
  const binary = atob(padded)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return bytes
}

export function serializeProofCertificateSignature(signature: ProofCertificateSignature): string {
  return canonicalJson(signature)
}

export function parseProofCertificateSignature(
  content: string,
  source = "nifra.proof.json.sig",
): ProofCertificateSignature {
  let parsed: unknown
  try {
    parsed = JSON.parse(content)
  } catch {
    throw new Error(`nifra proof: ${source} is not valid JSON`)
  }
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: shape verified by preceding runtime/AST guard or local contract.
  const s = parsed as Partial<ProofCertificateSignature> | null
  if (
    s === null ||
    typeof s !== "object" ||
    s.nifraProofSignature !== 1 ||
    s.algorithm !== "Ed25519" ||
    typeof s.keyId !== "string" ||
    s.keyId.trim() === "" ||
    typeof s.contentHash !== "string" ||
    !HEX_64.test(s.contentHash) ||
    typeof s.signature !== "string" ||
    !/^[A-Za-z0-9_-]+$/.test(s.signature)
  ) {
    throw new Error(`nifra proof: ${source} is not a valid version 1 Proof Certificate signature`)
  }
  return Object.freeze({
    nifraProofSignature: 1,
    algorithm: "Ed25519",
    keyId: s.keyId,
    contentHash: s.contentHash,
    signature: s.signature,
  })
}

export async function signProofCertificate(
  cert: ProofCertificate,
  signer: ProofCertificateSigner,
): Promise<ProofCertificateSignature> {
  const canonical = canonicalProofCertificate(cert)
  if (sha256Hex(canonical) !== cert.contentHash) {
    throw new Error("nifra proof: contentHash does not match canonical content")
  }
  const signed = await signer.sign(encoder.encode(canonical))
  if (signed.byteLength !== 64) {
    throw new TypeError("nifra proof: Ed25519 signer must return a 64-byte signature")
  }
  return Object.freeze({
    nifraProofSignature: 1,
    algorithm: "Ed25519",
    keyId: signer.keyId,
    contentHash: cert.contentHash,
    signature: base64Url(new Uint8Array(signed)),
  })
}

export async function verifyProofCertificateSignature(
  cert: ProofCertificate,
  signature: ProofCertificateSignature,
  publicKey: CryptoKey,
): Promise<boolean> {
  try {
    const canonical = canonicalProofCertificate(cert)
    const contentHash = sha256Hex(canonical)
    if (
      contentHash !== cert.contentHash ||
      signature.nifraProofSignature !== 1 ||
      signature.algorithm !== "Ed25519" ||
      signature.contentHash !== contentHash
    ) {
      return false
    }
    return await crypto.subtle.verify(
      "Ed25519",
      publicKey,
      fromBase64Url(signature.signature),
      encoder.encode(canonical),
    )
  } catch {
    return false
  }
}
