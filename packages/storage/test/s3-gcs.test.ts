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
      if (method === "PATCH") {
        const existing = store.get(key)
        if (existing === undefined) return new Response("Not Found", { status: 404 })
        // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: Only the adapter's own PutOptions metadata is serialized into PATCH fixtures.
        const body = (await new Response(init?.body).json()) as {
          metadata?: Record<string, string>
        }
        if (body.metadata !== undefined) existing.metadata = body.metadata
        return Response.json({ name: key }, { status: 200 })
      }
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
        if (!String(url).endsWith("?alt=media")) return Response.json({ size: "1" })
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
})

test("cloud storage surfaces provider errors for each operation", async () => {
  const fetch: StorageFetch = async (url) => {
    const path = String(url)
    if (path.includes("gcs.local.test") && path.endsWith("/media-key"))
      return Response.json({ size: "0" })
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
