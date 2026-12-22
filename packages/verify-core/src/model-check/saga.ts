/**
 * Durable saga & idempotency interleaving model checker (`defineSagaProof` / `verifySaga`).
 *
 * Exhaustively explores crash-and-retry (duplicate delivery) and mid-flight failure + compensation
 * interleavings via bounded BFS, returning the shortest failing schedule on invariant violation
 * (`NF-V104`) or failing closed with `NF-V103` if the state space exceeds `maxStates`.
 */

import { createHash } from "node:crypto"
import { type VerifyDiagnostic, verifyDiagnostic } from "../diagnostics.ts"
import type { DischargedObligation, ProofRunReport } from "../dsl.ts"

export interface SagaStepSpec<TState> {
  readonly name: string
  /** Pure state transition modeling the step's effect. */
  readonly execute: (state: TState) => TState
  /** Pure compensating transition run in reverse order on downstream failure. */
  readonly compensate?: (state: TState) => TState
}

export interface SagaProofDefinition<TState = unknown> {
  readonly kind: "saga-proof"
  readonly id: string
  readonly module?: string
  readonly initialState: TState
  readonly steps: readonly SagaStepSpec<TState>[]
  /** Invariants that must hold on EVERY reachable state (running, retrying, compensating, terminal). */
  readonly invariants?: Readonly<Record<string, (state: TState) => boolean>>
  /** Invariants that must hold once the saga settles (`committed` or `compensated`). */
  readonly terminalInvariants?: Readonly<Record<string, (state: TState) => boolean>>
}

export interface SagaCheckOptions {
  /** Maximum distinct saga states explored before failing closed. Default: 50_000. */
  readonly maxStates?: number
  /** Maximum crash-and-retry duplicate deliveries explored per saga trace. Default: 1. */
  readonly maxRetries?: number
}

export function defineSagaProof<TState>(
  spec: Omit<SagaProofDefinition<TState>, "kind">,
): SagaProofDefinition<TState> {
  if (spec.id.trim() === "") throw new Error("defineSagaProof: id must be non-empty")
  if (spec.steps.length === 0) {
    throw new Error(`defineSagaProof(${spec.id}): at least one step is required`)
  }
  const invCount = Object.keys(spec.invariants ?? {}).length
  const termCount = Object.keys(spec.terminalInvariants ?? {}).length
  if (invCount + termCount === 0) {
    throw new Error(
      `defineSagaProof(${spec.id}): at least one invariant or terminalInvariant is required`,
    )
  }
  return Object.freeze({
    kind: "saga-proof",
    ...spec,
    steps: Object.freeze(spec.steps.map((s) => Object.freeze({ ...s }))),
    ...(spec.invariants === undefined ? {} : { invariants: Object.freeze({ ...spec.invariants }) }),
    ...(spec.terminalInvariants === undefined
      ? {}
      : { terminalInvariants: Object.freeze({ ...spec.terminalInvariants }) }),
  })
}

type SagaPhase = "running" | "compensating" | "committed" | "compensated"

interface SagaNode<TState> {
  readonly phase: SagaPhase
  readonly stepIndex: number
  readonly retriesUsed: number
  readonly applied: boolean
  readonly appState: TState
  readonly trace: readonly string[]
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: shape verified by preceding runtime/AST guard or local contract.
  const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) =>
    a < b ? -1 : a > b ? 1 : 0,
  )
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`).join(",")}}`
}

function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex")
}

/** Exhaustively verify a durable saga under crashes, retries, and compensations. */
export function verifySaga<TState>(
  proof: SagaProofDefinition<TState>,
  options: SagaCheckOptions = {},
): ProofRunReport {
  const startMs = Date.now()
  const maxStates = options.maxStates ?? 50_000
  const maxRetries = options.maxRetries ?? 1
  const modulePath = proof.module ?? "<inline>"
  const specHash = sha256(
    stableStringify({
      id: proof.id,
      initialState: proof.initialState,
      steps: proof.steps.map((s) => ({
        name: s.name,
        execute: s.execute.toString(),
        compensate: s.compensate?.toString() ?? null,
      })),
      invariants: Object.entries(proof.invariants ?? {}).map(([k, fn]) => [k, fn.toString()]),
      terminalInvariants: Object.entries(proof.terminalInvariants ?? {}).map(([k, fn]) => [
        k,
        fn.toString(),
      ]),
      maxRetries,
    }),
  )

  const visited = new Set<string>()
  const queue: SagaNode<TState>[] = []
  const initialNode: SagaNode<TState> = {
    phase: "running",
    stepIndex: 0,
    retriesUsed: 0,
    applied: false,
    appState: proof.initialState,
    trace: [],
  }
  const keyOf = (n: SagaNode<TState>): string =>
    `${n.phase}:${n.stepIndex}:${n.retriesUsed}:${n.applied}:${stableStringify(n.appState)}`

  visited.add(keyOf(initialNode))
  queue.push(initialNode)

  let truncated = false
  const violations = new Map<
    string,
    {
      readonly kind: "invariant" | "terminal"
      readonly trace: readonly string[]
      readonly phase: SagaPhase
    }
  >()

  const checkNode = (node: SagaNode<TState>): void => {
    for (const [name, fn] of Object.entries(proof.invariants ?? {})) {
      if (violations.has(`inv:${name}`)) continue
      if (!fn(node.appState)) {
        violations.set(`inv:${name}`, { kind: "invariant", trace: node.trace, phase: node.phase })
      }
    }
    if (node.phase === "committed" || node.phase === "compensated") {
      for (const [name, fn] of Object.entries(proof.terminalInvariants ?? {})) {
        if (violations.has(`term:${name}`)) continue
        if (!fn(node.appState)) {
          violations.set(`term:${name}`, { kind: "terminal", trace: node.trace, phase: node.phase })
        }
      }
    }
  }

  const enqueue = (next: SagaNode<TState>): void => {
    const key = keyOf(next)
    if (visited.has(key)) return
    if (visited.size >= maxStates) {
      truncated = true
      return
    }
    visited.add(key)
    queue.push(next)
  }

  for (let head = 0; head < queue.length; head++) {
    const node = queue[head]!
    checkNode(node)
    if (truncated) break

    if (node.phase === "running") {
      const step = proof.steps[node.stepIndex]!
      const afterExec = step.execute(structuredClone(node.appState))
      const isLast = node.stepIndex + 1 >= proof.steps.length

      // 1. Normal forward step completion
      enqueue({
        phase: isLast ? "committed" : "running",
        stepIndex: isLast ? node.stepIndex : node.stepIndex + 1,
        retriesUsed: node.retriesUsed,
        applied: false,
        appState: afterExec,
        trace: [...node.trace, `exec:${step.name}`],
      })

      // 2. Crash after side-effect commit before journal ack → step retried
      if (node.retriesUsed < maxRetries) {
        enqueue({
          phase: "running",
          stepIndex: node.stepIndex,
          retriesUsed: node.retriesUsed + 1,
          applied: true,
          appState: afterExec,
          trace: [...node.trace, `exec-crash-retry:${step.name}`],
        })
      }

      // 3. Step fails → compensate in reverse from the last step that committed. The failing step
      // counts only when an earlier crash-before-ack already committed its side effect.
      const from = node.applied ? node.stepIndex : node.stepIndex - 1
      enqueue({
        phase: from < 0 ? "compensated" : "compensating",
        stepIndex: Math.max(from, 0),
        retriesUsed: node.retriesUsed,
        applied: false,
        appState: node.appState,
        trace: [...node.trace, `fail:${step.name}`],
      })
    } else if (node.phase === "compensating") {
      const step = proof.steps[node.stepIndex]!
      const afterComp =
        step.compensate !== undefined
          ? step.compensate(structuredClone(node.appState))
          : node.appState
      const doneCompensating = node.stepIndex === 0

      // 1. Normal compensation step
      enqueue({
        phase: doneCompensating ? "compensated" : "compensating",
        stepIndex: doneCompensating ? 0 : node.stepIndex - 1,
        retriesUsed: node.retriesUsed,
        applied: false,
        appState: afterComp,
        trace: [...node.trace, `compensate:${step.name}`],
      })

      // 2. Compensation crash & retry (verifies compensation idempotency)
      if (node.retriesUsed < maxRetries) {
        enqueue({
          phase: "compensating",
          stepIndex: node.stepIndex,
          retriesUsed: node.retriesUsed + 1,
          applied: false,
          appState: afterComp,
          trace: [...node.trace, `compensate-crash-retry:${step.name}`],
        })
      }
    }
  }

  const solverMs = Math.max(1, Date.now() - startMs)
  const exploredStates = visited.size
  const obligations: DischargedObligation[] = []
  const diagnostics: VerifyDiagnostic[] = []

  const allObligations: Array<{ key: string; name: string }> = [
    ...Object.keys(proof.invariants ?? {}).map((name) => ({ key: `inv:${name}`, name })),
    ...Object.keys(proof.terminalInvariants ?? {}).map((name) => ({ key: `term:${name}`, name })),
  ]

  for (const { key, name } of allObligations) {
    const obligationId = `${proof.id}#${name}`
    const violation = violations.get(key)
    if (violation !== undefined) {
      const traceStr = violation.trace.join(" -> ") || "<initial>"
      obligations.push(
        Object.freeze({
          id: obligationId,
          kind: "saga-interleaving",
          module: modulePath,
          specHash,
          status: "refuted",
          solverMs,
          exploredStates,
          counterexample: Object.freeze({ phase: violation.phase, schedule: traceStr }),
        }),
      )
      diagnostics.push(
        verifyDiagnostic({
          code: "NF-V104",
          severity: "error",
          // biome-ignore lint/plugin/noConditionalEmptyObjectSpread: preserves exactOptionalPropertyTypes without emitting undefined keys.
          ...(proof.module === undefined ? {} : { file: proof.module }),
          message: `Saga ${violation.kind} "${obligationId}" violated under crash/retry/compensation interleaving.`,
          evidence: [`saga:${proof.id}`, `phase:${violation.phase}`, `schedule:${traceStr}`],
          fix: {
            recipe: `Make step execution and compensation idempotent/atomic in ${proof.id} so "${name}" holds across retries and rollbacks.`,
          },
        }),
      )
    } else if (truncated) {
      obligations.push(
        Object.freeze({
          id: obligationId,
          kind: "saga-interleaving",
          module: modulePath,
          specHash,
          status: "unknown",
          solverMs,
          exploredStates,
          error: `state space exceeded maxStates (${maxStates})`,
        }),
      )
      diagnostics.push(
        verifyDiagnostic({
          code: "NF-V103",
          severity: "error",
          // biome-ignore lint/plugin/noConditionalEmptyObjectSpread: preserves exactOptionalPropertyTypes without emitting undefined keys.
          ...(proof.module === undefined ? {} : { file: proof.module }),
          message: `Saga model check "${obligationId}" truncated at maxStates=${maxStates}.`,
          evidence: [`saga:${proof.id}`, `exploredStates:${exploredStates}`],
          fix: { recipe: "Bound saga state fields or increase `verification.maxStates`." },
        }),
      )
    } else {
      obligations.push(
        Object.freeze({
          id: obligationId,
          kind: "saga-interleaving",
          module: modulePath,
          specHash,
          status: "proved",
          solverMs,
          exploredStates,
        }),
      )
    }
  }

  return Object.freeze({
    ok: diagnostics.length === 0 && obligations.every((o) => o.status === "proved"),
    obligations: Object.freeze(obligations),
    diagnostics: Object.freeze(diagnostics),
  })
}
