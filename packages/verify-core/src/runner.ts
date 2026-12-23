/**
 * Standalone, framework-agnostic project verification runner (`verifyProject`).
 *
 * Works with any TypeScript codebase (Next.js, Express, Hono, Fastify, React, Bun, Node) with
 * zero dependency on `@nifrajs/core` or `nifra.assurance.ts`.
 */

import { existsSync } from "node:fs"
import { readFile, rm, writeFile } from "node:fs/promises"
import { isAbsolute, relative, resolve } from "node:path"
import { canonicalJson, sha256Hex } from "./canonical-json.ts"
import {
  type AssumedBoundaryRecord,
  buildProofCertificate,
  type ProofCertificate,
  type ProofCertificateSignature,
  type ProofCertificateSigner,
  parseProofCertificate,
  parseProofCertificateSignature,
  serializeProofCertificate,
  serializeProofCertificateSignature,
  signProofCertificate,
  type VerifiedModuleDigest,
  verifyProofCertificateSignature,
} from "./certificate.ts"
import { type VerifyDiagnostic, verifyDiagnostic } from "./diagnostics.ts"
import {
  type BoundaryAxiom,
  type ContractProofDefinition,
  type DischargedObligation,
  type PolicyProofDefinition,
  verifyContractProof,
  verifyPolicyProof,
} from "./dsl.ts"
import { type StateMachineDefinition, verifyStateMachine } from "./model-check/explorer.ts"
import {
  type PredictiveProofDefinition,
  verifyPredictiveCapability,
} from "./model-check/predictive-ui.ts"
import { type SagaProofDefinition, verifySaga } from "./model-check/saga.ts"
import { matchesRouteSelector, type RouteSelector, type VerifyPreset } from "./preset.ts"
import { checkVerifiedSubset } from "./subset/checker.ts"
import { errorText } from "./uncheckable.ts"

export type AnyProofDefinition =
  | PolicyProofDefinition
  | ContractProofDefinition
  // biome-ignore lint/suspicious/noExplicitAny: a list of proofs holds machines with their own event unions.
  | StateMachineDefinition<any, any>
  | PredictiveProofDefinition
  // biome-ignore lint/suspicious/noExplicitAny: The runner stores proof definitions with different state types.
  | SagaProofDefinition<any>

export interface VerifyProjectOptions {
  /** Project root directory. */
  readonly cwd: string
  /** Relative paths to TypeScript modules subject to the verified-subset gate. */
  readonly include: readonly string[]
  /** Proof obligations to discharge (SMT policies/contracts, state machines, predictive UI, sagas). */
  readonly proofs: readonly AnyProofDefinition[]
  /** Optional framework preset supplying directive, server-only packages, route discovery, and subject hash. */
  readonly preset?: VerifyPreset
  /** Require every discovered route matching these selectors to carry a discharged policy or contract proof. */
  readonly requireRouteProofs?: readonly RouteSelector[]
  /** Explicit audited external I/O boundaries. */
  readonly boundaries?: readonly BoundaryAxiom[]
  /** Directive required at top of included modules. Default: `preset.directive ?? "use nifra-verified"`. */
  readonly directive?: string
  /** Extra framework-specific server-only package specifiers forbidden in frontend modules. */
  readonly extraServerOnlyPackages?: Iterable<string>
  /** External 64-hex SHA-256 subject hash (e.g. L3 route manifest hash). If omitted, uses `preset.resolveSubjectHash` or derives deterministically from verified modules. */
  readonly subjectHash?: string
  /** Certificate file path relative to `cwd`. Default: `"nifra.proof.json"`. */
  readonly certificatePath?: string
  readonly z3Rlimit?: number
  readonly timeoutMs?: number
  readonly maxStates?: number
  readonly emitCert?: boolean
  readonly verifyCert?: boolean
  readonly sign?: string
  readonly signer?: (keyRef: string) => Promise<ProofCertificateSigner> | ProofCertificateSigner
  readonly publicKey?: (keyId: string) => Promise<CryptoKey> | CryptoKey
  readonly requireSignature?: boolean
}

export interface VerifyProjectResult {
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
}

function isInsideProject(cwd: string, targetAbs: string): boolean {
  const rel = relative(cwd, targetAbs)
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel))
}

/** Run the full formal verification pipeline on any TypeScript project. */
export async function verifyProject(options: VerifyProjectOptions): Promise<VerifyProjectResult> {
  const { cwd } = options
  const certRel = options.certificatePath ?? "nifra.proof.json"
  const certificatePath = resolve(cwd, certRel)
  const diagnostics: VerifyDiagnostic[] = []
  const verifiedModules: VerifiedModuleDigest[] = []
  const obligations: DischargedObligation[] = []
  const assumedBoundaries: AssumedBoundaryRecord[] = []
  let solverVersion: string | undefined

  if (!isInsideProject(cwd, certificatePath)) {
    diagnostics.push(
      verifyDiagnostic({
        code: "NF-V301",
        severity: "error",
        message: `Proof Certificate path escapes project root: ${certRel}`,
        evidence: ["path-escape:certificatePath"],
      }),
    )
  }

  const boundaryIds = new Set<string>()
  for (const item of options.boundaries ?? []) {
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

  // 1. AST subset & boundary check
  // Read once: the caller may hand in a single-use iterable.
  const serverOnlyPackages = new Set<string>(options.preset?.serverOnlyPackages ?? [])
  for (const pkg of options.extraServerOnlyPackages ?? []) serverOnlyPackages.add(pkg)

  for (const fileSpec of options.include) {
    const absPath = resolve(cwd, fileSpec)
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
    const effectiveDirective = options.directive ?? options.preset?.directive
    const content = await readFile(absPath, "utf8")
    const subset = checkVerifiedSubset(relPath, content, {
      requireDirective: true,
      // biome-ignore lint/plugin/noConditionalEmptyObjectSpread: preserves exactOptionalPropertyTypes without emitting undefined keys.
      ...(effectiveDirective === undefined ? {} : { directive: effectiveDirective }),
      allowedBoundaries: boundaryIds,
      ...(serverOnlyPackages.size === 0 ? {} : { extraServerOnlyPackages: serverOnlyPackages }),
    })
    diagnostics.push(...subset.diagnostics)
    // A repeated include is one module, so the recorded set cannot be matched by repeating a name.
    if (!verifiedModules.some((m) => m.path === relPath))
      verifiedModules.push(Object.freeze({ path: relPath, sha256: sha256Hex(content) }))
  }

  // 2. Discharge proofs
  const z3Opts = {
    // biome-ignore lint/plugin/noConditionalEmptyObjectSpread: preserves exactOptionalPropertyTypes without emitting undefined keys.
    ...(options.z3Rlimit === undefined ? {} : { rlimit: options.z3Rlimit }),
    ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
  }
  const mcOpts = {
    // biome-ignore lint/plugin/noConditionalEmptyObjectSpread: preserves exactOptionalPropertyTypes without emitting undefined keys.
    ...(options.maxStates === undefined ? {} : { maxStates: options.maxStates }),
  }
  let usedSmt = false
  let usedModelChecker = false
  const provedRoutes = new Set<string>()

  for (const item of options.proofs) {
    if (item.kind === "policy-proof" || item.kind === "contract-proof") {
      usedSmt = true
      const report =
        item.kind === "policy-proof"
          ? await verifyPolicyProof(item, z3Opts)
          : await verifyContractProof(item, z3Opts)
      if (report.solverVersion !== undefined) solverVersion = report.solverVersion
      if (report.ok && item.route !== undefined) {
        provedRoutes.add(`${item.route.method.toUpperCase()} ${item.route.path}`)
      }
      obligations.push(...report.obligations)
      diagnostics.push(...report.diagnostics)
    } else if (item.kind === "state-machine") {
      usedModelChecker = true
      const report = verifyStateMachine(item, mcOpts)
      obligations.push(...report.obligations)
      diagnostics.push(...report.diagnostics)
    } else if (item.kind === "predictive-ui") {
      usedModelChecker = true
      const report = verifyPredictiveCapability(item, mcOpts)
      obligations.push(...report.obligations)
      diagnostics.push(...report.diagnostics)
    } else if (item.kind === "saga-proof") {
      usedModelChecker = true
      const report = verifySaga(item, mcOpts)
      obligations.push(...report.obligations)
      diagnostics.push(...report.diagnostics)
    } else {
      diagnostics.push(
        verifyDiagnostic({
          code: "NF-V301",
          severity: "error",
          message: "Unrecognized proof entry in `proofs`.",
          evidence: ["invalid:proofs"],
        }),
      )
    }
  }

  if (options.proofs.length === 0) {
    diagnostics.push(
      verifyDiagnostic({
        code: "NF-V301",
        severity: "error",
        message: "No formal proof obligations configured in `proofs`.",
        evidence: ["empty:proofs"],
      }),
    )
  }

  if ((options.requireRouteProofs?.length ?? 0) > 0) {
    if (options.preset?.discoverRoutes === undefined) {
      diagnostics.push(
        verifyDiagnostic({
          code: "NF-V301",
          severity: "error",
          message:
            "`requireRouteProofs` is configured, but no `preset.discoverRoutes` provider was supplied.",
          evidence: ["missing:preset.discoverRoutes"],
        }),
      )
    } else {
      const routes = await options.preset.discoverRoutes(cwd)
      for (const route of routes) {
        const required = options.requireRouteProofs!.some((selector) =>
          matchesRouteSelector(route, selector),
        )
        if (!required) continue
        const routeKey = `${route.method.toUpperCase()} ${route.path}`
        if (!provedRoutes.has(routeKey)) {
          diagnostics.push(
            verifyDiagnostic({
              code: "NF-V301",
              severity: "error",
              message: `Route ${routeKey} matches \`requireRouteProofs\` but has no discharged policy or contract proof.`,
              evidence: [`uncovered-route:${routeKey}`],
              fix: {
                recipe: `Bind a \`definePolicyProof\` or \`defineContractProof\` with \`route: { method: "${route.method}", path: "${route.path}" }\` in \`proofs\`.`,
              },
            }),
          )
        }
      }
    }
  }

  // 3. Build, optionally emit/sign/verify Proof Certificate
  let certificate: ProofCertificate | undefined
  let signaturePath: string | undefined
  let signatureVerified: boolean | undefined
  const shouldEmit = options.emitCert === true || options.sign !== undefined
  const canBuildCert =
    diagnostics.length === 0 &&
    obligations.length > 0 &&
    obligations.every((o) => o.status === "proved")

  if (canBuildCert) {
    const presetSubjectHash =
      options.subjectHash === undefined && options.preset?.resolveSubjectHash !== undefined
        ? await options.preset.resolveSubjectHash(cwd)
        : undefined
    const derivedSubjectHash =
      options.subjectHash ??
      presetSubjectHash ??
      sha256Hex(
        canonicalJson(
          [...verifiedModules].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)),
        ),
      )

    certificate = buildProofCertificate({
      manifestContentHash: derivedSubjectHash,
      solvers: {
        // biome-ignore lint/plugin/noConditionalEmptyObjectSpread: preserves exactOptionalPropertyTypes without emitting undefined keys.
        ...(usedSmt
          ? {
              smt: {
                engine: "z3",
                version: solverVersion ?? "unknown",
                seed: 1,
                rlimit: options.z3Rlimit ?? 500_000,
              },
            }
          : {}),
        ...(usedModelChecker
          ? {
              modelChecker: {
                engine: "nifra-bmc",
                version: "1.0.0",
                maxStates: options.maxStates ?? 50_000,
              },
            }
          : {}),
      },
      verifiedModules,
      obligations,
      assumedBoundaries,
    })

    let signature: ProofCertificateSignature | undefined
    if (options.sign !== undefined) {
      if (options.signer === undefined) {
        diagnostics.push(
          verifyDiagnostic({
            code: "NF-V301",
            severity: "error",
            message: "--sign requires a `signer` callback.",
            evidence: ["missing:signer"],
          }),
        )
      } else {
        try {
          const signer = await options.signer(options.sign)
          signature = await signProofCertificate(certificate, signer)
        } catch (err) {
          diagnostics.push(
            verifyDiagnostic({
              code: "NF-V301",
              severity: "error",
              message: errorText(err),
              evidence: [`sign:${options.sign}`],
            }),
          )
        }
      }
    }

    // A failed signer writes neither file, so the previous certificate and signature stay a pair.
    if (shouldEmit && (options.sign === undefined || signature !== undefined)) {
      await writeFile(certificatePath, `${serializeProofCertificate(certificate)}\n`, "utf8")
      // A signature left from an earlier certificate names a hash this one no longer has.
      if (signature === undefined) await rm(`${certificatePath}.sig`, { force: true })
    }
    if (signature !== undefined) {
      signaturePath = `${certificatePath}.sig`
      await writeFile(signaturePath, `${serializeProofCertificateSignature(signature)}\n`, "utf8")
    }
  }

  if (options.verifyCert === true && diagnostics.length === 0 && certificate !== undefined) {
    if (!existsSync(certificatePath)) {
      diagnostics.push(
        verifyDiagnostic({
          code: "NF-V301",
          severity: "error",
          message: `Proof Certificate missing (${certRel}).`,
          evidence: [`missing:${certRel}`],
        }),
      )
    } else {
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
              message: "Proof Certificate is stale - subject hash changed since proof was emitted.",
              evidence: [`cert:${certRel}`, `expected:${certificate.manifestContentHash}`],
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
                }),
              )
            }
          }
          if (recorded.verifiedModules.length !== verifiedModules.length) {
            diagnostics.push(
              verifyDiagnostic({
                code: "NF-V301",
                severity: "error",
                message: "Proof Certificate is stale - verified module set changed.",
                evidence: [`recordedModules:${recorded.verifiedModules.length}`],
              }),
            )
          }
          // Ids can repeat across kinds, so whole records are matched, each one once.
          const recordOf = (o: (typeof recorded.obligations)[number]): string =>
            canonicalJson([o.id, o.kind, o.module, o.specHash, o.status])
          const unmatched = new Map<string, number>()
          for (const o of recorded.obligations) {
            unmatched.set(recordOf(o), (unmatched.get(recordOf(o)) ?? 0) + 1)
          }
          if (recorded.obligations.length !== certificate.obligations.length) {
            diagnostics.push(
              verifyDiagnostic({
                code: "NF-V301",
                severity: "error",
                message: "Proof Certificate is stale - obligation set changed.",
                evidence: [`recordedObligations:${recorded.obligations.length}`],
              }),
            )
          } else {
            for (const ob of certificate.obligations) {
              const left = unmatched.get(recordOf(ob)) ?? 0
              if (left > 0) {
                unmatched.set(recordOf(ob), left - 1)
                continue
              }
              diagnostics.push(
                verifyDiagnostic({
                  code: "NF-V301",
                  severity: "error",
                  file: ob.module,
                  message: `Proof Certificate is stale - proof obligation "${ob.id}" changed.`,
                  evidence: [`obligation:${ob.id}`, `expected:${ob.specHash}`],
                }),
              )
            }
          }
          if (
            canonicalJson(recorded.assumedBoundaries) !==
            canonicalJson(certificate.assumedBoundaries)
          ) {
            diagnostics.push(
              verifyDiagnostic({
                code: "NF-V301",
                severity: "error",
                message: "Proof Certificate is stale - assumedBoundaries changed.",
                evidence: ["drift:assumedBoundaries"],
              }),
            )
          }
          if (diagnostics.length === 0) {
            const sidecarPath = `${certificatePath}.sig`
            if (!existsSync(sidecarPath)) {
              if (options.requireSignature === true) {
                diagnostics.push(
                  verifyDiagnostic({
                    code: "NF-V301",
                    severity: "error",
                    message: `Proof Certificate signature missing (${certRel}.sig).`,
                    evidence: [`missing:${certRel}.sig`],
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
                    message: `Proof Certificate signature (${certRel}.sig) does not match recorded contentHash.`,
                    evidence: [`sig:${certRel}.sig`],
                  }),
                )
              } else if (options.publicKey === undefined) {
                if (options.requireSignature === true) {
                  diagnostics.push(
                    verifyDiagnostic({
                      code: "NF-V301",
                      severity: "error",
                      message:
                        "`requireSignature` is true, but no `publicKey` resolver was provided.",
                      evidence: ["missing:publicKey"],
                    }),
                  )
                }
              } else {
                const publicKey = await options.publicKey(signature.keyId)
                const valid = await verifyProofCertificateSignature(recorded, signature, publicKey)
                if (!valid) {
                  diagnostics.push(
                    verifyDiagnostic({
                      code: "NF-V301",
                      severity: "error",
                      message: `Proof Certificate Ed25519 signature verification failed for keyId "${signature.keyId}".`,
                      evidence: [`sig:${certRel}.sig`, `keyId:${signature.keyId}`],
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
            message: errorText(err),
            evidence: [`cert:${certRel}`],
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
    // biome-ignore lint/plugin/noConditionalEmptyObjectSpread: preserves exactOptionalPropertyTypes without emitting undefined keys.
    ...(certificate === undefined ? {} : { certificate }),
    certificatePath,
    ...(signaturePath === undefined ? {} : { signaturePath }),
    ...(signatureVerified === undefined ? {} : { signatureVerified }),
    ...(solverVersion === undefined ? {} : { solverVersion }),
  })
}
