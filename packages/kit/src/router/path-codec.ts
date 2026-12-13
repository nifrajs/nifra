// One URL path segment, encoded and decoded. Every place that spells a value into a path calls this
// module, so a link, a prerendered file, a client request and a public asset agree on one spelling.

const HEX = "0123456789ABCDEF"

const UNRESERVED = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~"

function rawTable(chars: string): Uint8Array {
  const table = new Uint8Array(128)
  for (let i = 0; i < chars.length; i++) table[chars.charCodeAt(i)] = 1
  return table
}

const CANONICAL = /* @__PURE__ */ rawTable(`${UNRESERVED}!$&'()*+,:=@`)

// What a browser leaves as written in a path: the canonical set plus `;`, `[`, `]` and `|`.
const BROWSER = /* @__PURE__ */ rawTable(`${UNRESERVED}!$&'()*+,:=@;[]|`)

function encodeNonAscii(run: string): string {
  try {
    return encodeURIComponent(run)
  } catch {
    throw new RangeError("[nifra/core] a path segment cannot hold a lone surrogate")
  }
}

function encodeWith(raw: Uint8Array, value: string): string {
  if (value === "." || value === "..") {
    throw new RangeError(
      `[nifra/core] a path segment cannot be ${JSON.stringify(value)}: every spelling of it is a dot segment to a URL parser`,
    )
  }
  const length = value.length
  let out = ""
  let start = 0
  let i = 0
  while (i < length) {
    const code = value.charCodeAt(i)
    if (code < 128 && raw[code] === 1) {
      i++
      continue
    }
    out += value.slice(start, i)
    if (code < 128) {
      out += `%${HEX[code >> 4]}${HEX[code & 15]}`
      i++
    } else {
      let end = i + 1
      while (end < length && value.charCodeAt(end) >= 128) end++
      out += encodeNonAscii(value.slice(i, end))
      i = end
    }
    start = i
  }
  return start === 0 ? value : out + value.slice(start)
}

/** Encode a parameter as a single path segment and reject dot segments. */
export function encodePathSegment(value: string): string {
  return encodeWith(CANONICAL, value)
}

/** Apply the browser's path spelling to a single segment. */
export function browserPathSegment(value: string): string {
  return encodeWith(BROWSER, value)
}

/** Decode a single path segment, returning undefined for malformed escapes. */
export function decodePathSegment(raw: string): string | undefined {
  try {
    return decodeURIComponent(raw)
  } catch {
    return undefined
  }
}
