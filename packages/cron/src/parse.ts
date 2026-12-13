/**
 * Standard 5-field cron parsing + matching - `minute hour day-of-month month day-of-week`.
 * Pure and fully tested; the scheduler is a thin timer over `matches`. Minute granularity (the
 * cron standard). Each field supports a star, a star-step, a single value, a range, a range-step,
 * and comma lists of those - plus the common `@macros`.
 */

/** A parsed expression: one allowed-values Set per field, + whether dom/dow were restricted (for
 * the standard OR rule). A field led by a star, a star-step included, is not restricted. */
export interface CronFields {
  readonly minute: ReadonlySet<number>
  readonly hour: ReadonlySet<number>
  readonly dom: ReadonlySet<number>
  readonly month: ReadonlySet<number>
  readonly dow: ReadonlySet<number>
  readonly domRestricted: boolean
  readonly dowRestricted: boolean
}

const MACROS: Record<string, string> = {
  "@yearly": "0 0 1 1 *",
  "@annually": "0 0 1 1 *",
  "@monthly": "0 0 1 * *",
  "@weekly": "0 0 * * 0",
  "@daily": "0 0 * * *",
  "@midnight": "0 0 * * *",
  "@hourly": "0 * * * *",
}

interface Range {
  readonly min: number
  readonly max: number
  /** Where `*` and a bare `n/step` stop, when that is short of `max`. */
  readonly last?: number
}
const RANGES = {
  minute: { min: 0, max: 59 },
  hour: { min: 0, max: 23 },
  dom: { min: 1, max: 31 },
  month: { min: 1, max: 12 },
  // 7 is Sunday as well as 0. Stars and bare steps still stop at 6, so `1/2` keeps meaning 1,3,5.
  dow: { min: 0, max: 7, last: 6 },
} as const satisfies Record<keyof Omit<CronFields, "domRestricted" | "dowRestricted">, Range>

const CRON_TERM = /^(?:\*|(\d{1,2})(?:-(\d{1,2}))?)(?:\/(\d{1,2}))?$/

/** Parse one field into the set of allowed values, validating against the field's range. */
function parseField(
  raw: string,
  { min, max, last = max }: Range,
  fieldName: string,
  expr: string,
): Set<number> {
  const out = new Set<number>()
  for (const part of raw.split(",")) {
    if (part === "") throw new CronError(`empty term in ${fieldName} field`, expr)
    // `*`, `n` or `a-b`, each with an optional `/step`. Decimal digits only: `Number()` would also
    // take `0x1F`, `1e1`, `+3` and an empty side of a range.
    const term = CRON_TERM.exec(part)
    if (term === null) throw new CronError(`invalid term "${part}" in ${fieldName} field`, expr)
    const [, start, end, stepText] = term
    const step = stepText === undefined ? 1 : Number(stepText)
    if (step < 1) throw new CronError(`invalid step "${stepText}" in ${fieldName} field`, expr)
    const lo = start === undefined ? min : Number(start)
    // A bare `n/step` runs from n to the field's end, as `*/step` runs from its start.
    const hi =
      end !== undefined
        ? Number(end)
        : start === undefined
          ? last
          : stepText !== undefined
            ? Math.max(lo, last)
            : lo
    if (lo < min || hi > max || lo > hi) {
      throw new CronError(
        `out-of-range value "${part}" in ${fieldName} field (${min}-${max})`,
        expr,
      )
    }
    for (let v = lo; v <= hi; v += step) out.add(v)
  }
  return out
}

/** Thrown on a malformed cron expression - loud at registration, never at fire time. */
export class CronError extends Error {
  constructor(reason: string, expr: string) {
    super(`[nifra/cron] invalid cron expression ${JSON.stringify(expr)}: ${reason}`)
    this.name = "CronError"
  }
}

/** Parse a 5-field cron expression (or a `@macro`) into matchable {@link CronFields}. */
export function parseCron(expression: string): CronFields {
  const expr = expression.trim()
  const normalized = MACROS[expr] ?? expr
  const parts = normalized.split(/\s+/)
  const [minPart, hourPart, domPart, monthPart, dowPart] = parts
  if (
    parts.length !== 5 ||
    minPart === undefined ||
    hourPart === undefined ||
    domPart === undefined ||
    monthPart === undefined ||
    dowPart === undefined
  ) {
    throw new CronError(`expected 5 space-separated fields (got ${parts.length})`, expression)
  }
  const minute = parseField(minPart, RANGES.minute, "minute", expression)
  const hour = parseField(hourPart, RANGES.hour, "hour", expression)
  const dom = parseField(domPart, RANGES.dom, "dom", expression)
  const month = parseField(monthPart, RANGES.month, "month", expression)
  const dow = parseField(dowPart, RANGES.dow, "dow", expression)
  if (dow.delete(7)) dow.add(0)
  return {
    minute,
    hour,
    dom,
    month,
    dow,
    // A field led by `*` is unrestricted for the OR rule in `matches`, as in Vixie cron and its
    // descendants: `*/2 * 1` is an odd day that is a Monday, not either one.
    domRestricted: !domPart.startsWith("*"),
    dowRestricted: !dowPart.startsWith("*"),
  }
}

/**
 * Does `date` (in its LOCAL time - cron is local-time by convention) match the fields, to the
 * minute? Day-of-month and day-of-week follow the standard OR rule: when BOTH are restricted, a
 * match on EITHER is a match; otherwise both must match (a bare `*` matches every day).
 */
export function matches(fields: CronFields, date: Date): boolean {
  if (!fields.minute.has(date.getMinutes())) return false
  if (!fields.hour.has(date.getHours())) return false
  if (!fields.month.has(date.getMonth() + 1)) return false
  const domOk = fields.dom.has(date.getDate())
  const dowOk = fields.dow.has(date.getDay())
  if (fields.domRestricted && fields.dowRestricted) return domOk || dowOk
  return domOk && dowOk
}

/**
 * The next instant at/after `from` (exclusive of the current minute's already-started second) that
 * matches. Steps minute-by-minute with a safety cap (~5 years) so a never-matching expression
 * returns `null` instead of looping forever.
 */
export function nextRun(fields: CronFields, from: Date): Date | null {
  // Stepped in epoch time: local setters resolve a repeated DST wall-clock time to its first pass.
  const MINUTE = 60_000
  // Start at the next whole minute so we never re-fire the current one.
  let at = Math.floor(from.getTime() / MINUTE) * MINUTE
  const d = new Date(at)
  const CAP = 5 * 366 * 24 * 60 // ~5 years of minutes
  for (let i = 0; i < CAP; i++) {
    at += MINUTE
    d.setTime(at)
    if (matches(fields, d)) return d
  }
  return null
}
