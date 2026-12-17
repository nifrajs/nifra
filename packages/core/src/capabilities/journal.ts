import type { CapabilityExecutionJournal } from "../internal/capability-runtime.ts"

const EXECUTION_JOURNAL = Symbol("nifra.capability.journal")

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
