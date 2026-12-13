/**
 * The deep request-observation lifecycle. This module alone owns trace parent selection, identity,
 * timing, error recording, final status classification, and exactly-once completion. Integrations
 * should adapt completed spans; they should not reimplement this state machine.
 */

import type {
  AttributeValue,
  NifraSpan,
  ObservationAdapter,
  ObservationLink,
  SpanKind,
  SpanStatus,
} from "./span.ts"
import {
  formatTraceparent,
  generateSpanId,
  generateTraceId,
  parseTraceparent,
} from "./traceparent.ts"

const STABLE_ERROR_CODE = /^(?:NIFRA_[A-Z0-9_]{1,80}|NF-[A-Z]\d{3})$/

/** The error's `code` when it is one of nifra's stable codes; anything else could carry request data. */
function stableErrorCode(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null) return undefined
  // An error is application data: a getter or Proxy trap on it may throw, and recording must not.
  try {
    const code: unknown = Reflect.get(error, "code")
    if (typeof code !== "string") return undefined
    if (STABLE_ERROR_CODE.test(code)) return code
    // Nifra's own error classes carry a closed code vocabulary (INVALID_PATH, component_busy). Only
    // those classes qualify: a driver or app error may put request data in `code`.
    const name: unknown = Reflect.get(error, "name")
    return typeof name === "string" && FRAMEWORK_ERROR_CLASSES.has(name) && CLASS_CODE.test(code)
      ? code
      : undefined
  } catch {
    return undefined
  }
}

const FRAMEWORK_ERROR_CLASSES: ReadonlySet<string> = new Set([
  "FrameworkError",
  "RouteConfigError",
  "ServerComponentError",
])
const CLASS_CODE = /^[A-Za-z][A-Za-z0-9_]{2,63}$/

export interface ObservationContext {
  readonly traceId: string
  readonly spanId: string
  readonly parentSpanId?: string
  readonly sampled: boolean
  /** This span's outbound W3C trace context. */
  readonly traceparent: string
}

/**
 * Runs `run` with a span active in an ambient context (OpenTelemetry's, for one), so code that only
 * sees that context - a pg or undici instrumentation - nests under the span. `otelBridge().scope` from
 * `@nifrajs/otel/sdk-bridge` is one.
 */
export type ObservationScope = <T>(trace: ObservationContext, run: () => T) => T

export interface ObservationParent {
  readonly traceId: string
  readonly spanId: string
  readonly sampled: boolean
}

export interface StartObservation {
  readonly name: string
  /** OTel span kind. Omitted, the span exports as `server`. */
  readonly kind?: SpanKind
  /** Explicit parent. `null` forces a root span; `undefined` falls back to `traceparent`. */
  readonly parent?: ObservationParent | null
  /** Inbound W3C header used when `parent` is undefined. */
  readonly traceparent?: string | null
  readonly attributes?: Readonly<Record<string, AttributeValue>>
  /** Non-parent causal relationships, for example an outbox event that resumed this workflow. */
  readonly links?: readonly ObservationLink[]
  /** Epoch ms the work began, for work recorded after it settled. Default: now. */
  readonly startTime?: number
}

export interface EndObservation {
  readonly statusCode?: number
  /** Explicit status wins over status-code and recorded-error classification. */
  readonly status?: Exclude<SpanStatus, "unset">
  readonly attributes?: Readonly<Record<string, AttributeValue>>
  /** Measured duration in ms, for work recorded after it settled. The end time becomes start + duration. */
  readonly durationMs?: number
}

export interface ActiveObservation {
  readonly span: NifraSpan
  readonly context: ObservationContext
  /** Adds a sink to this in-flight span. Re-adding the same adapter is idempotent. */
  addAdapter(adapter: ObservationAdapter): void
  /** Starts a child that inherits this span's trace identity and sampling decision. */
  startChild(
    input: Omit<StartObservation, "parent" | "traceparent">,
    additionalAdapters?: readonly ObservationAdapter[],
  ): ActiveObservation
  /**
   * Merge attributes onto the in-flight span - the seam for plugins that learn something mid-request
   * (an authenticated principal, a feature-flag bucket, a cache verdict) after the span opened.
   * Silently ignored once the observation has ended (the exported span is immutable).
   */
  setAttributes(attributes: Readonly<Record<string, AttributeValue>>): void
  /** Records failure evidence without deciding the final status until the response is known. */
  recordError(error: unknown): void
  /** Ends and exports once. Repeated calls return the same completed span without notifying again. */
  end(input?: EndObservation): NifraSpan
}

export interface ObservationLifecycle {
  start(
    input: StartObservation,
    additionalAdapters?: readonly ObservationAdapter[],
  ): ActiveObservation
}

/** Factory lifecycles can record completed work; custom start-only implementations remain valid. */
export interface RecordingObservationLifecycle extends ObservationLifecycle {
  /** Record already-completed work without allocating an active observation. */
  record(input: StartObservation, end: EndObservation): NifraSpan
}

export interface ObservationClock {
  /** Epoch milliseconds for interoperable start/end timestamps. */
  wallTime(): number
  /** Monotonic milliseconds for durations. */
  monotonicTime(): number
}

export interface ObservationLifecycleOptions {
  readonly adapters?: readonly ObservationAdapter[]
  /** Injectable seams are primarily useful for deterministic tests and constrained runtimes. */
  readonly clock?: ObservationClock
  readonly generateTraceId?: () => string
  readonly generateSpanId?: () => string
}

const defaultClock: ObservationClock = {
  wallTime: () => Date.now(),
  monotonicTime: () => (typeof performance === "undefined" ? Date.now() : performance.now()),
}

/** Creates an independent lifecycle factory. Adapters are always called fail-open. */
export function createObservationLifecycle(
  options: ObservationLifecycleOptions = {},
): RecordingObservationLifecycle {
  const adapters = options.adapters ?? []
  let adapterSnapshot = [...adapters]
  let recordedAdapters = [...new Set(adapterSnapshot)]
  const adaptersForRecord = (): readonly ObservationAdapter[] => {
    let changed = adapterSnapshot.length !== adapters.length
    for (let i = 0; !changed && i < adapters.length; i++)
      changed = adapterSnapshot[i] !== adapters[i]
    if (changed) {
      adapterSnapshot = [...adapters]
      recordedAdapters = [...new Set(adapterSnapshot)]
    }
    return recordedAdapters
  }
  const clock = options.clock ?? defaultClock
  const newTraceId = options.generateTraceId ?? generateTraceId
  const newSpanId = options.generateSpanId ?? generateSpanId

  const notifyStart = (span: NifraSpan, spanAdapters: readonly ObservationAdapter[]): void => {
    for (const adapter of spanAdapters) {
      try {
        adapter.onStart?.(span)
      } catch {
        // Observation must never change request behavior.
      }
    }
  }

  const notifyEnd = (span: NifraSpan, spanAdapters: readonly ObservationAdapter[]): void => {
    for (const adapter of spanAdapters) {
      try {
        adapter.onEnd(span)
      } catch {
        // Observation must never change request behavior.
      }
    }
  }

  const makeSpan = (input: StartObservation): NifraSpan => {
    const parent =
      input.parent === undefined ? parseTraceparent(input.traceparent ?? null) : input.parent
    const traceId = parent?.traceId ?? newTraceId()
    const spanId = newSpanId()
    const sampled = parent?.sampled ?? true
    const startTime =
      input.startTime !== undefined && Number.isFinite(input.startTime)
        ? input.startTime
        : clock.wallTime()
    const span: { -readonly [K in keyof NifraSpan]: NifraSpan[K] } = {
      traceId,
      spanId,
      sampled,
      name: input.name,
      startTime,
      status: "unset",
      attributes: { ...input.attributes },
    }
    if (parent !== null) span.parentSpanId = parent.spanId
    if (input.kind !== undefined) span.kind = input.kind
    if (input.links !== undefined) {
      span.links = Object.freeze(
        input.links.map((link) => {
          const out: {
            traceId: string
            spanId: string
            attributes?: Readonly<Record<string, AttributeValue>>
          } = {
            traceId: link.traceId,
            spanId: link.spanId,
          }
          if (link.attributes !== undefined) out.attributes = Object.freeze({ ...link.attributes })
          return Object.freeze(out)
        }),
      )
    }
    return span
  }

  const finish = (
    span: NifraSpan,
    endInput: EndObservation,
    monotonicStart: number,
    recordedError = false,
  ): NifraSpan => {
    Object.assign(span.attributes, endInput.attributes)
    if (endInput.durationMs !== undefined && Number.isFinite(endInput.durationMs)) {
      span.durationMs = Math.max(0, endInput.durationMs)
      span.endTime = span.startTime + span.durationMs
    } else {
      span.endTime = clock.wallTime()
      span.durationMs = Math.max(0, clock.monotonicTime() - monotonicStart)
    }
    span.status =
      endInput.status ??
      (endInput.statusCode === undefined
        ? recordedError
          ? "error"
          : "ok"
        : endInput.statusCode >= 500
          ? "error"
          : "ok")
    Object.freeze(span.attributes)
    return Object.freeze(span)
  }

  const start = (
    input: StartObservation,
    additionalAdapters: readonly ObservationAdapter[] = [],
  ): ActiveObservation => {
    const spanAdapters = new Set([...adapters, ...additionalAdapters])
    const span = makeSpan(input)
    const { traceId, spanId, parentSpanId, sampled } = span
    const monotonicStart = clock.monotonicTime()
    const context: { -readonly [K in keyof ObservationContext]: ObservationContext[K] } = {
      traceId,
      spanId,
      sampled,
      traceparent: formatTraceparent(traceId, spanId, sampled),
    }
    if (parentSpanId !== undefined) context.parentSpanId = parentSpanId
    let recordedError = false
    let ended = false

    const active: ActiveObservation = {
      span,
      context,
      addAdapter(adapter) {
        if (ended || spanAdapters.has(adapter)) return
        spanAdapters.add(adapter)
        try {
          adapter.onStart?.(span)
        } catch {
          // Dynamic adapters have the same fail-open guarantee as initial adapters.
        }
      },
      startChild(child, childAdapters) {
        return start(
          {
            ...child,
            parent: context,
          },
          childAdapters,
        )
      },
      setAttributes(attributes) {
        if (ended) return
        Object.assign(span.attributes, attributes)
      },
      recordError(error) {
        if (ended) return
        recordedError = true
        // Error text is deliberately excluded: exception messages routinely contain credentials,
        // URLs, customer data, and query values. Integrations that own an explicit redaction policy
        // may add sanitized detail through their own adapter.
        span.attributes["error.recorded"] = true
        // A stable nifra code is a constant, never request data, so it is safe to export.
        const code = stableErrorCode(error)
        if (code !== undefined) span.attributes["nifra.error.code"] = code
      },
      end(endInput = {}) {
        if (ended) return span
        ended = true
        finish(span, endInput, monotonicStart, recordedError)
        notifyEnd(span, [...spanAdapters])
        return span
      },
    }

    notifyStart(span, [...spanAdapters])
    return active
  }

  return {
    start,
    record(input, endInput) {
      const spanAdapters = adaptersForRecord()
      const span = makeSpan(input)
      const monotonicStart =
        endInput.durationMs !== undefined && Number.isFinite(endInput.durationMs)
          ? 0
          : clock.monotonicTime()
      notifyStart(span, spanAdapters)
      finish(span, endInput, monotonicStart)
      notifyEnd(span, spanAdapters)
      return span
    },
  }
}
