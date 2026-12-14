import { jsonText } from "@nifrajs/kit/server/json-response"
import { TOKEN, type TransportCodec, TransportCodecError } from "./contract.ts"

/** Encode ordinary JSON values without transport metadata. */
export const plainJsonCodec: TransportCodec = Object.freeze({
  id: "json",
  version: 1,
  mediaType: "application/json",
  encode(value: unknown): string {
    const encoded = jsonText(value)
    if (encoded === undefined) throw new TransportCodecError("value is not JSON serializable")
    return encoded
  },
  decode(text: string): unknown {
    return JSON.parse(text)
  },
})

/** Select codecs by media type or versioned identity. */
export interface TransportCodecRegistry {
  readonly fallback: TransportCodec
  forContentType(contentType: string | null): TransportCodec
  negotiate(accept: string | null): TransportCodec
  byIdentity(id: string, version: number): TransportCodec
}

function canonicalMediaType(value: string): string {
  return value
    .split(";")
    .map((part) => part.trim().toLowerCase())
    .filter(Boolean)
    .join(";")
}

/** Construct a registry with an explicit fallback. */
export function createTransportCodecRegistry(
  codecs: readonly TransportCodec[],
  fallback: TransportCodec = plainJsonCodec,
): TransportCodecRegistry {
  if (codecs.length === 0) throw new TypeError("transport codec registry cannot be empty")
  const byMedia = new Map<string, TransportCodec>()
  const byId = new Map<string, TransportCodec>()
  for (const codec of codecs) {
    if (!TOKEN.test(codec.id)) throw new TypeError("transport codec id is invalid")
    if (!Number.isSafeInteger(codec.version) || codec.version < 1)
      throw new TypeError("transport codec version must be a positive safe integer")
    if (typeof codec.encode !== "function" || typeof codec.decode !== "function")
      throw new TypeError("transport codec must provide encode and decode")
    const media = canonicalMediaType(codec.mediaType)
    const identity = `${codec.id}@${codec.version}`
    if (byMedia.has(media) || byId.has(identity))
      throw new TypeError("duplicate transport codec registration")
    byMedia.set(media, codec)
    byId.set(identity, codec)
  }
  if (!byId.has(`${fallback.id}@${fallback.version}`))
    throw new TypeError("transport fallback must be registered")
  const jsonCodec = byId.get("json@1")

  const forContentType = (contentType: string | null): TransportCodec => {
    if (contentType === null || contentType.trim() === "") return fallback
    // Direct probe before canonicalizing: a server-emitted content type is already lowercase with
    // no stray spacing (nifra's own always is), so the common case skips the split/trim/join walk.
    // The charset-suffixed JSON string is what `Response.json` (and nifra's respond path) emits on
    // every JSON response - it resolves to the same `json@1` the parameter-stripping walk below
    // would reach, just without paying the walk.
    const exact = byMedia.get(contentType)
    if (exact !== undefined) return exact
    if (contentType === "application/json;charset=utf-8" && jsonCodec !== undefined)
      return jsonCodec
    const canonical = canonicalMediaType(contentType)
    const direct = byMedia.get(canonical)
    if (direct !== undefined) return direct
    if (canonical.split(";")[0] === "application/json" && jsonCodec !== undefined) return jsonCodec
    throw new TransportCodecError(`unsupported transport content type: ${contentType}`)
  }

  return Object.freeze({
    fallback,
    forContentType,
    negotiate(accept: string | null) {
      if (accept === null || accept.trim() === "" || accept.trim() === "*/*") return fallback
      const candidates = accept
        .split(",")
        .map((candidate: string) => {
          const quality = /;\s*q=([01](?:\.\d+)?)\s*$/iu.exec(candidate)
          const q = quality === null ? 1 : Number(quality[1])
          return {
            media: quality === null ? candidate.trim() : candidate.slice(0, quality.index).trim(),
            q,
          }
        })
        .filter(
          (candidate: { readonly media: string; readonly q: number }) =>
            Number.isFinite(candidate.q) && candidate.q > 0 && candidate.q <= 1,
        )
        .sort(
          (
            a: { readonly media: string; readonly q: number },
            b: { readonly media: string; readonly q: number },
          ) => b.q - a.q,
        )
      for (const candidate of candidates) {
        try {
          return forContentType(candidate.media)
        } catch {
          // Try the next advertised representation.
        }
      }
      throw new TransportCodecError("no acceptable transport codec")
    },
    byIdentity(id: string, version: number) {
      const codec = byId.get(`${id}@${version}`)
      if (codec === undefined)
        throw new TransportCodecError(`unsupported transport codec: ${id}@${version}`)
      return codec
    },
  })
}

/** Registry used when callers do not opt into additional codecs. */
export const defaultTransportCodecs: TransportCodecRegistry = createTransportCodecRegistry([
  plainJsonCodec,
])
