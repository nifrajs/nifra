/**
 * S3-compatible {@link StorageAdapter} - dependency-free AWS Signature Version 4 client over `fetch`.
 * Works across Bun, Node, Deno, Cloudflare Workers, and Vercel Edge with AWS S3, Cloudflare R2 (S3
 * endpoint), MinIO, Tigris, and other S3-compatible stores.
 */
import { assertSafeKey } from "./key.ts"
import {
  type ListOptions,
  type MovableStorageAdapter,
  type PagedStorageAdapter,
  type PresignableStorageAdapter,
  type PutOptions,
  type StorageData,
  type StorageListPage,
  type StorageListPageOptions,
  type StorageObject,
  type StorageObjectMetadata,
  type StoragePresignedUrl,
  type StoragePresignOperation,
  type StoragePresignOptions,
  type StorageStreamObject,
  type StreamableStorageAdapter,
  toBytes,
} from "./types.ts"

export interface S3StorageOptions {
  readonly bucket: string
  readonly region: string
  readonly accessKeyId: string
  readonly secretAccessKey: string
  readonly sessionToken?: string
  /** Custom S3-compatible endpoint (e.g. MinIO, R2 S3, Tigris). Defaults to AWS S3 regional URL. */
  readonly endpoint?: string
  /** Use path-style URLs (`<endpoint>/<bucket>/<key>`). Defaults to `true` when `endpoint` is set. */
  readonly forcePathStyle?: boolean
  /** Maximum bytes buffered by `get()`. Default 16 MiB. */
  readonly maxReadBytes?: number
  /** Injectable fetch implementation (defaults to global `fetch`). */
  readonly fetch?: typeof fetch
  /** Injectable clock for deterministic SigV4 signing in tests. */
  readonly now?: () => Date
}

const ENCODER = new TextEncoder()
const S3_PAGE = 1000
const UNSIGNED_PAYLOAD = "UNSIGNED-PAYLOAD"
const S3_PART_BYTES = 5 * 1024 * 1024
const S3_MAX_PARTS = 10_000

function toHex(bytes: Uint8Array): string {
  let out = ""
  for (let i = 0; i < bytes.byteLength; i++) {
    out += (bytes[i] ?? 0).toString(16).padStart(2, "0")
  }
  return out
}

async function sha256Hex(data: Uint8Array | string): Promise<string> {
  const bytes = typeof data === "string" ? ENCODER.encode(data) : new Uint8Array(data)
  const digest = await crypto.subtle.digest("SHA-256", bytes)
  return toHex(new Uint8Array(digest))
}

async function hmacSha256(key: Uint8Array, message: string): Promise<Uint8Array> {
  const cryptoKey = await crypto.subtle.importKey(
    "raw",
    new Uint8Array(key),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  )
  const sig = await crypto.subtle.sign("HMAC", cryptoKey, ENCODER.encode(message))
  return new Uint8Array(sig)
}

async function signingKey(
  secretAccessKey: string,
  dateStamp: string,
  region: string,
): Promise<Uint8Array> {
  const kDate = await hmacSha256(ENCODER.encode(`AWS4${secretAccessKey}`), dateStamp)
  const kRegion = await hmacSha256(kDate, region)
  const kService = await hmacSha256(kRegion, "s3")
  return hmacSha256(kService, "aws4_request")
}

function encodeRfc3986(value: string): string {
  return encodeURIComponent(value).replace(
    /[!'()*]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`,
  )
}

function encodeKeyPath(key: string): string {
  return key.split("/").map(encodeRfc3986).join("/")
}

function formatAmzDate(date: Date): { readonly amzDate: string; readonly dateStamp: string } {
  const iso = date.toISOString().replace(/[:-]|\.\d{3}/g, "")
  return { amzDate: iso, dateStamp: iso.slice(0, 8) }
}

function canonicalQuery(params: ReadonlyArray<readonly [string, string]>): string {
  return [...params]
    .map(([k, v]) => [encodeRfc3986(k), encodeRfc3986(v)] as const)
    .sort((a, b) =>
      a[0] === b[0] ? (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0) : a[0] < b[0] ? -1 : 1,
    )
    .map(([k, v]) => `${k}=${v}`)
    .join("&")
}

function decodeXmlEntities(text: string): string {
  return text
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'")
    .replaceAll("&amp;", "&")
}

function parseListXml(xml: string): StorageListPage {
  const keys: string[] = []
  const keyPattern = /<Contents>[\s\S]*?<Key>([\s\S]*?)<\/Key>[\s\S]*?<\/Contents>/g
  for (const match of xml.matchAll(keyPattern)) {
    const raw = match[1]
    if (raw !== undefined) keys.push(decodeXmlEntities(raw))
  }
  const truncated = /<IsTruncated>\s*true\s*<\/IsTruncated>/i.test(xml)
  const tokenMatch = /<NextContinuationToken>([\s\S]*?)<\/NextContinuationToken>/.exec(xml)
  const page: { keys: readonly string[]; cursor?: string } = { keys }
  if (truncated && tokenMatch?.[1] !== undefined) {
    page.cursor = decodeXmlEntities(tokenMatch[1])
  }
  return page
}

function extractMetadata(headers: Headers): StorageObjectMetadata {
  const rawLength = headers.get("content-length")
  const parsedLength = rawLength === null ? 0 : Number(rawLength)
  const size = Number.isSafeInteger(parsedLength) && parsedLength >= 0 ? parsedLength : 0
  const contentType = headers.get("content-type")
  const metadata: Record<string, string> = {}
  let hasMeta = false
  headers.forEach((value, name) => {
    const lower = name.toLowerCase()
    if (lower.startsWith("x-amz-meta-")) {
      metadata[lower.slice("x-amz-meta-".length)] = value
      hasMeta = true
    }
  })
  const result: {
    size: number
    contentType?: string
    metadata?: Readonly<Record<string, string>>
  } = { size }
  if (contentType !== null && contentType !== "") result.contentType = contentType
  if (hasMeta) result.metadata = metadata
  return result
}

async function readBoundedStream(
  stream: ReadableStream<Uint8Array>,
  maxBytes: number,
): Promise<Uint8Array> {
  const reader = stream.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > maxBytes) {
        await reader.cancel().catch(() => {})
        throw new RangeError("S3Storage object exceeds maxReadBytes")
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  const merged = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    merged.set(chunk, offset)
    offset += chunk.byteLength
  }
  return merged
}

async function* uploadParts(stream: ReadableStream<Uint8Array>): AsyncGenerator<Uint8Array> {
  const reader = stream.getReader()
  const part = new Uint8Array(S3_PART_BYTES)
  let used = 0
  let finished = false
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) {
        finished = true
        break
      }
      for (let offset = 0; offset < value.byteLength; ) {
        const length = Math.min(part.byteLength - used, value.byteLength - offset)
        part.set(value.subarray(offset, offset + length), used)
        offset += length
        used += length
        if (used === part.byteLength) {
          yield part
          used = 0
        }
      }
    }
    if (used > 0) yield part.subarray(0, used)
  } finally {
    if (!finished) {
      // A slow source must not delay aborting the multipart upload.
      void reader.cancel().catch(() => {})
    }
    reader.releaseLock()
  }
}

export class S3Storage
  implements
    StreamableStorageAdapter,
    PagedStorageAdapter,
    MovableStorageAdapter,
    PresignableStorageAdapter
{
  private readonly bucket: string
  private readonly region: string
  private readonly accessKeyId: string
  private readonly secretAccessKey: string
  private readonly sessionToken: string | undefined
  private readonly endpoint: URL
  private readonly forcePathStyle: boolean
  private readonly maxReadBytes: number
  private readonly fetchImpl: typeof fetch
  private readonly now: () => Date

  constructor(options: S3StorageOptions) {
    if (!options.bucket) throw new Error("S3Storage requires a non-empty bucket")
    if (!options.region) throw new Error("S3Storage requires a non-empty region")
    if (!options.accessKeyId || !options.secretAccessKey) {
      throw new Error("S3Storage requires accessKeyId and secretAccessKey")
    }
    this.bucket = options.bucket
    this.region = options.region
    this.accessKeyId = options.accessKeyId
    this.secretAccessKey = options.secretAccessKey
    this.sessionToken = options.sessionToken
    this.forcePathStyle = options.forcePathStyle ?? options.endpoint !== undefined
    const rawEndpoint =
      options.endpoint ??
      (this.forcePathStyle
        ? `https://s3.${options.region}.amazonaws.com`
        : `https://${options.bucket}.s3.${options.region}.amazonaws.com`)
    this.endpoint = new URL(rawEndpoint)
    this.maxReadBytes = options.maxReadBytes ?? 16 * 1024 * 1024
    if (!Number.isSafeInteger(this.maxReadBytes) || this.maxReadBytes < 0) {
      throw new RangeError("S3Storage maxReadBytes must be a non-negative safe integer")
    }
    this.fetchImpl = options.fetch ?? globalThis.fetch
    this.now = options.now ?? (() => new Date())
  }

  private buildUrl(
    key?: string,
    query?: ReadonlyArray<readonly [string, string]>,
  ): {
    readonly url: string
    readonly host: string
    readonly canonicalUri: string
    readonly canonicalQueryString: string
  } {
    const basePath = this.endpoint.pathname.replace(/\/+$/, "")
    const bucketPart = this.forcePathStyle ? `/${encodeRfc3986(this.bucket)}` : ""
    const keyPart = key !== undefined ? `/${encodeKeyPath(key)}` : "/"
    const canonicalUri = `${basePath}${bucketPart}${keyPart}`.replace(/\/{2,}/g, "/")
    const canonicalQueryString =
      query !== undefined && query.length > 0 ? canonicalQuery(query) : ""
    const url = `${this.endpoint.origin}${canonicalUri}${canonicalQueryString ? `?${canonicalQueryString}` : ""}`
    return { url, host: this.endpoint.host, canonicalUri, canonicalQueryString }
  }

  private async signedFetch(
    method: string,
    key: string | undefined,
    options: {
      readonly query?: ReadonlyArray<readonly [string, string]>
      readonly headers?: Readonly<Record<string, string>>
      readonly body?: Uint8Array
    } = {},
  ): Promise<Response> {
    const { url, host, canonicalUri, canonicalQueryString } = this.buildUrl(key, options.query)
    const { amzDate, dateStamp } = formatAmzDate(this.now())
    const payloadHash = await sha256Hex(options.body ?? "")

    const headerMap = new Map<string, string>()
    headerMap.set("host", host)
    headerMap.set("x-amz-content-sha256", payloadHash)
    headerMap.set("x-amz-date", amzDate)
    if (this.sessionToken !== undefined) headerMap.set("x-amz-security-token", this.sessionToken)
    if (options.headers !== undefined) {
      for (const [k, v] of Object.entries(options.headers)) {
        headerMap.set(k.toLowerCase(), v.trim())
      }
    }

    const sortedNames = [...headerMap.keys()].sort()
    const canonicalHeaders = `${sortedNames.map((n) => `${n}:${headerMap.get(n)}`).join("\n")}\n`
    const signedHeaders = sortedNames.join(";")
    const canonicalRequest = [
      method,
      canonicalUri,
      canonicalQueryString,
      canonicalHeaders,
      signedHeaders,
      payloadHash,
    ].join("\n")

    const scope = `${dateStamp}/${this.region}/s3/aws4_request`
    const stringToSign = [
      "AWS4-HMAC-SHA256",
      amzDate,
      scope,
      await sha256Hex(canonicalRequest),
    ].join("\n")
    const keyBytes = await signingKey(this.secretAccessKey, dateStamp, this.region)
    const signature = toHex(await hmacSha256(keyBytes, stringToSign))
    const authorization = `AWS4-HMAC-SHA256 Credential=${this.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`

    const reqHeaders = new Headers()
    for (const [k, v] of headerMap) {
      if (k !== "host") reqHeaders.set(k, v)
    }
    reqHeaders.set("authorization", authorization)

    const init: RequestInit = {
      method,
      headers: reqHeaders,
    }
    if (options.body !== undefined) init.body = options.body.slice().buffer
    return this.fetchImpl(url, init)
  }

  private putHeaders(options: PutOptions): Record<string, string> {
    const headers: Record<string, string> = {}
    if (options.contentType !== undefined) headers["content-type"] = options.contentType
    if (options.metadata !== undefined) {
      for (const [k, v] of Object.entries(options.metadata)) {
        headers[`x-amz-meta-${k.toLowerCase()}`] = v
      }
    }
    return headers
  }

  async put(key: string, data: StorageData, options: PutOptions = {}): Promise<void> {
    assertSafeKey(key)
    const response = await this.signedFetch("PUT", key, {
      headers: this.putHeaders(options),
      body: toBytes(data),
    })
    if (!response.ok) {
      throw new Error(`S3Storage put(${key}) failed with HTTP ${response.status}`)
    }
  }

  /** Use 5 MiB parts for streams, up to S3's 10,000-part limit. */
  async putStream(
    key: string,
    stream: ReadableStream<Uint8Array>,
    options: PutOptions = {},
  ): Promise<void> {
    assertSafeKey(key)
    let uploadId: string | undefined
    const parts: string[] = []
    try {
      for await (const part of uploadParts(stream)) {
        if (uploadId === undefined) {
          // A short first part is the whole object, so one length-delimited PUT suffices.
          if (part.byteLength < S3_PART_BYTES) return await this.put(key, part, options)
          const started = await this.signedFetch("POST", key, {
            query: [["uploads", ""]],
            headers: this.putHeaders(options),
          })
          if (!started.ok)
            throw new Error(`S3Storage multipart initiation failed with HTTP ${started.status}`)
          const id = /<UploadId>([^<]+)<\/UploadId>/.exec(await started.text())?.[1]
          if (!id) throw new Error("S3Storage multipart initiation returned no upload ID")
          uploadId = decodeXmlEntities(id)
        }
        if (parts.length === S3_MAX_PARTS)
          throw new RangeError("S3Storage stream exceeds the multipart size limit")
        const number = parts.length + 1
        const response = await this.signedFetch("PUT", key, {
          query: [
            ["partNumber", String(number)],
            ["uploadId", uploadId],
          ],
          body: part,
        })
        const etag = response.headers.get("etag")
        if (!response.ok || !etag)
          throw new Error(`S3Storage upload part ${number} failed (HTTP ${response.status})`)
        const escapedTag = etag
          .replaceAll("&", "&amp;")
          .replaceAll("<", "&lt;")
          .replaceAll(">", "&gt;")
        parts.push(`<Part><PartNumber>${number}</PartNumber><ETag>${escapedTag}</ETag></Part>`)
      }
      if (uploadId === undefined) return await this.put(key, new Uint8Array(0), options)
      const completed = await this.signedFetch("POST", key, {
        query: [["uploadId", uploadId]],
        headers: { "content-type": "application/xml" },
        body: ENCODER.encode(
          `<CompleteMultipartUpload>${parts.join("")}</CompleteMultipartUpload>`,
        ),
      })
      // S3 can return an error document in a successful HTTP response.
      if (!completed.ok || !/<CompleteMultipartUploadResult[\s>]/.test(await completed.text()))
        throw new Error(`S3Storage multipart completion failed (HTTP ${completed.status})`)
    } catch (error) {
      if (uploadId !== undefined) {
        try {
          const aborted = await this.signedFetch("DELETE", key, { query: [["uploadId", uploadId]] })
          if (!aborted.ok && aborted.status !== 404)
            throw new Error(`S3Storage multipart abort failed with HTTP ${aborted.status}`)
        } catch (abortError) {
          throw new AggregateError(
            [error, abortError],
            "S3Storage multipart upload and abort failed",
          )
        }
      }
      throw error
    }
  }

  async get(key: string): Promise<StorageObject | null> {
    assertSafeKey(key)
    const response = await this.signedFetch("GET", key)
    if (response.status === 404) return null
    if (!response.ok) {
      throw new Error(`S3Storage get(${key}) failed with HTTP ${response.status}`)
    }
    const meta = extractMetadata(response.headers)
    if (meta.size > this.maxReadBytes) {
      await response.body?.cancel().catch(() => {})
      throw new RangeError("S3Storage object exceeds maxReadBytes")
    }
    const body =
      response.body !== null
        ? await readBoundedStream(response.body, this.maxReadBytes)
        : new Uint8Array(await response.arrayBuffer())
    if (body.byteLength > this.maxReadBytes) {
      throw new RangeError("S3Storage object exceeds maxReadBytes")
    }
    const result: {
      body: Uint8Array
      size: number
      contentType?: string
      metadata?: Readonly<Record<string, string>>
    } = { body, size: body.byteLength }
    if (meta.contentType !== undefined) result.contentType = meta.contentType
    if (meta.metadata !== undefined) result.metadata = meta.metadata
    return result
  }

  async head(key: string): Promise<StorageObjectMetadata | null> {
    assertSafeKey(key)
    const response = await this.signedFetch("HEAD", key)
    if (response.status === 404) return null
    if (!response.ok) {
      throw new Error(`S3Storage head(${key}) failed with HTTP ${response.status}`)
    }
    return extractMetadata(response.headers)
  }

  async getStream(key: string): Promise<StorageStreamObject | null> {
    assertSafeKey(key)
    const response = await this.signedFetch("GET", key)
    if (response.status === 404) return null
    if (!response.ok) {
      throw new Error(`S3Storage getStream(${key}) failed with HTTP ${response.status}`)
    }
    const meta = extractMetadata(response.headers)
    let body: ReadableStream<Uint8Array>
    if (response.body !== null) {
      body = response.body
    } else {
      const bytes = new Uint8Array(await response.arrayBuffer())
      body = new ReadableStream<Uint8Array>({
        start(controller) {
          if (bytes.byteLength > 0) controller.enqueue(bytes)
          controller.close()
        },
      })
    }
    const result: {
      body: ReadableStream<Uint8Array>
      size: number
      contentType?: string
      metadata?: Readonly<Record<string, string>>
    } = { body, size: meta.size }
    if (meta.contentType !== undefined) result.contentType = meta.contentType
    if (meta.metadata !== undefined) result.metadata = meta.metadata
    return result
  }

  async delete(key: string): Promise<void> {
    assertSafeKey(key)
    const response = await this.signedFetch("DELETE", key)
    if (response.status === 404) return
    if (!response.ok) {
      throw new Error(`S3Storage delete(${key}) failed with HTTP ${response.status}`)
    }
  }

  async exists(key: string): Promise<boolean> {
    return (await this.head(key)) !== null
  }

  async list(options: ListOptions = {}): Promise<string[]> {
    const keys: string[] = []
    let cursor: string | undefined
    do {
      const pageOpts: { prefix?: string; limit?: number; cursor?: string } = {}
      if (options.prefix !== undefined) pageOpts.prefix = options.prefix
      if (options.limit !== undefined) pageOpts.limit = options.limit - keys.length
      if (cursor !== undefined) pageOpts.cursor = cursor
      const page = await this.listPage(pageOpts)
      keys.push(...page.keys)
      cursor = page.cursor
    } while (cursor !== undefined && (options.limit === undefined || keys.length < options.limit))
    return keys
  }

  async listPage(options: StorageListPageOptions = {}): Promise<StorageListPage> {
    const query: [string, string][] = [["list-type", "2"]]
    if (options.prefix !== undefined) query.push(["prefix", options.prefix])
    if (options.limit !== undefined) {
      query.push(["max-keys", String(Math.min(options.limit, S3_PAGE))])
    }
    if (options.cursor !== undefined) query.push(["continuation-token", options.cursor])
    const response = await this.signedFetch("GET", undefined, { query })
    if (!response.ok) {
      throw new Error(`S3Storage listPage() failed with HTTP ${response.status}`)
    }
    return parseListXml(await response.text())
  }

  async copy(sourceKey: string, destinationKey: string): Promise<void> {
    assertSafeKey(sourceKey)
    assertSafeKey(destinationKey)
    const copySource = `/${encodeRfc3986(this.bucket)}/${encodeKeyPath(sourceKey)}`
    const response = await this.signedFetch("PUT", destinationKey, {
      headers: { "x-amz-copy-source": copySource },
    })
    if (!response.ok) {
      throw new Error(
        `S3Storage copy(${sourceKey} -> ${destinationKey}) failed with HTTP ${response.status}`,
      )
    }
  }

  async move(sourceKey: string, destinationKey: string): Promise<void> {
    await this.copy(sourceKey, destinationKey)
    await this.delete(sourceKey)
  }

  async presign(
    key: string,
    operation: StoragePresignOperation,
    options: StoragePresignOptions = {},
  ): Promise<StoragePresignedUrl> {
    assertSafeKey(key)
    const expiresInSeconds = options.expiresInSeconds ?? 900
    if (
      !Number.isSafeInteger(expiresInSeconds) ||
      expiresInSeconds < 1 ||
      expiresInSeconds > 604_800
    ) {
      throw new RangeError(
        "S3Storage presign expiresInSeconds must be an integer between 1 and 604800",
      )
    }
    const now = this.now()
    const { amzDate, dateStamp } = formatAmzDate(now)
    const scope = `${dateStamp}/${this.region}/s3/aws4_request`
    const method = operation === "put" ? "PUT" : "GET"
    const { host, canonicalUri } = this.buildUrl(key)

    const signedHeaderMap = new Map<string, string>([["host", host]])
    if (operation === "put" && options.contentType !== undefined) {
      signedHeaderMap.set("content-type", options.contentType)
    }
    if (operation === "put" && options.contentLength !== undefined) {
      signedHeaderMap.set("content-length", String(options.contentLength))
    }
    const sortedNames = [...signedHeaderMap.keys()].sort()
    const signedHeaders = sortedNames.join(";")
    const canonicalHeaders = `${sortedNames.map((n) => `${n}:${signedHeaderMap.get(n)}`).join("\n")}\n`

    const query: [string, string][] = [
      ["X-Amz-Algorithm", "AWS4-HMAC-SHA256"],
      ["X-Amz-Credential", `${this.accessKeyId}/${scope}`],
      ["X-Amz-Date", amzDate],
      ["X-Amz-Expires", String(expiresInSeconds)],
      ["X-Amz-SignedHeaders", signedHeaders],
    ]
    if (this.sessionToken !== undefined) {
      query.push(["X-Amz-Security-Token", this.sessionToken])
    }
    const canonicalQueryString = canonicalQuery(query)
    const canonicalRequest = [
      method,
      canonicalUri,
      canonicalQueryString,
      canonicalHeaders,
      signedHeaders,
      UNSIGNED_PAYLOAD,
    ].join("\n")
    const stringToSign = [
      "AWS4-HMAC-SHA256",
      amzDate,
      scope,
      await sha256Hex(canonicalRequest),
    ].join("\n")
    const keyBytes = await signingKey(this.secretAccessKey, dateStamp, this.region)
    const signature = toHex(await hmacSha256(keyBytes, stringToSign))
    const url = `${this.endpoint.origin}${canonicalUri}?${canonicalQueryString}&X-Amz-Signature=${signature}`
    return {
      url,
      expiresAt: new Date(now.getTime() + expiresInSeconds * 1000),
    }
  }
}
