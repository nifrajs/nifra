/**
 * Google Cloud Storage {@link StorageAdapter} - dependency-free GCS JSON API v1 client over `fetch`.
 * Works across Bun, Node, Deno, Cloudflare Workers, and Vercel Edge with a bearer token or token
 * provider callback, plus optional custom endpoints (e.g. fake-gcs-server in tests).
 */
import {
  checkDeletion,
  readObject,
  type StorageFetch,
  streamObject,
  trimTrailingSlashes,
} from "./http-storage.ts"
import { assertSafeKey } from "./key.ts"
import { listAll } from "./pagination.ts"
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
  readonly fetch?: StorageFetch
}

const GCS_PAGE = 1000
const DOWNLOAD_ATTEMPTS = 3
const ENCODER = new TextEncoder()

function multipartBody(
  body: ArrayBuffer | ReadableStream<Uint8Array>,
  boundary: string,
  key: string,
  contentType: string,
  fields: NonNullable<PutOptions["metadata"]>,
): Blob | ReadableStream<Uint8Array> {
  const metadata = JSON.stringify({ name: key, contentType, metadata: fields })
  const prefix = ENCODER.encode(
    `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${metadata}\r\n--${boundary}\r\nContent-Type: ${contentType}\r\n\r\n`,
  )
  const suffix = ENCODER.encode(`\r\n--${boundary}--\r\n`)
  if (body instanceof ArrayBuffer) return new Blob([prefix, body, suffix])
  return body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      start(controller) {
        controller.enqueue(prefix)
      },
      transform(chunk, controller) {
        controller.enqueue(chunk)
      },
      flush(controller) {
        controller.enqueue(suffix)
      },
    }),
  )
}

async function discardBody(response: Response): Promise<void> {
  await Promise.allSettled([response.body?.cancel()])
}

function isJsonObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function encodeObjectComponent(value: string): string {
  return encodeURIComponent(value)
}

function parseMetadata(raw: Record<string, unknown>): StorageObjectMetadata {
  const parsed = typeof raw.size === "string" ? Number(raw.size) : 0
  const size = Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : 0
  const result: {
    size: number
    contentType?: string
    metadata?: Readonly<Record<string, string>>
  } = { size }
  if (typeof raw.contentType === "string" && raw.contentType !== "") {
    result.contentType = raw.contentType
  }
  if (isJsonObject(raw.metadata)) {
    const metadata = Object.fromEntries(
      Object.entries(raw.metadata).flatMap<[string, string]>(([key, value]) =>
        typeof value === "string" ? [[key, value]] : [],
      ),
    )
    if (Object.keys(metadata).length > 0) result.metadata = metadata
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
  private readonly fetchImpl: StorageFetch

  constructor(options: GcsStorageOptions) {
    if (!options.bucket) throw new Error("GcsStorage requires a non-empty bucket")
    this.bucket = options.bucket
    this.accessToken = options.accessToken
    this.origin = trimTrailingSlashes(options.endpoint ?? "https://storage.googleapis.com")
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
    return `${this.origin}/storage/v1/b/${encodeObjectComponent(this.bucket)}/o/${encodeObjectComponent(key)}${suffix}`
  }

  private async authedFetch(
    url: string,
    init: RequestInit & { duplex?: "half" } = {},
  ): Promise<Response> {
    const headers = new Headers(init.headers)
    headers.set("authorization", `Bearer ${await this.token()}`)
    return this.fetchImpl(url, { ...init, headers })
  }

  async put(key: string, data: StorageData, options: PutOptions = {}): Promise<void> {
    return this.upload(key, toBytes(data).slice().buffer, options)
  }

  async putStream(
    key: string,
    stream: ReadableStream<Uint8Array>,
    options: PutOptions = {},
  ): Promise<void> {
    return this.upload(key, stream, options)
  }

  private async upload(
    key: string,
    body: ArrayBuffer | ReadableStream<Uint8Array>,
    options: PutOptions,
  ): Promise<void> {
    assertSafeKey(key)
    const headers = new Headers({
      "content-type": options.contentType ?? "application/octet-stream",
    })
    const query = new URLSearchParams({ name: key })
    let payload: ArrayBuffer | Blob | ReadableStream<Uint8Array> = body
    if (options.metadata === undefined) {
      query.set("uploadType", "media")
    } else {
      const boundary = crypto.randomUUID()
      query.set("uploadType", "multipart")
      const contentType = headers.get("content-type") ?? "application/octet-stream"
      payload = multipartBody(body, boundary, key, contentType, options.metadata)
      headers.set("content-type", `multipart/related; boundary=${boundary}`)
    }
    const url = `${this.origin}/upload/storage/v1/b/${encodeObjectComponent(this.bucket)}/o?${query}`
    const init: RequestInit & { duplex?: "half" } = {
      method: "POST",
      headers,
      body: payload,
    }
    if (payload instanceof ReadableStream) init.duplex = "half"
    const response = await this.authedFetch(url, init)
    await discardBody(response)
    if (!response.ok) {
      throw new Error(`GcsStorage put(${key}) failed with HTTP ${response.status}`)
    }
  }

  async head(key: string): Promise<StorageObjectMetadata | null> {
    return (await this.objectVersion(key))?.metadata ?? null
  }

  private async objectVersion(
    key: string,
  ): Promise<{ readonly metadata: StorageObjectMetadata; readonly generation: string } | null> {
    assertSafeKey(key)
    const response = await this.authedFetch(this.objectUrl(key))
    if (!response.ok) {
      await discardBody(response)
      if (response.status === 404) return null
      throw new Error(`GcsStorage head(${key}) failed with HTTP ${response.status}`)
    }
    const json: unknown = await response.json()
    if (
      !isJsonObject(json) ||
      typeof json.generation !== "string" ||
      !/^\d+$/.test(json.generation)
    )
      throw new Error(`GcsStorage head(${key}) returned invalid metadata`)
    return { metadata: parseMetadata(json), generation: json.generation }
  }

  async exists(key: string): Promise<boolean> {
    return (await this.head(key)) !== null
  }

  async get(key: string): Promise<StorageObject | null> {
    const found = await this.download("get", key, (metadata) => {
      if (metadata.size > this.maxReadBytes) {
        throw new RangeError("GcsStorage object exceeds maxReadBytes")
      }
    })
    if (found === null) return null
    return readObject(found.response, found.metadata, this.maxReadBytes, "GcsStorage")
  }

  async getStream(key: string): Promise<StorageStreamObject | null> {
    const found = await this.download("getStream", key)
    return found === null ? null : streamObject(found.response, found.metadata)
  }

  /**
   * Read one generation's metadata and bytes. An overwrite between the two retires that generation,
   * so a 404 re-reads the metadata: only a missing object there means the key is gone.
   */
  private async download(
    operation: "get" | "getStream",
    key: string,
    check?: (metadata: StorageObjectMetadata) => void,
  ): Promise<{ readonly response: Response; readonly metadata: StorageObjectMetadata } | null> {
    for (let attempt = 1; ; attempt++) {
      const version = await this.objectVersion(key)
      if (version === null) return null
      check?.(version.metadata)
      const response = await this.authedFetch(
        this.objectUrl(key, `?alt=media&generation=${version.generation}`),
      )
      if (response.ok) return { response, metadata: version.metadata }
      await discardBody(response)
      if (response.status !== 404 || attempt === DOWNLOAD_ATTEMPTS) {
        // One literal per operation: the diagnostic catalog matches on the message's prefix.
        const failed = `(${key}) failed with HTTP ${response.status}`
        throw new Error(
          operation === "get" ? `GcsStorage get${failed}` : `GcsStorage getStream${failed}`,
        )
      }
    }
  }

  async delete(key: string): Promise<void> {
    assertSafeKey(key)
    const response = await this.authedFetch(this.objectUrl(key), { method: "DELETE" })
    await discardBody(response)
    checkDeletion(response, key, "GcsStorage")
  }

  async list(options: ListOptions = {}): Promise<string[]> {
    return listAll(this, options)
  }

  async listPage(options: StorageListPageOptions = {}): Promise<StorageListPage> {
    const params = new URLSearchParams()
    if (options.prefix !== undefined) params.set("prefix", options.prefix)
    if (options.limit !== undefined) {
      params.set("maxResults", String(Math.min(options.limit, GCS_PAGE)))
    }
    if (options.cursor !== undefined) params.set("pageToken", options.cursor)
    const qs = params.toString()
    const url = `${this.origin}/storage/v1/b/${encodeObjectComponent(this.bucket)}/o${qs ? `?${qs}` : ""}`
    const response = await this.authedFetch(url)
    if (!response.ok) {
      await discardBody(response)
      throw new Error(`GcsStorage listPage() failed with HTTP ${response.status}`)
    }
    const json: unknown = await response.json()
    if (!isJsonObject(json)) throw new Error("GcsStorage listPage() returned an invalid page")
    const items: readonly unknown[] = Array.isArray(json.items) ? json.items : []
    const keys = items.flatMap((item) =>
      isJsonObject(item) && typeof item.name === "string" ? [item.name] : [],
    )
    const page: { keys: readonly string[]; cursor?: string } = { keys }
    if (typeof json.nextPageToken === "string" && json.nextPageToken !== "") {
      page.cursor = json.nextPageToken
    }
    return page
  }

  async copy(sourceKey: string, destinationKey: string): Promise<void> {
    assertSafeKey(sourceKey)
    assertSafeKey(destinationKey)
    const url = `${this.origin}/storage/v1/b/${encodeObjectComponent(this.bucket)}/o/${encodeObjectComponent(sourceKey)}/copyTo/b/${encodeObjectComponent(this.bucket)}/o/${encodeObjectComponent(destinationKey)}`
    const response = await this.authedFetch(url, { method: "POST" })
    await discardBody(response)
    if (!response.ok) {
      throw new Error(
        `GcsStorage copy(${sourceKey} -> ${destinationKey}) failed with HTTP ${response.status}`,
      )
    }
  }

  async move(sourceKey: string, destinationKey: string): Promise<void> {
    assertSafeKey(sourceKey)
    if (sourceKey === destinationKey) return
    await this.copy(sourceKey, destinationKey)
    await this.delete(sourceKey)
  }
}
