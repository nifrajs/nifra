import { expect, test } from "bun:test"
import {
  compare,
  measurement,
  type Sample,
  sample,
  standaloneVerdict,
  verdict,
} from "../../../bench/phase3/decision.ts"
import initial from "../../../bench/phase3/results/49125404886.json" with { type: "json" }
import plugins from "../../../bench/phase3/results/49127190039.json" with { type: "json" }
import stopped from "../../../bench/phase3/results/49127360003.json" with { type: "json" }

import selected from "../../../bench/phase3/results/49237521510.json" with { type: "json" }

const reports = [
  [initial, "1b745720cdd48b820327ed84a9b2fa2dbc138a9e", "A"],
  [plugins, "f5f7f09d64ac03a4c635db593ea4a88714643dc4", "A"],
  [stopped, "31520a0a6f5827904dc84c7dbe9565b10ea1da28", "STOP"],
  [selected, "4f3085681b7aed266a3db4ea8a3b4eb23fc6dfd6", "B"],
] as const

for (const [report, commit, expected] of reports) {
  test(`six pinned Linux rounds for ${commit.slice(0, 9)} reproduce ${expected}`, () => {
    expect(report.commit).toBe(commit)
    expect(report.platform).toBe("linux")
    expect(report.arch).toBe("x64")
    expect(report.bun).toBe("1.4.4")
    expect(report.rounds).toHaveLength(6)
    for (const { first, last, A, B } of report.rounds) {
      for (const measurement of [first, last, A, B]) sample(measurement)
    }
    expect(report.layout).toBe(expected)
    expect({ layout: report.layout, rows: report.rows }).toEqual(compare(report.rounds))
  })
}

test("a timing miss in each layout blocks adoption even when different metrics fail", () => {
  const { rows, layout } = compare(stopped.rounds)
  expect(rows.filter((row) => !row.A.pass).map((row) => row.key)).toEqual(["GET /"])
  expect(rows.filter((row) => !row.B.pass).map((row) => row.key)).toEqual(["nativeJson"])
  expect(layout).toBe("STOP")
})

const core: Sample = {
  "GET /": 120,
  "GET /users/:id": 150,
  fastMedian: 125,
  generalMedian: 210,
  fastRatio: 0.6,
  overheadNs: 113,
  overheadPct: 36,
  nativeGet: 116,
  nativeJson: 1011,
  fetchJson: 1512,
  manyHooks: 420,
  minified: 150000,
  gzip: 43000,
}
const rounds = () =>
  Array.from({ length: 6 }, () => ({ first: core, last: core, A: core, B: core }))

test("a tie selects A, a single extra byte selects B, and two misses stop the race", () => {
  const input = rounds()
  expect(compare(input).layout).toBe("A")
  for (const row of input) row.A = { ...core, gzip: core.gzip + 1 }
  expect(compare(input).layout).toBe("B")
  for (const row of input) row.B = { ...core, fastRatio: core.fastRatio + 0.1 }
  expect(compare(input).layout).toBe("STOP")
})

test("only oracle repeats set timing noise and bytes must be deterministic", () => {
  const input = rounds()
  for (const row of input) {
    row.first = { ...core, nativeGet: core.nativeGet - 1 }
    row.last = { ...core, nativeGet: core.nativeGet + 1 }
    row.A = { ...core, nativeGet: core.nativeGet + 4 }
  }
  expect(compare(input).layout).toBe("A")
  for (const row of input) row.A = { ...row.A, nativeGet: core.nativeGet + 5 }
  expect(compare(input).layout).toBe("B")
  input[0]!.A = { ...core, minified: core.minified - 1 }
  expect(() => compare(input)).toThrow("Unstable candidate bytes")
  input[0]!.last = { ...core, minified: core.minified - 1 }
  expect(() => compare(input)).toThrow("Unstable oracle bytes")
})

test("incomplete or non-finite results cannot win", () => {
  expect(() => sample({})).toThrow()
  expect(() => sample({ ...core, fastMedian: NaN })).toThrow()
  expect(() => compare(rounds().slice(1))).toThrow()
  expect(() => compare([])).toThrow()
})

test("a hard middleware failure preserves the sample and vetoes even a perfect tie", () => {
  const script = "bench/http/middleware-overhead.ts"
  const stderr = "error: middleware performance gate failed: 257 ns/req > 250 ns/req"
  const stdout = 'middleware overhead\n{"overheadNs":257,"overheadPct":28.4}\n'
  const output = { status: 1, stdout, stderr }
  expect(measurement(script, output)).toEqual({
    metrics: { overheadNs: 257, overheadPct: 28.4 },
    failure: stderr,
  })
  expect(verdict(rounds(), [stderr])).toEqual({
    ...compare(rounds()),
    layout: "STOP",
    failures: [stderr],
  })
  expect(() => verdict([], [stderr])).toThrow("counterbalanced")
  expect(verdict(rounds(), [])).toEqual(compare(rounds()))
  expect(() => measurement(script, { ...output, stderr: "crash" })).toThrow("crash")
  expect(() => measurement(script, { ...output, stdout: "" })).toThrow("Missing metrics")
  expect(() => measurement(script, { ...output, status: null })).toThrow("exited null")
  expect(() => measurement("other", output)).toThrow("other exited")
})

test("standalone checks use both controls, preserve the B verdict and fail on hard limits", () => {
  const rounds = selected.rounds.map(({ first, last, B }) => ({ first, last, candidate: B }))
  const report = standaloneVerdict(rounds, [])
  expect(report.pass).toBe(true)
  const expected = selected.rows.map(({ key, core, noise, B }) => ({
    key,
    core,
    noise,
    candidate: B,
  }))
  expect(expected).toEqual(report.rows)
  expect(standaloneVerdict(rounds, ["round 1 first: limit exceeded"]).pass).toBe(false)
  expect(
    standaloneVerdict(
      selected.rounds.map(({ first, last, A }) => ({ first, last, candidate: A })),
      [],
    ).pass,
  ).toBe(false)
})
