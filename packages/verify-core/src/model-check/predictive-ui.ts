/**
 * Bounded model checker for `@nifrajs/webmcp` predictive UI (`predict` / `reconcile` / rollback).
 *
 * Exhaustively explores concurrent in-flight optimistic mutations, out-of-order server
 * acknowledgements, and server rejections to prove:
 *   1. Optimistic UI invariants hold in every intermediate state.
 *   2. Once all in-flight actions settle, UI state converges to authoritative server state.
 *   3. Rejecting in-flight actions cleanly rolls back to authoritative state.
 */

import { createHash } from "node:crypto"
import { canonicalJson, canonicalStateKey } from "../canonical-json.ts"
import { type VerifyDiagnostic, verifyDiagnostic } from "../diagnostics.ts"
import type { DischargedObligation, ProofRunReport } from "../dsl.ts"
import { uncheckable } from "../uncheckable.ts"

// biome-ignore lint/suspicious/noExplicitAny: Defaults preserve inference for heterogeneous predictive proofs.
export interface PredictiveProofDefinition<State = any, Input = any, Output = any> {
  readonly kind: "predictive-ui"
  readonly id: string
  readonly module?: string
  readonly initialState: State
  /** Finite representative set of user/agent action inputs to interleave. */
  readonly actions: readonly Input[]
  /** Pure optimistic prediction over current UI state. */
  readonly predict: (state: State, input: Input) => State
  /** Authoritative server transition returning the next server state and wire output. */
  readonly applyServer: (
    serverState: State,
    input: Input,
  ) => { readonly state: State; readonly output: Output }
  /** Pure reconciliation function merging an authoritative server response into the client base state. */
  readonly reconcile: (context: {
    readonly previous: State
    readonly input: Input
    readonly output: Output
  }) => State
  /** UI safety invariants that must hold in every optimistic, rolled-back, and settled state. */
  readonly invariants?: Readonly<Record<string, (state: State) => boolean>>
  /** Maximum concurrent in-flight optimistic predictions. Default: 2. */
  readonly maxInFlight?: number
  /** Maximum total actions dispatched per trace. Default: 3. */
  readonly maxDispatches?: number
}

export interface PredictiveCheckOptions {
  /** Maximum explored schedule states before failing closed. Default: 50_000. */
  readonly maxStates?: number
}

export function definePredictiveProof<State, Input, Output>(
  spec: Omit<PredictiveProofDefinition<State, Input, Output>, "kind">,
): PredictiveProofDefinition<State, Input, Output> {
  if (spec.id.trim() === "") throw new Error("definePredictiveProof: id must be non-empty")
  if (spec.actions.length === 0) {
    throw new Error(`definePredictiveProof(${spec.id}): actions must be non-empty`)
  }
  return Object.freeze({
    kind: "predictive-ui",
    ...spec,
    actions: Object.freeze([...spec.actions]),
    ...(spec.invariants === undefined ? {} : { invariants: Object.freeze({ ...spec.invariants }) }),
  })
}

interface PendingOp<Input> {
  readonly seq: number
  readonly actionIndex: number
  readonly input: Input
  /** Set once the server has applied it: the response is then on its way back. */
  readonly response?: { readonly output: unknown }
}

interface ScheduleNode<State, Input> {
  readonly serverState: State
  readonly clientBaseState: State
  readonly pending: readonly PendingOp<Input>[]
  readonly dispatched: number
  readonly trace: readonly string[]
}

function sha256(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex")
}

function projectUiState<State, Input>(
  base: State,
  pending: readonly PendingOp<Input>[],
  predict: (state: State, input: Input) => State,
): State {
  let ui = structuredClone(base)
  for (const op of pending) {
    ui = predict(ui, structuredClone(op.input))
  }
  return ui
}

/** Exhaustively verify predictive UI convergence, rollback, and invariant preservation. */
export function verifyPredictiveCapability<State, Input, Output>(
  spec: PredictiveProofDefinition<State, Input, Output>,
  options: PredictiveCheckOptions = {},
): ProofRunReport {
  try {
    return explorePredictive(spec, options)
  } catch (error) {
    // A state or response outside canonical JSON cannot be compared: this proof fails, not the run.
    return uncheckable("predictive-ui", "NF-V203", spec, error)
  }
}

function explorePredictive<State, Input, Output>(
  spec: PredictiveProofDefinition<State, Input, Output>,
  options: PredictiveCheckOptions = {},
): ProofRunReport {
  const started = performance.now()
  const maxStates = options.maxStates ?? 50_000
  const maxInFlight = spec.maxInFlight ?? 2
  const maxDispatches = spec.maxDispatches ?? 3
  const modulePath = spec.module ?? "<inline>"
  const invariants = Object.entries(spec.invariants ?? {}).map(([name, fn]) => [name, String(fn)])
  const specHash = sha256(
    `${spec.id}:${canonicalStateKey(spec.initialState)}:${canonicalStateKey(spec.actions)}:${spec.predict.toString()}:${spec.applyServer.toString()}:${spec.reconcile.toString()}:${canonicalJson({ maxInFlight, maxDispatches, invariants })}`,
  )

  const visited = new Set<string>()
  const queue: ScheduleNode<State, Input>[] = []

  const root: ScheduleNode<State, Input> = {
    serverState: structuredClone(spec.initialState),
    clientBaseState: structuredClone(spec.initialState),
    pending: [],
    dispatched: 0,
    trace: [],
  }
  const stateKeyOf = (node: ScheduleNode<State, Input>): string =>
    canonicalStateKey({
      s: node.serverState,
      b: node.clientBaseState,
      p: node.pending.map((op) => [op.actionIndex, op.response]),
      d: node.dispatched,
    })

  visited.add(stateKeyOf(root))
  queue.push(root)

  let convergenceFailure: { readonly trace: readonly string[] } | undefined
  let invariantFailure:
    | { readonly invariant: string; readonly trace: readonly string[] }
    | undefined
  let boundExceeded = false

  let head = 0
  while (head < queue.length) {
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: shape verified by preceding runtime/AST guard or local contract.
    const node = queue[head++] as ScheduleNode<State, Input>
    const uiState = projectUiState(node.clientBaseState, node.pending, spec.predict)

    // Check UI invariants in every optimistic/settled state
    if (invariantFailure === undefined && spec.invariants !== undefined) {
      for (const [invName, pred] of Object.entries(spec.invariants)) {
        if (!pred(uiState)) {
          invariantFailure = { invariant: invName, trace: node.trace }
          break
        }
      }
    }

    // Check authoritative convergence whenever all in-flight operations have settled
    if (
      convergenceFailure === undefined &&
      node.pending.length === 0 &&
      canonicalStateKey(uiState) !== canonicalStateKey(structuredClone(node.serverState))
    ) {
      convergenceFailure = { trace: node.trace }
    }

    if (convergenceFailure !== undefined && invariantFailure !== undefined) break

    const enqueue = (next: ScheduleNode<State, Input>): void => {
      const key = stateKeyOf(next)
      if (visited.has(key)) return
      if (visited.size >= maxStates) {
        boundExceeded = true
        return
      }
      visited.add(key)
      queue.push(next)
    }

    // 1. Dispatch a new optimistic prediction if within concurrency and trace bounds
    if (node.pending.length < maxInFlight && node.dispatched < maxDispatches) {
      for (let i = 0; i < spec.actions.length; i++) {
        // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: shape verified by preceding runtime/AST guard or local contract.
        const input = spec.actions[i] as Input
        const seq = node.dispatched + 1
        enqueue({
          serverState: node.serverState,
          clientBaseState: node.clientBaseState,
          pending: [...node.pending, { seq, actionIndex: i, input }],
          dispatched: seq,
          trace: [...node.trace, `PREDICT_${i}`],
        })
      }
    }

    // 2. The server commits or rejects any operation it has not seen; 3. any committed response is
    // delivered. The two are separate, so responses can arrive in another order than the commits.
    for (let idx = 0; idx < node.pending.length; idx++) {
      // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: `idx` is below the array's length.
      const op = node.pending[idx] as PendingOp<Input>
      const remaining = [...node.pending.slice(0, idx), ...node.pending.slice(idx + 1)]

      if (op.response !== undefined) {
        // DELIVER: the client reconciles its base state with the server's output.
        const reconciledBase = spec.reconcile({
          previous: structuredClone(node.clientBaseState),
          input: structuredClone(op.input),
          // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: the output `applyServer` returned for this operation.
          output: structuredClone(op.response.output) as Output,
        })
        enqueue({
          serverState: node.serverState,
          clientBaseState: reconciledBase,
          pending: remaining,
          dispatched: node.dispatched,
          trace: [...node.trace, `ACK_${op.actionIndex}`],
        })
        continue
      }

      // COMMIT: the server applies the operation; the client has heard nothing yet.
      const serverNext = spec.applyServer(
        structuredClone(node.serverState),
        structuredClone(op.input),
      )
      enqueue({
        serverState: serverNext.state,
        clientBaseState: node.clientBaseState,
        pending: [
          ...node.pending.slice(0, idx),
          { ...op, response: { output: serverNext.output } },
          ...node.pending.slice(idx + 1),
        ],
        dispatched: node.dispatched,
        trace: [...node.trace, `COMMIT_${op.actionIndex}`],
      })

      // REJECT: the server rejects it and the client drops it (rollback) and replays the rest.
      enqueue({
        serverState: node.serverState,
        clientBaseState: node.clientBaseState,
        pending: remaining,
        dispatched: node.dispatched,
        trace: [...node.trace, `REJECT_${op.actionIndex}`],
      })
    }

    if (boundExceeded) break
  }

  const exploredStates = visited.size
  const solverMs = Math.max(1, Math.round(performance.now() - started))
  const diagnostics: VerifyDiagnostic[] = []
  const obligations: DischargedObligation[] = []

  if (boundExceeded) {
    diagnostics.push(
      verifyDiagnostic({
        code: "NF-V203",
        severity: "error",
        // biome-ignore lint/plugin/noConditionalEmptyObjectSpread: preserves exactOptionalPropertyTypes without emitting undefined keys.
        ...(spec.module === undefined ? {} : { file: spec.module }),
        message: `Predictive UI check "${spec.id}" exceeded maxStates (${maxStates}).`,
        evidence: [`capability:${spec.id}`, `maxStates:${maxStates}`],
      }),
    )
    obligations.push(
      Object.freeze({
        id: `${spec.id}#convergence`,
        kind: "predictive-ui",
        module: modulePath,
        specHash,
        status: "unknown",
        solverMs,
        exploredStates,
        error: `exceeded maxStates (${maxStates})`,
      }),
    )
    return Object.freeze({
      ok: false,
      obligations: Object.freeze(obligations),
      diagnostics: Object.freeze(diagnostics),
    })
  }

  // Convergence obligation
  if (convergenceFailure === undefined) {
    obligations.push(
      Object.freeze({
        id: `${spec.id}#convergence`,
        kind: "predictive-ui",
        module: modulePath,
        specHash,
        status: "proved",
        solverMs,
        exploredStates,
      }),
    )
  } else {
    const traceStr = convergenceFailure.trace.join(">")
    obligations.push(
      Object.freeze({
        id: `${spec.id}#convergence`,
        kind: "predictive-ui",
        module: modulePath,
        specHash,
        status: "refuted",
        solverMs,
        exploredStates,
        counterexample: { trace: traceStr },
      }),
    )
    diagnostics.push(
      verifyDiagnostic({
        code: "NF-V203",
        severity: "error",
        // biome-ignore lint/plugin/noConditionalEmptyObjectSpread: preserves exactOptionalPropertyTypes without emitting undefined keys.
        ...(spec.module === undefined ? {} : { file: spec.module }),
        message: `Predictive UI "${spec.id}" failed authoritative convergence under out-of-order reconciliation.`,
        evidence: [`capability:${spec.id}`, `trace:${traceStr}`],
        fix: {
          recipe: `Make reconcile() in ${spec.id} adopt authoritative server state or handle out-of-order responses cleanly along [${traceStr}].`,
        },
      }),
    )
  }

  // Optimistic invariant preservation obligation
  if (spec.invariants !== undefined && Object.keys(spec.invariants).length > 0) {
    if (invariantFailure === undefined) {
      obligations.push(
        Object.freeze({
          id: `${spec.id}#optimistic-invariants`,
          kind: "predictive-ui",
          module: modulePath,
          specHash,
          status: "proved",
          solverMs,
          exploredStates,
        }),
      )
    } else {
      const traceStr =
        invariantFailure.trace.length === 0 ? "<initial>" : invariantFailure.trace.join(">")
      obligations.push(
        Object.freeze({
          id: `${spec.id}#optimistic-invariants`,
          kind: "predictive-ui",
          module: modulePath,
          specHash,
          status: "refuted",
          solverMs,
          exploredStates,
          counterexample: { invariant: invariantFailure.invariant, trace: traceStr },
        }),
      )
      diagnostics.push(
        verifyDiagnostic({
          code: "NF-V203",
          severity: "error",
          // biome-ignore lint/plugin/noConditionalEmptyObjectSpread: preserves exactOptionalPropertyTypes without emitting undefined keys.
          ...(spec.module === undefined ? {} : { file: spec.module }),
          message: `Predictive UI "${spec.id}" violated UI invariant "${invariantFailure.invariant}".`,
          evidence: [
            `capability:${spec.id}`,
            `invariant:${invariantFailure.invariant}`,
            `trace:${traceStr}`,
          ],
          fix: {
            recipe: `Guard predict()/reconcile() in ${spec.id} so "${invariantFailure.invariant}" holds across all optimistic states.`,
          },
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
