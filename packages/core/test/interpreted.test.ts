import { expect, test } from "bun:test"
import { probeInterpreted } from "../src/internal/interpreted.bun.ts"
import { codeIsInterpreted } from "../src/internal/interpreted.none.ts"
import { codeIsInterpreted as resolved } from "../src/internal/interpreted.ts"

const jsc = (compiles: number) => () => ({
  numberOfDFGCompiles: (fn: () => void) => {
    fn()
    return compiles
  },
})

test("only a standalone executable with no JIT counts as interpreted", () => {
  expect(probeInterpreted(true, jsc(1_000_000))).toBe(true)
  expect(probeInterpreted(true, jsc(0))).toBe(false)
  expect(probeInterpreted(true, () => undefined)).toBe(false)
  expect(probeInterpreted(false, jsc(1_000_000))).toBe(false)
  // The default lookup, against this run's real `bun:jsc`.
  expect(probeInterpreted(true)).toBe(false)
})

test("builds other than Bun's never report it", () => {
  expect(codeIsInterpreted()).toBe(false)
})

test("this run, with a JIT, is not interpreted", () => {
  expect(resolved()).toBe(false)
})
