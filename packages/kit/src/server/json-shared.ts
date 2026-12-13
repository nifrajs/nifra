/** Original Date serializer used to detect customized JSON behavior. */
export const DATE_TO_JSON = Date.prototype.toJSON
// What `Date.prototype.toJSON` reads a `Date`'s time value through.
const DATE_TO_PRIMITIVE = Date.prototype[Symbol.toPrimitive]
const DATE_VALUE_OF = Date.prototype.valueOf

/** Check whether Date serialization still reads the built-in time value. */
export const readsShippedTime = (date: Date): boolean =>
  date[Symbol.toPrimitive] === DATE_TO_PRIMITIVE && date.valueOf === DATE_VALUE_OF

/** Sets `key` on `out` as an own field, `__proto__` included, which an assignment takes as the prototype. */
export function define(out: Record<string, unknown>, key: string, value: unknown): void {
  if (key === "__proto__")
    Object.defineProperty(out, key, { value, enumerable: true, writable: true, configurable: true })
  else out[key] = value
}

/** The runtime's optional predicate for pre-serialized JSON. */
// biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: the member is optional, so an engine without JSON.rawJSON leaves it undefined.
export const isRawJson = (JSON as JSON & { readonly isRawJSON?: (value: unknown) => boolean })
  .isRawJSON

/** Identify plain object prototypes across realms. */
export const isPlainPrototype = (proto: unknown): boolean =>
  proto === null || proto === Object.prototype || Object.getPrototypeOf(proto) === null
