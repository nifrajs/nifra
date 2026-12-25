import { describe, expect, test } from "bun:test"
import { runInNewContext } from "node:vm"
import { boundedJsonText, JsonByteLimitError } from "../src/server/json-response.ts"

const utf8Length = (text: string): number => new TextEncoder().encode(text).byteLength

describe("boundedJsonText", () => {
  test("counts JSON primitives, escapes, wrappers, omissions, and UTF-8 exactly", () => {
    const tricky =
      'quote " slash \\ controls \b\t\n\f\r\u0000\u0001 é € 😀 \ud800\udc00 lone-high \ud800 lone-low \udc00'
    const value = {
      nullish: null,
      yes: true,
      no: false,
      integer: 7,
      notFinite: Number.NaN,
      text: tricky,
      omitted: undefined,
      callable: () => 1,
      symbol: Symbol("omitted"),
      array: [undefined, () => 1, Symbol("null"), "kept"],
    }
    const result = boundedJsonText(value, 10_000)
    expect(result).toBeDefined()
    expect(result?.text).toBe(
      '{"nullish":null,"yes":true,"no":false,"integer":7,"notFinite":null,' +
        '"text":' +
        JSON.stringify(tricky) +
        ',"array":[null,null,null,"kept"]}',
    )
    expect(result?.byteLength).toBe(utf8Length(result?.text ?? ""))
    expect(boundedJsonText(undefined, 0)).toBeUndefined()
    expect(boundedJsonText(() => 1, 0)).toBeUndefined()
    expect(boundedJsonText(Symbol("omitted"), 0)).toBeUndefined()
  })

  test("handles hooks, boxed values, raw JSON, and bigint hooks", () => {
    let key = ""
    const hooked = {
      toJSON(received: string) {
        key = received
        return { ok: true }
      },
    }
    expect(boundedJsonText(hooked, 20)).toEqual({ text: '{"ok":true}', byteLength: 11 })
    expect(key).toBe("")

    const fn = Object.assign(() => 1, { toJSON: () => "function hook" })
    expect(boundedJsonText(fn, 30)?.text).toBe('"function hook"')
    expect(boundedJsonText(new Number(3), 10)?.text).toBe("3")
    expect(boundedJsonText(new String("wrapped"), 20)?.text).toBe('"wrapped"')
    expect(boundedJsonText(new Boolean(false), 10)?.text).toBe("false")

    const rawJSON = Object.getOwnPropertyDescriptor(JSON, "rawJSON")?.value
    if (typeof rawJSON !== "function") throw new Error("JSON.rawJSON is unavailable")
    const raw = Reflect.apply(rawJSON, JSON, ['"😀"'])
    expect(boundedJsonText({ raw }, 20)?.text).toBe('{"raw":"😀"}')

    const rawDescriptor = Object.getOwnPropertyDescriptor(JSON, "rawJSON")
    Object.defineProperty(JSON, "rawJSON", { value: undefined, configurable: true, writable: true })
    try {
      expect(() => boundedJsonText(raw, 20)).toThrow("Could not serialize JSON.rawJSON")
    } finally {
      if (rawDescriptor !== undefined) Object.defineProperty(JSON, "rawJSON", rawDescriptor)
    }

    const bigintDescriptor = Object.getOwnPropertyDescriptor(BigInt.prototype, "toJSON")
    Object.defineProperty(BigInt.prototype, "toJSON", {
      configurable: true,
      value: () => "hooked bigint",
    })
    try {
      expect(boundedJsonText(3n, 30)?.text).toBe('"hooked bigint"')
    } finally {
      if (bigintDescriptor === undefined) Reflect.deleteProperty(BigInt.prototype, "toJSON")
      else Object.defineProperty(BigInt.prototype, "toJSON", bigintDescriptor)
    }
  })

  test("probes for a boxed primitive only where one is possible", () => {
    const original = Number.prototype.valueOf
    let probes = 0
    Number.prototype.valueOf = function () {
      probes++
      return original.call(this)
    }
    try {
      class Row {
        id = 1
      }
      const value = { list: [new Row(), Object.create(null), [], {}] }
      expect(boundedJsonText(value, 100)?.text).toBe(JSON.stringify(value))
      expect(probes).toBe(0)
    } finally {
      Number.prototype.valueOf = original
    }
  })

  test("serializes a proxy that refuses to be classified, as native serialization does", () => {
    const refuse = () => {
      throw new Error("refused")
    }
    const proxies = [
      new Proxy({ ok: 1 }, { has: refuse }),
      new Proxy(
        { ok: 1 },
        {
          get: (target, key) => (key === Symbol.toStringTag ? refuse() : Reflect.get(target, key)),
        },
      ),
    ]
    for (const value of proxies)
      expect(boundedJsonText({ value }, 40)?.text).toBe(JSON.stringify({ value }))
  })

  test("unwraps a boxed primitive whatever its prototype, tag or realm", () => {
    const realm = (source: string): object => runInNewContext(source)
    const boxes: [() => object, string][] = [
      [() => new Number(3), "3"],
      [() => new String("x"), '"x"'],
      [() => new Boolean(false), "false"],
    ]
    for (const [make, text] of boxes) {
      const variants = [
        make(),
        Object.setPrototypeOf(make(), Object.prototype),
        Object.setPrototypeOf(make(), null),
        Object.defineProperty(make(), Symbol.toStringTag, { value: "Object" }),
      ]
      for (const boxed of variants)
        expect(boundedJsonText({ boxed }, 40)?.text).toBe(`{"boxed":${text}}`)
    }
    for (const source of ["new Number(3)", "new String('x')", "new Boolean(false)"])
      expect(boundedJsonText(realm(source), 10)?.text).toBe(JSON.stringify(realm(source)))
    expect(() => boundedJsonText(realm("Object(1n)"), 20)).toThrow("BigInt")
  })

  test("rejects unsupported values, cycles, invalid limits, and over-budget wrappers", () => {
    expect(() => boundedJsonText(1n, 20)).toThrow(TypeError)
    expect(() => boundedJsonText(Object(1n), 20)).toThrow(TypeError)
    const cycle: Record<string, unknown> = {}
    cycle.self = cycle
    expect(() => boundedJsonText(cycle, 100)).toThrow("Converting circular structure to JSON")
    expect(() => boundedJsonText("too large", 2)).toThrow(JsonByteLimitError)
    expect(() => boundedJsonText(new Number(123), 0)).toThrow(JsonByteLimitError)
    expect(() => boundedJsonText(new String("x"), 0)).toThrow(JsonByteLimitError)
    expect(() => boundedJsonText(new Boolean(true), 0)).toThrow(JsonByteLimitError)
    expect(() => boundedJsonText({}, -1)).toThrow("non-negative safe integer")
    expect(() => boundedJsonText({}, 1.5)).toThrow("non-negative safe integer")
  })
})
