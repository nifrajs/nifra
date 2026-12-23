/**
 * Exhaustive finite-state model checker for frontend UI state machines, route guards,
 * and identity-cache isolation (`defineStateMachine` / `verifyStateMachine`).
 */

import { createHash } from "node:crypto"
import { canonicalJson, canonicalStateKey } from "../canonical-json.ts"
import { type VerifyDiagnostic, verifyDiagnostic } from "../diagnostics.ts"
import type { DischargedObligation, ProofRunReport } from "../dsl.ts"
import { uncheckable } from "../uncheckable.ts"

export interface StateMachineLivenessRule<State> {
  readonly name: string
  /** States that must be able to eventually reach a `canReach` state. */
  readonly from: (state: State) => boolean
  /** Target terminal/settled states reachable from every `from` state. */
  readonly canReach: (state: State) => boolean
}

export interface IdentityIsolationRule<State> {
  /** Extract the active user/session identity key (e.g. `state.userId`). */
  readonly identityOf: (state: State) => string | null | undefined
  /** Extract the cached view/query data stored in state. */
  readonly cachedDataOf: (state: State) => unknown
  /** Predicate returning true when the cache is empty/cleared. Default: `val === null || val === undefined`. */
  readonly isEmptyCache?: (cached: unknown) => boolean
}

// biome-ignore lint/suspicious/noExplicitAny: The default preserves inference for heterogeneous state machine proofs.
export interface StateMachineDefinition<State = any, Event extends string = string> {
  readonly kind: "state-machine"
  readonly id: string
  readonly module?: string
  readonly initial: State
  readonly events: readonly Event[]
  readonly transition: (state: State, event: Event) => State
  /** Safety invariants that must hold in every reachable state. */
  readonly invariants: Readonly<Record<string, (state: State) => boolean>>
  /** Liveness rules: every reachable `from` state must have a finite path to a `canReach` state. */
  readonly liveness?: readonly StateMachineLivenessRule<State>[]
  /** Optional identity-cache isolation proof across identity transitions. */
  readonly identityIsolation?: IdentityIsolationRule<State>
}

export interface StateMachineCheckOptions {
  /** Maximum distinct reachable states to explore before failing closed. Default: 50_000. */
  readonly maxStates?: number
}

export function defineStateMachine<State, Event extends string>(
  spec: Omit<StateMachineDefinition<State, Event>, "kind">,
): StateMachineDefinition<State, Event> {
  if (spec.id.trim() === "") throw new Error("defineStateMachine: id must be non-empty")
  if (spec.events.length === 0) {
    throw new Error(`defineStateMachine(${spec.id}): events must be non-empty`)
  }
  if (
    Object.keys(spec.invariants).length === 0 &&
    (spec.liveness?.length ?? 0) === 0 &&
    spec.identityIsolation === undefined
  ) {
    throw new Error(
      `defineStateMachine(${spec.id}): define at least one invariant, liveness rule, or identityIsolation rule`,
    )
  }
  return Object.freeze({
    kind: "state-machine",
    ...spec,
    events: Object.freeze([...spec.events]),
    invariants: Object.freeze({ ...spec.invariants }),
    ...(spec.liveness === undefined ? {} : { liveness: Object.freeze([...spec.liveness]) }),
  })
}

function sha256(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex")
}

interface ExploredNode<State> {
  readonly key: string
  readonly state: State
  // A link to the parent, not a copy of its path: a chain of N states would otherwise hold N² events.
  readonly parent: ExploredNode<State> | undefined
  readonly event: string | undefined
  readonly nextKeys: Set<string>
}

/** The events that lead from the initial state to `node`. */
function traceOf<State>(node: ExploredNode<State>): string[] {
  const events: string[] = []
  for (let at: ExploredNode<State> | undefined = node; at?.event !== undefined; at = at.parent)
    events.push(at.event)
  return events.reverse()
}

/** Exhaustively explore a finite state machine via BFS and discharge safety, identity, and liveness obligations. */
export function verifyStateMachine<State, Event extends string>(
  machine: StateMachineDefinition<State, Event>,
  options: StateMachineCheckOptions = {},
): ProofRunReport {
  try {
    return exploreMachine(machine, options)
  } catch (error) {
    // A state or response outside canonical JSON cannot be compared: this proof fails, not the run.
    return uncheckable("state-machine-safety", "NF-V201", machine, error)
  }
}

function exploreMachine<State, Event extends string>(
  machine: StateMachineDefinition<State, Event>,
  options: StateMachineCheckOptions = {},
): ProofRunReport {
  const started = performance.now()
  const maxStates = options.maxStates ?? 50_000
  const modulePath = machine.module ?? "<inline>"
  const specBase = `${machine.id}:${canonicalStateKey(machine.initial)}:${machine.events.join(",")}:${machine.transition.toString()}`

  const nodes = new Map<string, ExploredNode<State>>()
  const queue: ExploredNode<State>[] = []

  const initialState = structuredClone(machine.initial)
  const initialKey = canonicalStateKey(initialState)
  const root: ExploredNode<State> = {
    key: initialKey,
    state: initialState,
    parent: undefined,
    event: undefined,
    nextKeys: new Set(),
  }
  nodes.set(initialKey, root)
  queue.push(root)

  const diagnostics: VerifyDiagnostic[] = []
  const obligations: DischargedObligation[] = []

  // Track first (shortest-trace) identity leak if identityIsolation is configured
  let identityLeakTrace: readonly string[] | undefined
  let stateBoundExceeded = false

  // BFS state-space exploration
  let head = 0
  while (head < queue.length) {
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: shape verified by preceding runtime/AST guard or local contract.
    const current = queue[head++] as ExploredNode<State>
    for (const event of machine.events) {
      const nextState = machine.transition(structuredClone(current.state), event)
      const nextKey = canonicalStateKey(nextState)
      current.nextKeys.add(nextKey)

      if (machine.identityIsolation !== undefined && identityLeakTrace === undefined) {
        const iso = machine.identityIsolation
        const prevId = iso.identityOf(current.state)
        const nextId = iso.identityOf(nextState)
        const isEmpty = iso.isEmptyCache ?? ((v: unknown) => v === null || v === undefined)
        const prevCache = iso.cachedDataOf(current.state)
        const nextCache = iso.cachedDataOf(nextState)
        // If identity changed and the previous identity's non-empty cache survived verbatim into the new identity:
        if (
          prevId !== nextId &&
          !isEmpty(prevCache) &&
          !isEmpty(nextCache) &&
          canonicalJson(prevCache) === canonicalJson(nextCache)
        ) {
          identityLeakTrace = [...traceOf(current), event]
        }
      }

      if (!nodes.has(nextKey)) {
        if (nodes.size >= maxStates) {
          stateBoundExceeded = true
          break
        }
        const nextNode: ExploredNode<State> = {
          key: nextKey,
          state: nextState,
          parent: current,
          event,
          nextKeys: new Set(),
        }
        nodes.set(nextKey, nextNode)
        queue.push(nextNode)
      }
    }
    if (stateBoundExceeded) break
  }

  const exploredStates = nodes.size
  const elapsedMs = () => Math.max(1, Math.round(performance.now() - started))

  if (stateBoundExceeded) {
    diagnostics.push(
      verifyDiagnostic({
        code: "NF-V202",
        severity: "error",
        // biome-ignore lint/plugin/noConditionalEmptyObjectSpread: preserves exactOptionalPropertyTypes without emitting undefined keys.
        ...(machine.module === undefined ? {} : { file: machine.module }),
        message: `State machine "${machine.id}" exceeded maxStates (${maxStates}); bound the state space to prove exhaustively.`,
        evidence: [`machine:${machine.id}`, `maxStates:${maxStates}`],
        fix: {
          recipe:
            "Bound unbounded counters/strings in the state model or increase `verification.maxStates`.",
        },
      }),
    )
    obligations.push(
      Object.freeze({
        id: `${machine.id}#state-bound`,
        kind: "state-machine-safety",
        module: modulePath,
        specHash: sha256(specBase),
        status: "unknown",
        solverMs: elapsedMs(),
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

  // 1. Safety invariants (checked in BFS order so first failure has shortest trace)
  for (const [invName, pred] of Object.entries(machine.invariants)) {
    const obligationId = `${machine.id}#${invName}`
    const specHash = sha256(`${specBase}:inv:${invName}:${pred.toString()}`)
    let violated: ExploredNode<State> | undefined
    for (const node of queue) {
      if (!pred(node.state)) {
        violated = node
        break
      }
    }
    if (violated === undefined) {
      obligations.push(
        Object.freeze({
          id: obligationId,
          kind: "state-machine-safety",
          module: modulePath,
          specHash,
          status: "proved",
          solverMs: elapsedMs(),
          exploredStates,
        }),
      )
    } else {
      const traceStr = violated.parent === undefined ? "<initial>" : traceOf(violated).join(">")
      recordSafetyRefutation(
        obligations,
        diagnostics,
        obligationId,
        modulePath,
        machine.module,
        specHash,
        elapsedMs(),
        exploredStates,
        traceStr,
        `Frontend state-machine safety invariant "${obligationId}" violated.`,
        [`machine:${machine.id}`, `invariant:${invName}`, `trace:${traceStr}`],
        `Guard the transition along trace [${traceStr}] in ${machine.id} so "${invName}" always holds.`,
      )
    }
  }

  // 2. Identity-cache isolation proof
  if (machine.identityIsolation !== undefined) {
    const obligationId = `${machine.id}#identity-cache-isolation`
    const { identityOf, cachedDataOf, isEmptyCache } = machine.identityIsolation
    const specHash = sha256(
      `${specBase}:identity-isolation:${identityOf.toString()}:${cachedDataOf.toString()}:${isEmptyCache?.toString() ?? "default"}`,
    )
    if (identityLeakTrace === undefined) {
      obligations.push(
        Object.freeze({
          id: obligationId,
          kind: "state-machine-safety",
          module: modulePath,
          specHash,
          status: "proved",
          solverMs: elapsedMs(),
          exploredStates,
        }),
      )
    } else {
      const traceStr = identityLeakTrace.join(">")
      recordSafetyRefutation(
        obligations,
        diagnostics,
        obligationId,
        modulePath,
        machine.module,
        specHash,
        elapsedMs(),
        exploredStates,
        traceStr,
        `Identity-cache isolation violated in "${machine.id}": cached data survived an identity change.`,
        [`machine:${machine.id}`, "invariant:identity-cache-isolation", `trace:${traceStr}`],
        `Clear or partition cached snapshots on identity transitions along [${traceStr}].`,
      )
    }
  }

  // 3. Liveness / no-dead-end reachability (reverse-BFS from all `canReach` states)
  if ((machine.liveness?.length ?? 0) > 0) {
    const reverseAdj = new Map<string, string[]>()
    for (const node of nodes.values()) {
      for (const nextKey of node.nextKeys) {
        let parents = reverseAdj.get(nextKey)
        if (parents === undefined) {
          parents = []
          reverseAdj.set(nextKey, parents)
        }
        parents.push(node.key)
      }
    }

    for (const rule of machine.liveness ?? []) {
      const obligationId = `${machine.id}#liveness:${rule.name}`
      const specHash = sha256(
        `${specBase}:liveness:${rule.name}:${rule.from.toString()}:${rule.canReach.toString()}`,
      )
      const canReachTarget = new Set<string>()
      const revQueue: string[] = []
      for (const node of nodes.values()) {
        if (rule.canReach(node.state)) {
          canReachTarget.add(node.key)
          revQueue.push(node.key)
        }
      }
      let revHead = 0
      while (revHead < revQueue.length) {
        // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: shape verified by preceding runtime/AST guard or local contract.
        const cur = revQueue[revHead++] as string
        for (const parent of reverseAdj.get(cur) ?? []) {
          if (!canReachTarget.has(parent)) {
            canReachTarget.add(parent)
            revQueue.push(parent)
          }
        }
      }

      let stuck: ExploredNode<State> | undefined
      for (const node of queue) {
        if (rule.from(node.state) && !canReachTarget.has(node.key)) {
          stuck = node
          break
        }
      }

      if (stuck === undefined) {
        obligations.push(
          Object.freeze({
            id: obligationId,
            kind: "state-machine-liveness",
            module: modulePath,
            specHash,
            status: "proved",
            solverMs: elapsedMs(),
            exploredStates,
          }),
        )
      } else {
        const traceStr = stuck.parent === undefined ? "<initial>" : traceOf(stuck).join(">")
        obligations.push(
          Object.freeze({
            id: obligationId,
            kind: "state-machine-liveness",
            module: modulePath,
            specHash,
            status: "refuted",
            solverMs: elapsedMs(),
            exploredStates,
            counterexample: { trace: traceStr },
          }),
        )
        diagnostics.push(
          verifyDiagnostic({
            code: "NF-V202",
            severity: "error",
            // biome-ignore lint/plugin/noConditionalEmptyObjectSpread: preserves exactOptionalPropertyTypes without emitting undefined keys.
            ...(machine.module === undefined ? {} : { file: machine.module }),
            message: `Liveness/dead-end violation "${obligationId}": state reached via [${traceStr}] cannot reach a target state.`,
            evidence: [`machine:${machine.id}`, `liveness:${rule.name}`, `trace:${traceStr}`],
            fix: {
              recipe: `Add a recovery or terminal transition from the state reached via [${traceStr}].`,
            },
          }),
        )
      }
    }
  }

  return Object.freeze({
    ok: diagnostics.length === 0 && obligations.every((o) => o.status === "proved"),
    obligations: Object.freeze(obligations),
    diagnostics: Object.freeze(diagnostics),
  })
}

function recordSafetyRefutation(
  obligations: DischargedObligation[],
  diagnostics: VerifyDiagnostic[],
  obligationId: string,
  modulePath: string,
  file: string | undefined,
  specHash: string,
  solverMs: number,
  exploredStates: number,
  traceStr: string,
  message: string,
  evidence: readonly string[],
  recipe: string,
): void {
  obligations.push(
    Object.freeze({
      id: obligationId,
      kind: "state-machine-safety",
      module: modulePath,
      specHash,
      status: "refuted",
      solverMs,
      exploredStates,
      counterexample: { trace: traceStr },
    }),
  )
  const baseDiag = {
    code: "NF-V201" as const,
    severity: "error" as const,
    message,
    evidence,
    fix: { recipe },
  }
  diagnostics.push(verifyDiagnostic(file === undefined ? baseDiag : { ...baseDiag, file }))
}
