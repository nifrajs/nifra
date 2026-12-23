const isEnumerable = Object.prototype.propertyIsEnumerable

export function assignByKey(context: object, extension: unknown): void {
  // A primitive or `null` is rare and keeps the built-in's own rules.
  if (typeof extension !== "object" || extension === null) {
    Object.assign(context, extension)
    return
  }
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: the context takes added keys; that is what a derive is for.
  const target = context as Record<PropertyKey, unknown>
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: checked above to be a non-null object, and only its own keys are read.
  const source = extension as Record<PropertyKey, unknown>
  // As the built-in does it: the keys are listed once, and each is checked just before its read, so a
  // getter that changes its own object is seen the same way.
  const keys = Reflect.ownKeys(source)
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i]!
    if (isEnumerable.call(source, key)) target[key] = source[key]
  }
}

/**
 * `Object.assign(context, extension)` for what a `derive` returns. On Bun (JavaScriptCore) a key loop
 * is cheaper than `Object.assign` onto a class instance; V8 is the reverse.
 */
export const mergeContext: (context: object, extension: unknown) => void =
  typeof globalThis.Bun === "undefined" ? Object.assign : assignByKey
