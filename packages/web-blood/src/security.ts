/**
 * `@nifrajs/web-blood/security` — Security boundary guards for pre-alpha Blood/WASM modules.
 *
 * Enforces:
 * - Same-origin (or explicitly allowlisted HTTPS origin) `.wasm` URLs without path traversal
 *   (including percent-encoded `%2e%2e`, backslashes, and NUL bytes).
 * - Bounded, prototype-pollution-free JSON props payloads with a key-count cap to mitigate
 *   Blood's pre-alpha `std.Map` Hash DoS caveat before data enters WASM linear memory.
 * - Multi-line, comment-aware browser-target effect auditing so server-only Blood `needs { ... }`
 *   capabilities cannot silently enter client bundles.
 */

export const DEFAULT_MAX_PROPS_BYTES = 262_144
export const DEFAULT_MAX_PROPS_KEYS = 512
export const DEFAULT_MAX_PROPS_DEPTH = 32

const POISON_KEYS = new Set(["__proto__", "constructor", "prototype"])

/** Blood capabilities/packages that must never be required by browser-targeted WASM islands. */
export const FORBIDDEN_BROWSER_EFFECTS: ReadonlySet<string> = new Set([
  "std.sys.Fs",
  "std.sys.Env",
  "std.sys.Process",
  "std.net",
  "std.os",
  "std.crypto",
  "std.tls",
  "sql",
  "sql.sqlite",
  "bsqlite",
  "pg",
  "redis",
  "kv",
])

export interface WasmUrlOptions {
  /** Optional allowlist of trusted HTTPS origins (e.g. `["https://cdn.example.com"]`). */
  readonly allowedOrigins?: readonly string[] | undefined
}

function hasControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i)
    if (code <= 0x1f || code === 0x7f) return true
  }
  return false
}

function isSafeWasmPathname(pathname: string): boolean {
  let current = pathname
  let stabilized = false
  for (let pass = 0; pass < 3; pass++) {
    if (hasControlChars(current) || current.includes("\\")) return false
    if (current.split("/").includes("..")) return false
    if (!current.endsWith(".wasm")) return false
    let next: string
    try {
      next = decodeURIComponent(current)
    } catch {
      return false
    }
    if (next === current) {
      stabilized = true
      break
    }
    current = next
  }
  if (!stabilized) {
    try {
      if (decodeURIComponent(current) !== current) return false
    } catch {
      return false
    }
  }
  if (hasControlChars(current) || current.includes("\\")) return false
  if (current.split("/").includes("..")) return false
  return current.endsWith(".wasm")
}

/**
 * Validates that a `.wasm` asset URL is either a safe root-relative path (`/assets/app.wasm`)
 * or an HTTPS URL whose origin is explicitly allowlisted. Blocks `javascript:`, `data:`,
 * `blob:`, protocol-relative URLs (`//evil.com`), control characters, and `..` / `%2e%2e` traversal.
 */
export function isAllowedWasmUrl(rawUrl: string, options: WasmUrlOptions = {}): boolean {
  const url = rawUrl.trim()
  if (url.length === 0 || hasControlChars(url) || url.includes("\\")) return false

  // Root-relative same-origin path (reject `//protocol-relative`).
  if (url.startsWith("/") && !url.startsWith("//")) {
    const pathname = url.split(/[?#]/, 1)[0] ?? ""
    return isSafeWasmPathname(pathname)
  }

  // Absolute URL: require explicit origin allowlist + HTTPS.
  if (options.allowedOrigins === undefined || options.allowedOrigins.length === 0) {
    return false
  }
  try {
    const parsed = new URL(url)
    if (parsed.protocol !== "https:") return false
    if (!options.allowedOrigins.includes(parsed.origin)) return false
    return isSafeWasmPathname(parsed.pathname)
  } catch {
    return false
  }
}

export interface PropsValidationOptions {
  /** Max UTF-8 byte length of the serialized JSON payload (default 256 KiB). */
  readonly maxBytes?: number | undefined
  /** Max total object keys across the payload tree (default 512, mitigates Hash DoS). */
  readonly maxKeys?: number | undefined
  /** Max nesting depth (default 32). */
  readonly maxDepth?: number | undefined
}

export interface PropsValidationResult {
  readonly ok: boolean
  readonly value?: unknown
  readonly byteLength?: number
  readonly reason?: string
}

const UTF8_ENCODER = new TextEncoder()

function inspectValue(
  value: unknown,
  depth: number,
  maxDepth: number,
  state: { keys: number; readonly maxKeys: number },
): string | null {
  if (depth > maxDepth) return `props nesting depth exceeds limit (${maxDepth})`
  if (value === null || typeof value !== "object") return null

  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      const err = inspectValue(value[i], depth + 1, maxDepth, state)
      if (err !== null) return err
    }
    return null
  }

  const keys = Object.keys(value)
  state.keys += keys.length
  if (state.keys > state.maxKeys) {
    return `props key count (${state.keys}) exceeds limit (${state.maxKeys})`
  }
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i]!
    if (POISON_KEYS.has(key)) {
      return `forbidden prototype-pollution key "${key}" in props`
    }
    const err = inspectValue(Reflect.get(value, key), depth + 1, maxDepth, state)
    if (err !== null) return err
  }
  return null
}

/**
 * Parses (if string) and validates a JSON props payload before crossing into Blood/WASM memory.
 */
export function validatePropsPayload(
  input: unknown,
  options: PropsValidationOptions = {},
): PropsValidationResult {
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_PROPS_BYTES
  const maxKeys = options.maxKeys ?? DEFAULT_MAX_PROPS_KEYS
  const maxDepth = options.maxDepth ?? DEFAULT_MAX_PROPS_DEPTH
  if (
    !Number.isFinite(maxBytes) ||
    maxBytes < 0 ||
    !Number.isFinite(maxKeys) ||
    maxKeys < 0 ||
    !Number.isFinite(maxDepth) ||
    maxDepth < 0
  ) {
    throw new RangeError(
      "@nifrajs/web-blood: props validation limits must be finite non-negative numbers",
    )
  }

  let byteLength: number
  let parsed: unknown

  if (typeof input === "string") {
    byteLength = UTF8_ENCODER.encode(input).length
    if (byteLength > maxBytes) {
      return {
        ok: false,
        byteLength,
        reason: `props size (${byteLength} bytes) exceeds limit (${maxBytes})`,
      }
    }
    try {
      parsed = JSON.parse(input)
    } catch {
      return { ok: false, byteLength, reason: "invalid JSON in props payload" }
    }
  } else {
    if (input === undefined) {
      return { ok: true, value: undefined, byteLength: 0 }
    }
    let serialized: string | undefined
    try {
      serialized = JSON.stringify(input)
    } catch {
      return { ok: false, reason: "props value is not JSON-serializable" }
    }
    if (serialized === undefined) {
      return { ok: false, reason: "props value is not JSON-serializable" }
    }
    byteLength = UTF8_ENCODER.encode(serialized).length
    if (byteLength > maxBytes) {
      return {
        ok: false,
        byteLength,
        reason: `props size (${byteLength} bytes) exceeds limit (${maxBytes})`,
      }
    }
    parsed = JSON.parse(serialized)
  }

  const state = { keys: 0, maxKeys }
  const err = inspectValue(parsed, 0, maxDepth, state)
  if (err !== null) {
    return { ok: false, reason: err }
  }
  // `1e20` parses to a longer spelling: the limit must hold for what gets serialized again.
  if (typeof input === "string") {
    byteLength = UTF8_ENCODER.encode(JSON.stringify(parsed)).length
    if (byteLength > maxBytes) {
      return {
        ok: false,
        byteLength,
        reason: `props size (${byteLength} bytes) exceeds limit (${maxBytes})`,
      }
    }
  }
  return { ok: true, value: parsed, byteLength }
}

export interface BloodEffectViolation {
  readonly effect: string
  readonly line: number
}

function stripBloodCommentsAndStringsPreservingLines(source: string): string {
  let out = ""
  let i = 0
  while (i < source.length) {
    const ch = source[i]!
    const next = source[i + 1]
    if (ch === "'" && next !== undefined && next !== "\n") {
      // Handle single-quoted char literals (e.g. `'"'`, `'\''`, `'\\'`) without misreading lifetimes (`'a`).
      if (next === "\\" && source[i + 3] === "'") {
        out += "    "
        i += 4
        continue
      }
      if (next !== "\\" && source[i + 2] === "'") {
        out += "   "
        i += 3
        continue
      }
    }
    if (ch === '"') {
      out += " "
      i++
      while (i < source.length) {
        const sc = source[i]!
        if (sc === "\\" && i + 1 < source.length) {
          if (source[i + 1] === "\n") out += "\n"
          else out += "  "
          i += 2
        } else if (sc === '"') {
          out += " "
          i++
          break
        } else {
          out += sc === "\n" ? "\n" : " "
          i++
        }
      }
    } else if (ch === "/" && next === "/") {
      while (i < source.length && source[i] !== "\n") i++
    } else if (ch === "/" && next === "*") {
      i += 2
      while (i < source.length && !(source[i] === "*" && source[i + 1] === "/")) {
        if (source[i] === "\n") out += "\n"
        i++
      }
      i += 2
    } else {
      out += ch
      i++
    }
  }
  return out
}

/**
 * Scans Blood source code (including multi-line `needs { ... }` clauses) for forbidden host-I/O
 * or unaudited crypto/TLS capabilities in a browser-targeted WASM package.
 */
export function auditBloodBrowserEffects(
  source: string,
  forbidden: ReadonlySet<string> = FORBIDDEN_BROWSER_EFFECTS,
): readonly BloodEffectViolation[] {
  const sanitized = stripBloodCommentsAndStringsPreservingLines(source)
  const forbiddenPrefixes = [...forbidden].map((prefix) => `${prefix}.`)
  const violations: BloodEffectViolation[] = []
  const needsPattern = /\bneeds\s*\{([^}]*)\}/g

  for (
    let match = needsPattern.exec(sanitized);
    match !== null;
    match = needsPattern.exec(sanitized)
  ) {
    const clause = match[1] ?? ""
    const clauseStart = match.index + match[0].indexOf("{") + 1
    let offset = 0
    for (const rawPart of clause.split(",")) {
      const token = rawPart.trim()
      const effectName = token.split(/[\s<(:]/, 1)[0] ?? ""
      if (effectName.length > 0) {
        const isForbidden =
          forbidden.has(effectName) ||
          forbiddenPrefixes.some((prefix) => effectName.startsWith(prefix))
        if (isForbidden) {
          const tokenPos = clauseStart + offset + rawPart.indexOf(token)
          const line = sanitized.slice(0, tokenPos).split("\n").length
          violations.push({ effect: effectName, line })
        }
      }
      offset += rawPart.length + 1
    }
  }

  return violations
}
