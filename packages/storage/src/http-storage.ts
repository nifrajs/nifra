export function trimTrailingSlashes(path: string): string {
  let end = path.length
  while (end > 0 && path[end - 1] === "/") end--
  return path.slice(0, end)
}

async function readBoundedStream(
  stream: ReadableStream<Uint8Array>,
  maxBytes: number,
  adapter: string,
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
        await Promise.allSettled([reader.cancel()])
        throw new RangeError(`${adapter} object exceeds maxReadBytes`)
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  const bytes = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return bytes
}

import type { StorageObject, StorageObjectMetadata, StorageStreamObject } from "./types.ts"

export type StorageFetch = (input: string | URL | Request, init?: RequestInit) => Promise<Response>

export async function readObject(
  response: Response,
  metadata: StorageObjectMetadata,
  maxBytes: number,
  adapter: string,
): Promise<StorageObject> {
  if (metadata.size > maxBytes) {
    await Promise.allSettled([response.body?.cancel()])
    throw new RangeError(`${adapter} object exceeds maxReadBytes`)
  }
  const body =
    response.body === null
      ? new Uint8Array(0)
      : await readBoundedStream(response.body, maxBytes, adapter)
  return { ...metadata, body, size: body.byteLength }
}

export function checkDeletion(
  response: Response,
  key: string,
  adapter: "GcsStorage" | "S3Storage",
): void {
  if (response.ok || response.status === 404) return
  if (adapter === "GcsStorage") {
    throw new Error(`GcsStorage delete(${key}) failed with HTTP ${response.status}`)
  }
  throw new Error(`S3Storage delete(${key}) failed with HTTP ${response.status}`)
}

export function streamObject(
  response: Response,
  metadata: StorageObjectMetadata,
): StorageStreamObject {
  const body =
    response.body ??
    new ReadableStream<Uint8Array>({
      start(controller) {
        controller.close()
      },
    })
  return { ...metadata, body }
}
