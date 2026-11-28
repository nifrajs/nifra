import { afterAll, describe, expect, test } from "bun:test"
import { createHash } from "node:crypto"
import {
  chmod,
  mkdir,
  mkdtemp,
  open,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import {
  assertSafeKey,
  assertStorageAdapterConformance,
  FileStorage,
  MemoryStorage,
  type R2BucketLike,
  type R2ObjectLike,
  R2Storage,
  type StorageAdapter,
  StorageAdapterConformanceError,
  StorageKeyError,
  type StorageListPage,
  type StorageListPageOptions,
  type StoragePresignedUrl,
  type StoragePresignOperation,
  type StoragePresignOptions,
  type StreamableStorageAdapter,
  toBytes,
} from "../src/index.ts"
import { racePuts } from "./race-puts.ts"

/** An in-memory fake of the R2 binding so `R2Storage`'s mapping is exercised without real R2. Uses
 * conditional spreads (not `field: undefined`) to satisfy `exactOptionalPropertyTypes`. */
class FakeR2 implements R2BucketLike {
  private readonly m = new Map<
    string,
    { body: Uint8Array; ct?: string; meta?: Record<string, string> }
  >()

  async put(
    key: string,
    value: ArrayBuffer | ArrayBufferView | ReadableStream<Uint8Array>,
    options?: { httpMetadata?: { contentType?: string }; customMetadata?: Record<string, string> },
  ): Promise<unknown> {
    let body: Uint8Array
    if (value instanceof ReadableStream) {
      const reader = value.getReader()
      const chunks: Uint8Array[] = []
      let total = 0
      try {
        for (;;) {
          const { done, value: chunk } = await reader.read()
          if (done) break
          chunks.push(chunk)
          total += chunk.byteLength
        }
      } finally {
        reader.releaseLock()
      }
      body = new Uint8Array(total)
      let offset = 0
      for (const chunk of chunks) {
        body.set(chunk, offset)
        offset += chunk.byteLength
      }
    } else {
      body =
        value instanceof ArrayBuffer
          ? new Uint8Array(value)
          : new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
    }
    const ct = options?.httpMetadata?.contentType
    const meta = options?.customMetadata
    this.m.set(key, {
      body,
      ...(ct !== undefined ? { ct } : {}),
      ...(meta !== undefined ? { meta } : {}),
    })
    return undefined
  }

  get(key: string): Promise<
    | (R2ObjectLike & {
        readonly body?: ReadableStream<Uint8Array>
        arrayBuffer(): Promise<ArrayBuffer>
      })
    | null
  > {
    const e = this.m.get(key)
    if (e === undefined) return Promise.resolve(null)
    const snapshot = e.body.slice()
    return Promise.resolve({
      size: snapshot.byteLength,
      body: new ReadableStream<Uint8Array>({
        start(controller) {
          if (snapshot.byteLength > 0) controller.enqueue(snapshot)
          controller.close()
        },
      }),
      arrayBuffer: () => Promise.resolve(snapshot.buffer),
      ...(e.ct !== undefined ? { httpMetadata: { contentType: e.ct } } : {}),
      ...(e.meta !== undefined ? { customMetadata: e.meta } : {}),
    })
  }

  head(key: string): Promise<R2ObjectLike | null> {
    const e = this.m.get(key)
    if (e === undefined) return Promise.resolve(null)
    const metadata: {
      size: number
      httpMetadata?: { contentType: string }
      customMetadata?: Record<string, string>
    } = { size: e.body.byteLength }
    if (e.ct !== undefined) metadata.httpMetadata = { contentType: e.ct }
    if (e.meta !== undefined) metadata.customMetadata = e.meta
    return Promise.resolve(metadata)
  }

  delete(key: string): Promise<void> {
    this.m.delete(key)
    return Promise.resolve()
  }

  /** Pages like R2: at most 1000 keys a call, `truncated` + an opaque `cursor` for the rest. */
  list(options?: {
    prefix?: string
    limit?: number
    cursor?: string
  }): Promise<{ objects: ReadonlyArray<{ key: string }>; truncated?: boolean; cursor?: string }> {
    const limit = options?.limit ?? 1000
    if (limit > 1000) return Promise.reject(new Error("list limit must be 1-1000"))
    const keys = [...this.m.keys()].filter((k) => k.startsWith(options?.prefix ?? "")).sort()
    const start = options?.cursor === undefined ? 0 : Number(options.cursor.slice(1))
    const objects = keys.slice(start, start + limit).map((key) => ({ key }))
    return Promise.resolve(
      start + limit < keys.length
        ? { objects, truncated: true, cursor: `c${start + limit}` }
        : { objects, truncated: false },
    )
  }
}

test("R2Storage uploads unknown-length streams in bounded parts and aborts failed uploads", async () => {
  const partSizes: number[] = []
  let completed = false
  let aborted = false
  class MultipartR2 extends FakeR2 {
    override put(...args: Parameters<FakeR2["put"]>): Promise<unknown> {
      if (args[0] === "unavailable") return Promise.reject(new TypeError("provider unavailable"))
      if (args[1] instanceof ReadableStream) {
        return Promise.reject(new TypeError("Provided readable stream must have a known length"))
      }
      return super.put(...args)
    }

    async createMultipartUpload(key: string) {
      return {
        async uploadPart(partNumber: number, value: ArrayBufferView) {
          if (key === "failed" && partNumber === 2) throw new Error("upload failed")
          partSizes.push(value.byteLength)
          return { partNumber, etag: `part-${partNumber}` }
        },
        async complete() {
          completed = true
        },
        async abort() {
          aborted = true
        },
      }
    }
  }
  const makeStream = () =>
    new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(5 * 1024 * 1024 - 1))
        controller.enqueue(new Uint8Array(9))
        controller.close()
      },
    })
  const storage = new R2Storage(new MultipartR2())
  await storage.putStream("small", new Blob(["ok"]).stream())
  expect(new TextDecoder().decode(present(await storage.get("small")).body)).toBe("ok")
  expect(partSizes).toEqual([])
  await expect(storage.putStream("unavailable", makeStream())).rejects.toThrow(
    "provider unavailable",
  )
  await storage.putStream("file", makeStream())
  expect(partSizes).toEqual([5 * 1024 * 1024, 8])
  expect(completed).toBe(true)
  await expect(storage.putStream("failed", makeStream())).rejects.toThrow("upload failed")
  expect(aborted).toBe(true)
})

test("R2Storage caps buffered getStream fallbacks before and after reading", async () => {
  let reads = 0
  class LegacyR2 extends FakeR2 {
    override async get(key: string) {
      return {
        size: key === "known" ? 8 : 2,
        async arrayBuffer() {
          reads++
          return key === "small" ? new TextEncoder().encode("ok").buffer : new ArrayBuffer(8)
        },
      }
    }
  }
  const storage = new R2Storage(new LegacyR2(), { maxReadBytes: 4 })
  await expect(storage.getStream("known")).rejects.toThrow(RangeError)
  expect(reads).toBe(0)
  await expect(storage.getStream("understated")).rejects.toThrow(RangeError)
  expect(reads).toBe(1)
  const small = present(await storage.getStream("small"))
  expect(await new Response(small.body).text()).toBe("ok")
})

test("R2Storage bounds buffered reads before consuming oversized objects", async () => {
  let buffered = false
  let cancelled = false
  class OversizedR2 extends FakeR2 {
    override async get(key: string) {
      return {
        size: key === "wrong-size" ? 1 : 16 * 1024 * 1024 + 1,
        body: new ReadableStream<Uint8Array>({
          cancel() {
            cancelled = true
            if (key === "cancel-fails") throw new Error("stream already closed")
          },
        }),
        async arrayBuffer() {
          buffered = true
          return new ArrayBuffer(4)
        },
      }
    }
  }
  await expect(new R2Storage(new OversizedR2()).get("large")).rejects.toThrow(RangeError)
  expect(buffered).toBe(false)
  expect(cancelled).toBe(true)
  const bounded = new R2Storage(new OversizedR2(), { maxReadBytes: 3 })
  await expect(bounded.get("cancel-fails")).rejects.toThrow(RangeError)
  expect(buffered).toBe(false)
  await expect(bounded.get("wrong-size")).rejects.toThrow(RangeError)
  expect(buffered).toBe(true)

  const storage = new R2Storage(new FakeR2(), { maxReadBytes: 3 })
  await storage.put("fits", "abc")
  await storage.put("large", "abcd")
  expect((await storage.get("fits"))?.body.byteLength).toBe(3)
  await expect(storage.get("large")).rejects.toThrow(RangeError)
  expect(() => new R2Storage(new FakeR2(), { maxReadBytes: NaN })).toThrow(RangeError)
})

test("FileStorage bounds buffered reads before consuming oversized objects", async () => {
  const dir = await mkdtemp(join(tmpdir(), "nifra-storage-limit-"))
  tmpDirs.push(dir, `${dir}.nifra-metadata`, `${dir}.nifra-state`)
  const storage = new FileStorage(dir, { maxReadBytes: 3 })
  await storage.put("empty", "")
  await storage.put("fits", "abc")
  await storage.put("large", "abcd")
  expect((await new FileStorage(dir, { maxReadBytes: 0 }).get("empty"))?.body.byteLength).toBe(0)
  expect((await storage.get("fits"))?.body.byteLength).toBe(3)
  await expect(storage.get("large")).rejects.toThrow(RangeError)
  expect(() => new FileStorage(dir, { maxReadBytes: -1 })).toThrow(RangeError)
  expect(() => new FileStorage(dir, { maxReadBytes: NaN })).toThrow(RangeError)
})

test("FileStorage applies a separate buffered read limit to metadata", async () => {
  const dir = await mkdtemp(join(tmpdir(), "nifra-storage-metadata-limit-"))
  tmpDirs.push(dir, `${dir}.nifra-metadata`, `${dir}.nifra-state`)
  const storage = new FileStorage(dir, { maxReadBytes: 1, maxMetadataBytes: 16 })
  await storage.put("plain", "a")
  await storage.put("annotated", "a", { contentType: "text/plain" })
  expect((await storage.get("plain"))?.body.byteLength).toBe(1)
  await expect(storage.get("annotated")).rejects.toThrow("metadata exceeds its read limit")
})

const tmpDirs: string[] = []
afterAll(() => Promise.all(tmpDirs.map((d) => rm(d, { recursive: true, force: true }))))
async function freshFileStorage(): Promise<FileStorage> {
  const dir = await mkdtemp(join(tmpdir(), "nifra-storage-"))
  tmpDirs.push(dir, `${dir}.nifra-metadata`, `${dir}.nifra-state`)
  return new FileStorage(dir)
}

const decode = (bytes: Uint8Array): string => new TextDecoder().decode(bytes)
function present<T>(value: T | null): T {
  if (value === null) throw new Error("expected a non-null storage object")
  return value
}

const adapters: Array<[string, () => Promise<StreamableStorageAdapter>]> = [
  ["MemoryStorage", () => Promise.resolve(new MemoryStorage())],
  ["FileStorage", () => freshFileStorage()],
  ["R2Storage(fake)", () => Promise.resolve(new R2Storage(new FakeR2()))],
]

for (const [name, make] of adapters) {
  describe(`StorageAdapter - ${name}`, () => {
    test("passes the executable public conformance", async () => {
      await assertStorageAdapterConformance({ createAdapter: make })
    })
    test("put → get round-trips bytes (string input)", async () => {
      const s = await make()
      await s.put("a/b.txt", "hello")
      const object = present(await s.get("a/b.txt"))
      expect(decode(object.body)).toBe("hello")
      expect(object.size).toBe(5)
    })

    test("missing → null; exists reflects presence", async () => {
      const s = await make()
      expect(await s.get("missing")).toBeNull()
      expect(await s.exists("missing")).toBe(false)
      await s.put("here", "x")
      expect(await s.exists("here")).toBe(true)
    })

    test("delete removes; deleting a missing key is a no-op", async () => {
      const s = await make()
      await s.put("k", "v")
      await s.delete("k")
      expect(await s.get("k")).toBeNull()
      await s.delete("k") // no throw
    })

    test("overwrite replaces the bytes", async () => {
      const s = await make()
      await s.put("k", "one")
      await s.put("k", "two")
      expect(decode(present(await s.get("k")).body)).toBe("two")
    })

    test("list returns keys filtered by prefix + capped by limit", async () => {
      const s = await make()
      await s.put("a/1", "x")
      await s.put("a/2", "x")
      await s.put("b/1", "x")
      expect([...(await s.list())].sort()).toEqual(["a/1", "a/2", "b/1"])
      expect([...(await s.list({ prefix: "a/" }))].sort()).toEqual(["a/1", "a/2"])
      expect((await s.list({ limit: 1 })).length).toBe(1)
    })

    test("rejects unsafe keys (traversal)", async () => {
      const s = await make()
      await expect(s.put("../escape", "x")).rejects.toThrow()
    })

    test("head, putStream, and getStream round-trip bytes and metadata", async () => {
      const s = await make()
      expect(await s.head("missing")).toBeNull()
      expect(await s.getStream("missing")).toBeNull()
      const chunks = [new TextEncoder().encode("hello "), new TextEncoder().encode("stream")]
      const input = new ReadableStream<Uint8Array>({
        start(controller) {
          for (const chunk of chunks) controller.enqueue(chunk)
          controller.close()
        },
      })
      await s.putStream("streamed/data.txt", input, {
        contentType: "text/plain",
        metadata: { mode: "stream" },
      })
      const meta = present(await s.head("streamed/data.txt"))
      expect(meta.size).toBe(12)
      expect(meta.contentType).toBe("text/plain")
      expect(meta.metadata).toEqual({ mode: "stream" })

      const streamed = present(await s.getStream("streamed/data.txt"))
      expect(streamed.size).toBe(12)
      expect(streamed.contentType).toBe("text/plain")
      expect(streamed.metadata).toEqual({ mode: "stream" })
      const text = await new Response(streamed.body).text()
      expect(text).toBe("hello stream")
    })
  })
}

describe("contentType + metadata", () => {
  test("Memory + R2 round-trip contentType and metadata", async () => {
    for (const s of [new MemoryStorage(), new R2Storage(new FakeR2())] as StorageAdapter[]) {
      await s.put("k", "x", { contentType: "image/png", metadata: { owner: "u1" } })
      const object = present(await s.get("k"))
      expect(object.contentType).toBe("image/png")
      expect(object.metadata).toEqual({ owner: "u1" })
    }
  })

  test("File persists explicit contentType + metadata", async () => {
    const s = await freshFileStorage()
    await s.put("photo.png", "x", { contentType: "image/custom", metadata: { a: "b" } })
    const object = present(await s.get("photo.png"))
    expect(object.contentType).toBe("image/custom")
    expect(object.metadata).toEqual({ a: "b" })
    expect(await s.list()).toEqual(["photo.png"])
  })

  test("File clears stale sidecar metadata on overwrite without options", async () => {
    const s = await freshFileStorage()
    await s.put("photo.png", "x", { contentType: "image/custom", metadata: { a: "b" } })
    await s.put("photo.png", "y")
    const object = present(await s.get("photo.png"))
    expect(object.contentType).toBe("image/png")
    expect(object.metadata).toBeUndefined()
  })
})

describe("FileStorage filesystem containment", () => {
  test("rejects a key whose existing path crosses a symlink outside the storage root", async () => {
    const root = await mkdtemp(join(tmpdir(), "nifra-storage-root-"))
    const outside = await mkdtemp(join(tmpdir(), "nifra-storage-outside-"))
    tmpDirs.push(root, `${root}.nifra-metadata`, `${root}.nifra-state`, outside)
    await symlink(outside, join(root, "escape"), "dir")

    const storage = new FileStorage(root)
    await expect(storage.put("escape/pwn.txt", "owned")).rejects.toBeInstanceOf(StorageKeyError)
    await expect(readFile(join(outside, "pwn.txt"))).rejects.toMatchObject({ code: "ENOENT" })
  })

  test("rejects a final-component symlink without truncating its target", async () => {
    const root = await mkdtemp(join(tmpdir(), "nifra-storage-root-"))
    const outside = await mkdtemp(join(tmpdir(), "nifra-storage-outside-"))
    tmpDirs.push(root, `${root}.nifra-metadata`, `${root}.nifra-state`, outside)
    const target = join(outside, "protected.txt")
    await writeFile(target, "keep me")
    await symlink(target, join(root, "object.txt"), "file")

    const storage = new FileStorage(root)
    await expect(storage.put("object.txt", "overwritten")).rejects.toBeInstanceOf(StorageKeyError)
    expect(await readFile(target, "utf8")).toBe("keep me")
  })

  test("read, existence and delete never follow a final-component symlink", async () => {
    const root = await mkdtemp(join(tmpdir(), "nifra-storage-root-"))
    const outside = await mkdtemp(join(tmpdir(), "nifra-storage-outside-"))
    tmpDirs.push(root, `${root}.nifra-metadata`, `${root}.nifra-state`, outside)
    const target = join(outside, "protected.txt")
    await writeFile(target, "keep me")
    await symlink(target, join(root, "object.txt"), "file")

    const storage = new FileStorage(root)
    await expect(storage.get("object.txt")).rejects.toBeInstanceOf(StorageKeyError)
    await expect(storage.exists("object.txt")).rejects.toBeInstanceOf(StorageKeyError)
    await expect(storage.delete("object.txt")).rejects.toBeInstanceOf(StorageKeyError)
    expect(await readFile(target, "utf8")).toBe("keep me")
  })

  test.skipIf(process.platform === "win32")(
    "rejects a storage tree writable by another local principal",
    async () => {
      const root = await mkdtemp(join(tmpdir(), "nifra-storage-root-"))
      tmpDirs.push(root, `${root}.nifra-metadata`, `${root}.nifra-state`)
      await writeFile(join(root, "object.txt"), "secret")
      await chmod(root, 0o777)

      const storage = new FileStorage(root)
      await expect(storage.get("object.txt")).rejects.toBeInstanceOf(StorageKeyError)
      await expect(storage.exists("object.txt")).rejects.toBeInstanceOf(StorageKeyError)
      await expect(storage.delete("object.txt")).rejects.toBeInstanceOf(StorageKeyError)
    },
  )

  test("a body is never served with another put's content type or metadata", async () => {
    const root = await mkdtemp(join(tmpdir(), "nifra-storage-generation-"))
    tmpDirs.push(root, `${root}.nifra-state`)
    const sidecar = join(`${root}.nifra-state`, "metadata", "object.txt")
    const first = new FileStorage(root)
    await first.put("object.txt", "A", { contentType: "text/a", metadata: { v: "a" } })
    const firstSidecar = await readFile(sidecar)
    // Exact IDs: an NTFS file ID passes 2^53, where two live files can round to one number.
    const { dev, ino } = await stat(join(root, "object.txt"), { bigint: true })
    expect(JSON.parse(firstSidecar.toString()).body).toEqual({ dev: String(dev), ino: String(ino) })
    // Another process's put lands its body, then the first put's sidecar lands after it.
    await new FileStorage(root).put("object.txt", "B", {
      contentType: "text/b",
      metadata: { v: "b" },
    })
    await writeFile(sidecar, firstSidecar)
    const read = await first.get("object.txt")
    expect(new TextDecoder().decode(read?.body)).toBe("B")
    expect(read?.metadata).toBeUndefined()
    expect(read?.contentType).toBe("text/plain")

    // Within one instance, puts to a key publish one at a time, so each body keeps its own sidecar.
    for (let round = 0; round < 10; round++) {
      await Promise.all(
        ["a", "b", "c"].map((v) =>
          first.put("object.txt", v, { contentType: `text/${v}`, metadata: { v } }),
        ),
      )
      const settled = await first.get("object.txt")
      const body = new TextDecoder().decode(settled?.body)
      expect({ type: settled?.contentType, v: settled?.metadata?.v }).toEqual({
        type: `text/${body}`,
        v: body,
      })
    }
  })

  test.skipIf(process.platform === "win32")(
    "a swapped ancestor never redirects a later operation into another tree",
    async () => {
      const base = await mkdtemp(join(tmpdir(), "nifra-storage-ancestor-"))
      tmpDirs.push(base)
      for (const tree of ["first", "second"])
        await mkdir(join(base, tree, "objects"), { recursive: true })
      await writeFile(join(base, "second", "objects", "object.txt"), "planted")
      await symlink(join(base, "first"), join(base, "current"), "dir")
      const storage = new FileStorage(join(base, "current", "objects"))
      await storage.put("object.txt", "mine")

      // The link above the root is repointed: the storage keeps working in the tree it resolved.
      await rm(join(base, "current"))
      await symlink(join(base, "second"), join(base, "current"), "dir")
      expect(new TextDecoder().decode((await storage.get("object.txt"))?.body)).toBe("mine")
      await storage.put("object.txt", "still mine")
      expect(await readFile(join(base, "second", "objects", "object.txt"), "utf8")).toBe("planted")

      // The resolved directory itself is renamed away and replaced: every operation fails closed.
      await rename(join(base, "first"), join(base, "moved"))
      await mkdir(join(base, "first", "objects"), { recursive: true })
      await expect(storage.get("object.txt")).rejects.toBeInstanceOf(StorageKeyError)
      await expect(storage.put("object.txt", "x")).rejects.toBeInstanceOf(StorageKeyError)
      await expect(storage.delete("object.txt")).rejects.toBeInstanceOf(StorageKeyError)
      expect(await readFile(join(base, "moved", "objects", "object.txt"), "utf8")).toBe(
        "still mine",
      )

      // The resolved directory is gone altogether: still refused, never re-resolved elsewhere.
      await rm(join(base, "first"), { recursive: true })
      await expect(storage.get("object.txt")).rejects.toBeInstanceOf(StorageKeyError)
    },
  )

  test("two instances putting one key at once both succeed, last writer wins", async () => {
    const dir = await mkdtemp(join(tmpdir(), "nifra-storage-race-"))
    tmpDirs.push(dir, `${dir}.nifra-state`)
    // A rename landing after this put's own is another writer's, not a link beneath the root.
    const { mixed, failed } = await racePuts(new FileStorage(dir), new FileStorage(dir), 200)
    expect({ mixed, failed }).toEqual({ mixed: 0, failed: [] })
  })

  test.skipIf(process.platform === "win32")(
    "a directory the first put creates above the root is pinned too",
    async () => {
      const base = await realpath(await mkdtemp(join(tmpdir(), "nifra-storage-created-")))
      tmpDirs.push(base)
      // `app` does not exist yet: the first put creates it beneath the pinned `base`.
      const storage = new FileStorage(join(base, "app", "uploads"))
      await storage.put("a.txt", "original")

      await rename(join(base, "app"), join(base, "app-moved"))
      await mkdir(join(base, "elsewhere", "uploads"), { recursive: true, mode: 0o755 })
      await writeFile(join(base, "elsewhere", "uploads", "a.txt"), "planted")
      await symlink(join(base, "elsewhere"), join(base, "app"), "dir")

      await expect(storage.put("b.txt", "redirected")).rejects.toBeInstanceOf(StorageKeyError)
      await expect(storage.get("a.txt")).rejects.toBeInstanceOf(StorageKeyError)
      expect(await stat(join(base, "elsewhere", "uploads", "b.txt")).catch(() => null)).toBeNull()
    },
  )

  test.skipIf(process.platform === "win32")(
    "a root that cannot be resolved yet is resolved again once it can be",
    async () => {
      const base = await mkdtemp(join(tmpdir(), "nifra-storage-unresolved-"))
      tmpDirs.push(base)
      // A link to itself: resolving it fails with ELOOP, which is not a missing directory.
      await symlink(join(base, "loop"), join(base, "loop"))
      const storage = new FileStorage(join(base, "loop", "objects"))
      await expect(storage.put("object.txt", "x")).rejects.toThrow()
      await rm(join(base, "loop"))
      await mkdir(join(base, "loop"))
      await storage.put("object.txt", "x")
      expect(await readFile(join(base, "loop", "objects", "object.txt"), "utf8")).toBe("x")
    },
  )

  test("a failed put leaves its key free for the next one", async () => {
    const base = await mkdtemp(join(tmpdir(), "nifra-storage-failed-put-"))
    tmpDirs.push(base)
    const storage = new FileStorage(join(base, "objects"))
    await storage.put("a", "file")
    // `a` is a file, so a body under `a/` cannot be written.
    await expect(storage.put("a/b", "nested")).rejects.toThrow()
    await storage.delete("a")
    await storage.put("a/b", "nested")
    expect(new TextDecoder().decode((await storage.get("a/b"))?.body)).toBe("nested")
  })

  test.skipIf(process.platform === "win32")(
    "delete rejects a root whose parent can be swapped by another local principal",
    async () => {
      const parent = await mkdtemp(join(tmpdir(), "nifra-storage-parent-"))
      const root = join(parent, "objects")
      tmpDirs.push(parent, `${root}.nifra-metadata`, `${root}.nifra-state`)
      await mkdir(root, { mode: 0o700 })
      await writeFile(join(root, "object.txt"), "secret")
      await chmod(parent, 0o777)

      const storage = new FileStorage(root)
      await expect(storage.delete("object.txt")).rejects.toBeInstanceOf(StorageKeyError)
      expect(await readFile(join(root, "object.txt"), "utf8")).toBe("secret")
    },
  )
})

describe("R2Storage listing", () => {
  test("list() follows the cursor past the 1000 keys one R2 call returns", async () => {
    const storage = new R2Storage(new FakeR2())
    for (let i = 0; i < 2500; i++) await storage.put(`tmp/${String(i).padStart(4, "0")}`, "x")
    expect(await storage.list({ prefix: "tmp/" })).toHaveLength(2500)
    expect(await storage.list({ prefix: "tmp/", limit: 1500 })).toHaveLength(1500)
    const first = await storage.listPage({ prefix: "tmp/", limit: 5000 })
    expect(first.keys).toHaveLength(1000)
    expect(first.cursor).toBeDefined()
  })
})

describe("FileStorage on an ordinary host", () => {
  test.skipIf(process.platform === "win32")(
    "works under umask 002: the directories it creates are never group-writable",
    async () => {
      const parent = await mkdtemp(join(tmpdir(), "nifra-storage-umask-"))
      const root = join(parent, "objects")
      tmpDirs.push(parent, `${root}.nifra-metadata`, `${root}.nifra-state`)
      const previous = process.umask(0o002)
      try {
        const storage = new FileStorage(root)
        await storage.put("avatars/u1.png", "x", { contentType: "image/png" })
        expect(new TextDecoder().decode((await storage.get("avatars/u1.png"))?.body)).toBe("x")
        expect((await stat(join(root, "avatars"))).mode & 0o777).toBe(0o755)
      } finally {
        process.umask(previous)
      }
    },
  )

  test.skipIf(process.platform === "win32")(
    "its bookkeeping beside the root is the owner's alone, while objects keep their usual mode",
    async () => {
      const parent = await mkdtemp(join(tmpdir(), "nifra-storage-private-"))
      tmpDirs.push(parent)
      const mode = async (path: string) => (await stat(path)).mode & 0o777
      const previous = process.umask(0o022)
      try {
        const fresh = join(parent, "fresh")
        await new FileStorage(fresh).put("record.txt", "PRIVATE", { metadata: { owner: "u1" } })
        // An earlier version left its bookkeeping open to every local user.
        const earlier = join(parent, "earlier")
        await mkdir(join(`${earlier}.nifra-state`, "metadata"), { recursive: true, mode: 0o755 })
        await new FileStorage(earlier).put("record.txt", "PRIVATE", { metadata: { owner: "u1" } })
        for (const root of [fresh, earlier]) {
          expect(await mode(`${root}.nifra-state`)).toBe(0o700)
          expect(await mode(join(root, "record.txt"))).toBe(0o644)
        }
      } finally {
        process.umask(previous)
      }
    },
  )

  test("a sidecar naming its body by content still describes only that content", async () => {
    const parent = await mkdtemp(join(tmpdir(), "nifra-storage-digest-"))
    tmpDirs.push(parent)
    const root = join(await realpath(parent), "objects")
    const storage = new FileStorage(root)
    await storage.put("doc.txt", "first")
    const body = join(root, "doc.txt")
    const { dev, ino } = await stat(body, { bigint: true })
    // As an earlier version wrote it for a body rewritten in place, whose inode never changed.
    const sidecar = join(`${root}.nifra-state`, "metadata", "doc.txt")
    await mkdir(dirname(sidecar), { recursive: true })
    await writeFile(
      sidecar,
      JSON.stringify({
        contentType: "text/x-first",
        body: {
          dev: String(dev),
          ino: String(ino),
          sha256: createHash("sha256").update("first").digest("base64"),
        },
      }),
    )
    expect((await storage.get("doc.txt"))?.contentType).toBe("text/x-first")
    await writeFile(body, "changed")
    expect((await storage.get("doc.txt"))?.contentType).toBe("text/plain")
  })

  test("a put its bookkeeping could not be set up for fails, and a later one tries again", async () => {
    const parent = await mkdtemp(join(tmpdir(), "nifra-storage-blocked-"))
    tmpDirs.push(parent)
    const root = join(parent, "objects")
    await writeFile(`${root}.nifra-state`, "not a directory")
    const storage = new FileStorage(root)
    await expect(storage.put("record.txt", "x")).rejects.toThrow()
    await rm(`${root}.nifra-state`)
    await storage.put("record.txt", "x")
    expect(new TextDecoder().decode((await storage.get("record.txt"))?.body)).toBe("x")
  })

  test.skipIf(process.platform === "win32")(
    "a group-writable directory it refuses is named, with the fix",
    async () => {
      const root = await mkdtemp(join(tmpdir(), "nifra-storage-root-"))
      tmpDirs.push(root, `${root}.nifra-metadata`, `${root}.nifra-state`)
      await chmod(root, 0o775)
      await expect(new FileStorage(root).get("a.txt")).rejects.toThrow(
        `${root} is group- or world-writable (chmod go-w removes that)`,
      )
    },
  )

  test("a directory under the root is a key prefix, not an object", async () => {
    const root = await mkdtemp(join(tmpdir(), "nifra-storage-root-"))
    tmpDirs.push(root, `${root}.nifra-metadata`, `${root}.nifra-state`)
    const storage = new FileStorage(root)
    await storage.put("private/secret.txt", "s")
    expect(await storage.exists("private")).toBe(false)
    expect(await storage.get("private")).toBeNull()
    await storage.delete("private")
    expect(await storage.exists("private/secret.txt")).toBe(true)
  })
})

describe("toBytes", () => {
  test("normalizes string, Uint8Array, and ArrayBuffer payloads", () => {
    expect(toBytes("hi")).toEqual(new TextEncoder().encode("hi"))
    const bytes = new Uint8Array([1, 2, 3])
    expect(toBytes(bytes)).toBe(bytes)
    const buffer = new Uint8Array([4, 5]).buffer
    expect(toBytes(buffer)).toEqual(new Uint8Array([4, 5]))
  })
})

describe("StorageKeyError", () => {
  test("carries a stable name and message for every unsafe-key class", () => {
    for (const key of ["", "/abs", "a\\b", "a\0b", "a/../b", "x".repeat(1025)]) {
      try {
        assertSafeKey(key)
        throw new Error(`expected ${JSON.stringify(key)} to be rejected`)
      } catch (error) {
        expect(error).toBeInstanceOf(StorageKeyError)
        expect((error as StorageKeyError).name).toBe("StorageKeyError")
      }
    }
  })
})

// MemoryStorage extended with every optional capability, so the conformance suite's capability
// checks execute against a real in-process implementation.
class CapableMemoryStorage extends MemoryStorage {
  async listPage(options: StorageListPageOptions = {}): Promise<StorageListPage> {
    const all = await this.list({
      ...(options.prefix !== undefined ? { prefix: options.prefix } : {}),
    })
    const start = options.cursor !== undefined ? Number(options.cursor) : 0
    const limit = options.limit ?? all.length
    const keys = all.slice(start, start + limit)
    const next = start + keys.length
    return { keys, ...(next < all.length ? { cursor: String(next) } : {}) }
  }

  async presign(
    key: string,
    operation: StoragePresignOperation,
    options: StoragePresignOptions = {},
  ): Promise<StoragePresignedUrl> {
    assertSafeKey(key)
    const ttl = options.expiresInSeconds ?? 300
    return {
      url: `https://signed.example/${operation}/${key}`,
      expiresAt: new Date(Date.now() + ttl * 1000),
    }
  }

  async copy(sourceKey: string, destinationKey: string): Promise<void> {
    assertSafeKey(sourceKey)
    assertSafeKey(destinationKey)
    const source = await this.get(sourceKey)
    if (source === null) throw new Error(`copy source ${sourceKey} missing`)
    await this.put(destinationKey, source.body, {
      ...(source.contentType !== undefined ? { contentType: source.contentType } : {}),
      ...(source.metadata !== undefined ? { metadata: source.metadata } : {}),
    })
  }

  async move(sourceKey: string, destinationKey: string): Promise<void> {
    await this.copy(sourceKey, destinationKey)
    await this.delete(sourceKey)
  }
}

describe("conformance - optional capabilities", () => {
  test("a fully-capable adapter passes the capability checks too", async () => {
    await assertStorageAdapterConformance({ createAdapter: () => new CapableMemoryStorage() })
  })

  test("a move that keeps the source fails conformance with a named check", async () => {
    class BrokenMove extends CapableMemoryStorage {
      override async move(sourceKey: string, destinationKey: string): Promise<void> {
        await this.copy(sourceKey, destinationKey) // forgets to delete the source
      }
    }
    try {
      await assertStorageAdapterConformance({ createAdapter: () => new BrokenMove() })
      throw new Error("expected conformance to fail")
    } catch (error) {
      expect(error).toBeInstanceOf(StorageAdapterConformanceError)
      expect((error as StorageAdapterConformanceError).check).toBe("move")
      expect((error as StorageAdapterConformanceError).name).toBe("StorageAdapterConformanceError")
    }
  })

  test("an adapter that refuses only a leading ../ fails key safety", async () => {
    class LeadingDotsOnly extends CapableMemoryStorage {
      override async presign(
        key: string,
        operation: StoragePresignOperation,
      ): Promise<StoragePresignedUrl> {
        if (key.startsWith("../")) throw new Error("unsafe key")
        return { url: `https://signed.example/${operation}/${key}` }
      }
    }
    await expect(
      assertStorageAdapterConformance({ createAdapter: () => new LeadingDotsOnly() }),
    ).rejects.toMatchObject({
      check: "key safety",
      message: expect.stringContaining(
        'presign accepted the unsafe key "nifra-conformance/../../escape"',
      ),
    })
  })

  test("an expired presign fails conformance", async () => {
    class ExpiredPresign extends CapableMemoryStorage {
      override async presign(
        key: string,
        operation: StoragePresignOperation,
      ): Promise<StoragePresignedUrl> {
        return { url: `https://signed.example/${operation}/${key}`, expiresAt: new Date(0) }
      }
    }
    try {
      await assertStorageAdapterConformance({ createAdapter: () => new ExpiredPresign() })
      throw new Error("expected conformance to fail")
    } catch (error) {
      expect(error).toBeInstanceOf(StorageAdapterConformanceError)
      expect((error as StorageAdapterConformanceError).check).toBe("presign")
    }
  })
})

test("FileStorage can replace an object after its streaming reader is cancelled", async () => {
  const storage = await freshFileStorage()
  await storage.put("doc", new Uint8Array(256 * 1024))
  const reader = present(await storage.getStream("doc")).body.getReader()
  const first = await reader.read()
  expect(first.done).toBe(false)
  expect(first.value?.byteLength).toBe(64 * 1024)
  await reader.cancel()
  reader.releaseLock()

  await storage.put("doc", "replacement")
  expect(decode(present(await storage.get("doc")).body)).toBe("replacement")
})

describe("FileStorage writes", () => {
  test("a put replaces the object whole, or preserves it when Windows locks replacement", async () => {
    const dir = await mkdtemp(join(tmpdir(), "nifra-storage-"))
    tmpDirs.push(dir, `${dir}.nifra-metadata`, `${dir}.nifra-state`)
    const storage = new FileStorage(dir)
    await storage.put("doc.txt", "first version")
    const reader = await open(join(dir, "doc.txt"), "r")
    try {
      if (process.platform === "win32") {
        // Bun's Windows file handles do not share delete access: replacing an open object must fail
        // without truncating it. Once the reader closes, the same put succeeds.
        await expect(storage.put("doc.txt", "second")).rejects.toMatchObject({ code: "EPERM" })
        expect(decode(present(await storage.get("doc.txt")).body)).toBe("first version")
      } else {
        await storage.put("doc.txt", "second")
      }
      expect(await reader.readFile({ encoding: "utf8" })).toBe("first version")
    } finally {
      await reader.close()
    }
    if (process.platform === "win32") await storage.put("doc.txt", "second")
    expect(decode(present(await storage.get("doc.txt")).body)).toBe("second")
    expect(await storage.list()).toEqual(["doc.txt"])
  })

  test("a key and a key under `<key>.json/` both keep their sidecars", async () => {
    const storage = await freshFileStorage()
    await storage.put("a", "1", { contentType: "text/plain" })
    await storage.put("a.json/x", "2", { contentType: "application/x-two" })
    expect(present(await storage.get("a")).contentType).toBe("text/plain")
    expect(present(await storage.get("a.json/x")).contentType).toBe("application/x-two")
  })

  test("a sidecar from an earlier version is read, and replaced by the next put", async () => {
    const dir = await mkdtemp(join(tmpdir(), "nifra-storage-"))
    tmpDirs.push(dir, `${dir}.nifra-metadata`, `${dir}.nifra-state`)
    const storage = new FileStorage(dir)
    await storage.put("old", "body")
    await mkdir(`${dir}.nifra-metadata`, { recursive: true, mode: 0o755 })
    await writeFile(
      `${dir}.nifra-metadata/old.json`,
      JSON.stringify({ contentType: "text/legacy" }),
    )
    expect(present(await storage.get("old")).contentType).toBe("text/legacy")
    await storage.put("old", "body")
    expect(present(await storage.get("old")).contentType).toBeUndefined()
    await expect(stat(`${dir}.nifra-metadata/old.json`)).rejects.toThrow()
  })

  test("an earlier version's sidecar file does not block a put under `<key>.json/`", async () => {
    const dir = await mkdtemp(join(tmpdir(), "nifra-storage-"))
    tmpDirs.push(dir, `${dir}.nifra-metadata`, `${dir}.nifra-state`)
    const storage = new FileStorage(dir)
    await storage.put("a", "body")
    await mkdir(`${dir}.nifra-metadata`, { recursive: true, mode: 0o755 })
    await writeFile(`${dir}.nifra-metadata/a.json`, JSON.stringify({ contentType: "text/legacy" }))
    await storage.put("a.json/x", "2", { contentType: "application/x-two" })
    expect(present(await storage.get("a")).contentType).toBe("text/legacy")
    expect(present(await storage.get("a.json/x")).contentType).toBe("application/x-two")
  })
})

describe("FileStorage list()", () => {
  test("a prefix and a limit give the first matching keys in key order", async () => {
    const storage = await freshFileStorage()
    for (const key of ["a.txt", "a/b", "a/c/d", "ab", "b/z", "avatars/u1.png", "avatars/u2.png"])
      await storage.put(key, "x")
    expect(await storage.list()).toEqual([
      "a.txt",
      "a/b",
      "a/c/d",
      "ab",
      "avatars/u1.png",
      "avatars/u2.png",
      "b/z",
    ])
    expect(await storage.list({ limit: 3 })).toEqual(["a.txt", "a/b", "a/c/d"])
    expect(await storage.list({ prefix: "a" })).toEqual([
      "a.txt",
      "a/b",
      "a/c/d",
      "ab",
      "avatars/u1.png",
      "avatars/u2.png",
    ])
    expect(await storage.list({ prefix: "a/" })).toEqual(["a/b", "a/c/d"])
    expect(await storage.list({ prefix: "avatars/u", limit: 1 })).toEqual(["avatars/u1.png"])
    expect(await storage.list({ prefix: "a/c/d" })).toEqual(["a/c/d"])
    expect(await storage.list({ prefix: "missing/x" })).toEqual([])
    expect(await storage.list({ prefix: "/a" })).toEqual([])
    expect(await storage.list({ prefix: "a//b" })).toEqual([])
    expect(await storage.list({ limit: 0 })).toEqual([])
  })

  // A directory with read but no search permission lists its names but fails every lstat inside it.
  // Its FIFO is the one entry a walk must stat to type, so a walk that strays into it throws. Root
  // ignores the permission, hence the uid skip.
  test.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "a walk never enters a directory outside the prefix or past the limit",
    async () => {
      const root = await mkdtemp(join(tmpdir(), "nifra-storage-"))
      tmpDirs.push(root, `${root}.nifra-metadata`, `${root}.nifra-state`)
      const storage = new FileStorage(root)
      for (const key of ["a/1", "a/2", "z/1"]) await storage.put(key, "x")
      const dir = join(root, "z")
      expect(Bun.spawnSync(["mkfifo", join(dir, "pipe")]).exitCode).toBe(0)
      expect(await storage.list({ prefix: "z/" })).toEqual(["z/1"]) // a FIFO is not a key
      await chmod(dir, 0o444)
      try {
        expect(await storage.list({ prefix: "a/" })).toEqual(["a/1", "a/2"])
        expect(await storage.list({ limit: 2 })).toEqual(["a/1", "a/2"])
        // The premise: a full walk does reach the directory and fails there.
        await expect(storage.list()).rejects.toThrow()
      } finally {
        await chmod(dir, 0o755)
      }
    },
  )
})
