const keys = [
  "GET /",
  "GET /users/:id",
  "fastMedian",
  "generalMedian",
  "fastRatio",
  "overheadNs",
  "overheadPct",
  "nativeGet",
  "nativeJson",
  "fetchJson",
  "manyHooks",
  "minified",
  "gzip",
] as const

type Metric = (typeof keys)[number]
/** One complete sample from each isolated process group. */
export type Sample = Record<Metric, number>
/** Two independent oracle measurements bracket both candidates. */
export type Round = Record<"first" | "A" | "B" | "last", Sample>

/** Reject incomplete output before a missing value can look like a tie. */
export function sample(row: Record<string, unknown>): Sample {
  const valid = (value: Record<string, unknown>): value is Sample =>
    keys.every((key) => Number.isFinite(value[key]))
  if (!valid(row)) throw Error(`Invalid sample: ${JSON.stringify(row)}`)
  return row
}

function median(values: number[]) {
  const ordered = values.toSorted((a, b) => a - b)
  const mid = Math.floor(values.length / 2)
  return (ordered[mid]! + ordered[values.length - 1 - mid]!) / 2
}

type Control = Pick<Round, "first" | "last">

/** Apply the same paired control and byte rules to historical layouts and the standalone package. */
function comparison<T extends Control>(rounds: T[]) {
  if (rounds.length < 4 || rounds.length % 2 !== 0)
    throw Error("Use at least four counterbalanced rounds")
  return keys.map((key) => {
    const bytes = key === "gzip" || key === "minified"
    const control = rounds.map(({ first, last }) => (first[key] + last[key]) / 2)
    const noise = bytes
      ? 0
      : 2 * median(rounds.map(({ first, last }) => Math.abs(first[key] - last[key])))
    if (bytes && new Set(rounds.flatMap((r) => [r.first[key], r.last[key]])).size !== 1)
      throw Error("Unstable oracle bytes")
    const measure = (read: (round: T) => Sample) => {
      const values = rounds.map((r) => read(r)[key])
      if (bytes && new Set(values).size !== 1) throw Error("Unstable candidate bytes")
      const delta = median(values.map((v, i) => v - control[i]!))
      return { median: median(values), delta, pass: delta <= noise }
    }
    return { key, core: median(control), noise, measure }
  })
}

/** Report every standalone gate even when a hard middleware limit failed. */
export function standaloneVerdict(
  rounds: (Control & { candidate: Sample })[],
  failures: readonly string[],
) {
  const rows = comparison(rounds).map(({ measure, ...row }) => ({
    ...row,
    candidate: measure((r) => r.candidate),
  }))
  return { rows, failures, pass: failures.length === 0 && rows.every((row) => row.candidate.pass) }
}

/** Reproduce the original two-layout decision from archived samples. */
export function compare(rounds: Round[]) {
  const rows = comparison(rounds).map(({ measure, ...row }) => ({
    ...row,
    A: measure((r) => r.A),
    B: measure((r) => r.B),
  }))
  const layout = rows.every((row) => row.A.pass)
    ? "A"
    : rows.every((row) => row.B.pass)
      ? "B"
      : "STOP"
  return { rows, layout }
}

/** Keep a failed middleware measurement for diagnosis, never for a passing decision. */
export function measurement(
  script: string,
  result: { status: number | null; stdout: string; stderr: string },
) {
  const failure =
    result.status === 1 && script === "bench/http/middleware-overhead.ts"
      ? result.stderr.match(/^error: middleware performance gate failed: .+$/m)?.[0]
      : undefined
  if (result.status !== 0 && !failure)
    throw Error(`${script} exited ${result.status}: ${result.stderr}`)
  const line = result.stdout.trim().split("\n").at(-1)
  if (!line) throw Error(`Missing metrics from ${script}`)
  const metrics: unknown = JSON.parse(line)
  if (!metrics || typeof metrics !== "object" || Array.isArray(metrics))
    throw Error(`Invalid metrics from ${script}`)
  return { metrics, failure }
}

/** A hard limit failure takes precedence over the relative comparison. */
export function verdict(rounds: Round[], failures: readonly string[]) {
  const result = compare(rounds)
  return failures.length ? { ...result, layout: "STOP", failures } : result
}
