/** Validation and conversion of serve options into native `nifra-napi` config structures. */
import { MAX_NATIVE_LENGTH, type RustCompressionOptions, type RustWsDeflateOptions } from "./abi.ts"
import {
  type CompressionOptions,
  type Http2Options,
  isCap,
  type WsDeflateOptions,
} from "./options.ts"

export function toRustCompression(
  opt: boolean | CompressionOptions | undefined,
): RustCompressionOptions | undefined {
  if (opt === undefined || opt === false) return undefined
  if (opt === true) return { enabled: true }
  if (typeof opt !== "object" || opt === null) {
    throw new TypeError("@nifrajs/node-engine: `compression` must be a boolean or options object")
  }
  const out: {
    enabled?: boolean
    zstd?: boolean
    brotli?: boolean
    gzip?: boolean
    deflate?: boolean
    minBytes?: number
  } = { enabled: opt.enabled ?? true }
  if (opt.zstd !== undefined) {
    if (typeof opt.zstd !== "boolean") {
      throw new TypeError("@nifrajs/node-engine: `compression.zstd` must be a boolean")
    }
    out.zstd = opt.zstd
  }
  if (opt.brotli !== undefined) {
    if (typeof opt.brotli !== "boolean") {
      throw new TypeError("@nifrajs/node-engine: `compression.brotli` must be a boolean")
    }
    out.brotli = opt.brotli
  }
  if (opt.gzip !== undefined) {
    if (typeof opt.gzip !== "boolean") {
      throw new TypeError("@nifrajs/node-engine: `compression.gzip` must be a boolean")
    }
    out.gzip = opt.gzip
  }
  if (opt.deflate !== undefined) {
    if (typeof opt.deflate !== "boolean") {
      throw new TypeError("@nifrajs/node-engine: `compression.deflate` must be a boolean")
    }
    out.deflate = opt.deflate
  }
  if (opt.minBytes !== undefined) {
    if (
      typeof opt.minBytes !== "number" ||
      !Number.isSafeInteger(opt.minBytes) ||
      opt.minBytes < 0 ||
      opt.minBytes > MAX_NATIVE_LENGTH
    ) {
      throw new TypeError(
        "@nifrajs/node-engine: `compression.minBytes` must be a non-negative integer below 2^32",
      )
    }
    out.minBytes = opt.minBytes
  }
  return out
}

export function toRustWsDeflate(
  opt: boolean | WsDeflateOptions | undefined,
): RustWsDeflateOptions | undefined {
  if (opt === undefined || opt === false) return undefined
  if (opt === true) return {}
  if (typeof opt !== "object" || opt === null) {
    throw new TypeError("@nifrajs/node-engine: `wsDeflate` must be a boolean or options object")
  }
  const out: RustWsDeflateOptions = {}
  if (opt.serverNoContextTakeover !== undefined) {
    if (typeof opt.serverNoContextTakeover !== "boolean") {
      throw new TypeError(
        "@nifrajs/node-engine: `wsDeflate.serverNoContextTakeover` must be a boolean",
      )
    }
    out.serverNoContextTakeover = opt.serverNoContextTakeover
  }
  if (opt.clientNoContextTakeover !== undefined) {
    if (typeof opt.clientNoContextTakeover !== "boolean") {
      throw new TypeError(
        "@nifrajs/node-engine: `wsDeflate.clientNoContextTakeover` must be a boolean",
      )
    }
    out.clientNoContextTakeover = opt.clientNoContextTakeover
  }
  if (opt.serverMaxWindowBits !== undefined) {
    if (
      typeof opt.serverMaxWindowBits !== "number" ||
      !Number.isInteger(opt.serverMaxWindowBits) ||
      opt.serverMaxWindowBits < 9 ||
      opt.serverMaxWindowBits > 15
    ) {
      throw new TypeError(
        "@nifrajs/node-engine: `wsDeflate.serverMaxWindowBits` must be an integer 9..15",
      )
    }
    out.serverMaxWindowBits = opt.serverMaxWindowBits
  }
  if (opt.clientMaxWindowBits !== undefined) {
    if (
      typeof opt.clientMaxWindowBits !== "number" ||
      !Number.isInteger(opt.clientMaxWindowBits) ||
      opt.clientMaxWindowBits < 8 ||
      opt.clientMaxWindowBits > 15
    ) {
      throw new TypeError(
        "@nifrajs/node-engine: `wsDeflate.clientMaxWindowBits` must be an integer 8..15",
      )
    }
    out.clientMaxWindowBits = opt.clientMaxWindowBits
  }
  if (opt.threshold !== undefined) {
    if (
      typeof opt.threshold !== "number" ||
      !Number.isSafeInteger(opt.threshold) ||
      opt.threshold < 0 ||
      opt.threshold > MAX_NATIVE_LENGTH
    ) {
      throw new TypeError(
        "@nifrajs/node-engine: `wsDeflate.threshold` must be a non-negative integer below 2^32",
      )
    }
    out.threshold = opt.threshold
  }
  if (opt.maxDecompressedSize !== undefined) {
    if (!(isCap(opt.maxDecompressedSize) && opt.maxDecompressedSize <= MAX_NATIVE_LENGTH)) {
      throw new TypeError(
        "@nifrajs/node-engine: `wsDeflate.maxDecompressedSize` must be a positive integer below 2^32",
      )
    }
    out.maxDecompressedSize = opt.maxDecompressedSize
  }
  if (opt.level !== undefined) {
    if (
      typeof opt.level !== "number" ||
      !Number.isInteger(opt.level) ||
      opt.level < 1 ||
      opt.level > 9
    ) {
      throw new TypeError("@nifrajs/node-engine: `wsDeflate.level` must be an integer 1..9")
    }
    out.level = opt.level
  }
  if (opt.sharedCompressor !== undefined) {
    if (typeof opt.sharedCompressor !== "boolean") {
      throw new TypeError("@nifrajs/node-engine: `wsDeflate.sharedCompressor` must be a boolean")
    }
    out.sharedCompressor = opt.sharedCompressor
  }
  return out
}

export function optionalPositiveCap(name: string, value: number | undefined): number | undefined {
  if (value === undefined) return undefined
  if (!(isCap(value) && value <= MAX_NATIVE_LENGTH)) {
    throw new TypeError(
      `@nifrajs/node-engine: \`engine.${name}\` must be a positive integer below 2^32`,
    )
  }
  return value
}

export function optionalNonNegCap(name: string, value: number | undefined): number | undefined {
  if (value === undefined) return undefined
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < 0 ||
    value > MAX_NATIVE_LENGTH
  ) {
    throw new TypeError(
      `@nifrajs/node-engine: \`engine.${name}\` must be a non-negative integer below 2^32`,
    )
  }
  return value
}

export function optionalNonNegMs(name: string, value: number | undefined): number | undefined {
  if (value === undefined) return undefined
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    throw new TypeError(
      `@nifrajs/node-engine: \`engine.${name}\` must be a non-negative finite number`,
    )
  }
  return Math.min(Math.round(value), MAX_NATIVE_LENGTH)
}

export function toRustHttp2(options: Http2Options) {
  const bounded = (name: keyof Http2Options, min: number, max: number): number | undefined => {
    const value = options[name]
    if (value === undefined) return undefined
    if (!(Number.isInteger(value) && value >= min && value <= max)) {
      throw new TypeError(
        `@nifrajs/node-engine: \`http2.${name}\` must be an integer from ${min} to ${max}`,
      )
    }
    return value
  }
  return {
    http2MaxConcurrentStreams: options.maxConcurrentStreams,
    http2InitialWindowSize: bounded("initialWindowSize", 1, 0x7fff_ffff),
    http2ConnectionWindowSize: bounded("connectionWindowSize", 65_535, 0x7fff_ffff),
    http2MaxFrameSize: bounded("maxFrameSize", 16_384, 16_777_215),
    http2HeaderTableSize: bounded("headerTableSize", 0, 65_536),
    http2MaxSendBuffer: bounded("maxSendBuffer", 1, MAX_NATIVE_LENGTH),
    http2PingIntervalMs: bounded("pingIntervalMs", 0, MAX_NATIVE_LENGTH),
    http2PingTimeoutMs: bounded("pingTimeoutMs", 1, MAX_NATIVE_LENGTH),
  }
}

/** A timeout the engine takes, or `undefined` to keep its default. */
export const nativeMs = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) && value >= 0
    ? Math.min(Math.round(value), MAX_NATIVE_LENGTH)
    : undefined
