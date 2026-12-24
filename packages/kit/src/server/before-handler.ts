// A registered symbol: the middleware that marks and the server that orders may load separate kit
// copies.
const LAST = Symbol.for("nifra.lastBeforeHandle")

/**
 * Mark a `beforeHandle` hook to run just before the handler: a guard registered after it in the same
 * scope still goes ahead of it, so it only sees requests every guard admitted. A hook that answers
 * from stored state (an idempotency replay) needs this, or it would answer ahead of a later guard.
 */
export function beforeHandler<H extends (context: never) => unknown>(hook: H): H {
  // Throws on a frozen hook instead of leaving it unmarked, which would run it ahead of guards.
  return Object.defineProperty(hook, LAST, { value: true })
}

/** Add `hook` to the before hooks, ahead of those marked to run last. */
export function insertBeforeHandle<H extends object>(hooks: H[], hook: H): void {
  let at = hooks.length
  if (!(LAST in hook)) {
    while (at > 0 && LAST in hooks[at - 1]!) at--
  }
  hooks.splice(at, 0, hook)
}
