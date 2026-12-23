import { describe, expect, test } from "bun:test"
import {
  BoundaryAssumptionError,
  guardBoundary,
  type StandardSchemaValidatorLike,
} from "../src/index.ts"

const positive: StandardSchemaValidatorLike<number> = {
  "~standard": {
    version: 1,
    validate: (value) =>
      typeof value === "number" && value > 0
        ? { value }
        : { issues: [{ message: "not a number" }, { message: "not positive" }] },
  },
}

const isString = (value: unknown): value is string => typeof value === "string"

const violation = async (run: Promise<unknown>): Promise<BoundaryAssumptionError> => {
  const error = await run.then(
    () => undefined,
    (reason: unknown) => reason,
  )
  if (!(error instanceof BoundaryAssumptionError)) throw new Error(`no violation: ${String(error)}`)
  return error
}

describe("guardBoundary", () => {
  test("returns the validator's output, not the raw value", async () => {
    const doubled: StandardSchemaValidatorLike<number> = {
      "~standard": { version: 1, validate: async (value) => ({ value: Number(value) * 2 }) },
    }
    expect(await guardBoundary("db", doubled, () => "21")).toBe(42)
  })

  test("a schema violation throws every issue and reports the same error first", async () => {
    const seen: BoundaryAssumptionError[] = []
    const error = await violation(
      guardBoundary(
        "db",
        positive,
        async () => -1,
        (e) => seen.push(e),
      ),
    )
    expect(error.boundaryId).toBe("db")
    expect(error.issues).toEqual(["not a number", "not positive"])
    expect(error.message).toBe('Boundary assumption violated for "db": not a number; not positive')
    expect(Object.isFrozen(error.issues)).toBe(true)
    expect(seen).toEqual([error])
  })

  test("a predicate passes the raw value through", async () => {
    expect(await guardBoundary("sdk", isString, () => "ok")).toBe("ok")
  })

  test("a predicate violation throws with or without a listener", async () => {
    const seen: BoundaryAssumptionError[] = []
    const error = await violation(
      guardBoundary(
        "sdk",
        isString,
        () => 1,
        (e) => seen.push(e),
      ),
    )
    expect(error.issues).toEqual(["runtime predicate returned false"])
    expect(seen).toEqual([error])
    await violation(guardBoundary("sdk", isString, () => 1))
  })
})
