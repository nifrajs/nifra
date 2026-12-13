/** The slice of a body reader the capped readers use; `getReader()` is cast to it at each call site. */
export interface ChunkReader {
  read(): Promise<{ readonly done: boolean; readonly value?: Uint8Array | undefined }>
  cancel(reason?: unknown): Promise<void>
  releaseLock(): void
}

import { concatBytes } from "@nifrajs/utils/bytes"

export { concatBytes }

export type ReadBytesResult = { readonly bytes: Uint8Array } | { readonly response: Response }

/** Read a raw response without losing a streamed body when the cap is exceeded or the upstream
 * fails. The already-read prefix is replayed through the same reader instead of cancelling a clone,
 * which can stall the original body on some runtimes. */
export async function readBytesCapped(res: Response, maxBytes: number): Promise<ReadBytesResult> {
  const body = res.body
  if (body === null) return { bytes: new Uint8Array() }
  const reader: ChunkReader = body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) return { bytes: concatBytes(chunks, total) }
      if (value === undefined) return { response: replayFrom(res, chunks, reader) }
      chunks.push(value)
      total += value.byteLength
      if (total > maxBytes) return { response: replayFrom(res, chunks, reader) }
    }
  } catch {
    return { response: replayFrom(res, chunks, reader) }
  }
}

/**
 * `res` again, its body the already-read `chunks` followed by the rest of `reader`: the prefix is
 * replayed through the same reader instead of cancelling a clone, which can stall the original body on
 * some runtimes. The lock is released once the reader ends, fails, or is cancelled.
 */
export function replayFrom(
  res: Response,
  chunks: readonly Uint8Array[],
  reader: ChunkReader,
  pending?: ReturnType<ChunkReader["read"]>,
): Response {
  let released = false
  const release = (): void => {
    if (!released) {
      released = true
      reader.releaseLock()
    }
  }
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk)
    },
    async pull(controller) {
      try {
        const read = pending ?? reader.read()
        pending = undefined
        const { done, value } = await read
        if (done || value === undefined) {
          release()
          controller.close()
        } else {
          controller.enqueue(value)
        }
      } catch (error) {
        release()
        controller.error(error)
      }
    },
    cancel: (reason) => reader.cancel(reason).finally(release),
  })
  return new Response(stream, {
    status: res.status,
    statusText: res.statusText,
    headers: res.headers,
  })
}
