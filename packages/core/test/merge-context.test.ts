import { describe, expect, test } from "bun:test"
import { assignByKey } from "../src/server/merge-context.ts"

const symbol = Symbol("capability")
const hidden = Symbol("hidden")

/** Every shape a `derive` can hand back: the key loop has to agree with the built-in on each. */
const extensions: ReadonlyArray<readonly [string, () => unknown]> = [
  ["a plain record", () => ({ a: 1, b: undefined })],
  ["a symbol key", () => ({ a: 1, [symbol]: 2 })],
  [
    "non-enumerable keys",
    () => Object.defineProperties({}, { a: { value: 1 }, [hidden]: { value: 2 } }),
  ],
  ["inherited keys", () => Object.create({ inherited: 1 })],
  ["an array", () => [1, 2]],
  ["a string", () => "ab"],
  ["a number", () => 3],
  ["null", () => null],
  ["undefined", () => undefined],
]

describe("assignByKey", () => {
  for (const [name, make] of extensions) {
    test(`matches Object.assign for ${name}`, () => {
      const expected = Object.assign({ kept: true }, make())
      const actual = { kept: true }
      assignByKey(actual, make())
      expect(Reflect.ownKeys(actual)).toEqual(Reflect.ownKeys(expected))
      expect(actual).toStrictEqual(expected)
    })
  }

  test("reads each getter once", () => {
    let reads = 0
    assignByKey(
      {},
      {
        get a() {
          return ++reads
        },
      },
    )
    expect(reads).toBe(1)
  })
})
