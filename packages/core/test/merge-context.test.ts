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
  [
    "a getter that deletes a later key",
    () => ({
      get a() {
        Reflect.deleteProperty(this, "kept")
        return 1
      },
      kept: false,
    }),
  ],
  [
    "a getter that reveals a later key",
    () =>
      Object.defineProperties(
        {},
        {
          a: {
            enumerable: true,
            get(this: object) {
              Object.defineProperty(this, "b", { enumerable: true })
              return 1
            },
          },
          b: { value: 2, configurable: true },
        },
      ),
  ],
  [
    "a getter that adds a symbol",
    () => ({
      get a() {
        Object.assign(this, { [symbol]: 2 })
        return 1
      },
    }),
  ],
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

  test("lists a proxy's keys once", () => {
    let listed = 0
    assignByKey(
      {},
      new Proxy(
        { a: 1 },
        {
          ownKeys: (target) => {
            listed++
            return Reflect.ownKeys(target)
          },
        },
      ),
    )
    expect(listed).toBe(1)
  })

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
