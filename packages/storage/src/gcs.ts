/**
 * Google Cloud Storage {@link StorageAdapter} - dependency-free GCS JSON API v1 client over `fetch`.
 * Works across Bun, Node, Deno, Cloudflare Workers, and Vercel Edge with a bearer token or token
 * provider callback, plus optional custom endpoints (e.g. fake-gcs-server in tests).
 */
import { assertSafeKey } from "./key.ts"
import {
  type ListOptions,
  type MovableStorageAdapter,
  type PagedStorageAdapter,
  type PutOptions,
  type StorageData,
  type StorageListPage,
  type StorageListPageOptions,
  type StorageObject,
  type StorageObjectMetadata,
  type StorageStreamObject,
  type StreamableStorageAdapter,
  toBytes,
} from "./types.ts"

export interface GcsStorageOptions {
  readonly bucket: string
  /** OAuth2 access token string or async provider returning a bearer token. */
  readonly accessToken: string | (() => string | Promise<string>)
  /** Custom API origin (e.g. local emulator). Defaults to `https://storage.googleapis.com`. */
  readonly endpoint?: string
  /** Maximum bytes buffered by `get()`. Default 16 MiB. */
  readonly maxReadBytes?: number
  /** Injectable fetch implementation (defaults to global `fetch`). */
  readonly fetch?: typeof fetch
}

interface GcsMetadataResponse {
  readonly size?: string
  readonly contentType?: string
  readonly metadata?: Readonly<Record<string, string>>
}

interface GcsListResponse {
  readonly items?: ReadonlyArray<{ readonly name?: string }>
  readonly nextPageToken?: string
}

const GCS_PAGE = 1000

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
        throw new RangeError("GcsStorage object exceeds maxReadBytes")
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

function parseMetadata(raw: GcsMetadataResponse): StorageObjectMetadata {
  const parsed = raw.size === undefined ? 0 : Number(raw.size)
  const size = Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : 0
  const result: {
    size: number
    contentType?: string
    metadata?: Readonly<Record<string, string>>
  } = { size }
  if (raw.contentType !== undefined && raw.contentType !== "") {
    result.contentType = raw.contentType
  }
  if (raw.metadata !== undefined && Object.keys(raw.metadata).length > 0) {
    result.metadata = raw.metadata
  }
  return result
}

export class GcsStorage
  implements StreamableStorageAdapter, PagedStorageAdapter, MovableStorageAdapter
{
  private readonly bucket: string
  private readonly accessToken: string | (() => string | Promise<string>)
  private readonly origin: string
  private readonly maxReadBytes: number
  private readonly fetchImpl: typeof fetch

  constructor(options: GcsStorageOptions) {
    if (!options.bucket) throw new Error("GcsStorage requires a non-empty bucket")
    this.bucket = options.bucket
    this.accessToken = options.accessToken
    this.origin = (options.endpoint ?? "https://storage.googleapis.com").replace(/\/+$/, "")
    this.maxReadBytes = options.maxReadBytes ?? 16 * 1024 * 1024
    if (!Number.isSafeInteger(this.maxReadBytes) || this.maxReadBytes < 0) {
      throw new RangeError("GcsStorage maxReadBytes must be a non-negative safe integer")
    }
    this.fetchImpl = options.fetch ?? globalThis.fetch
  }

  private async token(): Promise<string> {
    return typeof this.accessToken === "function" ? await this.accessToken() : this.accessToken
  }

  private objectUrl(key: string, suffix = ""): string {
    return `${this.origin}/storage/v1/b/${encodeURIComponent(this.bucket)}/o/${encodeURIComponent(key)}${suffix}`
  }

  private async authedFetch(
    url: string,
    init: RequestInit & { duplex?: "half" } = {},
  ): Promise<Response> {
    const headers = new Headers(init.headers)
    headers.set("authorization", `Bearer ${await this.token()}`)
    return this.fetchImpl(url, { ...init, headers })
  }

  private async patchMetadata(key: string, options: PutOptions): Promise<void> {
    if (options.metadata === undefined) return
    const response = await this.authedFetch(this.objectUrl(key), {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ metadata: options.metadata }),
    })
    if (!response.ok) {
      throw new Error(`GcsStorage metadata patch(${key}) failed with HTTP ${response.status}`)
    }
  }

  async put(key: string, data: StorageData, options: PutOptions = {}): Promise<void> {
    assertSafeKey(key)
    const url = `${this.origin}/upload/storage/v1/b/${encodeURIComponent(this.bucket)}/o?uploadType=media&name=${encodeURIComponent(key)}`
    const headers: Record<string, string> = {
      "content-type": options.contentType ?? "application/octet-stream",
    }
    const response = await this.authedFetch(url, {
      method: "POST",
      headers,
      body: toBytes(data).slice().buffer,
    })
    if (!response.ok) {
      throw new Error(`GcsStorage put(${key}) failed with HTTP ${response.status}`)
    }
    await this.patchMetadata(key, options)
  }

  async putStream(
    key: string,
    stream: ReadableStream<Uint8Array>,
    options: PutOptions = {},
  ): Promise<void> {
    assertSafeKey(key)
    const url = `${this.origin}/upload/storage/v1/b/${encodeURIComponent(this.bucket)}/o?uploadType=media&name=${encodeURIComponent(key)}`
    const headers: Record<string, string> = {
      "content-type": options.contentType ?? "application/octet-stream",
    }
    const response = await this.authedFetch(url, {
      method: "POST",
      headers,
      body: stream,
      duplex: "half",
    })
    if (!response.ok) {
      throw new Error(`GcsStorage putStream(${key}) failed with HTTP ${response.status}`)
    }
    await this.patchMetadata(key, options)
  }

  async head(key: string): Promise<StorageObjectMetadata | null> {
    assertSafeKey(key)
    const response = await this.authedFetch(this.objectUrl(key))
    if (response.status === 404) return null
    if (!response.ok) {
      throw new Error(`GcsStorage head(${key}) failed with HTTP ${response.status}`)
    }
    const json = (await response.json()) as GcsMetadataResponse
    return parseMetadata(json)
  }

  async get(key: string): Promise<StorageObject | null> {
    assertSafeKey(key)
    const meta = await this.head(key)
    if (meta === null) return null
    if (meta.size > this.maxReadBytes) {
      throw new RangeError("GcsStorage object exceeds maxReadBytes")
    }
    const response = await this.authedFetch(this.objectUrl(key, "?alt=media"))
    if (response.status === 404) return null
    if (!response.ok) {
      throw new Error(`GcsStorage get(${key}) failed with HTTP ${response.status}`)
    }
    const body =
      response.body !== null
        ? await readBoundedStream(response.body, this.maxReadBytes)
        : new Uint8Array(await response.arrayBuffer())
    if (body.byteLength > this.maxReadBytes) {
      throw new RangeError("GcsStorage object exceeds maxReadBytes")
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

  async getStream(key: string): Promise<StorageStreamObject | null> {
    assertSafeKey(key)
    const meta = await this.head(key)
    if (meta === null) return null
    const response = await this.authedFetch(this.objectUrl(key, "?alt=media"))
    if (response.status === 404) return null
    if (!response.ok) {
      throw new Error(`GcsStorage getStream(${key}) failed with HTTP ${response.status}`)
    }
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
    const response = await this.authedFetch(this.objectUrl(key), { method: "DELETE" })
    if (response.status === 404) return
    if (!response.ok) {
      throw new Error(`GcsStorage delete(${key}) failed with HTTP ${response.status}`)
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
    const params = new URLSearchParams()
    if (options.prefix !== undefined) params.set("prefix", options.prefix)
    if (options.limit !== undefined) {
      params.set("maxResults", String(Math.min(options.limit, GCS_PAGE)))
    }
    if (options.cursor !== undefined) params.set("pageToken", options.cursor)
    const qs = params.toString()
    const url = `${this.origin}/storage/v1/b/${encodeURIComponent(this.bucket)}/o${qs ? `?${qs}` : ""}`
    const response = await this.authedFetch(url)
    if (!response.ok) {
      throw new Error(`GcsStorage listPage() failed with HTTP ${response.status}`)
    }
    const json = (await response.json()) as GcsListResponse
    const keys = (json.items ?? []).flatMap((item) =>
      typeof item.name === "string" ? [item.name] : [],
    )
    const page: { keys: readonly string[]; cursor?: string } = { keys }
    if (json.nextPageToken !== undefined && json.nextPageToken !== "") {
      page.cursor = json.nextPageToken
    }
    return page
  }

  async copy(sourceKey: string, destinationKey: string): Promise<void> {
    assertSafeKey(sourceKey)
    assertSafeKey(destinationKey)
    const url = `${this.origin}/storage/v1/b/${encodeURIComponent(this.bucket)}/o/${encodeURIComponent(sourceKey)}/copyTo/b/${encodeURIComponent(this.bucket)}/o/${encodeURIComponent(destinationKey)}`
    const response = await this.authedFetch(url, { method: "POST" })
    if (!response.ok) {
      throw new Error(
        `GcsStorage copy(${sourceKey} -> ${destinationKey}) failed with HTTP ${response.status}`,
      )
    }
  }

  async move(sourceKey: string, destinationKey: string): Promise<void> {
    await this.copy(sourceKey, destinationKey)
    await this.delete(sourceKey)
  }
}
