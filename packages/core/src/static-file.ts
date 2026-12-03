/**
 * What a file served from disk is typed as, which files are never served, and when a client's copy of
 * one is still current - the shared owner for every static-file surface.
 *
 * `serveStatic()` on Bun (`@nifrajs/core/serve-static`, also `nifra dev`), `@nifrajs/deno` and
 * `@nifrajs/node` answer the same deployed files. Copies that drift
 * serve a `.pdf` as a download on one runtime and inline on the other, a `.well-known` file on one and
 * a 404 on the other, or a resumed download spliced from two versions of a file on one, so all three
 * read this module. The Node and Deno adapters run a generated copy (scripts/gen-vendored.ts), so
 * this module imports nothing.
 */

/**
 * Media types by extension. A table rather than the runtime's own file typing, which Node and Deno
 * lack. Unknown extensions, and extensionless files such as ACME tokens, are
 * `application/octet-stream`, which together with `nosniff` keeps a browser from guessing a more
 * dangerous type.
 */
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

/**
 * Whether a relative path crosses a dot-segment other than `.well-known` (RFC 8615, public by
 * definition). Serving, the build's `public/` copy and the parity listing all apply it, so an editor
 * or VCS artifact (`.env`, `.git/`, `.DS_Store`) is neither served nor shipped. Both separators split:
 * a request path uses `/`, a relative file path the OS separator.
 */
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

/**
 * The time a file can be dated by in Last-Modified, or `undefined`: its mtime, only while that is
 * the time of its own last change. A copy or build that keeps or normalizes timestamps - `cp -p`,
 * `rsync -a`, tar, a container image layer, SOURCE_DATE_EPOCH, the Nix store's 1 s - gives a
 * same-size replacement the old file's date, so its files are left undated and their content tag
 * validates them alone.
 */
export function lastModifiedOf(version: FileVersion): number | undefined {
  const lag = Math.abs(version.ctimeMs - version.mtimeMs)
  return version.mtimeMs > 0 && lag < MODIFIED_LAG_MS ? version.mtimeMs : undefined
}

/**
 * {@link lastModifiedOf} for a body streamed after its stat, where a write can still reach the bytes
 * sent. Dated only once its change is older than the racy window, so such a write falls in a later
 * HTTP-date second and the next `If-Modified-Since` fetches it. A weak validator: never pass it to
 * {@link ifRangeAllowsPartial}, which would resume a range across two versions.
 */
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

/**
 * Whether the client's copy is current, so the answer is a bodyless 304. `If-None-Match` (the header,
 * or `null`) decides whenever it is sent (RFC 9110 section 13.2.2), by weak comparison with `etag`, and
 * `*` matches any file. Otherwise an `If-Modified-Since` at or after `lastModified` (epoch
 * milliseconds), compared at the whole seconds an HTTP date carries; an unparseable date, or a file
 * with no date, is never current.
 */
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

/**
 * Whether `If-Range` (the header, or `null`) lets a range request be answered partially; otherwise the
 * whole file is the conformant answer, not a fallback. An entity tag must equal the file's strong
 * `etag` (RFC 9110 section 13.1.5). A date must equal `lastModified` to the second, and counts only
 * for a file with no strong tag: a client holding the tag sends it, and a date cannot tell apart two
 * versions dated in the same second - here or on another instance - so resuming by one could splice
 * them.
 */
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

/** What node:crypto's `createHash` returns; Bun, Node and Deno all provide it. */
export interface ContentHash {
  update(bytes: Uint8Array): unknown
  digest(encoding: "base64url"): string
}

/** Reads into `bytes` from byte `position` of a file, resolving to the count read (0 at its end). */
export type ReadAt = (bytes: Uint8Array, position: number) => Promise<number>

/**
 * Entity tags from file bytes, consistent across instances and runtimes. Files beyond the content
 * hash limit instead use a per-instance identity tag. Callers must serve the same immutable bytes
 * they hash; static HTTP readers use bounded snapshots for that guarantee. A tag is remembered per
 * real path for the version it was computed from.
 */
export interface ContentTags {
  /** The tag remembered for this version of the file at `path`, if any. */
  cached(path: string, version: FileVersion): string | undefined
  /** The tag of `bytes`, read whole from this version of the file at `path`. */
  ofBytes(path: string, version: FileVersion, bytes: Uint8Array): string
  /**
   * The tag of `bytes`, the whole file at `path` read after a stat that gave `version`. A small
   * snapshot is hashed; a larger one takes the tag remembered for `version` when `restat`, called
   * after the read, still reports that version, since no write reached the file in between.
   */
  ofSnapshot(
    path: string,
    version: FileVersion,
    bytes: Uint8Array,
    restat: () => Promise<FileVersion>,
  ): Promise<string>
  /**
   * The tag of this version of the file at `path`, read whole through `read`; requests for a version
   * already being read wait for that read. A file over {@link CONTENT_TAG_MAX} is not read: its tag
   * names its identity within this tagger instance instead, or is `undefined` without a stable identity.
   * Reading a mutable inode and later streaming it does not preserve this tag's byte identity.
   */
  ofFile(path: string, version: FileVersion, read: ReadAt): Promise<string | undefined>
}

export interface ContentTagOptions {
  /** Most tags remembered at once (default 8192); past it the earliest is forgotten. */
  readonly limit?: number
  /** The clock compared with a file's ctime (default `Date.now`). */
  readonly now?: () => number
  /**
   * Largest snapshot {@link ContentTags.ofSnapshot} hashes on every request (default 4 KiB). A larger
   * one takes the tag remembered for its version once a restat shows that version. Raise it where a
   * stat costs more than hashing, as on Deno.
   */
  readonly rehashMax?: number
}

/**
 * Largest file tagged by its content. Its first request waits for one read of the whole file, ~0.1 s
 * per 256 MiB with hardware SHA-256 and several times that on a slow disk or CPU, so a larger file -
 * a long video that is only ever fetched by ranges, say - is tagged by its device, inode, size and
 * times plus a random instance salt. Identity tags require immutable file versions and intentionally
 * differ between tagger instances so local stat identities cannot collide across hosts.
 */
export const CONTENT_TAG_MAX = 256 * 1024 * 1024

/** Static HTTP readers tag only a whole, bounded snapshot; streamed inodes can change after hashing. */
export const CONTENT_SNAPSHOT_MAX = 256 * 1024

// Past this, a restat proves a remembered version unchanged faster than hashing it again: served over
// HTTP on Node and Bun, an 8 KiB file is 1.02-1.05x faster that way, a 4 KiB one no faster.
const SNAPSHOT_REHASH_MAX = 4 * 1024

const READ_CHUNK = 1024 * 1024
// A file changed this recently can change again within its ctime's granularity (a jiffy on ext4, a
// second on HFS+ and as Deno reports it) without its stat showing it, so it is not tagged by version.
const RACY_MS = 2000

function sameVersion(a: FileVersion, b: FileVersion): boolean {
  return (
    a.ctimeMs === b.ctimeMs &&
    a.mtimeMs === b.mtimeMs &&
    a.size === b.size &&
    a.ino === b.ino &&
    a.dev === b.dev
  )
}

function quoted(hash: ContentHash): string {
  return `"${hash.digest("base64url").slice(0, 22)}"`
}

const STAT_ENCODER = new TextEncoder()

/** Tags from `createHash` - node:crypto's, which every runtime nifra serves files on provides. */
export function contentTags(
  createHash: (algorithm: "sha256") => ContentHash,
  options: ContentTagOptions = {},
): ContentTags {
  const limit = options.limit ?? 8192
  const now = options.now ?? Date.now
  const rehashMax = options.rehashMax ?? SNAPSHOT_REHASH_MAX
  let instance: Uint8Array | undefined
  const known = new Map<string, FileVersion & { readonly tag: string }>()
  const reading = new Map<
    string,
    { readonly version: FileVersion; readonly tag: Promise<string> }
  >()

  const remember = (path: string, version: FileVersion, tag: string): void => {
    if (!(now() - version.ctimeMs >= RACY_MS)) return
    const { dev, ino, size, mtimeMs, ctimeMs } = version
    known.delete(path)
    known.set(path, { dev, ino, size, mtimeMs, ctimeMs, tag })
    for (const earliest of known.keys()) {
      if (known.size <= limit) break
      known.delete(earliest)
    }
  }

  const readWhole = async (path: string, version: FileVersion, read: ReadAt): Promise<string> => {
    const hash = createHash("sha256")
    const chunk = new Uint8Array(Math.min(version.size, READ_CHUNK))
    let position = 0
    while (position < version.size) {
      const count = await read(
        chunk.subarray(0, Math.min(chunk.length, version.size - position)),
        position,
      )
      if (count === 0) break
      hash.update(chunk.subarray(0, count))
      position += count
    }
    const tag = quoted(hash)
    if (position === version.size) remember(path, version, tag)
    return tag
  }

  const cached = (path: string, version: FileVersion): string | undefined => {
    const entry = known.get(path)
    return entry !== undefined && sameVersion(entry, version) ? entry.tag : undefined
  }

  const ofBytes = (path: string, version: FileVersion, bytes: Uint8Array): string => {
    const hash = createHash("sha256")
    hash.update(bytes)
    const tag = quoted(hash)
    if (bytes.byteLength === version.size) remember(path, version, tag)
    return tag
  }

  return {
    cached,
    ofBytes,
    async ofSnapshot(path, version, bytes, restat) {
      if (bytes.byteLength > rehashMax) {
        const tag = cached(path, version)
        // A remembered version is settled, so any write since its stat would show in the restat.
        if (tag !== undefined && cached(path, await restat()) === tag) return tag
      }
      return ofBytes(path, version, bytes)
    },
    async ofFile(path, version, read) {
      if (version.size > CONTENT_TAG_MAX) {
        const { dev, ino, size, mtimeMs, ctimeMs } = version
        if (!Number.isFinite(ino) || !(now() - ctimeMs >= RACY_MS)) return undefined
        const hash = createHash("sha256")
        // Filesystem identities are local: another host may reuse every one of these stat fields.
        instance ??= crypto.getRandomValues(new Uint8Array(16))
        hash.update(instance)
        hash.update(STAT_ENCODER.encode(`${dev}:${ino}:${size}:${mtimeMs}:${ctimeMs}`))
        return quoted(hash)
      }
      const pending = reading.get(path)
      if (pending !== undefined && sameVersion(pending.version, version)) return pending.tag
      const entry = { version, tag: readWhole(path, version, read) }
      reading.set(path, entry)
      try {
        return await entry.tag
      } finally {
        // A read of a newer version may have replaced this entry; leave that one in place.
        if (reading.get(path) === entry) reading.delete(path)
      }
    },
  }
}

/** `cache-control` for a content-hashed file: its name changes with its bytes. */
export const IMMUTABLE = "public, max-age=31536000, immutable"
/** `cache-control` for a file that keeps its name across deploys, as a build's `public/` files do. */
export const ONE_DAY = "public, max-age=86400"

/** Which files {@link ServeStaticOptions.hashedFiles} names: paths, patterns, or a predicate. */
export type HashedFiles = Iterable<string> | readonly RegExp[] | ((pathname: string) => boolean)

/**
 * One directory `serveStatic()` serves under a URL prefix: the same options on Bun
 * (`@nifrajs/core/serve-static`), `@nifrajs/node` and `@nifrajs/deno`. Each runtime reads the files
 * with its own fastest file API; which request a mount takes, and how it answers, is decided here.
 */
export interface ServeStaticOptions {
  /** Directory to read files from - an absolute path or a `file://` URL (`new URL("./assets/", import.meta.url)`). */
  readonly dir: string | URL
  /** URL prefix these files are served under. Default `"/assets"`. Use `"/"` to serve the whole dir. */
  readonly prefix?: string
  /** Emit `cache-control: public, max-age=31536000, immutable` - correct for content-hashed files. Default `true`. */
  readonly immutable?: boolean
  /**
   * The content-hashed files, matched on the URL path as sent. When set, `immutable` applies only to
   * these, and any other file is sent with `cacheControl`, so a file that keeps its name across deploys
   * still revalidates. One of:
   *
   * - paths, such as a build manifest's `assets`;
   * - patterns, for files a pre-build step hashed that no manifest lists:
   *   `[/^\/fonts\/[\w-]+-[0-9a-f]{16}\.woff2$/]`;
   * - a predicate, to combine the two: `(path) => assets.has(path) || FONT.test(path)`. It runs as
   *   written, so a RegExp it tests should be neither global nor sticky.
   */
  readonly hashedFiles?: HashedFiles
  /** Build-provided immutable paths with a negotiated `.nifra-br` or `.nifra-gzip` sidecar. */
  readonly precompressed?: { readonly br: readonly string[]; readonly gzip: readonly string[] }
  /**
   * `cache-control` for a file that is not served immutable (`immutable: false`, or a file outside
   * `hashedFiles`). Unset, such a file carries only its validators.
   */
  readonly cacheControl?: string
  /**
   * URL paths (as sent, percent-encoded) of the only files this mount serves. Any other path under
   * `prefix` passes to the next mount, then the app, without this mount touching the filesystem - so
   * a mount over a directory that also holds the server bundle can expose just the build's listed
   * files. A later mount over the same paths can still serve the rest.
   */
  readonly files?: Iterable<string>
  /**
   * Whether this mount may answer `pathname` (as sent, without the query) for a request addressed to
   * `host`. `false` passes the request on, without touching the filesystem, to the next mount and then
   * the app - the seam a host policy uses so a host's refused file meets the app's own refusal instead
   * of being served.
   */
  readonly allow?: (host: string, pathname: string) => boolean
  /** Extra headers merged onto every served file. */
  readonly headers?: Readonly<Record<string, string>>
  /**
   * Whether a path with a dot-leading segment (`/.env`, `/.git/config`, `/.hidden/app.js`) is
   * served. Default `"deny"`: answered as a missing file is, so probing can't distinguish "hidden" from
   * "absent". `/.well-known` is public by definition (RFC 8615) and always served. The rule applies to
   * the requested path and again to the file it resolves to, so a visible name linking to `.env` is
   * denied too. Set `"allow"` if the directory deliberately holds dotfiles.
   */
  readonly dotfiles?: "deny" | "allow"
  /**
   * What a path under `prefix` this mount cannot serve does: a missing or hidden file, a link out of
   * the directory, a malformed or traversing path. Default `false`: answered `404` (`400` malformed,
   * `403` traversing), so a missing asset is never rendered as a page. `true` passes it to the next
   * mount, then the app - for a mount at `"/"` beside the app's own routes.
   */
  readonly fallthrough?: boolean
}

/** A {@link ServeStaticOptions} checked once, with its directory resolved by the runtime's reader. */
export interface StaticMount {
  readonly root: string
  /** `"/"`, or the prefix with one leading and no trailing slash. */
  readonly prefix: string
  readonly isImmutable: (path: string) => boolean
  readonly cacheControl: string | undefined
  readonly files: ReadonlySet<string> | undefined
  readonly precompressed:
    | { readonly br: ReadonlySet<string>; readonly gzip: ReadonlySet<string> }
    | undefined
  readonly allow: ((host: string, pathname: string) => boolean) | undefined
  /** Lowercased names. */
  readonly headers: Readonly<Record<string, string>> | undefined
  readonly denyDotfiles: boolean
  readonly fallthrough: boolean
}

// `Array.isArray` does not narrow a readonly array out of a union.
const isPatternList = (value: HashedFiles): value is readonly RegExp[] =>
  Array.isArray(value) && value.length > 0 && value.every((item) => item instanceof RegExp)

function hashedTest(hashedFiles: HashedFiles): (path: string) => boolean {
  if (typeof hashedFiles === "function") return hashedFiles
  if (isPatternList(hashedFiles)) {
    // A global or sticky RegExp keeps `lastIndex` between tests, so every other match would miss.
    const patterns = hashedFiles.map((pattern) =>
      pattern.global || pattern.sticky
        ? new RegExp(pattern.source, pattern.flags.replace(/[gy]/g, ""))
        : pattern,
    )
    return (path) => patterns.some((pattern) => pattern.test(path))
  }
  const value: unknown = hashedFiles
  // A Map iterates entries and tests keys, so a path it maps to `false` would still be immutable.
  if (
    typeof value !== "object" ||
    value === null ||
    value instanceof Map ||
    !(Symbol.iterator in value)
  ) {
    throw new TypeError(
      "[nifra] serveStatic hashedFiles must be paths, an array of RegExps, or a function",
    )
  }
  const paths = new Set<string>()
  for (const path of hashedFiles) {
    const item: unknown = path
    if (typeof item !== "string") {
      throw new TypeError(
        "[nifra] serveStatic hashedFiles must be paths, an array of RegExps, or a function",
      )
    }
    paths.add(item)
  }
  return (path) => paths.has(path)
}

/** Check `options` once, with `root` the absolute path its runtime resolved `options.dir` to. */
export function staticMountOf(options: ServeStaticOptions, root: string): StaticMount {
  const raw = options.prefix ?? "/assets"
  // Index scans, not `/^\/+|\/+$/g` - the trailing-run half backtracks quadratically.
  let from = 0
  while (from < raw.length && raw.charCodeAt(from) === 47 /* '/' */) from++
  let to = raw.length
  while (to > from && raw.charCodeAt(to - 1) === 47) to--
  const prefix = from === to ? "/" : `/${raw.slice(from, to)}`
  const immutable = options.immutable !== false
  const hashed = options.hashedFiles === undefined ? undefined : hashedTest(options.hashedFiles)
  // fromEntries defines each name as its own property, so a `__proto__` header stays a header.
  const headers =
    options.headers === undefined
      ? undefined
      : Object.fromEntries(
          Object.entries(options.headers).map(([name, value]) => [name.toLowerCase(), value]),
        )
  return {
    root,
    prefix,
    isImmutable: !immutable ? () => false : hashed === undefined ? () => true : hashed,
    cacheControl: options.cacheControl,
    files: options.files === undefined ? undefined : new Set(options.files),
    precompressed:
      options.precompressed === undefined
        ? undefined
        : { br: new Set(options.precompressed.br), gzip: new Set(options.precompressed.gzip) },
    allow: options.allow,
    headers,
    denyDotfiles: options.dotfiles !== "allow",
    fallthrough: options.fallthrough === true,
  }
}

/** One mount or several, as `serveStatic()` takes them, each checked by {@link staticMountOf}. */
export function staticMountsOf(
  mounts: ServeStaticOptions | readonly ServeStaticOptions[],
  rootOf: (dir: string | URL) => string,
): readonly StaticMount[] {
  const list: readonly ServeStaticOptions[] = "dir" in mounts ? [mounts] : mounts
  return list.map((options) => staticMountOf(options, rootOf(options.dir)))
}

/**
 * What a mount does with a request path: `"pass"` to the next mount and then the app, a status to
 * answer with, or the decoded path relative to the mount's directory (no leading slash, no `.` or `..`
 * segment, no backslash or NUL) to read.
 */
export type StaticMatch =
  | "pass"
  | { readonly status: 400 | 403 | 404 }
  | { readonly rel: string; readonly immutable: boolean }

/**
 * Match `path` (the URL path as sent, without the query) against `mount`, without touching the
 * filesystem. `host` names the request's host, read only when the mount has an `allow`.
 */
export function matchStatic(mount: StaticMount, path: string, host: () => string): StaticMatch {
  const { prefix } = mount
  if (prefix !== "/" && path !== prefix && !path.startsWith(`${prefix}/`)) return "pass"
  if (mount.files !== undefined && !mount.files.has(path)) return "pass"
  if (mount.allow !== undefined && !mount.allow(host(), path)) return "pass"
  let rel: string
  try {
    rel = decodeURIComponent(prefix === "/" ? path : path.slice(prefix.length))
  } catch {
    return mount.fallthrough ? "pass" : { status: 400 }
  }
  let start = 0
  while (start < rel.length && rel.charCodeAt(start) === 47) start++
  rel = rel.slice(start)
  // A directory request is the app's to answer.
  if (rel === "" || rel.charCodeAt(rel.length - 1) === 47) return "pass"
  if (rel.includes("\0")) return mount.fallthrough ? "pass" : { status: 400 }
  // Traversal in the REQUEST form never reaches a path join: a `..` segment, or a backslash Windows
  // would treat as a separator, has no use in a file URL. A name merely CONTAINING `..`
  // (`logo..png`) is legal. The check runs after decoding, so `%2E`-spelled dots are plain here.
  // Traversal answers 403 (an attack shape, nothing behind it to conceal); a hidden file answers as a
  // missing one does.
  const segments = rel.split("/")
  if (rel.includes("\\") || segments.includes("..")) {
    return mount.fallthrough ? "pass" : { status: 403 }
  }
  if (mount.denyDotfiles && isHiddenPath(rel)) return mount.fallthrough ? "pass" : { status: 404 }
  if (
    mount.precompressed !== undefined &&
    (rel.endsWith(".nifra-br") || rel.endsWith(".nifra-gzip"))
  ) {
    return mount.fallthrough ? "pass" : { status: 404 }
  }
  return { rel, immutable: mount.isImmutable(path) }
}

export type StaticEncoding = "br" | "gzip"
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
  /** `@nifrajs/core/range`'s parser, passed in so this module imports nothing. */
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

/**
 * The answer for an opened file, the one sequence every runtime's reader runs: the mount's headers
 * (a caller's own `cache-control`, `last-modified` or `etag` kept), a strong tag from the snapshot
 * served for a file up to {@link CONTENT_SNAPSHOT_MAX} bytes, a `304` for a current copy, then one
 * byte range or the whole file. A larger file streams with no tag, and its date is weak: an
 * `If-Range` gets the whole file rather than a range spliced from two versions.
 */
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
