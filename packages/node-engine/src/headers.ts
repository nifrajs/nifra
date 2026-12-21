/** Header validation, flat-header encoding, cached header-block formatting, and byte helpers. */
import { BAD_VALUE, type HeaderRecord, TOKEN } from "./abi.ts"

export const isBodyless = (status: number): boolean =>
  status === 204 || status === 205 || status === 304

export function ownedHeader(name: string): boolean {
  const lower = name.toLowerCase()
  return lower === "date" || lower === "content-length" || lower === "transfer-encoding"
}

export function validateAndBuildFlatHeaders(
  status: number,
  headers: HeaderRecord | undefined,
  cookies: readonly string[] | undefined,
  defaultType: string | undefined,
): string[] {
  if (!Number.isInteger(status) || status < 100 || status > 999) {
    throw new RangeError(`Invalid status code: ${String(status)}`)
  }
  const flat: string[] = []
  let typed = false
  if (headers !== undefined) {
    for (const name in headers) {
      if (!Object.hasOwn(headers, name)) continue
      if (!TOKEN.test(name)) throw new TypeError("Invalid character in header name")
      const value = headers[name]
      const skip = ownedHeader(name)
      if (!skip && !typed && name.length === 12 && name.toLowerCase() === "content-type") {
        typed = true
      }
      if (typeof value === "string") {
        if (BAD_VALUE.test(value)) throw new TypeError("Invalid character in header content")
        if (!skip) flat.push(name, value)
      } else if (value !== undefined) {
        for (const each of value) {
          if (BAD_VALUE.test(each)) throw new TypeError("Invalid character in header content")
          if (!skip) flat.push(name, each)
        }
      }
    }
  }
  if (!typed && defaultType !== undefined) flat.push("content-type", defaultType)
  if (cookies !== undefined) {
    for (const cookie of cookies) {
      if (BAD_VALUE.test(cookie)) throw new TypeError("Invalid character in header content")
      flat.push("set-cookie", cookie)
    }
  }
  return flat
}

/** A declared fixed reply's headers as the flat list the engine takes, or `undefined` when one could not be written (the router answers that route). */
export function fixedHeaders(
  headers: readonly (readonly [string, string])[],
): string[] | undefined {
  const flat: string[] = []
  for (const [name, value] of headers) {
    if (!TOKEN.test(name) || BAD_VALUE.test(value)) return undefined
    if (!ownedHeader(name)) flat.push(name, value)
  }
  return flat
}

// Header name classification cache: 0 = normal, 1 = owned (date/content-length/transfer-encoding), 2 = content-type.
const checkedNames = new Map<string, number>()

/** One validated response header as `headerBlock` writes it: `line` is empty for a field the engine owns. */
interface HeaderLine {
  readonly line: string
  readonly typed: boolean
}

// A response repeats the same few fields, so what checking one costs (a lower-casing, a name and a
// value regex, a string join) is paid once per distinct name and value. Bounded: a field whose
// value changes per request must not grow it.
const HEADER_LINES_MAX = 256
export const BLOCK_TEMPLATES_MAX = 64
const headerLines = new Map<string, Map<string, HeaderLine>>()
let headerLineCount = 0

function rememberHeaderLine(name: string, value: string, entry: HeaderLine): void {
  if (headerLineCount >= HEADER_LINES_MAX) {
    headerLines.clear()
    headerLineCount = 0
  }
  let byValue = headerLines.get(name)
  if (byValue === undefined) {
    byValue = new Map()
    headerLines.set(name, byValue)
  }
  byValue.set(value, entry)
  headerLineCount += 1
}

/**
 * The header lines of a batched response, under the rules of `validateAndBuildFlatHeaders`.
 * `undefined` when one cannot be written: the unbatched writer then refuses it and answers.
 */
export function headerBlock(
  headers: HeaderRecord | undefined,
  cookies: readonly string[] | undefined,
  defaultType: string | undefined,
): string | undefined {
  let block = ""
  let typed = false
  if (headers !== undefined) {
    for (const name in headers) {
      if (!Object.hasOwn(headers, name)) continue
      let kind = checkedNames.get(name)
      if (kind === undefined) {
        if (!TOKEN.test(name)) return undefined
        const lower = name.toLowerCase()
        kind =
          lower === "date" || lower === "content-length" || lower === "transfer-encoding"
            ? 1
            : lower === "content-type"
              ? 2
              : 0
        if (checkedNames.size >= 512) checkedNames.clear()
        checkedNames.set(name, kind)
      }
      const value = headers[name]
      if (typeof value === "string") {
        const seen = headerLines.get(name)?.get(value)
        if (seen !== undefined) {
          block += seen.line
          if (seen.typed) typed = true
          continue
        }
      }
      const skip = kind === 1
      const isType = kind === 2
      if (isType) typed = true
      if (typeof value === "string") {
        if (BAD_VALUE.test(value)) return undefined
        const line = skip ? "" : `${name}: ${value}\r\n`
        block += line
        rememberHeaderLine(name, value, { line, typed: isType })
      } else if (value !== undefined) {
        for (const each of value) {
          if (BAD_VALUE.test(each)) return undefined
          if (!skip) block += `${name}: ${each}\r\n`
        }
      }
    }
  }
  if (!typed && defaultType !== undefined) block += `content-type: ${defaultType}\r\n`
  if (cookies !== undefined) {
    for (const cookie of cookies) {
      if (BAD_VALUE.test(cookie)) return undefined
      block += `set-cookie: ${cookie}\r\n`
    }
  }
  return block
}

export const NO_BODY_BYTES = new Uint8Array(0)

export function declaredContentLength(headers: HeaderRecord | undefined): number | undefined {
  if (headers === undefined) return undefined
  for (const [name, value] of Object.entries(headers)) {
    if (name.length !== 14 || name.toLowerCase() !== "content-length") continue
    const text = typeof value === "string" ? value : value?.[0]
    if (text === undefined || !/^\d{1,20}$/.test(text)) return undefined
    return Number(text)
  }
  return undefined
}

export function parseJsonBytes(bytes: Uint8Array): unknown {
  const skip = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? 3 : 0
  return JSON.parse(
    Buffer.from(bytes.buffer, bytes.byteOffset + skip, bytes.byteLength - skip).toString("utf8"),
  )
}

/**
 * An exact-size copy that owns its whole buffer: a view's `.buffer` would expose the rest of a pooled
 * Buffer. Not zero-filled first, as `new Uint8Array(n)` is, since every byte is overwritten.
 */
export const copyOf = (bytes: Uint8Array): Uint8Array<ArrayBuffer> => {
  const copy = Buffer.allocUnsafeSlow(bytes.byteLength)
  copy.set(bytes)
  return new Uint8Array(copy.buffer, copy.byteOffset, copy.byteLength)
}
