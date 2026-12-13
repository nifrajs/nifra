import { IMMUTABLE, type StaticMount } from "./mount.ts"

/** A compressed representation available alongside a static file. */
export type StaticEncoding = "br" | "gzip"

/** Return the filename suffix for a precompressed asset. */
export const staticEncodingSuffix = (encoding: StaticEncoding): string => `.nifra-${encoding}`

/** Undefined for a plain file, null for the identity variant of a negotiated file. */
export function staticEncoding(
  mount: StaticMount,
  path: string,
  immutable: boolean,
  header: (name: string) => string | null,
): StaticEncoding | null | undefined {
  const variants = mount.precompressed
  if (
    variants === undefined ||
    !immutable ||
    mount.headers?.etag !== undefined ||
    mount.headers?.["content-encoding"] !== undefined ||
    /(?:^|,)\s*no-transform\s*(?:,|$)/i.test(mount.headers?.["cache-control"] ?? "")
  )
    return undefined
  const br = variants.br.has(path)
  const gzip = variants.gzip.has(path)
  if (!br && !gzip) return undefined
  // Keep the identity representation for Range, so existing offsets and validators still apply.
  if (header("range") !== null) return null
  const raw = header("accept-encoding")
  if (raw === null) return null
  const weights: Record<string, number> = Object.create(null)
  for (const entry of raw.split(",")) {
    const [coding, quality, extra] = entry.toLowerCase().split(";")
    const name = coding?.trim()
    if (name !== "br" && name !== "gzip" && name !== "*" && name !== "identity") continue
    if (extra !== undefined) continue
    const value = quality?.trim().match(/^q=(0(?:\.[0-9]{0,3})?|1(?:\.0{0,3})?)$/)?.[1]
    if (quality !== undefined && value === undefined) continue
    const q = value === undefined ? 1 : Number.parseFloat(value)
    weights[name] = Math.max(weights[name] ?? 0, q)
  }
  const brotliWeight = br ? (weights.br ?? weights["*"] ?? 0) : 0
  const gzipWeight = gzip ? (weights.gzip ?? weights["*"] ?? 0) : 0
  const best = Math.max(brotliWeight, gzipWeight)
  if (best === 0 || best < (weights.identity ?? 0)) return null
  return brotliWeight >= gzipWeight ? "br" : "gzip"
}

/** The `cache-control` a file a mount serves carries, or `undefined` for its validators alone. */
export function staticCacheControl(mount: StaticMount, immutable: boolean): string | undefined {
  return immutable ? IMMUTABLE : mount.cacheControl
}
