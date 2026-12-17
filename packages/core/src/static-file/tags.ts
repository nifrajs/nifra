import { type FileVersion, RACY_MS } from "./metadata.ts"

/** What node:crypto's `createHash` returns; Bun, Node and Deno all provide it. */
export interface ContentHash {
  update(bytes: Uint8Array): unknown
  digest(encoding: "base64url"): string
}

/** Reads into `bytes` from byte `position` of a file, resolving to the count read (0 at its end). */
export type ReadAt = (bytes: Uint8Array, position: number) => Promise<number>

/** Entity tags from file bytes, consistent across instances and runtimes. */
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

/** Supply the clock and file access used to derive representation tags. */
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

/** Largest file tagged by its content. */
export const CONTENT_TAG_MAX = 256 * 1024 * 1024

/** Static HTTP readers tag only a whole, bounded snapshot; streamed inodes can change after hashing. */
export const CONTENT_SNAPSHOT_MAX = 256 * 1024

// Past this, a restat proves a remembered version unchanged faster than hashing it again: served over
// HTTP on Node and Bun, an 8 KiB file is 1.02-1.05x faster that way, a 4 KiB one no faster.
const SNAPSHOT_REHASH_MAX = 4 * 1024

const READ_CHUNK = 1024 * 1024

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
