import {
  decodeOrThrow,
  type TransportCodec,
  TransportCodecError,
  type TransportDecodeOptions,
} from "./contract.ts"
import { assertTransportTextBounded } from "./limits.ts"
import { defaultTransportCodecs, plainJsonCodec, type TransportCodecRegistry } from "./registry.ts"

/** Wrap an encoded message with its codec identity. */
export function encodeTransportFrame(
  value: unknown,
  codec: TransportCodec = plainJsonCodec,
): string {
  return JSON.stringify({ codec: codec.id, version: codec.version, payload: codec.encode(value) })
}

/** Check the frame and payload bounds before decoding the message. */
export function decodeTransportFrame(
  frame: string,
  registry: TransportCodecRegistry = defaultTransportCodecs,
  options: TransportDecodeOptions = {},
): unknown {
  assertTransportTextBounded(frame, options)
  const envelope: unknown = decodeOrThrow(() => JSON.parse(frame), "malformed transport frame")
  if (
    envelope === null ||
    typeof envelope !== "object" ||
    !("codec" in envelope) ||
    !("version" in envelope) ||
    !("payload" in envelope) ||
    typeof envelope.version !== "number" ||
    typeof envelope.codec !== "string" ||
    !Number.isSafeInteger(envelope.version) ||
    typeof envelope.payload !== "string"
  ) {
    throw new TransportCodecError("malformed transport frame")
  }
  const payload = envelope.payload
  assertTransportTextBounded(payload, options)
  const codec = registry.byIdentity(envelope.codec, envelope.version)
  return decodeOrThrow(
    () => codec.decode(payload),
    `malformed transport frame payload for codec ${codec.id}@${codec.version}`,
  )
}
