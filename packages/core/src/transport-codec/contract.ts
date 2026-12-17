/** Default maximum encoded transport payload in bytes. */
export const DEFAULT_MAX_BYTES = 16 * 1024 * 1024

/** Allowed spelling of transport codec identifiers. */
export const TOKEN = /^[a-z][a-z0-9_.-]{0,63}$/

/** Configure the byte budget applied before decoding. */
export interface TransportDecodeOptions {
  readonly maxBytes?: number
}

/** Bind a versioned media type to its text representation. */
export interface TransportCodec {
  readonly id: string
  readonly version: number
  readonly mediaType: string
  encode(value: unknown): string
  decode(text: string): unknown
}

/** Report malformed, unsupported or oversized transport data. */
export class TransportCodecError extends TypeError {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = "TransportCodecError"
  }
}

/** Run a decode step and normalize whatever it throws into {@link TransportCodecError}. */
export function decodeOrThrow<T>(decode: () => T, message: string): T {
  try {
    return decode()
  } catch (cause) {
    if (cause instanceof TransportCodecError) throw cause
    throw new TransportCodecError(message, { cause })
  }
}
