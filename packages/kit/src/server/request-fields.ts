/** The request fields read by the shared HTTP lanes, including lazy transport accessors. */
export interface RequestSource {
  readonly method: string
  readonly url: string
  readonly headers: Headers
  header?(name: string): string | null
  readonly body: ReadableStream<Uint8Array> | null
  arrayBuffer(): Promise<ArrayBuffer>
  json(): Promise<unknown>
  bytes?(): Promise<Uint8Array>
  readonly request?: Request
}

/** Lazy response fields observed by the renderer. */
export interface CtxSet {
  status?: number | undefined
  _headers?: Record<string, string> | undefined
  _cookies?: string[] | undefined
}
