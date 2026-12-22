import { describe, expect, test } from "bun:test"
import { type TSchema, Type, TypeRegistry } from "@sinclair/typebox"
import { TypeCompiler } from "@sinclair/typebox/compiler"
import { TypeSystemPolicy } from "@sinclair/typebox/system"
import { Value } from "@sinclair/typebox/value"
import fc from "fast-check"
import { hasCompileHazard } from "../src/adapter.ts"
import { closureCheck } from "../src/check.ts"
import { ensureDefaultFormats } from "../src/formats.ts"
import { t } from "../src/index.ts"

ensureDefaultFormats()

// Keys that collide with each other often, plus ones that have tripped key handling before.
const KEYS = ["a", "b", "c", "constructor", "toString", "a b", "", "~/", "0"]
const key = fc.constantFrom(...KEYS)
const scalar = fc.oneof(
  fc.constantFrom(null, undefined, true, false, 0, -0, 1, 2, 3, 1.5, -7, Number.NaN),
  fc.constantFrom(Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1, 10n, Symbol.for("s")),
  fc.constantFrom("", "a", "ab", "abc", "abcd", "a@b.co", "2026-12-22T00:00:00Z", "YWI="),
)
const value: fc.Arbitrary<unknown> = fc.letrec<{ node: unknown }>((tie) => ({
  node: fc.oneof(
    { depthSize: "small" },
    scalar,
    fc.array(tie("node"), { maxLength: 4 }),
    fc.dictionary(key, tie("node"), { maxKeys: 4 }),
    fc.constantFrom(new Date(0), new Uint8Array([1])),
  ),
})).node

/** `{}` with each option present or absent. */
const options = <T extends Record<string, fc.Arbitrary<unknown>>>(spec: T) =>
  fc.record(spec, { requiredKeys: [] })
const small = fc.integer({ min: 0, max: 3 })
const lengths = { minLength: small, maxLength: small }
const ranges = {
  minimum: small,
  maximum: small,
  exclusiveMinimum: small,
  exclusiveMaximum: small,
  multipleOf: fc.integer({ min: 1, max: 3 }),
}
const sizes = { minProperties: small, maxProperties: small }

const leaf: fc.Arbitrary<TSchema> = fc.oneof(
  options({
    ...lengths,
    pattern: fc.constantFrom("^a", "b+$"),
    format: fc.constantFrom("email", "date-time", "not-registered"),
  }).map((o) => Type.String(o)),
  options(ranges).map((o) => Type.Number(o)),
  options(ranges).map((o) => Type.Integer(o)),
  fc.constantFrom("a", "", 1, 0, true, false).map((v) => Type.Literal(v)),
  fc.constantFrom(
    Type.Boolean(),
    Type.Null(),
    Type.Any(),
    Type.Unknown(),
    t.date().jsonSchema,
    t.json().jsonSchema,
    t.bytes().jsonSchema,
  ),
)

const schema: fc.Arbitrary<TSchema> = fc.letrec<{ node: TSchema }>((tie) => {
  const child = tie("node")
  const members = fc.dictionary(
    key,
    fc.tuple(child, fc.boolean()).map(([s, optional]) => (optional ? Type.Optional(s) : s)),
    { maxKeys: 3 },
  )
  const extra = fc.oneof(fc.boolean(), child)
  return {
    node: fc.oneof(
      { depthSize: "small" },
      leaf,
      fc
        .tuple(child, options({ minItems: small, maxItems: small, uniqueItems: fc.boolean() }))
        .map(([item, o]) => Type.Array(item, o)),
      fc
        .tuple(members, options({ ...sizes, additionalProperties: extra }))
        .map(([props, o]) => Type.Object(props, o)),
      fc
        .tuple(child, options({ ...sizes, additionalProperties: extra }))
        .map(([item, o]) => Type.Record(Type.String(), item, o)),
      fc.array(child, { minLength: 2, maxLength: 3 }).map((branches) => Type.Union(branches)),
    ),
  }
}).node

/** A value built to pass `s` most of the time, so the accepting paths are exercised too. */
function near(s: TSchema): fc.Arbitrary<unknown> {
  let built: fc.Arbitrary<unknown> | undefined
  if (s.type === "object" && s.properties !== undefined) {
    const shape: Record<string, fc.Arbitrary<unknown>> = {}
    for (const name of Object.getOwnPropertyNames(s.properties))
      shape[name] = near(s.properties[name])
    built = fc
      .tuple(
        // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: the branch guard names the TypeBox shape `s` has here.
        fc.record(shape, { requiredKeys: (s.required ?? []) as string[] }),
        fc.dictionary(key, value, { maxKeys: 1 }),
      )
      .map(([declared, more]) => ({ ...more, ...declared }))
  } else if (s.type === "object" && s.patternProperties !== undefined) {
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: the branch guard names the TypeBox shape `s` has here.
    const [member] = Object.values(s.patternProperties as Record<string, TSchema>)
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: the branch guard names the TypeBox shape `s` has here.
    built = fc.dictionary(key, near(member as TSchema), { maxKeys: 3 })
  } else if (s.type === "array") built = fc.array(near(s.items), { maxLength: 3 })
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: the branch guard names the TypeBox shape `s` has here.
  else if (Array.isArray(s.anyOf)) built = fc.oneof(...(s.anyOf as TSchema[]).map(near))
  else if ("const" in s) built = fc.constant(s.const)
  return built === undefined ? value : fc.oneof({ weight: 4, arbitrary: built }, value)
}

const cases = schema.chain((s) => fc.tuple(fc.constant(s), near(s)))

function agree(s: TSchema, v: unknown): void {
  const closure = closureCheck(s)
  if (closure === null) throw new Error(`not covered: ${JSON.stringify(s)}`)
  const got = closure(v)
  // The generated code of a hazardous schema is wrong, which is why `validate` never runs it.
  if (!hasCompileHazard(s)) expect(got).toBe(TypeCompiler.Compile(s).Check(v))
  expect(got).toBe(Value.Check(s, v))
}

describe("closure check", () => {
  test("property: agrees with both TypeBox checkers on every covered kind", () => {
    fc.assert(
      fc.property(cases, ([s, v]) => agree(s, v)),
      { numRuns: 3000 },
    )
  })

  test("open keys checked inside open keys are validated, not miscompiled", async () => {
    const counts = t.record(t.integer())
    const inner = t.object({}, { additionalProperties: counts.jsonSchema })
    const outer = t.object({}, { additionalProperties: inner.jsonSchema })
    expect(hasCompileHazard(outer.jsonSchema)).toBe(true)
    expect(hasCompileHazard(inner.jsonSchema)).toBe(false)
    const ok = await outer["~standard"].validate({ a: { b: { c: 1 } } })
    const bad = await outer["~standard"].validate({ a: { b: { c: "x" } } })
    expect([ok.issues, bad.issues === undefined]).toEqual([undefined, false])
  })

  test("a required key that may hold undefined still has to be present", () => {
    for (const member of [
      Type.Any(),
      Type.Unknown(),
      Type.Union([Type.Undefined(), Type.Null()]),
    ]) {
      const s = Type.Object({ a: member })
      const closure = closureCheck(s)
      if (closure === null) continue
      expect(closure({})).toBe(TypeCompiler.Compile(s).Check({}))
      expect(closure({ a: undefined })).toBe(TypeCompiler.Compile(s).Check({ a: undefined }))
    }
  })

  test("follows the TypeSystemPolicy switches", () => {
    const s = Type.Object({ n: Type.Number(), o: Type.Optional(Type.String()) })
    const closure = closureCheck(s)
    const before = {
      nan: TypeSystemPolicy.AllowNaN,
      exact: TypeSystemPolicy.ExactOptionalPropertyTypes,
      array: TypeSystemPolicy.AllowArrayObject,
    }
    try {
      TypeSystemPolicy.AllowNaN = true
      TypeSystemPolicy.ExactOptionalPropertyTypes = true
      TypeSystemPolicy.AllowArrayObject = true
      for (const v of [{ n: Number.NaN }, { n: 1, o: undefined }, Object.assign([], { n: 1 })])
        expect(closure?.(v)).toBe(Value.Check(s, v))
    } finally {
      TypeSystemPolicy.AllowNaN = before.nan
      TypeSystemPolicy.ExactOptionalPropertyTypes = before.exact
      TypeSystemPolicy.AllowArrayObject = before.array
    }
  })

  test("reads a kind registered after the schema was built", () => {
    TypeRegistry.Set("CheckLate", () => false)
    const closure = closureCheck(Type.Unsafe({ [Symbol.for("TypeBox.Kind")]: "CheckLate" }))
    TypeRegistry.Set("CheckLate", () => true)
    expect(closure?.(1)).toBe(true)
    TypeRegistry.Delete("CheckLate")
  })

  test("declines what it does not cover, so TypeBox checks it", () => {
    for (const s of [
      Type.Tuple([Type.String()]),
      Type.Intersect([Type.String(), Type.String()]),
      Type.Array(Type.String(), { contains: Type.Literal("a") }),
      Type.Object({ a: Type.String() }, { $id: "x" }),
      Type.Array(Type.BigInt()),
      Type.Union([Type.String(), Type.Never()]),
    ])
      expect(closureCheck(s)).toBeNull()
  })
})

test("a repeated item fails before anything after it is hashed", () => {
  const unique = Type.Array(Type.Unknown(), { uniqueItems: true })
  const value = [1, 1, () => 0]
  expect(closureCheck(unique)?.(value)).toBe(false)
  expect(Value.Check(unique, value)).toBe(false)
})
