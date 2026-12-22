/** Hooks {@link beforeHandler} marked; every server keeps them after guards registered later. */
export const LAST_BEFORE_HANDLE = new WeakSet<object>()

/**
 * Mark a `beforeHandle` hook to run just before the handler: a guard registered after it in the same
 * scope still goes ahead of it, so it only sees requests every guard admitted. A hook that answers
 * from stored state (an idempotency replay) needs this, or it would answer ahead of a later guard.
 */
export function beforeHandler<H extends (context: never) => unknown>(hook: H): H {
  LAST_BEFORE_HANDLE.add(hook)
  return hook
}

/** Add `hook` to the before hooks, ahead of those marked to run last. */
export function insertBeforeHandle<H extends object>(hooks: H[], hook: H): void {
  let at = hooks.length
  if (!LAST_BEFORE_HANDLE.has(hook)) {
    while (at > 0 && LAST_BEFORE_HANDLE.has(hooks[at - 1]!)) at--
  }
  hooks.splice(at, 0, hook)
}
