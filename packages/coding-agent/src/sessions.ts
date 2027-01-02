import { constants as FS_CONSTANTS } from "node:fs"
import { type FileHandle, lstat, mkdir, open, rename, unlink, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"

const DEFAULT_MAX_SESSION_ENTRIES = 4_096
const DEFAULT_MAX_SESSION_BYTES = 8 * 1024 * 1024
const MAX_SESSION_ENTRIES = 100_000
const MAX_SESSION_BYTES = 128 * 1024 * 1024
// `node:constants` does not expose the POSIX-only named export on Windows in Bun.
// Read it from the platform-safe `node:fs` constants object and fall back to zero;
// the Windows open path uses its lstat/open/lstat guard instead of this flag.
const O_APPEND = FS_CONSTANTS.O_APPEND
const O_CREAT = FS_CONSTANTS.O_CREAT
const O_RDONLY = FS_CONSTANTS.O_RDONLY
const O_WRONLY = FS_CONSTANTS.O_WRONLY
const O_NOFOLLOW = FS_CONSTANTS.O_NOFOLLOW ?? 0

export interface SessionLogEntry {
  readonly version: 1
  readonly sessionId: string
  readonly seq: number
  readonly at: number
  readonly type: string
  readonly payload?: unknown
  readonly pinned?: boolean
}

export interface SessionStore {
  append(
    sessionId: string,
    type: string,
    payload?: unknown,
    options?: { readonly pinned?: boolean },
  ): Promise<SessionLogEntry>
  /** Read at most `limit` retained entries from the tail of the session log. */
  read(sessionId: string, limit?: number): Promise<readonly SessionLogEntry[]>
  checkpoint(sessionId: string, payload: unknown): Promise<void>
  fork(sessionId: string, targetSessionId?: string): Promise<string>
}

export interface FileSessionStoreOptions {
  readonly root: string
  readonly maxEntryBytes?: number
  /** Maximum retained JSONL entries per session. Defaults to 4,096. */
  readonly maxEntries?: number
  /** Maximum retained JSONL bytes per session. Defaults to 8 MiB. */
  readonly maxBytes?: number
}

/**
 * Small append-only JSONL store. It stores redacted, bounded event evidence rather than raw model
 * transcripts, so session recovery is useful without turning the agent into a memory sink.
 */
export class FileSessionStore implements SessionStore {
  private readonly root: string
  private readonly maxEntryBytes: number
  private readonly maxEntries: number
  private readonly maxBytes: number
  private readonly sequences = new Map<string, number>()
  // Entries and bytes in each session file this store has written, so an append under the caps
  // needs no read of the log to know it.
  private readonly tallies = new Map<string, SessionTally>()
  private readonly locks = new Map<string, Promise<void>>()

  constructor(options: FileSessionStoreOptions) {
    this.root = options.root
    this.maxEntryBytes = options.maxEntryBytes ?? 256 * 1024
    if (!Number.isSafeInteger(this.maxEntryBytes) || this.maxEntryBytes < 1024)
      throw new RangeError("session store: maxEntryBytes must be at least 1024")
    this.maxEntries = options.maxEntries ?? DEFAULT_MAX_SESSION_ENTRIES
    if (
      !Number.isSafeInteger(this.maxEntries) ||
      this.maxEntries < 1 ||
      this.maxEntries > MAX_SESSION_ENTRIES
    )
      throw new RangeError(`session store: maxEntries must be between 1 and ${MAX_SESSION_ENTRIES}`)
    this.maxBytes = options.maxBytes ?? DEFAULT_MAX_SESSION_BYTES
    if (
      !Number.isSafeInteger(this.maxBytes) ||
      this.maxBytes < this.maxEntryBytes + 1 ||
      this.maxBytes > MAX_SESSION_BYTES
    )
      throw new RangeError(
        `session store: maxBytes must be between maxEntryBytes+1 and ${MAX_SESSION_BYTES}`,
      )
  }

  async append(
    sessionId: string,
    type: string,
    payload?: unknown,
    options: { readonly pinned?: boolean } = {},
  ): Promise<SessionLogEntry> {
    validateToken(sessionId, "sessionId")
    if (!/^[a-z][a-z0-9._:-]{0,63}$/.test(type))
      throw new TypeError("session store: invalid event type")
    return this.withSessionLock(sessionId, async () => {
      await mkdir(this.root, { recursive: true })
      const nextSeq = await this.nextSequence(sessionId)
      const entryObj: {
        version: 1
        sessionId: string
        seq: number
        at: number
        type: string
        payload?: unknown
        pinned?: boolean
      } = {
        version: 1,
        sessionId,
        seq: nextSeq,
        at: Date.now(),
        type,
      }
      if (payload !== undefined) {
        entryObj.payload = boundValue(redactValue(payload), this.maxEntryBytes)
      }
      if (options.pinned === true) entryObj.pinned = true
      const entry: SessionLogEntry = Object.freeze(entryObj)
      const line = JSON.stringify(entry)
      if (Buffer.byteLength(line, "utf8") > this.maxEntryBytes)
        throw new RangeError("session store: event exceeds maxEntryBytes")
      const path = this.pathFor(sessionId)
      const tally = await this.tallyOf(sessionId)
      const file = await openSessionFile(path, O_APPEND | O_CREAT | O_WRONLY, 0o600)
      // A write cut short leaves a line with no end: close it, or this entry is read as part of it.
      const separator = tally.torn ? "\n" : ""
      try {
        await file.writeFile(`${separator}${line}\n`, "utf8")
      } catch (error) {
        this.tallies.delete(sessionId)
        throw error
      } finally {
        await file.close()
      }
      tally.torn = false
      tally.entries += 1
      tally.bytes += Buffer.byteLength(line, "utf8") + separator.length + 1
      this.sequences.set(sessionId, nextSeq)
      if (tally.entries > this.maxEntries || tally.bytes > this.maxBytes)
        await this.compact(sessionId, tally)
      return entry
    })
  }

  async read(sessionId: string, limit = this.maxEntries): Promise<readonly SessionLogEntry[]> {
    validateToken(sessionId, "sessionId")
    if (!Number.isSafeInteger(limit) || limit < 1)
      throw new RangeError("session store: read limit must be a positive safe integer")
    const boundedLimit = Math.min(limit, this.maxEntries)
    return this.withSessionLock(sessionId, () => this.readUnlocked(sessionId, boundedLimit))
  }

  async checkpoint(sessionId: string, payload: unknown): Promise<void> {
    validateToken(sessionId, "sessionId")
    await this.withSessionLock(sessionId, async () => {
      const target = join(this.root, `${sessionFileStem(sessionId)}.checkpoint.json`)
      const temporary = `${target}.${process.pid}.${crypto.randomUUID()}.tmp`
      await mkdir(dirname(target), { recursive: true })
      const content = JSON.stringify({
        version: 1,
        sessionId,
        at: Date.now(),
        payload: boundValue(redactValue(payload), this.maxEntryBytes),
      })
      // Exclusive creation prevents a local peer from planting a symlink at the temporary path.
      await writeFile(temporary, content, { encoding: "utf8", flag: "wx", mode: 0o600 })
      try {
        await rename(temporary, target)
      } catch (error) {
        await unlink(temporary).catch(() => {})
        throw error
      }
    })
  }

  async fork(
    sessionId: string,
    targetSessionId = `${sessionId}:fork:${Date.now().toString(36)}`,
  ): Promise<string> {
    validateToken(sessionId, "sessionId")
    validateToken(targetSessionId, "targetSessionId")
    return this.withSessionLock(sessionId, async () => {
      const entries = await this.readUnlocked(sessionId, this.maxEntries)
      await mkdir(this.root, { recursive: true })
      const target = this.pathFor(targetSessionId)
      const lines = entries.map((entry, index) =>
        JSON.stringify({ ...entry, sessionId: targetSessionId, seq: index }),
      )
      // A caller must never be able to overwrite an existing session by choosing its id. The
      // exclusive create also refuses a pre-planted symlink at the destination.
      await writeFile(target, lines.length === 0 ? "" : `${lines.join("\n")}\n`, {
        encoding: "utf8",
        flag: "wx",
        mode: 0o600,
      })
      this.sequences.set(targetSessionId, Math.max(0, lines.length - 1))
      this.tallies.delete(targetSessionId)
      return targetSessionId
    })
  }

  private pathFor(sessionId: string): string {
    return join(this.root, `${sessionFileStem(sessionId)}.jsonl`)
  }

  private async nextSequence(sessionId: string): Promise<number> {
    const cached = this.sequences.get(sessionId)
    if (cached !== undefined) return cached + 1
    const entries = await this.readUnlocked(sessionId, 1)
    return (entries.at(-1)?.seq ?? -1) + 1
  }

  /** The session file's tally, read once: its size, and how many entries its bounded tail holds. */
  private async tallyOf(sessionId: string): Promise<SessionTally> {
    const cached = this.tallies.get(sessionId)
    if (cached !== undefined) return cached
    const tally: SessionTally = { entries: 0, bytes: 0, torn: false }
    const path = this.pathFor(sessionId)
    try {
      const file = await openSessionFile(path, O_RDONLY)
      try {
        tally.bytes = (await file.stat()).size
        if (tally.bytes > 0) {
          const last = Buffer.alloc(1)
          await file.read(last, 0, 1, tally.bytes - 1)
          tally.torn = last[0] !== 10
        }
      } finally {
        await file.close()
      }
      tally.entries = parseSessionEntries(
        await this.readTailText(path, this.maxEntries + 1, this.maxBytes + this.maxEntryBytes),
        sessionId,
      ).length
    } catch (error) {
      if (!isNotFound(error)) throw error
    }
    this.tallies.set(sessionId, tally)
    return tally
  }

  /**
   * Rewrite the log down to a low-water mark below both caps, so the next rewrite is a quarter of the
   * caps of appends away rather than the very next append.
   */
  private async compact(sessionId: string, tally: SessionTally): Promise<void> {
    const path = this.pathFor(sessionId)
    // The tail read is bounded by the retention cap plus one maximum-sized line. This keeps
    // compaction memory bounded even if a pre-existing log is already oversized.
    const recent = parseSessionEntries(
      await this.readTailText(path, this.maxEntries + 1, this.maxBytes + this.maxEntryBytes),
      sessionId,
    )
    const retained = retainEntries(
      recent,
      Math.max(1, Math.floor((this.maxEntries * 3) / 4)),
      Math.max(Math.floor((this.maxBytes * 3) / 4), this.maxEntryBytes + 1),
    )
    if (retained.length === 0) return
    const content = `${retained.map((entry) => JSON.stringify(entry)).join("\n")}\n`
    const temporary = `${path}.${process.pid}.${crypto.randomUUID()}.tmp`
    await writeFile(temporary, content, { encoding: "utf8", flag: "wx", mode: 0o600 })
    try {
      await rename(temporary, path)
    } catch (error) {
      await unlink(temporary).catch(() => {})
      this.tallies.delete(sessionId)
      throw error
    }
    tally.entries = retained.length
    tally.bytes = Buffer.byteLength(content, "utf8")
    this.sequences.set(sessionId, retained.at(-1)!.seq)
  }

  private async readTailText(
    path: string,
    minimumLines: number,
    maxBytes: number,
  ): Promise<string> {
    const file = await openSessionFile(path, O_RDONLY)
    try {
      const size = (await file.stat()).size
      let end = size
      let remaining = Math.min(size, maxBytes)
      const chunks: Buffer[] = []
      const chunkBytes = 64 * 1024
      let newlines = 0
      while (remaining > 0) {
        const take = Math.min(remaining, chunkBytes)
        end -= take
        const bytes = Buffer.allocUnsafe(take)
        const result = await file.read(bytes, 0, take, end)
        const chunk = bytes.subarray(0, result.bytesRead)
        chunks.unshift(chunk)
        remaining -= result.bytesRead
        for (let at = chunk.indexOf(10); at !== -1; at = chunk.indexOf(10, at + 1)) newlines++
        // Before the start of the file, what precedes the first newline is a partial line.
        const completeLines = end > 0 ? newlines - 1 : newlines + 1
        if (completeLines >= minimumLines || end === 0 || result.bytesRead === 0) break
      }
      return Buffer.concat(chunks).toString("utf8")
    } finally {
      await file.close()
    }
  }

  private async readUnlocked(
    sessionId: string,
    boundedLimit: number,
  ): Promise<readonly SessionLogEntry[]> {
    try {
      const text = await this.readTailText(this.pathFor(sessionId), boundedLimit, this.maxBytes)
      const entries = parseSessionEntries(text, sessionId)
      const last = entries.at(-1)?.seq
      if (last !== undefined) this.sequences.set(sessionId, last)
      return Object.freeze(entries.slice(-boundedLimit))
    } catch (error) {
      if (isNotFound(error)) return Object.freeze([])
      throw error
    }
  }

  private async withSessionLock<T>(sessionId: string, operation: () => Promise<T>): Promise<T> {
    const previous = this.locks.get(sessionId) ?? Promise.resolve()
    let release!: () => void
    const current = new Promise<void>((resolve) => {
      release = resolve
    })
    this.locks.set(sessionId, current)
    await previous
    try {
      return await operation()
    } finally {
      release()
      if (this.locks.get(sessionId) === current) this.locks.delete(sessionId)
    }
  }
}

interface SessionTally {
  entries: number
  bytes: number
  /** The file ends inside a line. */
  torn: boolean
}

export interface ContextRecord {
  readonly kind: string
  readonly content: string
  readonly pinned?: boolean
}

export interface CompactionReport {
  readonly before: number
  readonly after: number
  readonly removed: number
  readonly reason: "manual" | "threshold" | "overflow" | "workflow"
}

export interface ContextWindowOptions {
  readonly maxTokens?: number
  readonly keepRecent?: number
  readonly maxSummaryChars?: number
  /** Optional extension-owned summary function. It cannot alter authoritative records. */
  readonly summarize?: (records: readonly ContextRecord[], maxChars: number) => string
}

/**
 * In-memory prompt window with automatic, deterministic compaction and a hard size ceiling. Pinned
 * and authoritative records survive compaction, newest first, within half of `maxTokens`; older ones
 * are folded into the summary like any other record. The session store keeps every one of them.
 */
export class ContextWindow {
  private readonly maxTokens: number
  private readonly keepRecent: number
  private readonly maxSummaryChars: number
  private readonly summarizeRecord: (records: readonly ContextRecord[], maxChars: number) => string
  private records: ContextRecord[] = []

  constructor(options: ContextWindowOptions = {}) {
    this.maxTokens = options.maxTokens ?? 32_000
    this.keepRecent = options.keepRecent ?? 24
    this.maxSummaryChars = options.maxSummaryChars ?? 4_096
    this.summarizeRecord = options.summarize ?? summarize
    if (!Number.isSafeInteger(this.maxTokens) || this.maxTokens < 256)
      throw new RangeError("context window: maxTokens must be at least 256")
    if (!Number.isSafeInteger(this.keepRecent) || this.keepRecent < 1)
      throw new RangeError("context window: keepRecent must be positive")
  }

  get tokens(): number {
    return estimateTokens(this.records)
  }

  get size(): number {
    return this.records.length
  }

  snapshot(): readonly ContextRecord[] {
    return Object.freeze(this.records.map((record) => Object.freeze({ ...record })))
  }

  /** Restore bounded prompt context from persisted evidence without bypassing compaction rules. */
  restore(records: readonly ContextRecord[]): void {
    this.records = []
    for (const record of records.slice(-Math.max(this.keepRecent * 8, 256))) this.append(record)
  }

  append(record: ContextRecord): CompactionReport | undefined {
    const next: { kind: string; content: string; pinned?: boolean } = {
      kind: record.kind,
      content: record.content.slice(0, this.maxSummaryChars),
    }
    if (record.pinned === true) next.pinned = true
    this.records.push(next)
    if (this.tokens <= this.maxTokens) return undefined
    return this.compact("threshold")
  }

  compact(reason: CompactionReport["reason"] = "manual"): CompactionReport {
    const before = this.tokens
    if (this.records.length <= this.keepRecent) return { before, after: before, removed: 0, reason }
    // A compacted summary is replaceable context, not authoritative evidence. Keeping old pinned
    // summaries in `protectedRecords` would make every threshold compaction grow the live window.
    const protectedRecords = newestWithin(
      this.records.filter(
        (record) =>
          record.kind !== "memory.summary" &&
          (record.pinned === true || isAuthoritative(record.kind)),
      ),
      Math.floor(this.maxTokens / 2),
    )
    const recent = this.records.slice(-this.keepRecent)
    const retained = new Set([...protectedRecords, ...recent])
    const omitted = this.records.filter((record) => !retained.has(record))
    if (omitted.length === 0) return { before, after: before, removed: 0, reason }
    // A summary longer than the window it lives in would defeat the window.
    const summaryChars = Math.min(this.maxSummaryChars, this.maxTokens)
    const summary = this.summarizeRecord(omitted, summaryChars).slice(0, summaryChars)
    this.records = [
      ...protectedRecords,
      { kind: "memory.summary", content: summary, pinned: true },
      ...recent.filter(
        (record) => record.kind !== "memory.summary" && !protectedRecords.includes(record),
      ),
    ]
    const after = this.tokens
    return { before, after, removed: omitted.length, reason }
  }
}

/**
 * Open a session file without following a final-component symlink. Windows Bun does not support
 * the POSIX `O_NOFOLLOW` flag, so it gets a bounded lstat/open/lstat guard instead; the descriptor is
 * checked before any caller write or read. POSIX keeps the kernel-enforced flag for the race-free path.
 */
async function openSessionFile(path: string, flags: number, mode?: number): Promise<FileHandle> {
  if (process.platform !== "win32") {
    return mode === undefined
      ? open(path, flags | O_NOFOLLOW)
      : open(path, flags | O_NOFOLLOW, mode)
  }
  await rejectSessionSymlink(path)
  const file = mode === undefined ? await open(path, flags) : await open(path, flags, mode)
  try {
    await rejectSessionSymlink(path)
    return file
  } catch (error) {
    await file.close()
    throw error
  }
}

async function rejectSessionSymlink(path: string): Promise<void> {
  try {
    if ((await lstat(path)).isSymbolicLink())
      throw new Error("session store: refusing a symbolic-link session file")
  } catch (error) {
    if (isNotFound(error)) return
    throw error
  }
}

// Device names Windows reserves even with an extension after them: `nul.jsonl` is the NUL device.
const WINDOWS_DEVICE = /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i

/**
 * The file name stem for a session id. On Windows a `:` in a file name addresses an NTFS alternate
 * data stream, so it is written as `%3A` there, and an id that starts with a reserved device name has
 * its first character percent-encoded. `%` is outside the id grammar, so no two ids collide.
 */
export function sessionFileStem(sessionId: string, platform = process.platform): string {
  if (platform !== "win32") return sessionId
  const stem = sessionId.replaceAll(":", "%3A")
  return WINDOWS_DEVICE.test(stem)
    ? `%${stem.charCodeAt(0).toString(16).toUpperCase()}${stem.slice(1)}`
    : stem
}

function validateToken(value: string, name: string): void {
  if (!/^[a-zA-Z0-9._:-]{1,128}$/.test(value))
    throw new TypeError(`session store: ${name} must be a bounded token`)
}

function isNotFound(error: unknown): boolean {
  return error !== null && typeof error === "object" && "code" in error && error.code === "ENOENT"
}

function isSessionLogEntry(value: unknown, sessionId: string): value is SessionLogEntry {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false
  const seq: unknown = Reflect.get(value, "seq")
  return (
    Reflect.get(value, "version") === 1 &&
    Reflect.get(value, "sessionId") === sessionId &&
    typeof seq === "number" &&
    Number.isSafeInteger(seq) &&
    typeof Reflect.get(value, "at") === "number" &&
    typeof Reflect.get(value, "type") === "string"
  )
}

/**
 * A row `migrateLegacySession` wrote: the same identity and order, with the event type as `code` and
 * no payload. Read as an entry of that type, so a host pointed at a migrated directory keeps the
 * history and continues its sequence.
 */
function evidenceEntry(value: unknown, sessionId: string): SessionLogEntry | undefined {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined
  const field = (key: string): unknown => Reflect.get(value, key)
  const seq = field("seq")
  const at = field("at")
  const code = field("code")
  if (
    field("version") !== 1 ||
    field("sessionId") !== sessionId ||
    typeof seq !== "number" ||
    !Number.isSafeInteger(seq) ||
    typeof at !== "number" ||
    typeof code !== "string" ||
    field("count") !== 1 ||
    typeof field("digest") !== "string" ||
    "type" in value
  )
    return undefined
  const entry = { version: 1, sessionId, seq, at, type: code } as const
  return field("pinned") === true ? { ...entry, pinned: true } : entry
}

function parseSessionEntries(text: string, sessionId: string): SessionLogEntry[] {
  const entries: SessionLogEntry[] = []
  for (const line of text.split("\n")) {
    if (line.trim().length === 0) continue
    try {
      const value: unknown = JSON.parse(line)
      if (isSessionLogEntry(value, sessionId)) entries.push(Object.freeze(value))
      else {
        const migrated = evidenceEntry(value, sessionId)
        if (migrated !== undefined) entries.push(Object.freeze(migrated))
      }
    } catch {
      // A tail read can begin in the middle of an old line. Invalid records are ignored so a
      // damaged/partially rotated log cannot turn every history request into an unbounded retry.
    }
  }
  return entries
}

function retainEntries(
  entries: readonly SessionLogEntry[],
  maxEntries: number,
  maxBytes: number,
): readonly SessionLogEntry[] {
  const retained: SessionLogEntry[] = []
  let bytes = 0
  for (let index = entries.length - 1; index >= 0 && retained.length < maxEntries; index--) {
    const entry = entries[index]!
    const size = Buffer.byteLength(JSON.stringify(entry), "utf8") + 1
    if (bytes + size > maxBytes) break
    retained.unshift(entry)
    bytes += size
  }
  return retained
}

const SECRET_KEY = /(?:secret|token|password|passwd|authorization|api[-_]?key|private[-_]?key)/i

/** A number under a plural `tokens` key is a usage count (`usedTokens`), unless the rest names a secret. */
function namesSecret(key: string, value: unknown): boolean {
  return SECRET_KEY.test(typeof value === "number" ? key.replace(/tokens/gi, "") : key)
}

function redactValue(value: unknown, key = "", depth = 0): unknown {
  if (depth > 5) return "[depth-limited]"
  if (namesSecret(key, value)) return "[redacted]"
  if (typeof value === "string")
    return value.length > 16_384 ? `${value.slice(0, 16_384)}…[truncated]` : value
  if (Array.isArray(value))
    return value.slice(0, 256).map((item) => redactValue(item, "", depth + 1))
  if (value !== null && typeof value === "object") {
    const result: Record<string, unknown> = {}
    for (const [childKey, childValue] of Object.entries(value).slice(0, 256))
      result[childKey] = redactValue(childValue, childKey, depth + 1)
    return result
  }
  return value
}

function boundValue(value: unknown, maxBytes: number): unknown {
  const text = JSON.stringify(value)
  if (Buffer.byteLength(text, "utf8") <= maxBytes) return value
  return "[payload-truncated]"
}

function estimateTokens(records: readonly ContextRecord[]): number {
  return Math.ceil(
    records.reduce((total, record) => total + record.kind.length + record.content.length, 0) / 4,
  )
}

/** The newest `records` whose estimated tokens fit `budget`, in their original order; at least one. */
function newestWithin(records: readonly ContextRecord[], budget: number): ContextRecord[] {
  const kept: ContextRecord[] = []
  let tokens = 0
  for (let index = records.length - 1; index >= 0; index--) {
    const record = records[index]!
    tokens += estimateTokens([record])
    if (tokens > budget && kept.length > 0) break
    kept.unshift(record)
  }
  return kept
}

function isAuthoritative(kind: string): boolean {
  return (
    kind.startsWith("approval") || kind.startsWith("verification") || kind === "session.checkpoint"
  )
}

function summarize(records: readonly ContextRecord[], maxChars: number): string {
  const lines = [`Compacted ${records.length} earlier context entries.`]
  for (const record of records.slice(-32)) {
    const line = `- ${record.kind}: ${record.content.replace(/\s+/g, " ").slice(0, 180)}`
    if (lines.join("\n").length + line.length + 1 > maxChars) break
    lines.push(line)
  }
  return lines.join("\n")
}
