import { COLON, CR, DASH, isBlank, LF, PERCENT, QUOTE } from "./syntax.ts"

const ASCII = new TextEncoder()

const FORM_DATA_NAME = ASCII.encode('form-data; name="')

const FILE_NAME = ASCII.encode('; filename="')

const CONTENT_DISPOSITION = ASCII.encode("content-disposition")

const CONTENT_TYPE = ASCII.encode("content-type")

const UTF8 = new TextDecoder("utf-8", { ignoreBOM: true })

const SHORT_TEXT = 64

const TCHAR = new Uint8Array(128)
for (const char of "!#$%&'*+-.^_`|~0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz") {
  TCHAR[char.charCodeAt(0)] = 1
}

/** One part as the parser read it: its field, its file name if it is a file, and its content. */
interface Part {
  readonly name: string
  readonly filename: string | null
  readonly type: string | null
  readonly start: number
  readonly end: number
}

/** The first index from `from` holding byte `a`, `b` or `c`, or the end of `bytes`. */
function scanUntil(bytes: Uint8Array, from: number, a: number, b: number, c: number): number {
  let i = from
  while (i < bytes.length) {
    const byte = bytes[i]
    if (byte === a || byte === b || byte === c) break
    i++
  }
  return i
}

function startsWith(bytes: Uint8Array, at: number, prefix: Uint8Array): boolean {
  if (at + prefix.length > bytes.length) return false
  for (let i = 0; i < prefix.length; i++) if (bytes[at + i] !== prefix[i]) return false
  return true
}

/** `bytes[start, end)` as UTF-8 text. */
export function textOf(bytes: Uint8Array, start: number, end: number): string {
  if (end - start <= SHORT_TEXT) {
    let out = ""
    for (let i = start; i < end; i++) {
      const byte = bytes[i]!
      if (byte >= 0x80) return UTF8.decode(bytes.subarray(start, end))
      out += String.fromCharCode(byte)
    }
    return out
  }
  return UTF8.decode(bytes.subarray(start, end))
}

/** Whether `bytes[start, end)` spells `lower`, a lower-case ASCII header name, in any case. */
function spells(bytes: Uint8Array, start: number, end: number, lower: Uint8Array): boolean {
  if (end - start !== lower.length) return false
  // A CR also folds onto `-`, but no header name holds one.
  for (let i = 0; i < lower.length; i++) if ((bytes[start + i]! | 0x20) !== lower[i]) return false
  return true
}

/** Bytes as the code points of the same values ("isomorphic decode"), for a header's value. */
function isomorphic(bytes: Uint8Array, start: number, end: number): string {
  let out = ""
  for (let i = start; i < end; i += 4096) {
    out += String.fromCharCode(...bytes.subarray(i, Math.min(end, i + 4096)))
  }
  return out
}

/**
 * A quoted `name` or `filename` from the byte after its opening quote: everything up to the closing
 * one, with `%0A`, `%0D` and `%22` restored. No backslash escapes, as the standard reads it.
 */
function quotedName(bytes: Uint8Array, from: number): { value: string; next: number } | undefined {
  const close = scanUntil(bytes, from, LF, CR, QUOTE)
  if (bytes[close] !== QUOTE) return undefined
  let value = textOf(bytes, from, close)
  if (bytes.subarray(from, close).includes(PERCENT)) {
    value = value.replaceAll("%0A", "\n").replaceAll("%0D", "\r").replaceAll("%22", '"')
  }
  return { value, next: close + 1 }
}

/**
 * The headers of the part whose first header line starts at `from`, up to the blank line that
 * ends them. Undefined when a line does not parse or the part names no field.
 */
function partHeaders(
  bytes: Uint8Array,
  from: number,
): { name: string; filename: string | null; type: string | null; next: number } | undefined {
  let position = from
  let name: string | null = null
  let filename: string | null = null
  let type: string | null = null
  for (;;) {
    if (bytes[position] === CR && bytes[position + 1] === LF) {
      return name === null ? undefined : { name, filename, type, next: position + 2 }
    }
    const colon = scanUntil(bytes, position, LF, CR, COLON)
    if (bytes[colon] !== COLON) return undefined
    let start = position
    let end = colon
    while (start < end && isBlank(bytes[start]!)) start++
    while (end > start && isBlank(bytes[end - 1]!)) end--
    if (start === end) return undefined
    for (let i = start; i < end; i++) if (TCHAR[bytes[i]!] !== 1) return undefined
    position = colon + 1
    while (isBlank(bytes[position] ?? 0)) position++
    if (spells(bytes, start, end, CONTENT_DISPOSITION)) {
      name = null
      filename = null
      if (!startsWith(bytes, position, FORM_DATA_NAME)) return undefined
      const parsed = quotedName(bytes, position + FORM_DATA_NAME.length)
      if (parsed === undefined) return undefined
      name = parsed.value
      position = parsed.next
      if (startsWith(bytes, position, FILE_NAME)) {
        const file = quotedName(bytes, position + FILE_NAME.length)
        if (file === undefined) return undefined
        filename = file.value
        position = file.next
      }
    } else {
      const stop = scanUntil(bytes, position, LF, CR, LF)
      if (spells(bytes, start, end, CONTENT_TYPE)) {
        let end = stop
        while (end > position && isBlank(bytes[end - 1]!)) end--
        type = isomorphic(bytes, position, end)
      }
      position = stop
    }
    if (bytes[position] !== CR || bytes[position + 1] !== LF) return undefined
    position += 2
  }
}

/**
 * The parts of a body, read as the Fetch standard's `multipart/form-data` parser reads them: the
 * body opens with `--boundary`, every part's content runs to the next CRLF `--boundary`, and the
 * first `--boundary--` closes it. `at` holds every `--boundary` in the body; those that do not start
 * a line are content. Undefined when the body is not such a form.
 */
export function partsOf(
  bytes: Uint8Array,
  at: readonly number[],
  size: number,
): Part[] | undefined {
  if (at[0] !== 0) return undefined
  const parts: Part[] = []
  let position = 0
  let next = 0
  for (;;) {
    position += size
    if (bytes[position] === DASH && bytes[position + 1] === DASH) return parts
    if (bytes[position] !== CR || bytes[position + 1] !== LF) return undefined
    const head = partHeaders(bytes, position + 2)
    if (head === undefined) return undefined
    position = head.next
    let end: number
    do end = at[++next] ?? -1
    while (end !== -1 && (end - 2 < position || bytes[end - 2] !== CR || bytes[end - 1] !== LF))
    if (end === -1) return undefined
    parts.push({
      name: head.name,
      filename: head.filename,
      type: head.type,
      start: position,
      end: end - 2,
    })
    position = end
  }
}
