/**
 * `nifra verify` and the L5 formal verification gate.
 *
 * Runs zero-code auto-extraction (`autoExtractProjectProofs`) merged with any explicit
 * `verification.proofs`, checks the verified TypeScript subset, discharges Z3 SMT and bounded
 * model-checking obligations, emits deterministic counterexample replays in `.nifra/replays/`,
 * and emits or validates the canonical `nifra.proof.json` Proof Certificate bound to L3.
 */

import { createHash } from "node:crypto"
import { existsSync } from "node:fs"
import { mkdir, readFile, writeFile } from "node:fs/promises"
import { isAbsolute, join, relative, resolve } from "node:path"
import { type FormalVerificationConfig, matchesAssuranceSelector } from "@nifrajs/core/assurance"
import { parseNifraManifest } from "@nifrajs/core/manifest"
import { reflectRoutes } from "@nifrajs/core/reflection"
import { defineReplayFile } from "@nifrajs/core/replay"
import {
  type AssumedBoundaryRecord,
  type AutoExtractCoverage,
  autoExtractProjectProofs,
  type BoundaryAxiom,
  buildProofCertificate,
  type ContractProofDefinition,
  checkVerifiedSubset,
  type DischargedObligation,
  type PolicyProofDefinition,
  type PredictiveProofDefinition,
  type ProofCertificate,
  parseProofCertificate,
  parseProofCertificateSignature,
  type SagaProofDefinition,
  type StateMachineDefinition,
  type TlaModelProofDefinition,
  serializeProofCertificate,
  serializeProofCertificateSignature,
  signProofCertificate,
  type VerifiedModuleDigest,
  type VerifyDiagnostic,
  verifyContractProof,
  verifyDiagnostic,
  verifyPolicyProof,
  verifyPredictiveCapability,
  verifyProofCertificateSignature,
  verifySaga,
  verifyStateMachine,
  verifyTlaModel,
} from "@nifrajs/verify"
import { loadAssuranceConfig } from "./assure.ts"
import { type Diagnostic, toSarifLog } from "./diagnostics.ts"
import { DEFAULT_MANIFEST_FILE } from "./manifest-tool.ts"

export const DEFAULT_PROOF_FILE = "nifra.proof.json"

export interface FormalVerificationResult {
  readonly ok: boolean
  readonly obligations: readonly DischargedObligation[]
  readonly verifiedModules: readonly VerifiedModuleDigest[]
  readonly assumedBoundaries: readonly AssumedBoundaryRecord[]
  readonly diagnostics: readonly VerifyDiagnostic[]
  readonly certificate?: ProofCertificate
  readonly certificatePath: string
  readonly signaturePath?: string
  readonly signatureVerified?: boolean
  readonly solverVersion?: string
  /** Auto-extraction coverage summary when zero-code auto-discovery ran. */
  readonly autoCoverage?: AutoExtractCoverage
  /** Relative `.nifra/replays/` paths emitted for refuted proof obligations. */
  readonly replays?: readonly string[]
}

export interface CollectFormalVerificationOptions {
  readonly config?: string
  readonly source?: unknown
  readonly verification?: FormalVerificationConfig
  readonly manifestPath?: string
  readonly emitCert?: boolean
  readonly verifyCert?: boolean
  readonly sign?: string
  /** Override zero-code auto-extraction (`true` by default unless `verification.auto === false`). */
  readonly auto?: boolean
}

function sha256Hex(content: string): string {
  return createHash("sha256").update(content, "utf8").digest("hex")
}

function isInsideProject(cwd: string, targetAbs: string): boolean {
  const rel = relative(cwd, targetAbs)
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel))
}

function isPolicyProof(value: unknown): value is PolicyProofDefinition {
  return (
    typeof value === "object" &&
    value !== null &&
    (value as { kind?: unknown }).kind === "policy-proof"
  )
}

function isContractProof(value: unknown): value is ContractProofDefinition {
  return (
    typeof value === "object" &&
    value !== null &&
    (value as { kind?: unknown }).kind === "contract-proof"
  )
}

function isBoundaryAxiom(value: unknown): value is BoundaryAxiom {
  return (
    typeof value === "object" &&
    value !== null &&
    (value as { kind?: unknown }).kind === "boundary-axiom"
  )
}

function isStateMachine(value: unknown): value is StateMachineDefinition {
  return (
    typeof value === "object" &&
    value !== null &&
    (value as { kind?: unknown }).kind === "state-machine"
  )
}

function isPredictiveProof(value: unknown): value is PredictiveProofDefinition {
  return (
    typeof value === "object" &&
    value !== null &&
    (value as { kind?: unknown }).kind === "predictive-ui"
  )
}

function isTlaModelProof(value: unknown): value is TlaModelProofDefinition {
  return typeof value === "object" && value !== null && (value as { kind?: unknown }).kind === "tla-model"
}

function isSagaProof(value: unknown): value is SagaProofDefinition {
  return (
    typeof value === "object" &&
    value !== null &&
    (value as { kind?: unknown }).kind === "saga-proof"
  )
}

async function writeCounterexampleReplay(
  cwd: string,
  obligation: DischargedObligation,
): Promise<string> {
  const inputsDigest = sha256Hex(
    JSON.stringify({
      id: obligation.id,
      kind: obligation.kind,
      module: obligation.module,
      specHash: obligation.specHash,
      counterexample: obligation.counterexample ?? {},
    }),
  )
  const replay = defineReplayFile({
    gate: "verify",
    case: obligation.id,
    seed: "1",
    inputsDigest,
    meta: {
      kind: obligation.kind,
      module: obligation.module,
      ...(obligation.counterexample ?? {}),
    },
  })
  const rel = `.nifra/replays/verify-${inputsDigest.slice(0, 16)}.json`
  await mkdir(join(cwd, ".nifra", "replays"), { recursive: true })
  await writeFile(resolve(cwd, rel), `${JSON.stringify(replay, null, 2)}\n`, "utf8")
  return rel
}

/** Run the L5 formal verification pipeline for a project. */
export async function collectFormalVerification(
  cwd: string,
  options: CollectFormalVerificationOptions = {},
): Promise<FormalVerificationResult> {
  let verification = options.verification
  let source = options.source
  let manifestRelPath = options.manifestPath ?? DEFAULT_MANIFEST_FILE
  let manifestSigner:
    | NonNullable<Awaited<ReturnType<typeof loadAssuranceConfig>>["manifest"]>["signer"]
    | undefined

  if (verification === undefined && source === undefined) {
    const config = await loadAssuranceConfig(cwd, options.config)
    verification = config.verification
    source = config.source
    manifestSigner = config.manifest?.signer
    if (config.manifest?.path !== undefined) manifestRelPath = config.manifest.path
  }

  const hasExplicitProofs = (verification?.proofs?.length ?? 0) > 0
  const autoEnabled = options.auto ?? verification?.auto ?? !hasExplicitProofs
  const effectiveVerification: FormalVerificationConfig = verification ?? { auto: autoEnabled }
  const certificatePath = resolve(cwd, effectiveVerification.certificatePath ?? DEFAULT_PROOF_FILE)

  const manualProofs = effectiveVerification.proofs ?? []
  const manualProofIds = new Set<string>(
    manualProofs
      .filter(
        (item): item is { readonly id: string } =>
          typeof item === "object" &&
          item !== null &&
          typeof (item as { id?: unknown }).id === "string",
      )
      .map((item) => item.id),
  )

  const autoReport = autoEnabled
    ? await autoExtractProjectProofs(cwd, {
        ...(source === undefined ? {} : { source }),
        existingProofIds: manualProofIds,
        ...(effectiveVerification.modelChecker === undefined
          ? {}
          : { modelChecker: effectiveVerification.modelChecker }),
      })
    : undefined

  if (verification === undefined && (autoReport === undefined || autoReport.proofs.length === 0)) {
    return Object.freeze({
      ok: false,
      obligations: Object.freeze([]),
      verifiedModules: Object.freeze([]),
      assumedBoundaries: Object.freeze([]),
      diagnostics: Object.freeze([
        verifyDiagnostic({
          code: "NF-V301",
          severity: "error",
          message:
            "nifra.assurance.ts declares no `verification` config and zero-code auto-extraction found no verifiable obligations.",
          evidence: ["missing:verification-config"],
          fix: {
            recipe:
              "Add a pure backend guard, schema-typed route, UI transition/predictive capability, or a `verification: { include: [...], proofs: [...] }` block in nifra.assurance.ts.",
          },
        }),
      ]),
      certificatePath,
      ...(autoReport === undefined ? {} : { autoCoverage: autoReport.coverage }),
    })
  }

  const diagnostics: VerifyDiagnostic[] = []
  const verifiedModules: VerifiedModuleDigest[] = []
  const obligations: DischargedObligation[] = []
  const assumedBoundaries: AssumedBoundaryRecord[] = []
  let solverVersion: string | undefined

  const boundaryIds = new Set<string>()
  for (const item of [
    ...(effectiveVerification.boundaries ?? []),
    ...(autoReport?.inferredBoundaries ?? []),
  ]) {
    if (!isBoundaryAxiom(item) || boundaryIds.has(item.id)) continue
    boundaryIds.add(item.id)
    assumedBoundaries.push(
      Object.freeze({
        id: item.id,
        module: item.module ?? "<inline>",
        runtimeSchemaEnforced: item.validateOutput !== undefined,
        assumptions: item.assumptions,
      }),
    )
  }

  if (!isInsideProject(cwd, certificatePath)) {
    diagnostics.push(
      verifyDiagnostic({
        code: "NF-V301",
        severity: "error",
        message: `Proof Certificate path escapes project root: ${effectiveVerification.certificatePath ?? DEFAULT_PROOF_FILE}`,
        evidence: ["path-escape:certificatePath"],
      }),
    )
  }

  // 1. AST subset check + module hashing (deduplicate by canonical relative path; manual includes require directive)
  const includeMap = new Map<
    string,
    { readonly fileSpec: string; readonly absPath: string; requireDirective: boolean; skipPureSubset: boolean }
  >()
  for (const fileSpec of effectiveVerification.include ?? []) {
    const absPath = resolve(cwd, fileSpec)
    const key = isInsideProject(cwd, absPath)
      ? relative(cwd, absPath).replaceAll("\\", "/")
      : fileSpec
    includeMap.set(key, { fileSpec, absPath, requireDirective: true, skipPureSubset: false })
  }
  for (const fileSpec of autoReport?.includedModules ?? []) {
    const absPath = resolve(cwd, fileSpec)
    const key = isInsideProject(cwd, absPath)
      ? relative(cwd, absPath).replaceAll("\\", "/")
      : fileSpec
    if (!includeMap.has(key)) {
      includeMap.set(key, { fileSpec, absPath, requireDirective: false, skipPureSubset: false })
    }
  }
  for (const fileSpec of autoReport?.tlaModules ?? []) {
    const absPath = resolve(cwd, fileSpec)
    const key = isInsideProject(cwd, absPath) ? relative(cwd, absPath).replaceAll("\\", "/") : fileSpec
    if (!includeMap.has(key)) {
      includeMap.set(key, { fileSpec, absPath, requireDirective: false, skipPureSubset: true })
    }
  }

  for (const { fileSpec, absPath, requireDirective, skipPureSubset } of includeMap.values()) {
    const relPath = relative(cwd, absPath).replaceAll("\\", "/")
    if (!isInsideProject(cwd, absPath)) {
      diagnostics.push(
        verifyDiagnostic({
          code: "NF-V001",
          severity: "error",
          file: fileSpec,
          message: `Verified module path escapes project root: ${fileSpec}`,
          evidence: ["path-escape:include"],
        }),
      )
      continue
    }
    if (!existsSync(absPath)) {
      diagnostics.push(
        verifyDiagnostic({
          code: "NF-V001",
          severity: "error",
          file: relPath,
          message: `Verified module not found: ${relPath}`,
          evidence: [`missing:${relPath}`],
        }),
      )
      continue
    }
    const content = await readFile(absPath, "utf8")
    if (!skipPureSubset) {
      const subset = checkVerifiedSubset(relPath, content, {
        requireDirective,
        allowedBoundaries: boundaryIds,
      })
      diagnostics.push(...subset.diagnostics)
    }
    verifiedModules.push(Object.freeze({ path: relPath, sha256: sha256Hex(content) }))
  }

  // 2. Discharge Z3 SMT + frontend state-machine & predictive UI obligations
  const z3Opts = {
    ...(effectiveVerification.z3Rlimit === undefined
      ? {}
      : { rlimit: effectiveVerification.z3Rlimit }),
    ...(effectiveVerification.timeoutMs === undefined
      ? {}
      : { timeoutMs: effectiveVerification.timeoutMs }),
  }
  const mcOpts = {
    ...(effectiveVerification.maxStates === undefined
      ? {}
      : { maxStates: effectiveVerification.maxStates }),
  }
  let usedSmt = false
  let usedModelChecker = false
  let usedTla = false
  let tlaVersion: string | undefined
  const provedRoutes = new Set<string>()
  const allProofs: readonly unknown[] = [...manualProofs, ...(autoReport?.proofs ?? [])]
  for (const item of allProofs) {
    if (isPolicyProof(item)) {
      usedSmt = true
      const report = await verifyPolicyProof(item, z3Opts)
      if (report.solverVersion !== undefined) solverVersion = report.solverVersion
      if (report.ok && item.route !== undefined) {
        provedRoutes.add(`${item.route.method.toUpperCase()} ${item.route.path}`)
      }
      obligations.push(...report.obligations)
      diagnostics.push(...report.diagnostics)
    } else if (isContractProof(item)) {
      usedSmt = true
      const report = await verifyContractProof(item, z3Opts)
      if (report.solverVersion !== undefined) solverVersion = report.solverVersion
      if (report.ok && item.route !== undefined) {
        provedRoutes.add(`${item.route.method.toUpperCase()} ${item.route.path}`)
      }
      obligations.push(...report.obligations)
      diagnostics.push(...report.diagnostics)
    } else if (isStateMachine(item)) {
      usedModelChecker = true
      const report = verifyStateMachine(item, mcOpts)
      obligations.push(...report.obligations)
      diagnostics.push(...report.diagnostics)
    } else if (isPredictiveProof(item)) {
      usedModelChecker = true
      const report = verifyPredictiveCapability(item, mcOpts)
      obligations.push(...report.obligations)
      diagnostics.push(...report.diagnostics)
    } else if (isSagaProof(item)) {
      usedModelChecker = true
      const report = verifySaga(item, mcOpts)
      obligations.push(...report.obligations)
      diagnostics.push(...report.diagnostics)
    } else if (isTlaModelProof(item)) {
      usedTla = true
      const report = await verifyTlaModel(item, {
        ...(effectiveVerification.maxStates === undefined ? {} : { maxStoredValues: effectiveVerification.maxStates }),
        ...(effectiveVerification.timeoutMs === undefined ? {} : { timeoutMs: effectiveVerification.timeoutMs }),
      })
      if (report.tlaVersion !== undefined) tlaVersion = report.tlaVersion
      obligations.push(...report.obligations)
      diagnostics.push(...report.diagnostics)
    } else {
      diagnostics.push(
        verifyDiagnostic({
          code: "NF-V301",
          severity: "error",
          message:
            "Unrecognized proof entry in `verification.proofs` (expected policy, contract, state-machine, predictive-ui, or saga proof).",
          evidence: ["invalid:verification.proofs"],
        }),
      )
    }
  }

  if (allProofs.length === 0) {
    diagnostics.push(
      verifyDiagnostic({
        code: "NF-V301",
        severity: "error",
        message: "No formal proof obligations configured or auto-discovered.",
        evidence: ["empty:verification.proofs"],
        fix: {
          recipe:
            "Register at least one proof in `verification.proofs` or export verifiable guards/state machines.",
        },
      }),
    )
  }

  // Emit deterministic counterexample replay artifacts in `.nifra/replays/` for coding agents
  const replays: string[] = []
  for (const obligation of obligations) {
    if (obligation.status === "refuted" && obligation.counterexample !== undefined) {
      try {
        replays.push(await writeCounterexampleReplay(cwd, obligation))
      } catch {
        // Replay emission is best-effort when running in read-only directories.
      }
    }
  }

  if ((effectiveVerification.requireRouteProofs?.length ?? 0) > 0) {
    if (source === undefined) {
      diagnostics.push(
        verifyDiagnostic({
          code: "NF-V301",
          severity: "error",
          message:
            "`verification.requireRouteProofs` is configured, but no app `source` was provided to reflect routes.",
          evidence: ["missing:assurance.source"],
        }),
      )
    } else {
      for (const route of reflectRoutes(source)) {
        const required = effectiveVerification.requireRouteProofs!.some((selector) =>
          matchesAssuranceSelector(route, selector),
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
    }
  }

  // 3. Build / emit / sign / verify Proof Certificate bound to L3 manifest
  let certificate: ProofCertificate | undefined
  let signaturePath: string | undefined
  let signatureVerified: boolean | undefined
  const manifestAbs = resolve(cwd, manifestRelPath)
  const shouldEmit = options.emitCert === true || options.sign !== undefined
  const canBuildCert =
    diagnostics.length === 0 &&
    obligations.length > 0 &&
    obligations.every((o) => o.status === "proved")

  if (canBuildCert && existsSync(manifestAbs)) {
    const manifest = await parseNifraManifest(await readFile(manifestAbs, "utf8"), manifestAbs)
    certificate = buildProofCertificate({
      manifestContentHash: manifest.contentHash,
      solvers: {
        ...(usedSmt
          ? {
              smt: {
                engine: "z3",
                version: solverVersion ?? "unknown",
                seed: 1,
                rlimit: effectiveVerification.z3Rlimit ?? 500_000,
              },
            }
          : {}),
        ...(usedModelChecker || usedTla
          ? {
              modelChecker: {
                engine: usedTla ? (usedModelChecker ? "nifra-bmc+tla-ts" : "tla-ts") : "nifra-bmc",
                version: usedTla ? (tlaVersion ?? "tla-ts") : "1.0.0",
                maxStates: effectiveVerification.maxStates ?? 50_000,
              },
            }
          : {}),
      },
      verifiedModules,
      obligations,
      assumedBoundaries,
    })

    if (shouldEmit) {
      await writeFile(certificatePath, `${serializeProofCertificate(certificate)}\n`, "utf8")
    }

    if (options.sign !== undefined) {
      const signerFactory = effectiveVerification.signer ?? manifestSigner
      if (signerFactory === undefined) {
        diagnostics.push(
          verifyDiagnostic({
            code: "NF-V301",
            severity: "error",
            message:
              "--sign requires verification.signer or manifest.signer in nifra.assurance.ts; keep private keys behind that KMS/HSM callback.",
            evidence: ["missing:verification.signer"],
            fix: {
              recipe:
                "Configure `verification.signer` (or `manifest.signer`) in nifra.assurance.ts.",
            },
          }),
        )
      } else {
        try {
          const signer = await signerFactory(options.sign)
          const signature = await signProofCertificate(certificate, signer)
          signaturePath = `${certificatePath}.sig`
          await writeFile(
            signaturePath,
            `${serializeProofCertificateSignature(signature)}\n`,
            "utf8",
          )
        } catch (err) {
          diagnostics.push(
            verifyDiagnostic({
              code: "NF-V301",
              severity: "error",
              message: err instanceof Error ? err.message : String(err),
              evidence: [`sign:${options.sign}`],
            }),
          )
        }
      }
    }
  } else if ((shouldEmit || options.verifyCert === true) && !existsSync(manifestAbs)) {
    diagnostics.push(
      verifyDiagnostic({
        code: "NF-V301",
        severity: "error",
        message: `L3 manifest missing (${manifestRelPath}) - run \`nifra manifest emit\` before emitting or verifying a Proof Certificate.`,
        evidence: [`missing:${manifestRelPath}`],
        fix: { recipe: "Emit the L3 route manifest first.", command: "bunx nifra manifest emit" },
      }),
    )
  }

  if (options.verifyCert === true && diagnostics.length === 0) {
    if (!existsSync(certificatePath)) {
      diagnostics.push(
        verifyDiagnostic({
          code: "NF-V301",
          severity: "error",
          message: `Proof Certificate missing (${effectiveVerification.certificatePath ?? DEFAULT_PROOF_FILE}) - run \`nifra verify --emit-cert\`.`,
          evidence: [`missing:${effectiveVerification.certificatePath ?? DEFAULT_PROOF_FILE}`],
          fix: {
            recipe: "Emit the L5 Proof Certificate.",
            command: "bunx nifra verify --emit-cert",
          },
        }),
      )
    } else if (certificate !== undefined) {
      try {
        const recorded = parseProofCertificate(
          await readFile(certificatePath, "utf8"),
          certificatePath,
        )
        if (recorded.manifestContentHash !== certificate.manifestContentHash) {
          diagnostics.push(
            verifyDiagnostic({
              code: "NF-V301",
              severity: "error",
              message:
                "Proof Certificate is stale - L3 manifest hash changed since proof was emitted.",
              evidence: [
                `cert:${effectiveVerification.certificatePath ?? DEFAULT_PROOF_FILE}`,
                `expected:${certificate.manifestContentHash}`,
              ],
              fix: {
                recipe: "Re-emit the L5 Proof Certificate.",
                command: "bunx nifra verify --emit-cert",
              },
            }),
          )
        } else {
          const recordedModules = new Map(recorded.verifiedModules.map((m) => [m.path, m.sha256]))
          for (const mod of verifiedModules) {
            if (recordedModules.get(mod.path) !== mod.sha256) {
              diagnostics.push(
                verifyDiagnostic({
                  code: "NF-V301",
                  severity: "error",
                  file: mod.path,
                  message: `Proof Certificate is stale - verified module ${mod.path} changed.`,
                  evidence: [`module:${mod.path}`, `expected:${mod.sha256}`],
                  fix: {
                    recipe: "Re-emit the L5 Proof Certificate.",
                    command: "bunx nifra verify --emit-cert",
                  },
                }),
              )
            }
          }
          if (recorded.verifiedModules.length !== verifiedModules.length) {
            diagnostics.push(
              verifyDiagnostic({
                code: "NF-V301",
                severity: "error",
                message:
                  "Proof Certificate is stale - verified module set changed since proof was emitted.",
                evidence: [
                  `recordedModules:${recorded.verifiedModules.length}`,
                  `currentModules:${verifiedModules.length}`,
                ],
                fix: {
                  recipe: "Re-emit the L5 Proof Certificate.",
                  command: "bunx nifra verify --emit-cert",
                },
              }),
            )
          }
          const recordedObligations = new Map(
            recorded.obligations.map((o) => [
              o.id,
              `${o.kind}:${o.module}:${o.specHash}:${o.status}`,
            ]),
          )
          if (recorded.obligations.length !== certificate.obligations.length) {
            diagnostics.push(
              verifyDiagnostic({
                code: "NF-V301",
                severity: "error",
                message:
                  "Proof Certificate is stale - obligation set changed since proof was emitted.",
                evidence: [
                  `recordedObligations:${recorded.obligations.length}`,
                  `currentObligations:${certificate.obligations.length}`,
                ],
                fix: {
                  recipe: "Re-emit the L5 Proof Certificate.",
                  command: "bunx nifra verify --emit-cert",
                },
              }),
            )
          } else {
            for (const ob of certificate.obligations) {
              const key = `${ob.kind}:${ob.module}:${ob.specHash}:${ob.status}`
              if (recordedObligations.get(ob.id) !== key) {
                diagnostics.push(
                  verifyDiagnostic({
                    code: "NF-V301",
                    severity: "error",
                    file: ob.module,
                    message: `Proof Certificate is stale - proof obligation "${ob.id}" changed since proof was emitted.`,
                    evidence: [`obligation:${ob.id}`, `expected:${ob.specHash}`],
                    fix: {
                      recipe: "Re-emit the L5 Proof Certificate.",
                      command: "bunx nifra verify --emit-cert",
                    },
                  }),
                )
              }
            }
          }
          if (
            JSON.stringify(recorded.assumedBoundaries) !==
            JSON.stringify(certificate.assumedBoundaries)
          ) {
            diagnostics.push(
              verifyDiagnostic({
                code: "NF-V301",
                severity: "error",
                message:
                  "Proof Certificate is stale - assumedBoundaries changed since proof was emitted.",
                evidence: ["drift:assumedBoundaries"],
                fix: {
                  recipe: "Re-emit the L5 Proof Certificate.",
                  command: "bunx nifra verify --emit-cert",
                },
              }),
            )
          }

          if (diagnostics.length === 0) {
            const sidecarPath = `${certificatePath}.sig`
            const sidecarRel = `${effectiveVerification.certificatePath ?? DEFAULT_PROOF_FILE}.sig`
            if (!existsSync(sidecarPath)) {
              if (effectiveVerification.requireSignature === true) {
                diagnostics.push(
                  verifyDiagnostic({
                    code: "NF-V301",
                    severity: "error",
                    message: `Proof Certificate signature missing (${sidecarRel}) - run \`nifra verify --emit-cert --sign <key-ref>\`.`,
                    evidence: [`missing:${sidecarRel}`],
                    fix: {
                      recipe: "Sign the L5 Proof Certificate with an operator Ed25519 key.",
                      command: "bunx nifra verify --emit-cert --sign <key-ref>",
                    },
                  }),
                )
              }
            } else {
              const signature = parseProofCertificateSignature(
                await readFile(sidecarPath, "utf8"),
                sidecarPath,
              )
              if (signature.contentHash !== recorded.contentHash) {
                diagnostics.push(
                  verifyDiagnostic({
                    code: "NF-V301",
                    severity: "error",
                    message: `Proof Certificate signature (${sidecarRel}) does not match the recorded certificate contentHash.`,
                    evidence: [`sig:${sidecarRel}`, `expected:${recorded.contentHash}`],
                    fix: {
                      recipe: "Re-sign the L5 Proof Certificate.",
                      command: "bunx nifra verify --emit-cert --sign <key-ref>",
                    },
                  }),
                )
              } else if (effectiveVerification.publicKey === undefined) {
                if (effectiveVerification.requireSignature === true) {
                  diagnostics.push(
                    verifyDiagnostic({
                      code: "NF-V301",
                      severity: "error",
                      message:
                        "verification.requireSignature is true, but nifra.assurance.ts declares no verification.publicKey resolver.",
                      evidence: ["missing:verification.publicKey"],
                      fix: {
                        recipe: "Configure `verification.publicKey` in nifra.assurance.ts.",
                      },
                    }),
                  )
                }
              } else {
                const publicKey = await effectiveVerification.publicKey(signature.keyId)
                const valid = await verifyProofCertificateSignature(recorded, signature, publicKey)
                if (!valid) {
                  diagnostics.push(
                    verifyDiagnostic({
                      code: "NF-V301",
                      severity: "error",
                      message: `Proof Certificate Ed25519 signature verification failed for keyId "${signature.keyId}".`,
                      evidence: [`sig:${sidecarRel}`, `keyId:${signature.keyId}`],
                      fix: {
                        recipe: "Re-sign the L5 Proof Certificate with the trusted operator key.",
                        command: "bunx nifra verify --emit-cert --sign <key-ref>",
                      },
                    }),
                  )
                } else {
                  signaturePath = sidecarPath
                  signatureVerified = true
                }
              }
            }
          }
        }
      } catch (err) {
        diagnostics.push(
          verifyDiagnostic({
            code: "NF-V301",
            severity: "error",
            message: err instanceof Error ? err.message : String(err),
            evidence: [`cert:${effectiveVerification.certificatePath ?? DEFAULT_PROOF_FILE}`],
          }),
        )
      }
    }
  }

  return Object.freeze({
    ok:
      diagnostics.length === 0 &&
      obligations.length > 0 &&
      obligations.every((o) => o.status === "proved"),
    obligations: Object.freeze(obligations),
    verifiedModules: Object.freeze(verifiedModules),
    assumedBoundaries: Object.freeze(assumedBoundaries),
    diagnostics: Object.freeze(diagnostics),
    ...(certificate === undefined ? {} : { certificate }),
    certificatePath,
    ...(signaturePath === undefined ? {} : { signaturePath }),
    ...(signatureVerified === undefined ? {} : { signatureVerified }),
    ...(solverVersion === undefined ? {} : { solverVersion }),
    ...(autoReport === undefined ? {} : { autoCoverage: autoReport.coverage }),
    ...(replays.length === 0 ? {} : { replays: Object.freeze(replays) }),
  })
}

export interface RunVerifyOptions extends CollectFormalVerificationOptions {
  readonly json?: boolean
  readonly sarif?: boolean
}

export function renderFormalVerification(
  result: FormalVerificationResult,
  options: { readonly emitCert?: boolean | undefined; readonly sign?: string | undefined } = {},
): readonly string[] {
  const lines: string[] = []
  for (const obligation of result.obligations) {
    const mark = obligation.status === "proved" ? "✓" : "✗"
    lines.push(`${mark} [${obligation.kind}] ${obligation.id} (${obligation.solverMs}ms)`)
  }
  for (const diag of result.diagnostics) {
    const loc =
      diag.file !== undefined
        ? ` (${diag.file}${diag.line !== undefined ? `:${diag.line}` : ""})`
        : ""
    lines.push(`✗ ${diag.code}${loc}: ${diag.message}`)
    if (diag.evidence !== undefined && diag.evidence.length > 0) {
      lines.push(`    evidence: ${diag.evidence.join(" | ")}`)
    }
  }
  if (result.autoCoverage !== undefined) {
    const c = result.autoCoverage
    lines.push(
      `[nifra] auto-extracted: ${c.autoProofCount} proof(s) (${c.pureModulesFound}/${c.modulesScanned} pure modules, ${c.routesAutoProved}/${c.routesDiscovered} routes, ${c.stateMachinesAutoProved} UI state machines, ${c.predictiveCapabilitiesAutoProved} predictive capabilities)`,
    )
  }
  if (result.replays !== undefined && result.replays.length > 0) {
    lines.push(`[nifra] counterexample replay(s): ${result.replays.join(", ")}`)
  }
  if ((options.emitCert === true || options.sign !== undefined) && result.ok) {
    lines.push(`[nifra] emitted Proof Certificate: ${result.certificatePath}`)
    if (result.signaturePath !== undefined) {
      lines.push(`[nifra] signed Proof Certificate: ${result.signaturePath}`)
    }
  }
  if (result.signatureVerified === true && result.signaturePath !== undefined) {
    lines.push(`[nifra] verified Proof Certificate signature: ${result.signaturePath}`)
  }
  lines.push(
    result.ok
      ? `[nifra] formal verification passed (${result.obligations.length} obligations proved)`
      : `[nifra] formal verification failed (${result.diagnostics.length} diagnostic(s))`,
  )
  return lines
}

/** CLI entry point for `nifra verify`. */
export async function runVerify(cwd: string, options: RunVerifyOptions = {}): Promise<boolean> {
  const result = await collectFormalVerification(cwd, options)
  if (options.sarif === true) {
    console.log(JSON.stringify(toSarifLog(result.diagnostics as readonly Diagnostic[]), null, 2))
  } else if (options.json === true) {
    console.log(JSON.stringify(result, null, 2))
  } else {
    for (const line of renderFormalVerification(result, {
      emitCert: options.emitCert,
      sign: options.sign,
    })) {
      console.log(line)
    }
  }
  return result.ok
}
