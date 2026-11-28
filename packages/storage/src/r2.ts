/**
 * Cloudflare R2 {@link StorageAdapter} - wraps an R2 bucket binding. The binding is typed structurally
 * (the slice we use), so this stays dependency-free: no `@cloudflare/workers-types`. Pass `env.MY_BUCKET`.
 *
 *   const storage = new R2Storage(env.UPLOADS)
 */
import { assertSafeKey } from "./key.ts"
import {
  type ListOptions,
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

/** The slice of R2's object metadata this adapter reads. */
export interface R2ObjectLike {
  readonly size: number
  readonly httpMetadata?: { readonly contentType?: string }
  readonly customMetadata?: Record<string, string>
}

interface R2PutOptions {
  httpMetadata?: { contentType?: string }
  customMetadata?: Record<string, string>
}

interface R2UploadedPart {
  readonly partNumber: number
  readonly etag: string
}

interface R2MultipartUpload {
  uploadPart(number: number, data: ArrayBufferView): Promise<R2UploadedPart>
  complete(parts: R2UploadedPart[]): Promise<unknown>
  abort(): Promise<void>
}

/** The slice of the R2 bucket binding this adapter calls. `env.<BUCKET>` satisfies it. */
export interface R2BucketLike {
  put(
    key: string,
    value: ArrayBuffer | ArrayBufferView | ReadableStream<Uint8Array>,
    options?: R2PutOptions,
  ): Promise<unknown>
  get(key: string): Promise<
    | (R2ObjectLike & {
        readonly body?: ReadableStream<Uint8Array>
        arrayBuffer(): Promise<ArrayBuffer>
      })
    | null
  >
  createMultipartUpload?(key: string, options?: R2PutOptions): Promise<R2MultipartUpload>
  head(key: string): Promise<R2ObjectLike | null>
  delete(key: string): Promise<void>
  list(options?: {
    prefix?: string
    limit?: number
    cursor?: string
  }): Promise<{ objects: ReadonlyArray<{ key: string }>; truncated?: boolean; cursor?: string }>
}

/** The most keys one R2 `list()` call returns; the rest arrive behind its cursor. */
const R2_PAGE = 1000
const R2_PART_BYTES = 5 * 1024 * 1024
const R2_MAX_PARTS = 10_000

export class R2Storage implements StreamableStorageAdapter, PagedStorageAdapter {
  private readonly maxReadBytes: number

  constructor(
    private readonly bucket: R2BucketLike,
    options: { readonly maxReadBytes?: number } = {},
  ) {
    this.maxReadBytes = options.maxReadBytes ?? 16 * 1024 * 1024
    if (!Number.isSafeInteger(this.maxReadBytes) || this.maxReadBytes < 0) {
      throw new RangeError("R2Storage maxReadBytes must be a non-negative safe integer")
    }
  }

  private putOptions(options: PutOptions): R2PutOptions {
    const put: R2PutOptions = {}
    if (options.contentType !== undefined) put.httpMetadata = { contentType: options.contentType }
    if (options.metadata !== undefined) put.customMetadata = { ...options.metadata }
    return put
  }

  async put(key: string, data: StorageData, options: PutOptions = {}): Promise<void> {
    assertSafeKey(key)
    // R2 wants a copied ArrayBuffer (not a view into a larger buffer).
    await this.bucket.put(key, toBytes(data).slice().buffer, this.putOptions(options))
  }

  async putStream(
    key: string,
    stream: ReadableStream<Uint8Array>,
    options: PutOptions = {},
  ): Promise<void> {
    assertSafeKey(key)
    const put = this.putOptions(options)
    const beginMultipart = this.bucket.createMultipartUpload?.bind(this.bucket)
    try {
      await this.bucket.put(key, stream, put)
    } catch (error) {
      // R2 rejects unknown-length streams before locking or reading them.
      if (
        beginMultipart === undefined ||
        stream.locked ||
        !(error instanceof TypeError) ||
        !error.message.includes("readable stream must have a known length")
      ) {
        throw error
      }
      await this.putMultipart(key, stream, put, beginMultipart)
    }
  }

  private async putMultipart(
    key: string,
    stream: ReadableStream<Uint8Array>,
    options: R2PutOptions,
    beginMultipart: NonNullable<R2BucketLike["createMultipartUpload"]>,
  ): Promise<void> {
    const reader = stream.getReader()
    const buffer = new Uint8Array(R2_PART_BYTES)
    const parts: R2UploadedPart[] = []
    let upload: R2MultipartUpload | undefined
    let used = 0
    const flush = async (): Promise<void> => {
      if (parts.length === R2_MAX_PARTS)
        throw new RangeError("R2Storage exceeds multipart part limit")
      upload ??= await beginMultipart(key, options)
      parts.push(await upload.uploadPart(parts.length + 1, buffer.subarray(0, used)))
      used = 0
    }
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        for (let offset = 0; offset < value.byteLength; ) {
          const length = Math.min(buffer.byteLength - used, value.byteLength - offset)
          buffer.set(value.subarray(offset, offset + length), used)
          used += length
          offset += length
          if (used === buffer.byteLength) await flush()
        }
      }
      if (upload === undefined) {
        await this.bucket.put(key, buffer.subarray(0, used), options)
        return
      }
      if (used > 0) await flush()
      await upload.complete(parts)
    } catch (error) {
      await Promise.allSettled([reader.cancel(error), upload?.abort()])
      throw error
    } finally {
      reader.releaseLock()
    }
  }

  private objectMetadata(object: R2ObjectLike): StorageObjectMetadata {
    const result: {
      size: number
      contentType?: string
      metadata?: Readonly<Record<string, string>>
    } = { size: object.size }
    if (object.httpMetadata?.contentType !== undefined) {
      result.contentType = object.httpMetadata.contentType
    }
    if (object.customMetadata !== undefined) result.metadata = object.customMetadata
    return result
  }

  /** Read up to `maxReadBytes` (16 MiB by default). An oversized object throws a RangeError. */
  async get(key: string): Promise<StorageObject | null> {
    assertSafeKey(key)
    const object = await this.bucket.get(key)
    if (object === null) return null
    const body = await this.readBuffered(object)
    return {
      body,
      ...this.objectMetadata(object),
    }
  }

  private async readBuffered(
    object: R2ObjectLike & {
      body?: ReadableStream<Uint8Array>
      arrayBuffer(): Promise<ArrayBuffer>
    },
  ): Promise<Uint8Array<ArrayBuffer>> {
    if (!Number.isSafeInteger(object.size) || object.size < 0 || object.size > this.maxReadBytes) {
      await object.body?.cancel().catch(() => {
        // Preserve the size error if the platform already closed the body.
      })
      throw new RangeError("R2Storage object exceeds maxReadBytes or has invalid size metadata")
    }
    const body = new Uint8Array(await object.arrayBuffer())
    if (body.byteLength > this.maxReadBytes) {
      throw new RangeError("R2Storage object exceeds maxReadBytes")
    }
    return body
  }

  async head(key: string): Promise<StorageObjectMetadata | null> {
    assertSafeKey(key)
    const object = await this.bucket.head(key)
    if (object === null) return null
    return this.objectMetadata(object)
  }

  async getStream(key: string): Promise<StorageStreamObject | null> {
    assertSafeKey(key)
    const object = await this.bucket.get(key)
    if (object === null) return null
    let body: ReadableStream<Uint8Array>
    if (object.body !== undefined) {
      body = object.body
    } else {
      const bytes = await this.readBuffered(object)
      body = new ReadableStream<Uint8Array>({
        start(controller) {
          if (bytes.byteLength > 0) controller.enqueue(bytes)
          controller.close()
        },
      })
    }
    return {
      body,
      ...this.objectMetadata(object),
    }
  }

  async delete(key: string): Promise<void> {
    assertSafeKey(key)
    await this.bucket.delete(key)
  }

  async exists(key: string): Promise<boolean> {
    assertSafeKey(key)
    return (await this.bucket.head(key)) !== null
  }

  /** Every key (up to `limit`), following R2's cursor past the 1000 keys one call returns. */
  async list(options: ListOptions = {}): Promise<string[]> {
    const keys: string[] = []
    let cursor: string | undefined
    do {
      const pageOptions: { prefix?: string; limit?: number; cursor?: string } = {}
      if (options.prefix !== undefined) pageOptions.prefix = options.prefix
      if (options.limit !== undefined) pageOptions.limit = options.limit - keys.length
      if (cursor !== undefined) pageOptions.cursor = cursor
      const page = await this.listPage(pageOptions)
      keys.push(...page.keys)
      cursor = page.cursor
    } while (cursor !== undefined && (options.limit === undefined || keys.length < options.limit))
    return keys
  }

  /** One page of at most 1000 keys, and the cursor for the next while there are more. */
  async listPage(options: StorageListPageOptions = {}): Promise<StorageListPage> {
    const listOpts: { prefix?: string; limit?: number; cursor?: string } = {}
    if (options.prefix !== undefined) listOpts.prefix = options.prefix
    if (options.limit !== undefined) listOpts.limit = Math.min(options.limit, R2_PAGE)
    if (options.cursor !== undefined) listOpts.cursor = options.cursor
    const result = await this.bucket.list(listOpts)
    const keys = result.objects.map((o) => o.key)
    return result.truncated === true && result.cursor !== undefined
      ? { keys, cursor: result.cursor }
      : { keys }
  }
}
