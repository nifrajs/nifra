/** Wait for timestamps to advance beyond the filesystem granularity before reusing a version. */
export const RACY_MS = 2000

/** Media types shared across Bun, Node and Deno static file handlers. */
export const CONTENT_TYPES: Readonly<Record<string, string>> = Object.freeze({
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".cjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json",
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".csv": "text/csv; charset=utf-8",
  ".xml": "application/xml",
  ".rss": "application/rss+xml",
  ".atom": "application/atom+xml",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".ico": "image/x-icon",
  ".bmp": "image/bmp",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".wasm": "application/wasm",
  ".pdf": "application/pdf",
  ".zip": "application/zip",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".ogg": "audio/ogg",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".m4a": "audio/mp4",
  ".vtt": "text/vtt; charset=utf-8",
})

/** The media type for a file path or name by its extension, case-insensitively. */
export function contentTypeOf(path: string): string {
  const dot = path.lastIndexOf(".")
  // A dot before the last separator belongs to a directory; a leading dot names a dotfile, not a type.
  const name = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1
  if (dot <= name) return "application/octet-stream"
  return CONTENT_TYPES[path.slice(dot).toLowerCase()] ?? "application/octet-stream"
}

/** Whether a relative path crosses a dot-segment other than `.well-known` (RFC 8615, public by definition). */
export function isHiddenPath(rel: string): boolean {
  for (const segment of rel.split(/[\\/]/)) {
    if (segment.charCodeAt(0) === 46 /* '.' */ && segment !== ".well-known") return true
  }
  return false
}

/**
 * The stat fields that tell one version of a file from another on one host: node:fs `Stats` as it is,
 * or Deno's `FileInfo` with its dates as epoch milliseconds and a field it lacks as `NaN`.
 */
export interface FileVersion {
  readonly dev: number
  readonly ino: number
  readonly size: number
  readonly mtimeMs: number
  readonly ctimeMs: number
}

// A write sets a file's mtime and ctime together (a chmod or rename right after adds well under a
// millisecond), and Deno truncates the ctime it reports to the second. No tool can set a ctime, so a
// larger gap means the mtime came from somewhere else.
const MODIFIED_LAG_MS = 1000

/** The time a file can be dated by in Last-Modified, or `undefined`: its mtime, only while that is the time of its own last change. */
export function lastModifiedOf(version: FileVersion): number | undefined {
  const lag = Math.abs(version.ctimeMs - version.mtimeMs)
  return version.mtimeMs > 0 && lag < MODIFIED_LAG_MS ? version.mtimeMs : undefined
}

/** {@link lastModifiedOf} for a body streamed after its stat, where a write can still reach the bytes sent. */
export function streamedLastModifiedOf(
  version: FileVersion,
  now: number = Date.now(),
): number | undefined {
  return now - version.ctimeMs >= RACY_MS ? lastModifiedOf(version) : undefined
}

/** HTTP dates carry whole seconds; comparing raw milliseconds makes every file look stale. */
function seconds(time: number): number {
  return Math.floor(time / 1000)
}

function opaqueTag(tag: string): string {
  return tag.startsWith("W/") ? tag.slice(2) : tag
}

/** Whether the client's copy is current, so the answer is a bodyless 304. */
export function isNotModified(
  ifNoneMatch: string | null,
  ifModifiedSince: string | null,
  etag: string | undefined,
  lastModified: number | undefined,
): boolean {
  if (ifNoneMatch !== null) {
    const current = etag === undefined ? undefined : opaqueTag(etag)
    for (const raw of ifNoneMatch.split(",")) {
      const candidate = raw.trim()
      if (candidate === "*" || (current !== undefined && opaqueTag(candidate) === current)) {
        return true
      }
    }
    return false
  }
  if (ifModifiedSince === null || lastModified === undefined) return false
  const since = Date.parse(ifModifiedSince)
  return Number.isFinite(since) && seconds(since) >= seconds(lastModified)
}

/** Whether `If-Range` (the header, or `null`) lets a range request be answered partially; otherwise the whole file is the conformant answer, not a fallback. */
export function ifRangeAllowsPartial(
  ifRange: string | null,
  etag: string | undefined,
  lastModified: number | undefined,
): boolean {
  if (ifRange === null) return true
  const item = ifRange.trim()
  const strong = etag !== undefined && !etag.startsWith("W/")
  if (item.startsWith('"') || item.startsWith("W/")) return strong && item === etag
  if (strong || lastModified === undefined) return false
  const date = Date.parse(item)
  return Number.isFinite(date) && seconds(date) === seconds(lastModified)
}
