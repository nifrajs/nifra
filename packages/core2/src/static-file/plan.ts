import { type StaticEncoding, staticCacheControl, staticEncodingSuffix } from "./encoding.ts"
import {
  contentTypeOf,
  type FileVersion,
  ifRangeAllowsPartial,
  isNotModified,
  lastModifiedOf,
  streamedLastModifiedOf,
} from "./metadata.ts"
import type { StaticMount } from "./mount.ts"
import { CONTENT_SNAPSHOT_MAX, type ContentTags } from "./tags.ts"

/** A request's part of a static answer: its method and its headers by lowercase name. */
export interface StaticRequest {
  readonly method: "GET" | "HEAD"
  readonly header: (name: string) => string | null
}

/** How a reader reaches the opened, pinned file for {@link planStatic}. */
export interface StaticFileAccess {
  /** The real path the file was opened at: what tags and types it. */
  readonly path: string
  readonly version: FileVersion
  /** Read the whole file, up to {@link CONTENT_SNAPSHOT_MAX} bytes, through the open descriptor. */
  readonly readWhole: () => Promise<Uint8Array>
  /** Stat the open descriptor again. */
  readonly restat: () => Promise<FileVersion>
  readonly tags: ContentTags
  /** `@nifrajs/core/range`'s parser, supplied by the adapter. */
  readonly parseRange: (
    value: string,
    size: number,
  ) =>
    | { readonly kind: "none" | "unsatisfiable" }
    | {
        readonly kind: "satisfiable"
        readonly ranges: readonly { readonly start: number; readonly end: number }[]
      }
}

/**
 * What a reader sends for a file a mount took: a header-only answer, or `length` bytes from `start`.
 * When tagging it called `readWhole`, the body comes from those same bytes.
 */
export type StaticPlan =
  | {
      readonly status: 200 | 206 | 304 | 416
      readonly headers: Record<string, string>
      readonly body: false
    }
  | {
      readonly status: 200 | 206
      readonly headers: Record<string, string>
      readonly body: true
      readonly start: number
      readonly length: number
    }

/** The answer for an opened file, the one sequence every runtime's reader runs: the mount's headers (a caller's own `cache-control`, `last-modified` or `etag` kept), a strong tag from the snapshot served for a file up to {@link CONTENT_SNAPSHOT_MAX} bytes, a `304` for a current copy, then one byte range or the whole file. */
export async function planStatic(
  mount: StaticMount,
  immutable: boolean,
  request: StaticRequest,
  file: StaticFileAccess,
  encoding?: StaticEncoding | null,
): Promise<StaticPlan> {
  const headers: Record<string, string> = { ...mount.headers }
  if (encoding !== undefined) {
    const vary = headers.vary
    if (vary === undefined) headers.vary = "Accept-Encoding"
    else if (
      !vary.split(",").some((part) => {
        const name = part.trim().toLowerCase()
        return name === "accept-encoding" || name === "*"
      })
    )
      headers.vary = `${vary}, Accept-Encoding`
    if (encoding !== null) headers["content-encoding"] = encoding
  }
  if (headers["cache-control"] === undefined) {
    const cacheControl = staticCacheControl(mount, immutable)
    if (cacheControl !== undefined) headers["cache-control"] = cacheControl
  }
  const { size } = file.version
  const streamed = size > CONTENT_SNAPSHOT_MAX
  const modified = streamed ? streamedLastModifiedOf(file.version) : lastModifiedOf(file.version)
  // A date this reader chose for a streamed body is weak; a caller's own stays theirs to vouch for.
  const weakDate = streamed && headers["last-modified"] === undefined
  if (modified !== undefined) headers["last-modified"] ??= new Date(modified).toUTCString()
  const parsedLastModified = Date.parse(headers["last-modified"] ?? "")
  const lastModified = Number.isFinite(parsedLastModified) ? parsedLastModified : undefined
  const ifNoneMatch = request.header("if-none-match")
  const ifModifiedSince = request.header("if-modified-since")
  if (headers.etag === undefined && !streamed) {
    // A HEAD or a 304 sends none of the file, so the tag remembered for this settled version
    // answers it from the stat alone: a write since that tag would show in the stat.
    const known = file.tags.cached(file.path, file.version)
    if (
      known !== undefined &&
      (request.method === "HEAD" ||
        isNotModified(ifNoneMatch, ifModifiedSince, known, lastModified))
    ) {
      headers.etag = known
    } else {
      const whole = await file.readWhole()
      headers.etag = await file.tags.ofSnapshot(file.path, file.version, whole, file.restat)
    }
  }
  // Custom validators are response headers, not decoration: compare the exact values the client saw.
  const etag = headers.etag
  if (isNotModified(ifNoneMatch, ifModifiedSince, etag, lastModified)) {
    delete headers["content-length"]
    delete headers["content-type"]
    return { status: 304, headers, body: false }
  }
  // The file served, not the name asked for: a link is typed by its target.
  const contentPath = encoding
    ? file.path.slice(0, -staticEncodingSuffix(encoding).length)
    : file.path
  headers["content-type"] = contentTypeOf(contentPath)
  // Never let a client sniff a served file into a more dangerous type (an .svg as active content).
  headers["x-content-type-options"] = "nosniff"
  // Advertised unconditionally: a client that never sees it will not seek in a video or audio file.
  headers["accept-ranges"] = "bytes"
  // Range applies to GET only (RFC 9110 section 14.2); HEAD reports the whole representation.
  const rangeHeader = request.method === "GET" ? request.header("range") : null
  const parsed =
    rangeHeader !== null &&
    ifRangeAllowsPartial(request.header("if-range"), etag, weakDate ? undefined : lastModified)
      ? file.parseRange(rangeHeader, size)
      : undefined
  if (parsed?.kind === "unsatisfiable") {
    headers["content-range"] = `bytes */${size}`
    delete headers["content-length"]
    delete headers["content-type"]
    return { status: 416, headers, body: false }
  }
  // Several disjoint ranges would need a `multipart/byteranges` body assembled from disk; RFC 9110
  // lets a server ignore Range, so the whole file answers them.
  const range =
    parsed?.kind === "satisfiable" && parsed.ranges.length === 1 ? parsed.ranges[0] : undefined
  if (range !== undefined) {
    headers["content-range"] = `bytes ${range.start}-${range.end}/${size}`
    headers["content-length"] = String(range.end - range.start + 1)
  } else {
    headers["content-length"] = String(size)
  }
  const status = range === undefined ? 200 : 206
  if (request.method === "HEAD") return { status, headers, body: false }
  const start = range === undefined ? 0 : range.start
  const length = range === undefined ? size : range.end - range.start + 1
  return { status, headers, body: true, start, length }
}
