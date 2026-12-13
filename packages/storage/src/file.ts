/**
 * Local-filesystem {@link StorageAdapter} for long-running servers (Bun/Node/Deno). Keys map to paths
 * under `root`; `assertSafeKey` plus a resolved-path containment check keep writes inside `root` (no
 * traversal). Explicit content type and custom metadata are persisted in a sidecar tree beside the
 * root that mirrors the object paths; sidecars written by earlier versions (`<key>.json` in
 * `<root>.nifra-metadata`) are still read, and objects with none infer content type from their extension.
 * Every write is staged beside the root and renamed into place, so a reader sees an object whole; a
 * root that is its own mount point stages next to the object instead. The bookkeeping beside the root
 * is the owner's alone.
 */
import { createHash } from "node:crypto"
import { type BigIntStats, constants, type Dirent } from "node:fs"
import {
  type FileHandle,
  lstat,
  mkdir,
  open,
  readdir,
  realpath,
  rename,
  unlink,
} from "node:fs/promises"
import { basename, dirname, join, posix, resolve, sep } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"
import { assertSafeKey, StorageKeyError } from "./key.ts"
import {
  type ListOptions,
  type PutOptions,
  type StorageData,
  type StorageObject,
  type StorageObjectMetadata,
  type StorageStreamObject,
  type StreamableStorageAdapter,
  toBytes,
} from "./types.ts"

const CONTENT_TYPES: Readonly<Record<string, string>> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
  svg: "image/svg+xml",
  pdf: "application/pdf",
  json: "application/json",
  txt: "text/plain",
  csv: "text/csv",
  html: "text/html",
  css: "text/css",
  js: "text/javascript",
  mp4: "video/mp4",
  webm: "video/webm",
  mp3: "audio/mpeg",
  zip: "application/zip",
}

function inferContentType(key: string): string | undefined {
  const ext = key.slice(key.lastIndexOf(".") + 1).toLowerCase()
  return CONTENT_TYPES[ext]
}

interface StoredMetadata {
  readonly contentType?: string
  readonly metadata?: Readonly<Record<string, string>>
  /** The body file this sidecar was written with, so a sidecar never describes another put's body. */
  readonly body?: FileIdentity
}

interface FileIdentity {
  /** Read as bigints, kept as decimal strings: an NTFS file ID passes 2^53, where two live files can
   * round to one double. */
  readonly dev: string
  readonly ino: string
  /** The body's SHA-256 (base64) when it was written in place: its inode never changes there, so
   * only the content tells one put's body from another's. */
  readonly sha256?: string
}

interface OpenedPath {
  readonly handle: FileHandle
  readonly info: BigIntStats
}

const identityOf = async (handle: FileHandle): Promise<FileIdentity> => {
  const { dev, ino } = await handle.stat({ bigint: true })
  return { dev: String(dev), ino: String(ino) }
}

function fileStream(handle: FileHandle): ReadableStream<Uint8Array> {
  let offset = 0
  let closed = false
  const closeHandle = async (): Promise<void> => {
    if (closed) return
    closed = true
    await handle.close()
  }
  const chunkSize = 64 * 1024
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const buffer = new Uint8Array(chunkSize)
        const { bytesRead } = await handle.read(buffer, 0, chunkSize, offset)
        if (bytesRead === 0) {
          await closeHandle()
          controller.close()
          return
        }
        offset += bytesRead
        controller.enqueue(bytesRead === chunkSize ? buffer : buffer.subarray(0, bytesRead))
      } catch (error) {
        await closeHandle()
        controller.error(error)
      }
    },
    async cancel() {
      await closeHandle()
    },
  })
}

/** A put replaces the file atomically. Refuse growth of the opened inode without buffering it. */
async function readSnapshot(
  handle: FileHandle,
  fileSize: bigint,
  maxReadBytes: number,
  kind: "object" | "metadata",
): Promise<Uint8Array> {
  if (fileSize < 0n || fileSize > BigInt(maxReadBytes)) {
    throw new RangeError(`FileStorage ${kind} exceeds its read limit`)
  }
  const size = Number(fileSize)
  const bytes = new Uint8Array(size)
  let length = 0
  while (length < bytes.length) {
    const { bytesRead } = await handle.read(bytes, length, bytes.length - length, length)
    if (bytesRead === 0) return bytes.slice(0, length)
    length += bytesRead
  }
  const probe = new Uint8Array(1)
  if ((await handle.read(probe, 0, 1, size)).bytesRead === 0) return bytes
  if (size === maxReadBytes) throw new RangeError(`FileStorage ${kind} exceeds its read limit`)
  throw new StorageKeyError(`FileStorage ${kind} grew during the read`)
}

const METADATA_UTF8 = new TextDecoder("utf-8", { ignoreBOM: true })

const sha256 = (data: Uint8Array | string): string =>
  createHash("sha256").update(data).digest("base64")

const errorCode = (error: unknown): unknown =>
  error instanceof Error && "code" in error ? error.code : undefined

// ENOTDIR: a legacy `a.json` sidecar file sits where key `a.json/b`'s sidecar would need a directory.
const isMissing = (error: unknown): boolean => {
  const code = errorCode(error)
  return code === "ENOENT" || code === "ENOTDIR"
}

// No key holds a backslash, so a file staged under this name never meets a key or a listing.
const STAGED_BESIDE = ".nifra\\"

/** Remove a staging file that may already be gone. */
const discardStaged = (path: string): Promise<void> => unlink(path).catch(() => {})

/**
 * `path` with its directories resolved. The object itself is held to a plain file by `lstat` instead:
 * another put's rename can replace it mid-call, and Bun 1.4.4 on Linux then fails `realpath` ENOENT.
 */
const realParentPath = async (path: string): Promise<string> =>
  join(await realpath(dirname(path)), basename(path))

// Windows refuses a rename onto a file while another rename replaces it or a reader holds it open
// (EPERM, EACCES, EBUSY). Two puts of one key race there, so the rename is retried briefly.
const WINDOWS_RENAME_BUSY: ReadonlySet<unknown> = new Set(["EPERM", "EACCES", "EBUSY"])
const RENAME_RETRY_DELAYS_MS = [1, 2, 4, 8, 16, 32, 64, 100, 100, 100, 100, 100]

/** `move(from, to)`, retried while `retryBusy` and the target is busy. Exported for its test. */
export async function renameOver(
  from: string,
  to: string,
  move: (from: string, to: string) => Promise<void> = rename,
  retryBusy: boolean = process.platform === "win32",
): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await move(from, to)
    } catch (error) {
      const delay = RENAME_RETRY_DELAYS_MS[attempt]
      if (!retryBusy || delay === undefined || !WINDOWS_RENAME_BUSY.has(errorCode(error)))
        throw error
      await sleep(delay)
    }
  }
}

export class FileStorage implements StreamableStorageAdapter {
  private readonly maxReadBytes: number
  private readonly maxMetadataBytes: number
  private root = ""
  private metadataRoot = ""
  private legacyMetadataRoot = ""
  private stagingRoot = ""
  private stateRoot = ""
  private statePrivate: Promise<void> | undefined
  /** Each key's latest write, so this instance publishes a key's body and sidecar one put at a time. */
  private readonly writes = new Map<string, Promise<void>>()
  /** The directory holding the root and its bookkeeping, by real path and identity, once resolved. */
  private anchor:
    | Promise<{ readonly path: string; readonly dev: number; readonly ino: number }>
    | undefined

  constructor(
    root: string,
    options: { readonly maxReadBytes?: number; readonly maxMetadataBytes?: number } = {},
  ) {
    this.maxReadBytes = options.maxReadBytes ?? 16 * 1024 * 1024
    if (!Number.isSafeInteger(this.maxReadBytes) || this.maxReadBytes < 0) {
      throw new RangeError("FileStorage maxReadBytes must be a non-negative safe integer")
    }
    this.maxMetadataBytes = options.maxMetadataBytes ?? 16 * 1024 * 1024
    if (!Number.isSafeInteger(this.maxMetadataBytes) || this.maxMetadataBytes < 0) {
      throw new RangeError("FileStorage maxMetadataBytes must be a non-negative safe integer")
    }
    this.placeRoot(resolve(root))
  }

  private placeRoot(root: string): void {
    this.root = root
    // Keep bookkeeping outside the object tree so every otherwise-safe key remains usable, including
    // `.nifra-metadata/*`, and list() never needs a reserved-prefix exception. Sidecars mirror the
    // object paths exactly, so two keys clash there only where their objects would clash anyway.
    this.stateRoot = `${root}.nifra-state`
    this.metadataRoot = join(this.stateRoot, "metadata")
    this.stagingRoot = join(this.stateRoot, "staging")
    this.legacyMetadataRoot = `${root}.nifra-metadata`
  }

  /**
   * Resolve the directory holding the root (or its nearest existing ancestor) once, then work beneath
   * that real path and prove before every operation that it is still the same directory. Swapping an
   * ancestor, for a symbolic link or by a rename from whoever can write above the root, then cannot
   * redirect a later read, write or delete into another tree: the operation fails closed instead.
   */
  private async pinRoot(key: string): Promise<void> {
    this.anchor ??= this.resolveAnchor().catch((error: unknown) => {
      this.anchor = undefined
      throw error
    })
    const anchor = await this.anchor
    const [real, info] = await Promise.all([realpath(anchor.path), lstat(anchor.path)]).catch(
      () => [undefined, undefined] as const,
    )
    if (real !== anchor.path || info?.dev !== anchor.dev || info.ino !== anchor.ino) {
      throw this.movedError(key)
    }
    await this.pinHolder(key)
  }

  private movedError(key: string): StorageKeyError {
    return new StorageKeyError(
      `storage key ${JSON.stringify(key)} is refused: the directory holding the storage root moved`,
    )
  }

  /**
   * Move the pin down to the directory holding the root once it exists. Pinned at first use, the
   * anchor is the nearest existing ancestor; a directory a first write creates below it was never
   * checked again, so swapping it for a link redirected every later operation. Called right after
   * such a write creates directories, and before every operation.
   */
  private async pinHolder(key: string): Promise<void> {
    const anchor = await this.anchor
    const holder = dirname(this.root)
    if (anchor === undefined || anchor.path === holder) return
    let info: Awaited<ReturnType<typeof lstat>>
    try {
      info = await lstat(holder)
    } catch (error) {
      if (isMissing(error)) return
      throw error
    }
    // Equal to its real path: no component between the pinned anchor and the holder is a link.
    if (!info.isDirectory() || (await realpath(holder)) !== holder) throw this.movedError(key)
    this.anchor = Promise.resolve({ path: holder, dev: info.dev, ino: info.ino })
  }

  private async resolveAnchor(): Promise<{ path: string; dev: number; ino: number }> {
    const missing = [basename(this.root)]
    let existing = dirname(this.root)
    for (;;) {
      try {
        const path = await realpath(existing)
        const info = await lstat(path)
        this.placeRoot(join(path, ...missing))
        return { path, dev: info.dev, ino: info.ino }
      } catch (error) {
        const parent = dirname(existing)
        if (!isMissing(error) || parent === existing) throw error
        missing.unshift(basename(existing))
        existing = parent
      }
    }
  }

  private metadataPathFor(key: string): string {
    return this.containedPath(this.metadataRoot, key, key)
  }

  /** `<key>.json`, where earlier versions kept a sidecar: `a.json` there is also key `a.json`'s parent. */
  private legacyMetadataPathFor(key: string): string {
    return this.containedPath(this.legacyMetadataRoot, `${key}.json`, key)
  }

  private containedPath(base: string, relative: string, key: string): string {
    assertSafeKey(key)
    const full = resolve(base, relative)
    if (!full.startsWith(base + sep)) {
      throw new StorageKeyError(
        `storage metadata key ${JSON.stringify(key)} escapes the storage root`,
      )
    }
    return full
  }

  /** Resolve `key` to an absolute path, asserting it stays inside `root` (defense-in-depth on top of `assertSafeKey`). */
  private pathFor(key: string): string {
    assertSafeKey(key)
    const full = resolve(this.root, key)
    if (full !== this.root && !full.startsWith(this.root + sep)) {
      throw new StorageKeyError(`storage key ${JSON.stringify(key)} escapes the storage root`)
    }
    return full
  }

  private symlinkError(key: string): StorageKeyError {
    return new StorageKeyError(
      `storage key ${JSON.stringify(key)} crosses a symbolic link beneath the storage root`,
    )
  }

  private assertTrustedDirectory(
    info: Awaited<ReturnType<typeof lstat>>,
    key: string,
    dir: string,
  ): void {
    // Node exposes POSIX mode bits on Bun/Node/Deno Unix runtimes. A group/world-writable ancestor lets
    // another local principal swap path components between otherwise-correct checks; fail closed so
    // descriptor validation only has to defend against ordinary filesystem races within one principal.
    if (process.platform === "win32" || !info.isDirectory()) return
    const uid = typeof process.getuid === "function" ? process.getuid() : undefined
    const untrustedOwner = uid !== undefined && info.uid !== uid && info.uid !== 0
    if (untrustedOwner || (Number(info.mode) & 0o022) !== 0) {
      throw new StorageKeyError(
        `storage key ${JSON.stringify(key)} crosses an untrusted writable directory: ${dir} ${
          untrustedOwner
            ? "belongs to another user"
            : "is group- or world-writable (chmod go-w removes that)"
        }`,
      )
    }
  }

  /**
   * Prove that another local principal cannot rename any directory leading to `base` after validation.
   * A sticky shared parent (the ordinary `/tmp` case) is safe only while its child belongs to this uid.
   * Root-owned system directories are trusted; a directory owned by any other uid is not.
   */
  private async assertTrustedAncestorChain(base: string, key: string): Promise<void> {
    if (process.platform === "win32" || typeof process.getuid !== "function") return
    const uid = process.getuid()
    let current = await realpath(base)
    let child = await lstat(current)
    for (;;) {
      const parent = dirname(current)
      if (parent === current) return
      const info = await lstat(parent)
      const mode = Number(info.mode)
      const trustedOwner = info.uid === uid || info.uid === 0
      const writableByAnotherPrincipal = (mode & 0o022) !== 0
      const stickyProtectsChild = (mode & 0o1000) !== 0 && child.uid === uid
      if (!trustedOwner || (writableByAnotherPrincipal && !stickyProtectsChild)) {
        throw new StorageKeyError(
          `storage key ${JSON.stringify(key)} crosses an untrusted writable ancestor`,
        )
      }
      current = parent
      child = info
    }
  }

  /** Reject existing symbolic links below `base`; missing suffixes are safe for later creation. */
  private async assertNoSymlinkPath(
    base: string,
    path: string,
    key: string,
  ): Promise<Awaited<ReturnType<typeof lstat>> | undefined> {
    let baseInfo: Awaited<ReturnType<typeof lstat>>
    try {
      baseInfo = await lstat(base)
      if (baseInfo.isSymbolicLink()) throw this.symlinkError(key)
      this.assertTrustedDirectory(baseInfo, key, base)
    } catch (error) {
      if (error instanceof StorageKeyError) throw error
      if (errnoCode(error) === "ENOENT") return
      throw error
    }
    const suffix = path.slice(base.length + sep.length)
    let current = base
    for (const segment of suffix.split(sep)) {
      current = join(current, segment)
      try {
        const info = await lstat(current)
        if (info.isSymbolicLink()) throw this.symlinkError(key)
        this.assertTrustedDirectory(info, key, current)
      } catch (error) {
        if (error instanceof StorageKeyError) throw error
        if (errnoCode(error) === "ENOENT") return
        throw error
      }
    }
    return baseInfo
  }

  /** {@link openContained} for an object: a directory under the root is a key prefix, not an object. */
  private async openObject(base: string, path: string, key: string): Promise<OpenedPath | null> {
    const opened = await this.openContained(base, path, key)
    if (opened === null || opened.info.isFile()) return opened
    await opened.handle.close()
    return null
  }

  private async openKey(key: string): Promise<OpenedPath | null> {
    await this.pinRoot(key)
    const path = this.pathFor(key)
    return this.openObject(this.root, path, key)
  }

  /**
   * Open an existing file without following its final component, then prove the descriptor is the file
   * still reachable through a symlink-free path below the same root inode. Reads use the descriptor,
   * not the pathname checked earlier, closing their check/open race.
   */
  private async openContained(base: string, path: string, key: string): Promise<OpenedPath | null> {
    const baseBefore = await this.assertNoSymlinkPath(base, path, key)
    if (baseBefore === undefined) return null

    let handle: FileHandle
    try {
      handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    } catch (error) {
      const code = errnoCode(error)
      if (code === "ENOENT") return null
      if (code === "ELOOP") throw this.symlinkError(key)
      throw error
    }

    try {
      const info = await this.assertOpenedContained(base, path, key, handle, baseBefore)
      return { handle, info }
    } catch (error) {
      await handle.close()
      throw error
    }
  }

  private async assertOpenedContained(
    base: string,
    path: string,
    key: string,
    handle: FileHandle,
    baseBefore: Awaited<ReturnType<typeof lstat>>,
  ): Promise<BigIntStats> {
    await this.assertNoSymlinkPath(base, path, key)
    try {
      const [opened, current, baseAfter, resolvedBase, resolvedPath] = await Promise.all([
        handle.stat({ bigint: true }),
        lstat(path, { bigint: true }),
        lstat(base),
        realpath(base),
        realParentPath(path),
      ])
      const baseChanged = baseBefore.dev !== baseAfter.dev || baseBefore.ino !== baseAfter.ino
      const targetChanged =
        current.isSymbolicLink() || opened.dev !== current.dev || opened.ino !== current.ino
      const escaped = resolvedPath !== resolvedBase && !resolvedPath.startsWith(resolvedBase + sep)
      if (baseChanged || targetChanged || escaped) throw this.symlinkError(key)
      return opened
    } catch (error) {
      if (errnoCode(error) === "ENOENT") throw this.symlinkError(key)
      throw error
    }
  }

  /**
   * Write `data` whole or not at all: staged in a sibling directory, or next to `path` where a rename
   * from there would cross devices, then renamed over `path`, so a reader never sees a half-written
   * object and a failed write leaves the previous one. The renamed inode is then proven to be the
   * staged one, reachable beneath the same root.
   */
  private async writeContained(
    base: string,
    path: string,
    key: string,
    data: Uint8Array | string | ReadableStream<Uint8Array>,
  ): Promise<FileIdentity> {
    await this.assertNoSymlinkPath(base, path, key)
    await this.privateState()
    await mkdir(dirname(path), { recursive: true, mode: 0o755 })
    await this.pinHolder(key)
    try {
      return await this.stageAndRename(base, path, key, data, this.stagingRoot)
    } catch (error) {
      // A root that is its own mount point takes no rename from beside it, so the write is staged next
      // to the object and is still one rename. Windows has no name to stage it under: a backslash
      // separates paths there.
      if (
        errorCode(error) !== "EXDEV" ||
        data instanceof ReadableStream ||
        process.platform === "win32"
      )
        throw error
      return await this.stageAndRename(base, path, key, data, dirname(path))
    }
  }

  private async stageAndRename(
    base: string,
    path: string,
    key: string,
    data: Uint8Array | string | ReadableStream<Uint8Array>,
    stagingDir: string,
  ): Promise<FileIdentity> {
    const staged = await this.stage(key, data, stagingDir)
    try {
      await this.assertNoSymlinkPath(base, path, key)
      const baseBefore = await lstat(base)
      try {
        await renameOver(staged.path, path)
      } catch (error) {
        if (
          errorCode(error) !== "EXDEV" ||
          !(data instanceof ReadableStream) ||
          stagingDir !== this.stagingRoot ||
          process.platform === "win32"
        ) {
          throw error
        }
        // The caller's stream is consumed. Replay the private staged file onto the target mount.
        const opened = await this.openObject(stagingDir, staged.path, key)
        if (opened === null) throw this.symlinkError(key)
        if (String(opened.info.dev) !== staged.dev || String(opened.info.ino) !== staged.ino) {
          await opened.handle.close()
          throw this.symlinkError(key)
        }
        const copy = fileStream(opened.handle)
        try {
          return await this.stageAndRename(base, path, key, copy, dirname(path))
        } finally {
          await copy.cancel()
        }
      }
      const [current, baseAfter, resolvedBase, resolvedPath] = await Promise.all([
        lstat(path),
        lstat(base),
        realpath(base),
        realParentPath(path),
      ])
      const baseChanged = baseBefore.dev !== baseAfter.dev || baseBefore.ino !== baseAfter.ino
      const escaped = resolvedPath !== resolvedBase && !resolvedPath.startsWith(resolvedBase + sep)
      // Another file at the path after the rename is another writer's put of the same key landing
      // after this one (last writer wins), unless it is a link or not a file.
      if (baseChanged || escaped || !current.isFile()) throw this.symlinkError(key)
      return { dev: staged.dev, ino: staged.ino }
    } finally {
      // Gone already once the rename landed; this clears a staged file the write abandoned.
      await discardStaged(staged.path)
    }
  }

  /** A new, exclusively created file in `dir` holding `data`. */
  private async stage(
    key: string,
    data: Uint8Array | string | ReadableStream<Uint8Array>,
    dir: string,
  ): Promise<FileIdentity & { readonly path: string }> {
    const own = dir === this.stagingRoot
    if (own) await mkdir(dir, { recursive: true, mode: 0o700 })
    await this.pinHolder(key)
    const path = join(dir, `${own ? "" : STAGED_BESIDE}${crypto.randomUUID()}.tmp`)
    await this.assertNoSymlinkPath(dir, path, key)
    let handle: FileHandle
    try {
      handle = await open(
        path,
        constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
        0o666,
      )
    } catch (error) {
      if (errorCode(error) === "ELOOP") throw this.symlinkError(key)
      throw error
    }
    try {
      if (data instanceof ReadableStream) {
        const reader = data.getReader()
        try {
          for (;;) {
            const { done, value } = await reader.read()
            if (done) break
            if (value.byteLength > 0) await handle.writeFile(value)
          }
        } finally {
          reader.releaseLock()
        }
      } else {
        await handle.writeFile(data)
      }
      return { path, ...(await identityOf(handle)) }
    } catch (error) {
      await discardStaged(path)
      throw error
    } finally {
      await handle.close()
    }
  }

  /**
   * Staged bytes and sidecars sit beside the root, where its own mode cannot cover them, so that tree
   * is the owner's alone. One an earlier version left open is closed once per instance.
   */
  private privateState(): Promise<void> {
    this.statePrivate ??= this.closeState().catch((error: unknown) => {
      this.statePrivate = undefined
      throw error
    })
    return this.statePrivate
  }

  private async closeState(): Promise<void> {
    await mkdir(dirname(this.stateRoot), { recursive: true, mode: 0o755 })
    await mkdir(this.stateRoot, { recursive: true, mode: 0o700 })
    if (process.platform === "win32") return
    let handle: FileHandle
    try {
      handle = await open(
        this.stateRoot,
        constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
      )
    } catch (error) {
      // A link there is left to the checks every write makes; it is not this one's to judge.
      if (errorCode(error) === "ELOOP" || errorCode(error) === "ENOTDIR") return
      throw error
    }
    try {
      const info = await handle.stat()
      if ((info.mode & 0o077) !== 0 && info.uid === process.getuid?.()) await handle.chmod(0o700)
    } finally {
      await handle.close()
    }
  }

  /** Run `write` after this instance's earlier write of `key` settles. */
  private serialized(key: string, write: () => Promise<void>): Promise<void> {
    const next = (this.writes.get(key) ?? Promise.resolve()).then(write, write)
    const settled = next.catch(() => {})
    this.writes.set(key, settled)
    void settled.then(() => {
      if (this.writes.get(key) === settled) this.writes.delete(key)
    })
    return next
  }

  private async writeObjectAndMetadata(
    key: string,
    data: Uint8Array | ReadableStream<Uint8Array>,
    options: PutOptions,
  ): Promise<void> {
    await this.pinRoot(key)
    const path = this.pathFor(key)
    const metadataPath = this.metadataPathFor(key)
    await this.serialized(key, async () => {
      // Body and sidecar are two files, so another process's put can land between them. The sidecar
      // names the body it was written with, and a read ignores one that names another.
      const body = await this.writeContained(this.root, path, key, data)
      await this.removeLegacyMetadata(key)
      if (options.contentType !== undefined || options.metadata !== undefined) {
        const stored: {
          contentType?: string
          metadata?: Readonly<Record<string, string>>
          body: FileIdentity
        } = { body }
        if (options.contentType !== undefined) stored.contentType = options.contentType
        if (options.metadata !== undefined) stored.metadata = options.metadata
        await this.writeContained(
          this.metadataRoot,
          metadataPath,
          key,
          JSON.stringify(stored satisfies StoredMetadata),
        )
      } else {
        await this.removeContained(this.metadataRoot, metadataPath, key)
      }
    })
  }

  async put(key: string, data: StorageData, options: PutOptions = {}): Promise<void> {
    await this.writeObjectAndMetadata(key, toBytes(data), options)
  }

  async putStream(
    key: string,
    stream: ReadableStream<Uint8Array>,
    options: PutOptions = {},
  ): Promise<void> {
    await this.writeObjectAndMetadata(key, stream, options)
  }

  private async resolveMetadata(
    key: string,
    identity: FileIdentity,
    body?: Uint8Array,
  ): Promise<{
    readonly contentType?: string
    readonly metadata?: Readonly<Record<string, string>>
  }> {
    const sidecar =
      (await this.readMetadata(this.metadataRoot, this.metadataPathFor(key), key)) ??
      (await this.readMetadata(this.legacyMetadataRoot, this.legacyMetadataPathFor(key), key))
    const named = sidecar?.body
    const stored =
      named === undefined ||
      (named.dev === identity.dev &&
        named.ino === identity.ino &&
        (named.sha256 === undefined || (body !== undefined && named.sha256 === sha256(body))))
        ? (sidecar ?? {})
        : {}
    const contentType = stored.contentType ?? inferContentType(key)
    const resolved: {
      contentType?: string
      metadata?: Readonly<Record<string, string>>
    } = {}
    if (contentType !== undefined) resolved.contentType = contentType
    if (stored.metadata !== undefined) resolved.metadata = stored.metadata
    return resolved
  }

  /** Objects and their metadata each have a 16 MiB buffered-read limit by default.
   * Oversized reads throw a RangeError. */
  async get(key: string): Promise<StorageObject | null> {
    const opened = await this.openKey(key)
    if (opened === null) return null
    const { handle: bodyHandle, info } = opened
    let body: Uint8Array
    let identity: FileIdentity
    try {
      identity = { dev: String(info.dev), ino: String(info.ino) }
      body = await readSnapshot(bodyHandle, info.size, this.maxReadBytes, "object")
    } finally {
      await bodyHandle.close()
    }
    const resolved = await this.resolveMetadata(key, identity, body)
    return {
      body,
      size: body.byteLength,
      ...resolved,
    }
  }

  async head(key: string): Promise<StorageObjectMetadata | null> {
    const opened = await this.openKey(key)
    if (opened === null) return null
    const { handle, info } = opened
    const identity: FileIdentity = { dev: String(info.dev), ino: String(info.ino) }
    await handle.close()
    const resolved = await this.resolveMetadata(key, identity)
    return {
      size: Number(info.size),
      ...resolved,
    }
  }

  async getStream(key: string): Promise<StorageStreamObject | null> {
    const opened = await this.openKey(key)
    if (opened === null) return null
    const { handle, info } = opened
    const identity: FileIdentity = { dev: String(info.dev), ino: String(info.ino) }
    let resolved: {
      readonly contentType?: string
      readonly metadata?: Readonly<Record<string, string>>
    }
    try {
      resolved = await this.resolveMetadata(key, identity)
    } catch (error) {
      await handle.close()
      throw error
    }
    return {
      body: fileStream(handle),
      size: Number(info.size),
      ...resolved,
    }
  }

  async delete(key: string): Promise<void> {
    await this.pinRoot(key)
    const path = this.pathFor(key)
    const metadataPath = this.metadataPathFor(key)
    await this.serialized(key, async () => {
      await Promise.all([
        this.removeContained(this.root, path, key),
        this.removeContained(this.metadataRoot, metadataPath, key),
        this.removeLegacyMetadata(key),
      ])
    })
  }

  private async readMetadata(
    base: string,
    path: string,
    key: string,
  ): Promise<StoredMetadata | undefined> {
    try {
      const opened = await this.openObject(base, path, key)
      if (opened === null) return undefined
      const { handle, info } = opened
      try {
        const bytes = await readSnapshot(handle, info.size, this.maxMetadataBytes, "metadata")
        // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: metadata sidecar is written exclusively by FileStorage as JSON-serialized StoredMetadata
        return JSON.parse(METADATA_UTF8.decode(bytes)) as StoredMetadata
      } finally {
        await handle.close()
      }
    } catch (error) {
      if (error instanceof StorageKeyError) throw error
      if (!isMissing(error) && !(error instanceof SyntaxError)) throw error
      return undefined
    }
  }

  private async removeLegacyMetadata(key: string): Promise<void> {
    try {
      await this.removeContained(this.legacyMetadataRoot, this.legacyMetadataPathFor(key), key)
    } catch (error) {
      if (!isMissing(error)) throw error
    }
  }

  async exists(key: string): Promise<boolean> {
    const opened = await this.openKey(key)
    if (opened === null) return false
    await opened.handle.close()
    return true
  }

  /** Revalidate an opened inode immediately before unlinking its pathname. */
  private async removeContained(base: string, path: string, key: string): Promise<void> {
    const opened = await this.openObject(base, path, key)
    if (opened === null) return
    const { handle } = opened
    try {
      await this.assertTrustedAncestorChain(base, key)
      const baseBefore = await lstat(base)
      await this.assertOpenedContained(base, path, key, handle, baseBefore)
      if (process.platform === "linux") {
        // Node exposes no unlinkat(2), but Linux's procfs gives an equivalent descriptor-relative path.
        // Anchor the final lookup to an opened, validated parent so replacing an intermediate directory
        // cannot redirect deletion outside the storage root.
        const parentPath = dirname(path)
        const parent = await this.openContained(base, parentPath, key)
        if (parent === null) throw this.symlinkError(key)
        const { handle: parentHandle } = parent
        try {
          const anchoredPath = join("/proc/self/fd", String(parentHandle.fd), basename(path))
          const [opened, current] = await Promise.all([handle.stat(), lstat(anchoredPath)])
          if (
            current.isSymbolicLink() ||
            opened.dev !== current.dev ||
            opened.ino !== current.ino
          ) {
            throw this.symlinkError(key)
          }
          await unlink(anchoredPath)
        } finally {
          await parentHandle.close()
        }
      } else {
        // Other Node-compatible runtimes expose no descriptor-relative unlink. The verified ownership /
        // permission chain above removes the cross-principal swap capability before this pathname lookup.
        await unlink(path)
      }
    } finally {
      await handle.close()
    }
  }

  async list(options: ListOptions = {}): Promise<string[]> {
    const prefix = options.prefix ?? ""
    await this.pinRoot(prefix)
    const limit = options.limit ?? Number.POSITIVE_INFINITY
    // Start below the directories the prefix already names, and stop once `limit` keys are found:
    // the walk visits entries in key order, so the first keys found are the first keys sorted.
    const slash = prefix.lastIndexOf("/")
    const dirKey = slash === -1 ? "" : prefix.slice(0, slash)
    const start = slash === -1 ? this.root : await this.listingDirectory(dirKey)
    const out: string[] = []
    if (start !== undefined && limit > 0)
      await this.walk(start, dirKey, prefix.slice(slash + 1), limit, out)
    return out
  }

  /** The directory for key prefix `dirKey`, or `undefined` when no plain directory chain leads there. */
  private async listingDirectory(dirKey: string): Promise<string | undefined> {
    try {
      assertSafeKey(dirKey)
    } catch {
      return undefined // no safe key lies beneath an unsafe prefix
    }
    let current = this.root
    for (const segment of dirKey.split("/")) {
      current = join(current, segment)
      try {
        const info = await lstat(current)
        if (info.isSymbolicLink() || !info.isDirectory()) return undefined
      } catch {
        return undefined
      }
    }
    return current
  }

  private async walk(
    dir: string,
    prefix: string,
    namePrefix: string,
    limit: number,
    out: string[],
  ): Promise<void> {
    const listed = await this.directoryEntries(dir, prefix)
    const entries: { readonly name: string; readonly order: string; readonly kind: string }[] = []
    for (const dirent of listed) {
      const { name } = dirent
      // A write staged next to its object, or one a crash left there.
      if (!name.startsWith(namePrefix) || name.includes("\\")) continue
      // The type readdir reports is the entry's own, as lstat would give it, so a file costs no stat;
      // only an entry of any other or unrecorded type is stat'ed here.
      const info =
        dirent.isFile() || dirent.isDirectory() || dirent.isSymbolicLink()
          ? dirent
          : await lstat(join(dir, name))
      if (info.isSymbolicLink()) continue
      // A directory's keys all start with `name/`, so it sorts there among its siblings.
      if (info.isDirectory()) entries.push({ name, order: `${name}/`, kind: "dir" })
      else if (info.isFile()) entries.push({ name, order: name, kind: "file" })
    }
    entries.sort((a, b) => (a.order < b.order ? -1 : a.order > b.order ? 1 : 0))
    for (const entry of entries) {
      if (out.length >= limit) return
      // POSIX-join the key segments so listed keys are portable regardless of the host separator.
      const key = prefix === "" ? entry.name : posix.join(prefix, entry.name)
      if (entry.kind === "file") {
        out.push(key)
        continue
      }
      // That type dates from the readdir: a directory replaced by a symlink since then would take
      // the walk outside the root, so the path itself is checked again just before descending.
      const path = join(dir, entry.name)
      const current = await lstat(path).catch(() => undefined)
      if (current?.isDirectory() === true) await this.walk(path, key, "", limit, out)
    }
  }

  private async directoryEntries(dir: string, key: string): Promise<Dirent[]> {
    try {
      await this.assertNoSymlinkPath(this.root, dir, key)
      const rootBefore = await lstat(this.root)
      await this.assertTrustedAncestorChain(this.root, key)
      // Windows cannot open a directory with the ordinary file flags. Check both identities around
      // enumeration there. Linux reads through the validated descriptor; other Unix platforms also
      // verify the path against that descriptor after enumeration, before returning any names.
      if (process.platform === "win32") {
        const before = await lstat(dir)
        if (!before.isDirectory()) return []
        const entries = await readdir(dir, { withFileTypes: true })
        await this.assertNoSymlinkPath(this.root, dir, key)
        const [after, rootAfter] = await Promise.all([lstat(dir), lstat(this.root)])
        if (
          before.dev !== after.dev ||
          before.ino !== after.ino ||
          rootBefore.dev !== rootAfter.dev ||
          rootBefore.ino !== rootAfter.ino
        )
          throw this.symlinkError(key)
        await this.pinRoot(key)
        return entries
      }
      const opened = await this.openContained(this.root, dir, key)
      if (opened === null) return []
      const { handle } = opened
      try {
        const path = process.platform === "linux" ? `/proc/self/fd/${handle.fd}` : dir
        const entries = await readdir(path, { withFileTypes: true })
        await this.assertOpenedContained(this.root, dir, key, handle, rootBefore)
        await this.pinRoot(key)
        return entries
      } finally {
        await handle.close()
      }
    } catch (error) {
      if (isMissing(error)) return []
      throw error
    }
  }
}

function errnoCode(error: unknown): string | undefined {
  return typeof error === "object" &&
    error !== null &&
    "code" in error &&
    typeof error.code === "string"
    ? error.code
    : undefined
}
