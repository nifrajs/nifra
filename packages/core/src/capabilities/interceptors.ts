import {
  CAPABILITY_GUARD,
  type CapabilityGuard,
  type CapabilityInterceptorEvent,
  type RegisteredCapabilityInterceptor,
} from "../internal/capability-runtime.ts"
import {
  CapabilityAdmissionAbortedError,
  CapabilityDeniedError,
  CapabilityInterceptorProtocolError,
  CapabilityInterceptorTimeoutError,
} from "./execution.ts"
import { guardFor } from "./guard.ts"

let unboundedCapabilitySignal: AbortSignal | undefined

/** Resolve the request signal or a shared unbounded fallback. */
export function signalFor(context: object): AbortSignal {
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: Request contexts may carry the server-provided abort signal.
  const signal = (context as { readonly signal?: AbortSignal }).signal
  if (signal !== undefined) return signal
  unboundedCapabilitySignal ??= new AbortController().signal
  return unboundedCapabilitySignal
}

/** Classify failures at capability admission. */
export function admissionErrorCode(error: unknown): string {
  if (error instanceof CapabilityDeniedError) return "admission_denied"
  if (error instanceof CapabilityInterceptorTimeoutError) return "admission_timeout"
  if (error instanceof CapabilityAdmissionAbortedError) return "admission_aborted"
  if (error instanceof CapabilityInterceptorProtocolError) return "admission_protocol"
  return "admission_failed"
}

async function withInterceptorBound(
  registration: RegisteredCapabilityInterceptor,
  parentSignal: AbortSignal,
  capability: string,
  effectId: string,
  run: (signal: AbortSignal) => Promise<void>,
): Promise<void> {
  if (parentSignal.aborted) throw new CapabilityAdmissionAbortedError(capability, effectId)
  const controller = new AbortController()
  let timeout: ReturnType<typeof setTimeout> | undefined
  let rejectGate: ((error: Error) => void) | undefined
  const gate = new Promise<never>((_resolve, reject) => {
    rejectGate = reject
  })
  const abort = (): void => {
    const error = new CapabilityAdmissionAbortedError(capability, effectId)
    controller.abort(error)
    rejectGate?.(error)
  }
  parentSignal.addEventListener("abort", abort, { once: true })
  timeout = setTimeout(() => {
    const error = new CapabilityInterceptorTimeoutError(
      capability,
      effectId,
      registration.timeoutMs,
    )
    controller.abort(error)
    rejectGate?.(error)
  }, registration.timeoutMs)
  try {
    await Promise.race([run(controller.signal), gate])
  } finally {
    clearTimeout(timeout)
    parentSignal.removeEventListener("abort", abort)
  }
}

/** Run the interceptor chain around an admitted capability. */
export async function runCapabilityInterceptors(
  registrations: readonly RegisteredCapabilityInterceptor[],
  baseEvent: Omit<CapabilityInterceptorEvent, "signal">,
  parentSignal: AbortSignal,
  index = 0,
): Promise<void> {
  const registration = registrations[index]
  if (registration === undefined) return
  let nextPromise: Promise<void> | undefined
  let returned = false
  try {
    await withInterceptorBound(
      registration,
      parentSignal,
      baseEvent.capability,
      baseEvent.effectId,
      async (signal) => {
        const event = Object.freeze({ ...baseEvent, signal })
        await registration.interceptor(event, () => {
          if (returned) {
            // The interceptor already returned (a denial) or timed out, so the effect will not run and
            // neither may the interceptors after it. Handled, since a late caller seldom awaits it.
            const late = Promise.reject(
              new CapabilityInterceptorProtocolError(baseEvent.capability, baseEvent.effectId),
            )
            late.catch(() => {})
            return late
          }
          if (nextPromise !== undefined) {
            throw new CapabilityInterceptorProtocolError(baseEvent.capability, baseEvent.effectId)
          }
          nextPromise = runCapabilityInterceptors(registrations, baseEvent, signal, index + 1)
          return nextPromise
        })
      },
    )
  } finally {
    returned = true
  }
  if (nextPromise === undefined) {
    throw new CapabilityDeniedError(baseEvent.capability, baseEvent.effectId)
  }
  await nextPromise
}

/** Preserve the request's effect/admission scope while restricting a nested execution's privileges. */
export function narrowCapabilityContext(context: object, allowed: readonly string[]): object {
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: The private symbol stores only the capability guard installed by owner admission.
  const guard = (context as { readonly [CAPABILITY_GUARD]?: CapabilityGuard })[CAPABILITY_GUARD]
  const capabilities = Object.freeze([...new Set(allowed)])
  for (const capability of capabilities) guardFor(context, capability)
  const child: object = Object.create(context)
  if (guard !== undefined) {
    Object.defineProperty(child, CAPABILITY_GUARD, {
      value: Object.freeze({ ...guard, allowed: capabilities }),
    })
  }
  return child
}
