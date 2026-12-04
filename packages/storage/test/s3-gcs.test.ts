import { describe, expect, test } from "bun:test"
import type { StorageFetch } from "../src/http-storage.ts"
import {
  assertStorageAdapterConformance,
  GcsStorage,
  S3Storage,
  StorageKeyError,
} from "../src/index.ts"

const ENCODER = new TextEncoder()
const DECODER = new TextDecoder()

interface StoredBlob {
  body: Uint8Array
  contentType?: string
  metadata?: Record<string, string>
}

async function readBody(body: BodyInit | null | undefined): Promise<Uint8Array> {
  if (body == null) return new Uint8Array(0)
  return new Uint8Array(await new Response(body).arrayBuffer())
}

function escapeXml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;")
}

/** In-memory S3-compatible HTTP fake for testing SigV4, streaming, paging, copy/move, and presign. */
function createFakeS3Fetch(bucket: string): {
  readonly fetch: StorageFetch
  readonly requests: { method: string; url: string; headers: Headers }[]
} {
  const store = new Map<string, StoredBlob>()
  const requests: { method: string; url: string; headers: Headers }[] = []

  const fakeFetch: StorageFetch = async (
    input: string | URL | Request,
    init?: RequestInit,
  ): Promise<Response> => {
    const url = new URL(
      typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
    )
    const method = (init?.method ?? "GET").toUpperCase()
    const headers = new Headers(init?.headers)
    requests.push({ method, url: url.href, headers })

    const auth = headers.get("authorization") ?? ""
    if (!auth.startsWith("AWS4-HMAC-SHA256 ")) {
      return new Response("Missing SigV4 auth", { status: 403 })
    }

    const prefixPath = `/${bucket}`
    const path = url.pathname.startsWith(prefixPath)
      ? url.pathname.slice(prefixPath.length)
      : url.pathname
    const key = decodeURIComponent(path.replace(/^\/+/, ""))

    if (method === "GET" && url.searchParams.get("list-type") === "2") {
      const prefix = url.searchParams.get("prefix") ?? ""
      const maxKeys = Number(url.searchParams.get("max-keys") ?? "1000")
      const token = url.searchParams.get("continuation-token")
      const all = [...store.keys()].filter((k) => k.startsWith(prefix)).sort()
      const start = token === null ? 0 : Number(token)
      const slice = all.slice(start, start + maxKeys)
      const truncated = start + maxKeys < all.length
      const xml = [
        '<?xml version="1.0" encoding="UTF-8"?>',
        "<ListBucketResult>",
        `<IsTruncated>${truncated ? "true" : "false"}</IsTruncated>`,
        ...(truncated ? [`<NextContinuationToken>${start + maxKeys}</NextContinuationToken>`] : []),
        ...slice.map((k) => `<Contents><Key>${escapeXml(k)}</Key></Contents>`),
        "</ListBucketResult>",
      ].join("")
      return new Response(xml, { status: 200, headers: { "content-type": "application/xml" } })
    }

    if (method === "PUT") {
      if (init?.body instanceof ReadableStream) return new Response(null, { status: 411 })
      const copySource = headers.get("x-amz-copy-source")
      if (copySource !== null) {
        const src = decodeURIComponent(copySource.replace(new RegExp(`^/${bucket}/`), ""))
        const existing = store.get(src)
        if (existing === undefined) return new Response("Not Found", { status: 404 })
        const clone: StoredBlob = { body: existing.body.slice() }
        if (existing.contentType !== undefined) clone.contentType = existing.contentType
        if (existing.metadata !== undefined) clone.metadata = { ...existing.metadata }
        store.set(key, clone)
        return new Response("<CopyObjectResult/>", { status: 200 })
      }
      const body = await readBody(init?.body)
      const entry: StoredBlob = { body }
      const ct = headers.get("content-type")
      if (ct !== null) entry.contentType = ct
      const meta: Record<string, string> = {}
      let hasMeta = false
      headers.forEach((v, k) => {
        if (k.toLowerCase().startsWith("x-amz-meta-")) {
          meta[k.toLowerCase().slice("x-amz-meta-".length)] = v
          hasMeta = true
        }
      })
      if (hasMeta) entry.metadata = meta
      store.set(key, entry)
      return new Response(null, { status: 200 })
    }

    if (method === "HEAD" || method === "GET") {
      const entry = store.get(key)
      if (entry === undefined) return new Response(null, { status: 404 })
      const resHeaders = new Headers()
      resHeaders.set("content-length", String(entry.body.byteLength))
      if (entry.contentType !== undefined) resHeaders.set("content-type", entry.contentType)
      if (entry.metadata !== undefined) {
        for (const [k, v] of Object.entries(entry.metadata)) {
          resHeaders.set(`x-amz-meta-${k}`, v)
        }
      }
      return new Response(method === "HEAD" ? null : entry.body.slice(), {
        status: 200,
        headers: resHeaders,
      })
    }

    if (method === "DELETE") {
      store.delete(key)
      return new Response(null, { status: 204 })
    }

    return new Response("Method Not Allowed", { status: 405 })
  }

  return { fetch: fakeFetch, requests }
}

/** In-memory GCS JSON API v1 HTTP fake. */
function createFakeGcsFetch(bucket: string): StorageFetch {
  const store = new Map<string, StoredBlob>()

  return async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(
      typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
    )
    const method = (init?.method ?? "GET").toUpperCase()
    const headers = new Headers(init?.headers)

    if (headers.get("authorization") !== "Bearer test-gcs-token") {
      return new Response("Unauthorized", { status: 401 })
    }

    const uploadPrefix = `/upload/storage/v1/b/${encodeURIComponent(bucket)}/o`
    if (method === "POST" && url.pathname === uploadPrefix) {
      const name = url.searchParams.get("name") ?? ""
      const body = await readBody(init?.body)
      const entry: StoredBlob = { body }
      const ct = headers.get("content-type")
      if (ct !== null) entry.contentType = ct
      if (url.searchParams.get("uploadType") === "multipart") {
        const boundary = ct?.split("boundary=")[1]
        const bytes = Buffer.from(body)
        const metadataStart = bytes.indexOf("\r\n\r\n") + 4
        const nextPart = bytes.indexOf(`\r\n--${boundary}\r\n`, metadataStart)
        const mediaStart = bytes.indexOf("\r\n\r\n", nextPart) + 4
        const mediaEnd = bytes.lastIndexOf(`\r\n--${boundary}--\r\n`)
        // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: This fixture decodes the adapter's own JSON multipart metadata.
        const fields = JSON.parse(bytes.subarray(metadataStart, nextPart).toString()) as {
          name: string
          contentType: string
          metadata: Record<string, string>
        }
        expect(fields.name).toBe(name)
        entry.contentType = fields.contentType
        entry.metadata = fields.metadata
        entry.body = bytes.subarray(mediaStart, mediaEnd)
      }
      store.set(name, entry)
      return Response.json({ name, size: String(body.byteLength) }, { status: 200 })
    }

    const objectsPrefix = `/storage/v1/b/${encodeURIComponent(bucket)}/o`
    if (method === "GET" && url.pathname === objectsPrefix) {
      const prefix = url.searchParams.get("prefix") ?? ""
      const maxResults = Number(url.searchParams.get("maxResults") ?? "1000")
      const pageToken = url.searchParams.get("pageToken")
      const all = [...store.keys()].filter((k) => k.startsWith(prefix)).sort()
      const start = pageToken === null ? 0 : Number(pageToken)
      const slice = all.slice(start, start + maxResults)
      const page: { items: { name: string }[]; nextPageToken?: string } = {
        items: slice.map((name) => ({ name })),
      }
      if (start + maxResults < all.length) page.nextPageToken = String(start + maxResults)
      return Response.json(page)
    }

    const copyMatch = new RegExp(
      `^/storage/v1/b/${encodeURIComponent(bucket)}/o/([^/]+)/copyTo/b/${encodeURIComponent(bucket)}/o/([^/]+)$`,
    ).exec(url.pathname)
    if (method === "POST" && copyMatch !== null) {
      const src = decodeURIComponent(copyMatch[1]!)
      const dst = decodeURIComponent(copyMatch[2]!)
      const existing = store.get(src)
      if (existing === undefined) return new Response("Not Found", { status: 404 })
      const clone: StoredBlob = { body: existing.body.slice() }
      if (existing.contentType !== undefined) clone.contentType = existing.contentType
      if (existing.metadata !== undefined) clone.metadata = { ...existing.metadata }
      store.set(dst, clone)
      return Response.json({ name: dst }, { status: 200 })
    }

    if (url.pathname.startsWith(`${objectsPrefix}/`)) {
      const key = decodeURIComponent(url.pathname.slice(`${objectsPrefix}/`.length))
      if (method === "DELETE") {
        store.delete(key)
        return new Response(null, { status: 204 })
      }
      if (method === "GET") {
        const existing = store.get(key)
        if (existing === undefined) return new Response("Not Found", { status: 404 })
        if (url.searchParams.get("alt") === "media") {
          const headers = new Headers({ "content-length": String(existing.body.byteLength) })
          if (existing.contentType !== undefined) headers.set("content-type", existing.contentType)
          return new Response(existing.body.slice(), { headers })
        }
        return Response.json({
          name: key,
          generation: "12",
          size: String(existing.body.byteLength),
          contentType: existing.contentType,
          metadata: existing.metadata,
        })
      }
    }

    return new Response("Not Found", { status: 404 })
  }
}

describe("S3Storage", () => {
  const makeS3 = (maxReadBytes?: number, now = () => new Date("2026-11-28T12:00:00.000Z")) => {
    const fake = createFakeS3Fetch("my-bucket")
    const opts: {
      bucket: string
      region: string
      accessKeyId: string
      secretAccessKey: string
      endpoint: string
      fetch: StorageFetch
      now: () => Date
      maxReadBytes?: number
    } = {
      bucket: "my-bucket",
      region: "us-east-1",
      accessKeyId: "test-s3-user",
      secretAccessKey: "test-s3-signing-key",
      endpoint: "https://s3.local.test",
      fetch: fake.fetch,
      now,
    }
    if (maxReadBytes !== undefined) opts.maxReadBytes = maxReadBytes
    return { storage: new S3Storage(opts), requests: fake.requests }
  }

  test("passes full StorageAdapter + capability conformance", async () => {
    await assertStorageAdapterConformance({
      createAdapter: () => makeS3(undefined, () => new Date()).storage,
    })
  })

  test("head, putStream, getStream, and presign work end to end", async () => {
    const { storage } = makeS3()
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(ENCODER.encode("hello "))
        controller.enqueue(ENCODER.encode("s3"))
        controller.close()
      },
    })
    await storage.putStream("docs/a.txt", stream, {
      contentType: "text/plain",
      metadata: { owner: "u1" },
    })

    const meta = await storage.head("docs/a.txt")
    expect(meta).toEqual({ size: 8, contentType: "text/plain", metadata: { owner: "u1" } })

    const out = await storage.getStream("docs/a.txt")
    expect(out?.size).toBe(8)
    expect(DECODER.decode(await new Response(out?.body).arrayBuffer())).toBe("hello s3")

    const signed = await storage.presign("docs/a.txt", "put", {
      expiresInSeconds: 300,
      contentType: "text/plain",
      contentLength: 8,
    })
    expect(signed.url).toContain("X-Amz-Algorithm=AWS4-HMAC-SHA256")
    expect(signed.url).toContain("X-Amz-Signature=")
    expect(signed.url).toContain("content-length%3Bcontent-type%3Bhost")
    expect(signed.expiresAt?.toISOString()).toBe("2026-11-28T12:05:00.000Z")
  })

  test("enforces maxReadBytes and key safety", async () => {
    const { storage } = makeS3(4)
    await storage.put("small", "1234")
    await storage.put("big", "12345")
    expect((await storage.get("small"))?.size).toBe(4)
    await expect(storage.get("big")).rejects.toThrow(RangeError)
    await expect(storage.head("../escape")).rejects.toBeInstanceOf(StorageKeyError)
  })

  test("signs session credentials and reserved characters on virtual-hosted endpoints", async () => {
    const storage = new S3Storage({
      bucket: "test-bucket",
      region: "us-east-1",
      accessKeyId: "test-s3-user",
      secretAccessKey: "test-s3-signing-key",
      sessionToken: "session+/=",
      fetch: async (url, init) => {
        expect(String(url)).toContain("test-bucket.s3.us-east-1.amazonaws.com")
        expect(new Headers(init?.headers).get("x-amz-security-token")).toBe("session+/=")
        return new Response(null, { status: 204 })
      },
    })
    const key = "docs/we're ready.txt"
    const signed = new URL((await storage.presign(key, "get")).url)
    expect(signed.pathname).toBe("/docs/we%27re%20ready.txt")
    expect(signed.searchParams.get("X-Amz-Security-Token")).toBe("session+/=")
    await expect(storage.presign(key, "get", { expiresInSeconds: 0 })).rejects.toThrow(RangeError)
    expect(await storage.get(key)).toMatchObject({ size: 0, body: new Uint8Array() })
    expect(await new Response((await storage.getStream(key))?.body).text()).toBe("")
  })

  test("keeps the source when CopyObject returns an embedded error", async () => {
    const methods: string[] = []
    const storage = new S3Storage({
      bucket: "test-bucket",
      region: "us-east-1",
      accessKeyId: "test-s3-user",
      secretAccessKey: "test-s3-signing-key",
      fetch: async (_url, init) => {
        methods.push(init?.method ?? "GET")
        if (init?.method === "HEAD")
          return new Response(null, { headers: { "content-length": "4" } })
        return new Response("<Error><Code>InternalError</Code></Error>")
      },
    })
    await expect(storage.move("source", "destination")).rejects.toThrow("copy(")
    expect(methods).toEqual(["HEAD", "PUT"])
  })

  test("streams copies of objects above the single-request copy limit", async () => {
    const methods: string[] = []
    const storage = new S3Storage({
      bucket: "test-bucket",
      region: "us-east-1",
      accessKeyId: "test-s3-user",
      secretAccessKey: "test-s3-signing-key",
      fetch: async (_url, init) => {
        const method = init?.method ?? "GET"
        methods.push(method)
        if (method === "HEAD") {
          return new Response(null, { headers: { "content-length": String(5 * 1024 ** 3 + 1) } })
        }
        if (method === "GET") {
          return new Response("fixture bytes", { headers: { "x-amz-meta-owner": "smoke" } })
        }
        const headers = new Headers(init?.headers)
        expect(headers.has("x-amz-copy-source")).toBe(false)
        expect(headers.get("x-amz-meta-owner")).toBe("smoke")
        expect(DECODER.decode(await readBody(init?.body))).toBe("fixture bytes")
        return new Response(null, { status: 204 })
      },
    })
    await storage.copy("source", "destination")
    expect(methods).toEqual(["HEAD", "GET", "PUT"])
  })

  test("sends sized multipart chunks and aborts if completion returns an error document", async () => {
    const partBytes = 5 * 1024 * 1024
    const calls: string[] = []
    const sizes: number[] = []
    const contents: string[] = []
    const fetchParts: StorageFetch = async (input, init) => {
      const query = new URL(input instanceof Request ? input.url : input).searchParams
      const method = init?.method ?? "GET"
      calls.push(method)
      if (query.has("uploads")) return new Response("<UploadId>test&amp;id</UploadId>")
      expect(query.get("uploadId")).toBe("test&id")
      if (method === "PUT") {
        const body = await readBody(init?.body)
        sizes.push(body.byteLength)
        expect(body[0]).toBe(7)
        return new Response(null, { headers: { etag: `"part-${query.get("partNumber")}"` } })
      }
      if (method === "POST") {
        contents.push(DECODER.decode(await readBody(init?.body)))
        return new Response("<Error><Code>InternalError</Code></Error>")
      }
      return new Response(null, { status: 204 })
    }
    const storage = new S3Storage({
      bucket: "test-bucket",
      region: "us-east-1",
      accessKeyId: "test-s3-user",
      secretAccessKey: "test-s3-signing-key",
      endpoint: "https://s3.local.test",
      fetch: fetchParts,
    })
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(partBytes + 3).fill(7))
        controller.close()
      },
    })
    await expect(storage.putStream("test", stream)).rejects.toThrow("multipart completion failed")
    expect(calls).toEqual(["POST", "PUT", "PUT", "POST", "DELETE"])
    expect(sizes).toEqual([partBytes, 3])
    expect(contents[0]).toContain('<PartNumber>2</PartNumber><ETag>"part-2"</ETag>')
  })
})

describe("GcsStorage", () => {
  const makeGcs = (maxReadBytes?: number) => {
    const opts: {
      bucket: string
      accessToken: () => Promise<string>
      endpoint: string
      fetch: StorageFetch
      maxReadBytes?: number
    } = {
      bucket: "gcs-bucket",
      accessToken: async () => "test-gcs-token",
      endpoint: "https://gcs.local.test",
      fetch: createFakeGcsFetch("gcs-bucket"),
    }
    if (maxReadBytes !== undefined) opts.maxReadBytes = maxReadBytes
    return new GcsStorage(opts)
  }

  test("passes full StorageAdapter + paging + copy/move conformance", async () => {
    await assertStorageAdapterConformance({
      createAdapter: () => makeGcs(),
    })
  })

  test("head, putStream, getStream, and maxReadBytes work end to end", async () => {
    const storage = makeGcs(10)
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(ENCODER.encode("hello "))
        controller.enqueue(ENCODER.encode("gcs"))
        controller.close()
      },
    })
    await storage.putStream("files/g.txt", stream, {
      contentType: "text/plain",
      metadata: { env: "prod" },
    })

    expect(await storage.head("files/g.txt")).toEqual({
      size: 9,
      contentType: "text/plain",
      metadata: { env: "prod" },
    })
    const out = await storage.getStream("files/g.txt")
    expect(DECODER.decode(await new Response(out?.body).arrayBuffer())).toBe("hello gcs")

    await storage.put("files/too-big.txt", "01234567890")
    await expect(storage.get("files/too-big.txt")).rejects.toThrow(RangeError)
    await expect(storage.head("../escape")).rejects.toBeInstanceOf(StorageKeyError)
  })

  test("bounds media bytes even when the metadata understates the size", async () => {
    let canceled = false
    const storage = new GcsStorage({
      bucket: "test-bucket",
      accessToken: "test-gcs-token",
      endpoint: "https://gcs.local.test///",
      maxReadBytes: 2,
      fetch: async (url, init) => {
        expect(new Headers(init?.headers).get("authorization")).toBe("Bearer test-gcs-token")
        const params = new URL(String(url)).searchParams
        if (params.get("alt") !== "media") return Response.json({ size: "1", generation: "19" })
        expect(params.get("generation")).toBe("19")
        return new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(ENCODER.encode("oversized"))
            },
            cancel() {
              canceled = true
            },
          }),
        )
      },
    })
    await expect(storage.get("test/key")).rejects.toThrow(RangeError)
    expect(canceled).toBe(true)
  })

  test("saves metadata with buffered bytes and preserves an object on a same-key move", async () => {
    const storage = makeGcs()
    await storage.put("files/a", "bytes", {
      contentType: "text/plain",
      metadata: { owner: "alice" },
    })
    await storage.move("files/a", "files/a")
    expect(await storage.get("files/a")).toMatchObject({
      body: ENCODER.encode("bytes"),
      contentType: "text/plain",
      metadata: { owner: "alice" },
    })
  })

  /** Metadata answers in turn (`null` is a 404); media exists only for `live`. */
  function racingGcs(generations: readonly (string | null)[], live: string): GcsStorage {
    let reads = 0
    return new GcsStorage({
      bucket: "test-bucket",
      accessToken: "test-gcs-token",
      endpoint: "https://gcs.local.test",
      fetch: async (url) => {
        const params = new URL(String(url)).searchParams
        if (params.get("alt") !== "media") {
          const generation = generations[Math.min(reads++, generations.length - 1)] ?? null
          if (generation === null) return new Response(null, { status: 404 })
          return Response.json({ size: "5", generation })
        }
        return params.get("generation") === live
          ? new Response("fresh")
          : new Response(null, { status: 404 })
      },
    })
  }

  test("reads the new generation when an overwrite retires the one it described", async () => {
    const buffered = await racingGcs(["1", "9007199254740993"], "9007199254740993").get("key")
    expect(buffered?.body).toEqual(ENCODER.encode("fresh"))
    const streamed = await racingGcs(["1", "2"], "2").getStream("key")
    expect(await new Response(streamed?.body).text()).toBe("fresh")
  })

  test("returns missing only when the object is deleted during a read", async () => {
    expect(await racingGcs(["1", null], "none").get("key")).toBeNull()
    expect(await racingGcs(["1", null], "none").getStream("key")).toBeNull()
  })

  test("fails rather than reporting missing when every generation is retired", async () => {
    await expect(racingGcs(["1"], "none").get("key")).rejects.toThrow("HTTP 404")
    await expect(racingGcs(["1"], "none").getStream("key")).rejects.toThrow("HTTP 404")
  })

  test("cancels discarded upload, copy, and error response bodies", async () => {
    let canceled = 0
    const storage = new GcsStorage({
      bucket: "test-bucket",
      accessToken: "test-gcs-token",
      fetch: async (_url, init) =>
        new Response(
          new ReadableStream({
            cancel() {
              canceled++
            },
          }),
          { status: init?.method === "POST" ? 200 : 503 },
        ),
    })
    await storage.put("source", "bytes")
    await storage.copy("source", "destination")
    await expect(storage.head("source")).rejects.toThrow("HTTP 503")
    expect(canceled).toBe(3)
  })
})

test("cloud storage surfaces provider errors for each operation", async () => {
  const fetch: StorageFetch = async (url) => {
    const path = String(url)
    if (path.includes("gcs.local.test") && path.endsWith("/media-key"))
      return Response.json({ size: "0", generation: "3" })
    return new Response(null, { status: 503 })
  }
  const gcs = new GcsStorage({
    bucket: "test-bucket",
    accessToken: "test-gcs-token",
    endpoint: "https://gcs.local.test",
    fetch,
  })
  const s3 = new S3Storage({
    bucket: "test-bucket",
    region: "us-east-1",
    accessKeyId: "test-s3-user",
    secretAccessKey: "test-s3-signing-key",
    fetch,
  })
  for (const storage of [gcs, s3]) {
    await expect(storage.put("key", "data")).rejects.toThrow("HTTP 503")
    await expect(storage.head("key")).rejects.toThrow("HTTP 503")
    await expect(storage.get("media-key")).rejects.toThrow("HTTP 503")
    await expect(storage.getStream("media-key")).rejects.toThrow("HTTP 503")
    await expect(storage.delete("key")).rejects.toThrow("HTTP 503")
    await expect(storage.list()).rejects.toThrow("HTTP 503")
    await expect(storage.move("key", "destination")).rejects.toThrow("HTTP 503")
  }
})

function recordingS3(options: { endpoint?: string; forcePathStyle?: boolean; bucket?: string }) {
  const seen: { url: string; authorization: string }[] = []
  const storage = new S3Storage({
    region: "us-east-1",
    accessKeyId: "test-s3-user",
    secretAccessKey: "test-s3-signing-key",
    now: () => new Date("2026-01-01T00:00:00Z"),
    fetch: async (url, init) => {
      const authorization = new Headers(init?.headers).get("authorization") ?? ""
      seen.push({ url: String(url), authorization })
      return new Response(null)
    },
    ...options,
    bucket: options.bucket ?? "test-bucket",
  })
  return { storage, seen }
}

test("S3 signs header values with runs of spaces collapsed, as the server canonicalizes them", async () => {
  const { storage, seen } = recordingS3({})
  await storage.put("key", "data", { metadata: { note: "a b" } })
  await storage.put("key", "data", { metadata: { note: "a    b" } })
  expect(seen[1]?.authorization).toBe(seen[0]?.authorization ?? "")
  const single = await storage.presign("key", "put", { contentType: "text/plain; a=b" })
  const double = await storage.presign("key", "put", { contentType: "text/plain;  a=b" })
  expect(double.url).toBe(single.url)
})

test("S3 virtual-host addressing keeps the bucket on a custom endpoint", async () => {
  for (const endpoint of ["https://s3.example.test", "https://test-bucket.s3.example.test"]) {
    const { storage, seen } = recordingS3({ endpoint, forcePathStyle: false })
    await storage.head("key")
    expect(seen[0]?.url).toBe("https://test-bucket.s3.example.test/key")
  }
  expect(() => recordingS3({ endpoint: "http://127.0.0.1:9000", forcePathStyle: false })).toThrow(
    "forcePathStyle",
  )
})

test("S3 uses path-style URLs by default for a dotted bucket, whose host AWS cannot certify", async () => {
  for (const [options, url] of [
    [{}, "https://s3.us-east-1.amazonaws.com/assets.example/key"],
    [{ forcePathStyle: false }, "https://assets.example.s3.us-east-1.amazonaws.com/key"],
    [{ bucket: "assets" }, "https://assets.s3.us-east-1.amazonaws.com/key"],
  ] as const) {
    const { storage, seen } = recordingS3({ bucket: "assets.example", ...options })
    await storage.head("key")
    expect(seen[0]?.url).toBe(url)
  }
})
