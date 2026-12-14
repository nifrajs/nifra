import { underMountPrefix } from "./mount-prefix.ts"
import type { FetchMount } from "./native-table.ts"
import type { MaybePromise } from "./request-types.ts"
import type { RunnerHost } from "./runner-host.ts"
import type { EnvOf } from "./runtime-flags.ts"
import type { AdmissionDecision } from "./server-types.ts"

/**
 * Run `produce` under the capacity gate: admit → run → release exactly once when the response is
 * produced (or the run throws). Only reached when `capacityGate` is set, so the off path pays
 * nothing. The slot is held for the duration of handler execution, not the streaming of the body -
 * capacity here bounds concurrent *work*, matching how in-flight is counted.
 */
export function admitGated<Ctx>(
  state: RunnerHost<Ctx>,
  req: Request,
  produce: () => MaybePromise<Response>,
): MaybePromise<Response> {
  const decision = state.capacityGate!.admit(req)
  return decision instanceof Promise
    ? decision.then((settled) => runAdmitted(settled, produce))
    : runAdmitted(decision, produce)
}

export function runAdmitted(
  decision: AdmissionDecision,
  produce: () => MaybePromise<Response>,
): MaybePromise<Response> {
  if (!decision.admitted) return decision.response // shed: ready 429, no slot held
  let released = false
  const release = (): void => {
    if (released) return
    released = true
    decision.release()
  }
  let outcome: MaybePromise<Response>
  try {
    outcome = produce()
  } catch (error) {
    release()
    throw error
  }
  // Release the slot once the response settles - on resolve OR reject - via `finally`, which passes
  // the value/rejection through unchanged. (A single settle hook, rather than separate then-arms: the
  // request pipeline resolves handler errors to a Response, so a rejection arm would be unreachable.)
  if (outcome instanceof Promise) return outcome.finally(release)
  release()
  return outcome
}

export function firstMountUnder<Ctx>(
  state: RunnerHost<Ctx>,
  pathname: string,
  beforeRoutes: boolean,
): FetchMount<EnvOf<Ctx>> | undefined {
  for (const mount of state.fetchMounts) {
    if (mount.beforeRoutes === beforeRoutes && underMountPrefix(pathname, mount.path)) return mount
  }
  return undefined
}
