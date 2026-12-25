/** Server-owned identity binding for durable admission. Values are opaque tokens, never payloads. */
export interface CapabilityExecutionIdentity {
  readonly tenantId: string
  readonly principalId: string
}

/** Durable, token-only journal seam. Implementations must fail closed on transition failure. */
export interface CapabilityExecutionJournal {
  intent(input: {
    readonly effectId: string
    readonly capability: string
    readonly target?: string
    readonly digest?: string
    readonly identity?: CapabilityExecutionIdentity
  }): void | PromiseLike<void>
  executing(effectId: string): void | PromiseLike<void>
  committed(effectId: string): void | PromiseLike<void>
  failed(
    effectId: string,
    input: { readonly began: boolean; readonly errorCode: string },
  ): void | PromiseLike<void>
}

// Registered: the middleware that attaches and the server that reads may load separate kit copies.
const EXECUTION_JOURNAL = Symbol.for("nifra.capability.journal")

/** Framework wiring: put a journal on a request context so every `executeCapability` on that request is journaled without each call site threading it. */
export function attachCapabilityJournal(
  context: object,
  journal: CapabilityExecutionJournal,
): void {
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: This private key is reserved for the request journal.
  ;(context as typeof context & { [EXECUTION_JOURNAL]?: unknown })[EXECUTION_JOURNAL] = journal
}

/** The journal installed for this request, if any. */
export function capabilityJournalOf(context: object): CapabilityExecutionJournal | undefined {
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: Only attachCapabilityJournal writes this private symbol.
  return (context as { readonly [EXECUTION_JOURNAL]?: CapabilityExecutionJournal })[
    EXECUTION_JOURNAL
  ]
}
