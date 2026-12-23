const IS_BUN = typeof globalThis.Bun !== "undefined"

/**
 * `Object.assign(context, extension)` for what a `derive` returns. On Bun (JavaScriptCore) a key loop
 * is several times cheaper than `Object.assign` onto a class instance; V8 is the reverse.
 */
export const mergeContext: (context: object, extension: unknown) => void = IS_BUN
  ? assignByKey
  : (context, extension) => {
      Object.assign(context, extension)
    }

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
  const names = Object.keys(source)
  for (let i = 0; i < names.length; i++) target[names[i]!] = source[names[i]!]
  // Capabilities travel under symbol keys.
  const symbols = Object.getOwnPropertySymbols(source)
  for (let i = 0; i < symbols.length; i++) {
    const symbol = symbols[i]!
    if (Object.prototype.propertyIsEnumerable.call(source, symbol)) target[symbol] = source[symbol]
  }
}
