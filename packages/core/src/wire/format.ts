/** Discriminator key on a tagged wire node. Never collides with user data: user objects live under a
 * node's `v` field, so their own keys - including one literally named `$w` - are never re-interpreted. */
export const TAG = "$w"

/** The JSON-safe encoded form produced by {@link encode} and consumed by {@link decode}. */
export interface Wire {
  /** The root value: an inline primitive/scalar, or a `{ [TAG]: "ref", i }` into {@link Wire.n}. */
  readonly r: unknown
  /** Interned container and rich-type nodes, addressed by index from `ref`s. */
  readonly n: readonly unknown[]
}

/** Resource limits applied while reconstructing transport-controlled wire data. */
export interface WireDecodeLimits {
  /** Maximum number of interned nodes. Default 10,000. */
  readonly maxNodes?: number
  /** Maximum nesting depth across containers and references. Default 256. */
  readonly maxDepth?: number
  /** Maximum total object/array/map/set entries visited. Default 100,000. */
  readonly maxCollectionEntries?: number
  /** Maximum UTF-8 string plus decoded binary bytes materialized. Default 16 MiB. */
  readonly maxDecodedBytes?: number
  /**
   * Maximum decimal digits in one `bigint`. Default 4,096 (past 8192-bit integers). Parsing grows
   * faster than the digit count, so one long token would cost seconds of CPU under the byte limit.
   */
  readonly maxBigIntDigits?: number
}

/** Resource ceilings used when callers omit decode limits. */
export const DEFAULT_WIRE_DECODE_LIMITS: Readonly<Required<WireDecodeLimits>> = Object.freeze({
  maxNodes: 10_000,
  maxDepth: 256,
  maxCollectionEntries: 100_000,
  maxDecodedBytes: 16 * 1024 * 1024,
  maxBigIntDigits: 4096,
})

/** Thrown by {@link encode} for a value it will not encode (a function or a symbol). */
export class WireEncodeError extends TypeError {
  constructor(message: string) {
    super(message)
    this.name = "WireEncodeError"
  }
}

/** Thrown by {@link decode} for a wire value carrying an unknown tag, a bad index, or malformed shape. */
export class WireDecodeError extends TypeError {
  constructor(message: string) {
    super(message)
    this.name = "WireDecodeError"
  }
}

/** Resolve a bounded decoder option against its default. */
export function decodeLimit(value: number | undefined, fallback: number, label: string): number {
  const limit = value ?? fallback
  if (!Number.isSafeInteger(limit) || limit < 0) {
    throw new RangeError(`wire decode ${label} must be a non-negative safe integer`)
  }
  return limit
}

/** Count encoded bytes until the budget is exhausted. */
export function utf8ByteLength(value: string, stopAfter = Number.MAX_SAFE_INTEGER): number {
  let bytes = 0
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index)
    if (code < 0x80) bytes++
    else if (code < 0x800) bytes += 2
    else if (code >= 0xd800 && code <= 0xdbff && index + 1 < value.length) {
      const next = value.charCodeAt(index + 1)
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4
        index++
      } else bytes += 3
    } else bytes += 3
    if (bytes > stopAfter) return bytes
  }
  return bytes
}

/** The typed-array kinds the codec round-trips, by constructor name. */
export const TYPED_ARRAYS = {
  Int8Array,
  Uint8Array,
  Uint8ClampedArray,
  Int16Array,
  Uint16Array,
  Int32Array,
  Uint32Array,
  Float32Array,
  Float64Array,
  BigInt64Array,
  BigUint64Array,
} as const

/** A constructor name recognized by the wire codec. */
export type TypedArrayName = keyof typeof TYPED_ARRAYS

/** A view that can be represented by the typed-array wire node. */
export type TypedArray = InstanceType<(typeof TYPED_ARRAYS)[TypedArrayName]>

/** Restore a data property without invoking inherited setters. */
export function defineEnumerableOwn(target: object, key: string, value: unknown): void {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    configurable: true,
    writable: true,
  })
}
