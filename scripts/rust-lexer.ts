/**
 * Zero-dependency Rust lexer and `#[cfg(test)]` / `#[test]` scope classifier.
 *
 * Shared by `scripts/check-rust-anti-slop.ts` and `scripts/check-rust-clones.ts`.
 * Handles:
 *   - line comments (`//`, `///`, `//!`) and arbitrarily nested block comments
 *   - normal, byte, and C strings (`"..."`, `b"..."`, `c"..."`)
 *   - raw strings with arbitrary `#` counts (`r"..."`, `r#"..."#`, `br#"..."#`, `cr#"..."#`)
 *   - char/byte-char literals vs. lifetimes (`'a`, `'static`, `'_'`, `b'x'`, `'\u{1F600}'`)
 *   - raw identifiers (`r#type`, `r#match`)
 *   - multi-character Rust operators (`::`, `->`, `=>`, `..=`, etc.)
 *   - `#[cfg(test)]`, `#![cfg(test)]`, and `#[test]` / `#[*::test]` item ranges
 */

export type RustTokenKind =
  | "ident"
  | "number"
  | "string"
  | "char"
  | "lifetime"
  | "punct"
  | "comment"

export interface RustToken {
  readonly kind: RustTokenKind
  readonly text: string
  readonly line: number
  readonly col: number
  readonly start: number
  readonly end: number
}

export interface LexedRustToken extends RustToken {
  readonly inTest: boolean
}

const THREE_CHAR_OPS = new Set(["..=", "<<=", ">>="])
const TWO_CHAR_OPS = new Set([
  "::",
  "->",
  "=>",
  "..",
  "==",
  "!=",
  "<=",
  ">=",
  "&&",
  "||",
  "<<",
  ">>",
  "+=",
  "-=",
  "*=",
  "/=",
  "%=",
  "&=",
  "|=",
  "^=",
])

function isIdentStart(ch: number): boolean {
  return (
    (ch >= 65 && ch <= 90) || // A-Z
    (ch >= 97 && ch <= 122) || // a-z
    ch === 95 || // _
    ch >= 128 // non-ASCII unicode identifier start
  )
}

function isIdentContinue(ch: number): boolean {
  return isIdentStart(ch) || (ch >= 48 && ch <= 57) // 0-9
}

function isDigit(ch: number): boolean {
  return ch >= 48 && ch <= 57
}

function matchRawString(src: string, pos: number): number {
  const len = src.length
  let i = pos
  const c0 = src.charCodeAt(i)
  if (c0 === 98 || c0 === 99) {
    if (i + 1 >= len || src.charCodeAt(i + 1) !== 114) {
      return -1
    }
    i += 2
  } else if (c0 === 114) {
    i += 1
  } else {
    return -1
  }

  let hashes = 0
  while (i < len && src.charCodeAt(i) === 35) {
    hashes += 1
    i += 1
  }
  if (i >= len || src.charCodeAt(i) !== 34) {
    return -1
  }
  i += 1

  while (i < len) {
    if (src.charCodeAt(i) === 34) {
      let matched = 0
      while (matched < hashes && i + 1 + matched < len && src.charCodeAt(i + 1 + matched) === 35) {
        matched += 1
      }
      if (matched === hashes) {
        return i + 1 + hashes
      }
    }
    i += 1
  }
  return len
}

function scanQuotedString(src: string, quotePos: number): number {
  const len = src.length
  let i = quotePos + 1
  while (i < len) {
    const ch = src.charCodeAt(i)
    if (ch === 92) {
      i += 2
      continue
    }
    if (ch === 34) {
      return i + 1
    }
    i += 1
  }
  return len
}

function matchCharLiteral(src: string, quotePos: number): number {
  const len = src.length
  const next = quotePos + 1
  if (next >= len) {
    return -1
  }
  const ch = src.charCodeAt(next)
  if (ch === 10 || ch === 13) {
    return -1
  }
  if (ch === 92) {
    let i = next + 2
    while (i < len && i - quotePos <= 16) {
      const cur = src.charCodeAt(i)
      if (cur === 39) {
        return i + 1
      }
      if (cur === 10 || cur === 13) {
        return -1
      }
      i += 1
    }
    return -1
  }
  const cp = src.codePointAt(next)
  const step = cp !== undefined && cp > 0xffff ? 2 : 1
  if (next + step < len && src.charCodeAt(next + step) === 39) {
    return next + step + 1
  }
  return -1
}

export function tokenizeRust(src: string): readonly RustToken[] {
  const tokens: RustToken[] = []
  const len = src.length
  let i = 0
  let line = 1
  let lineStart = 0

  const advanceLineTracking = (from: number, to: number): void => {
    for (let k = from; k < to; k++) {
      if (src.charCodeAt(k) === 10) {
        line += 1
        lineStart = k + 1
      }
    }
  }

  while (i < len) {
    const ch = src.charCodeAt(i)

    if (ch === 32 || ch === 9 || ch === 13 || ch === 10) {
      if (ch === 10) {
        line += 1
        lineStart = i + 1
      }
      i += 1
      continue
    }

    const startLine = line
    const startCol = i - lineStart + 1

    if (ch === 47 && i + 1 < len) {
      const next = src.charCodeAt(i + 1)
      if (next === 47) {
        let end = i + 2
        while (end < len && src.charCodeAt(end) !== 10) {
          end += 1
        }
        tokens.push({
          kind: "comment",
          text: src.slice(i, end),
          line: startLine,
          col: startCol,
          start: i,
          end,
        })
        i = end
        continue
      }
      if (next === 42) {
        let depth = 1
        let end = i + 2
        while (end < len && depth > 0) {
          if (src.charCodeAt(end) === 47 && end + 1 < len && src.charCodeAt(end + 1) === 42) {
            depth += 1
            end += 2
          } else if (
            src.charCodeAt(end) === 42 &&
            end + 1 < len &&
            src.charCodeAt(end + 1) === 47
          ) {
            depth -= 1
            end += 2
          } else {
            end += 1
          }
        }
        advanceLineTracking(i, end)
        tokens.push({
          kind: "comment",
          text: src.slice(i, end),
          line: startLine,
          col: startCol,
          start: i,
          end,
        })
        i = end
        continue
      }
    }

    if (ch === 114 || ch === 98 || ch === 99) {
      const rawEnd = matchRawString(src, i)
      if (rawEnd !== -1) {
        advanceLineTracking(i, rawEnd)
        tokens.push({
          kind: "string",
          text: src.slice(i, rawEnd),
          line: startLine,
          col: startCol,
          start: i,
          end: rawEnd,
        })
        i = rawEnd
        continue
      }
    }

    if ((ch === 98 || ch === 99) && i + 1 < len && src.charCodeAt(i + 1) === 34) {
      const end = scanQuotedString(src, i + 1)
      advanceLineTracking(i, end)
      tokens.push({
        kind: "string",
        text: src.slice(i, end),
        line: startLine,
        col: startCol,
        start: i,
        end,
      })
      i = end
      continue
    }

    if (ch === 98 && i + 1 < len && src.charCodeAt(i + 1) === 39) {
      const end = matchCharLiteral(src, i + 1)
      if (end !== -1) {
        tokens.push({
          kind: "char",
          text: src.slice(i, end),
          line: startLine,
          col: startCol,
          start: i,
          end,
        })
        i = end
        continue
      }
    }

    if (ch === 34) {
      const end = scanQuotedString(src, i)
      advanceLineTracking(i, end)
      tokens.push({
        kind: "string",
        text: src.slice(i, end),
        line: startLine,
        col: startCol,
        start: i,
        end,
      })
      i = end
      continue
    }

    if (ch === 39) {
      const charEnd = matchCharLiteral(src, i)
      if (charEnd !== -1) {
        tokens.push({
          kind: "char",
          text: src.slice(i, charEnd),
          line: startLine,
          col: startCol,
          start: i,
          end: charEnd,
        })
        i = charEnd
        continue
      }
      if (i + 1 < len && isIdentStart(src.charCodeAt(i + 1))) {
        let end = i + 2
        while (end < len && isIdentContinue(src.charCodeAt(end))) {
          end += 1
        }
        tokens.push({
          kind: "lifetime",
          text: src.slice(i, end),
          line: startLine,
          col: startCol,
          start: i,
          end,
        })
        i = end
        continue
      }
    }

    if (
      ch === 114 &&
      i + 2 < len &&
      src.charCodeAt(i + 1) === 35 &&
      isIdentStart(src.charCodeAt(i + 2))
    ) {
      let end = i + 3
      while (end < len && isIdentContinue(src.charCodeAt(end))) {
        end += 1
      }
      tokens.push({
        kind: "ident",
        text: src.slice(i, end),
        line: startLine,
        col: startCol,
        start: i,
        end,
      })
      i = end
      continue
    }

    if (isIdentStart(ch)) {
      let end = i + 1
      while (end < len && isIdentContinue(src.charCodeAt(end))) {
        end += 1
      }
      tokens.push({
        kind: "ident",
        text: src.slice(i, end),
        line: startLine,
        col: startCol,
        start: i,
        end,
      })
      i = end
      continue
    }

    if (isDigit(ch)) {
      let end = i + 1
      while (end < len) {
        const c = src.charCodeAt(end)
        if (isIdentContinue(c)) {
          end += 1
          continue
        }
        if (
          c === 46 &&
          end + 1 < len &&
          src.charCodeAt(end + 1) !== 46 &&
          isDigit(src.charCodeAt(end + 1))
        ) {
          end += 1
          continue
        }
        if (
          (c === 43 || c === 45) &&
          end > i &&
          (src.charCodeAt(end - 1) === 101 || src.charCodeAt(end - 1) === 69)
        ) {
          end += 1
          continue
        }
        break
      }
      tokens.push({
        kind: "number",
        text: src.slice(i, end),
        line: startLine,
        col: startCol,
        start: i,
        end,
      })
      i = end
      continue
    }

    if (i + 2 < len) {
      const s3 = src.slice(i, i + 3)
      if (THREE_CHAR_OPS.has(s3)) {
        tokens.push({
          kind: "punct",
          text: s3,
          line: startLine,
          col: startCol,
          start: i,
          end: i + 3,
        })
        i += 3
        continue
      }
    }
    if (i + 1 < len) {
      const s2 = src.slice(i, i + 2)
      if (TWO_CHAR_OPS.has(s2)) {
        tokens.push({
          kind: "punct",
          text: s2,
          line: startLine,
          col: startCol,
          start: i,
          end: i + 2,
        })
        i += 2
        continue
      }
    }

    tokens.push({
      kind: "punct",
      text: src.slice(i, i + 1),
      line: startLine,
      col: startCol,
      start: i,
      end: i + 1,
    })
    i += 1
  }

  return tokens
}

export function findMatchingClose(
  tokens: readonly RustToken[],
  openIdx: number,
  open: string,
  close: string,
): number {
  let depth = 0
  for (let i = openIdx; i < tokens.length; i++) {
    const t = tokens[i]
    if (t === undefined || t.kind !== "punct") {
      continue
    }
    if (t.text === open) {
      depth += 1
    } else if (t.text === close) {
      depth -= 1
      if (depth === 0) {
        return i
      }
    }
  }
  return tokens.length - 1
}

function isTestAttributeBody(body: readonly RustToken[]): boolean {
  if (body.length === 0) {
    return false
  }
  const first = body[0]
  if (first === undefined || first.kind !== "ident") {
    return false
  }

  if (body.length === 1 && (first.text === "test" || first.text === "wasm_bindgen_test")) {
    return true
  }

  let sawColons = false
  for (let i = 0; i < body.length; i++) {
    const tok = body[i]
    if (tok === undefined) {
      continue
    }
    if (tok.kind === "punct" && tok.text === "(") {
      break
    }
    if (tok.kind === "punct" && tok.text === "::") {
      sawColons = true
    }
    if (
      sawColons &&
      tok.kind === "ident" &&
      (tok.text === "test" || tok.text === "wasm_bindgen_test")
    ) {
      const next = body[i + 1]
      if (next === undefined || (next.kind === "punct" && next.text === "(")) {
        return true
      }
    }
  }

  if (first.text === "cfg" && body[1]?.text === "(") {
    let notDepth = 0
    let parenDepth = 0
    for (let i = 2; i < body.length; i++) {
      const tok = body[i]
      if (tok === undefined) {
        continue
      }
      if (tok.kind === "ident" && tok.text === "not" && body[i + 1]?.text === "(") {
        notDepth += 1
        parenDepth += 1
        i += 1
        continue
      }
      if (tok.kind === "punct" && tok.text === "(") {
        if (notDepth > 0) {
          parenDepth += 1
        }
        continue
      }
      if (tok.kind === "punct" && tok.text === ")") {
        if (notDepth > 0) {
          parenDepth -= 1
          if (parenDepth === 0) {
            notDepth = 0
          }
        }
        continue
      }
      if (notDepth === 0 && tok.kind === "ident" && tok.text === "test") {
        const prev = body[i - 1]
        const next = body[i + 1]
        const prevOk = prev !== undefined && (prev.text === "(" || prev.text === ",")
        const nextOk = next !== undefined && (next.text === ")" || next.text === ",")
        if (prevOk && nextOk) {
          return true
        }
      }
    }
  }

  return false
}

export function markTestCodeTokens(codeTokens: readonly RustToken[]): Uint8Array {
  const n = codeTokens.length
  const isTest = new Uint8Array(n)

  let i = 0
  while (i < n) {
    const tok = codeTokens[i]
    if (tok === undefined || tok.kind !== "punct" || tok.text !== "#") {
      i += 1
      continue
    }

    const inner = codeTokens[i + 1]?.kind === "punct" && codeTokens[i + 1]?.text === "!"
    const bracketIdx = inner ? i + 2 : i + 1
    if (codeTokens[bracketIdx]?.kind !== "punct" || codeTokens[bracketIdx]?.text !== "[") {
      i += 1
      continue
    }

    const closeBracket = findMatchingClose(codeTokens, bracketIdx, "[", "]")
    const body = codeTokens.slice(bracketIdx + 1, closeBracket)

    if (!isTestAttributeBody(body)) {
      i = closeBracket + 1
      continue
    }

    if (inner) {
      isTest.fill(1, i)
      break
    }

    let cursor = closeBracket + 1
    while (
      cursor < n &&
      codeTokens[cursor]?.kind === "punct" &&
      codeTokens[cursor]?.text === "#" &&
      codeTokens[cursor + 1]?.kind === "punct" &&
      codeTokens[cursor + 1]?.text === "["
    ) {
      cursor = findMatchingClose(codeTokens, cursor + 1, "[", "]") + 1
    }

    let paren = 0
    let bracket = 0
    let itemEnd = cursor
    while (cursor < n) {
      const cur = codeTokens[cursor]
      if (cur === undefined) {
        break
      }
      if (cur.kind === "punct") {
        if (cur.text === "(") {
          paren += 1
        } else if (cur.text === ")") {
          paren = Math.max(0, paren - 1)
        } else if (cur.text === "[") {
          bracket += 1
        } else if (cur.text === "]") {
          bracket = Math.max(0, bracket - 1)
        } else if (paren === 0 && bracket === 0) {
          if (cur.text === "{") {
            itemEnd = findMatchingClose(codeTokens, cursor, "{", "}")
            break
          }
          if (cur.text === ";") {
            itemEnd = cursor
            break
          }
        }
      }
      cursor += 1
      itemEnd = cursor
    }

    const limit = Math.min(itemEnd, n - 1)
    for (let k = i; k <= limit; k++) {
      isTest[k] = 1
    }
    i = limit + 1
  }

  return isTest
}

/**
 * Convenience wrapper returning all tokens (including comments) annotated with
 * whether each token lies inside a `#[cfg(test)]`, `#![cfg(test)]`, or
 * `#[test]` / `#[*::test]` item.
 */
export function lexRust(src: string): readonly LexedRustToken[] {
  const all = tokenizeRust(src)
  const codeTokens: RustToken[] = []
  const codeIndices: number[] = []
  for (let i = 0; i < all.length; i++) {
    const tok = all[i]
    if (tok !== undefined && tok.kind !== "comment") {
      codeTokens.push(tok)
      codeIndices.push(i)
    }
  }
  const testMarks = markTestCodeTokens(codeTokens)
  const inTestAll = new Uint8Array(all.length)
  for (let k = 0; k < codeIndices.length; k++) {
    if (testMarks[k] === 1) {
      const idx = codeIndices[k]
      if (idx !== undefined) {
        inTestAll[idx] = 1
      }
    }
  }
  return all.map((tok, idx) => ({
    ...tok,
    inTest: inTestAll[idx] === 1,
  }))
}
