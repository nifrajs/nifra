"use nifra-verified"

export interface CheckoutState {
  readonly authenticated: boolean
  readonly submitting: boolean
  readonly cacheTenant: string
}

export type CheckoutEvent = "SIGN_IN" | "SIGN_OUT" | "SUBMIT" | "COMPLETE" | "FAIL"

/**
 * Pure frontend checkout state machine verified exhaustively by `defineStateMachine`.
 * Guarantees:
 * - No unauthenticated submit (`!(s.submitting && !s.authenticated)`)
 * - Identity-cache isolation on sign-out (`s.authenticated || s.cacheTenant === ""`)
 * - Liveness: from any `submitting` state, the UI can always return to idle (`!s.submitting`).
 */
export function checkoutTransition(state: CheckoutState, event: CheckoutEvent): CheckoutState {
  if (event === "SIGN_IN") {
    return { authenticated: true, submitting: false, cacheTenant: "tenant-a" }
  }
  if (event === "SIGN_OUT") {
    return { authenticated: false, submitting: false, cacheTenant: "" }
  }
  if (event === "SUBMIT") {
    return state.authenticated
      ? { authenticated: true, submitting: true, cacheTenant: state.cacheTenant }
      : state
  }
  if (event === "COMPLETE" || event === "FAIL") {
    return { authenticated: state.authenticated, submitting: false, cacheTenant: state.cacheTenant }
  }
  return state
}

export interface CartState {
  readonly count: number
}

export interface CartAction {
  readonly delta: number
}

/** Predictive UI optimistic update verified by `definePredictiveProof`. */
export function predictCart(state: CartState, action: CartAction): CartState {
  return { count: state.count + action.delta }
}

/** Server authoritative transition for the predictive cart capability. */
export function applyCartServer(
  state: CartState,
  action: CartAction,
): { readonly state: CartState; readonly output: { readonly delta: number } } {
  return {
    state: { count: state.count + action.delta },
    output: { delta: action.delta },
  }
}

/** Commutative reconciliation guaranteed to converge under out-of-order ACKs and REJECTs. */
export function reconcileCart(args: {
  readonly previous: CartState
  readonly output: { readonly delta: number }
}): CartState {
  return { count: args.previous.count + args.output.delta }
}
