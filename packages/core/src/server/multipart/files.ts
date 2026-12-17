import { BACKSLASH, SLASH } from "./syntax.ts"

const FALLBACK_FILE_NAME = "file"

const MAX_FILE_NAME_LENGTH = 255

const PRINTABLE = /^[\x20-\x7e]*$/

/**
 * `content` as a File whose type is what the standard makes of `type`. Bun's constructor appends
 * `;charset=utf-8` to an exact lower-case `text/plain`, `text/html` or `application/json`, but not
 * to the same type in upper case, which it lower-cases like every runtime.
 */
export function fileOf(content: Uint8Array<ArrayBuffer>, name: string, type: string): File {
  const wanted = PRINTABLE.test(type) ? type.toLowerCase() : ""
  const file = new File([content], name, { type: wanted })
  return file.type === wanted ? file : new File([content], name, { type: wanted.toUpperCase() })
}

/** C0 controls, DEL, line separators, and the characters that reorder or hide text in a label. */
function isUnsafeNameCode(code: number): boolean {
  return (
    code < 0x20 ||
    code === 0x7f ||
    code === 0x200e ||
    code === 0x200f ||
    (code >= 0x2028 && code <= 0x202e) ||
    (code >= 0x2066 && code <= 0x2069)
  )
}

/**
 * A client file name reduced to a bare name: the text after the last `/` or `\`, without control
 * and bidirectional characters, at most 255 code units. A name with nothing left is `"file"`.
 */
export function safeFileName(raw: string): string {
  let start = 0
  let dirty = false
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i)
    if (code === SLASH || code === BACKSLASH) {
      start = i + 1
      dirty = false
    } else if (isUnsafeNameCode(code)) dirty = true
  }
  let name = raw
  if (dirty) {
    name = ""
    for (let i = start; i < raw.length; i++) {
      if (!isUnsafeNameCode(raw.charCodeAt(i))) name += raw[i]
    }
  } else if (start > 0) name = raw.slice(start)
  name = name.trim()
  if (name.length > MAX_FILE_NAME_LENGTH) {
    const lastKept = name.charCodeAt(MAX_FILE_NAME_LENGTH - 1)
    // Never end on the first half of a surrogate pair.
    const cut = lastKept >= 0xd800 && lastKept <= 0xdbff ? 1 : 0
    name = name.slice(0, MAX_FILE_NAME_LENGTH - cut).trimEnd()
  }
  return name === "" || name === "." || name === ".." ? FALLBACK_FILE_NAME : name
}
