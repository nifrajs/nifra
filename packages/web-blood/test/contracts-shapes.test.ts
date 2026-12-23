import { describe, expect, test } from "bun:test"
import {
  type BloodSchemaNode,
  generateBloodRouteContracts,
  schemaToBlood,
} from "../src/contracts.ts"

const nil: BloodSchemaNode = { type: "null" }
const str: BloodSchemaNode = { type: "string" }

describe("schemaToBlood shapes", () => {
  test.each<readonly [string, BloodSchemaNode, string]>([
    ["number", { type: "number" }, "f64"],
    ["boolean", { type: "boolean" }, "bool"],
    ["null", nil, "()"],
    ["const string", { const: "a" }, "str"],
    ["unknown", {}, "std.JsonValue"],
    ["array of any", { type: "array" }, "Vec<std.JsonValue>"],
    ["array of str", { type: "array", items: str }, "Vec<str>"],
    ["open object", { type: "object" }, "Map<str, std.JsonValue>"],
    ["typed map", { type: "object", additionalProperties: str }, "Map<str, str>"],
    ["nullable anyOf", { anyOf: [str, nil] }, "Option<str>"],
    ["mixed union", { oneOf: [str, { type: "number" }] }, "std.JsonValue"],
    ["mixed enum", { enum: ["a", 1] }, "std.JsonValue"],
    ["nullable type list", { type: ["string", "null"] }, "Option<str>"],
    ["type list union", { type: ["string", "number"] }, "std.JsonValue"],
    ["unbounded integer", { type: "integer" }, "i64"],
  ])("%s", (_name, schema, expected) => {
    expect(schemaToBlood("Root", schema)).toBe(`pub type Root = ${expected}`)
  })

  test("string unions become enums, renamed where the variant differs", () => {
    const out = schemaToBlood("Role", {
      anyOf: [{ const: "admin" }, { const: "Admin" }, { const: "2fa" }, nil],
    })
    expect(out).toContain("pub enum Role2 {")
    expect(out).toContain('@json(rename: "admin")\n  Admin,')
    expect(out).toContain('@json(rename: "Admin")\n  Admin2,')
    expect(out).toContain('@json(rename: "2fa")\n  V2fa,')
    expect(out).toContain("pub type Role = Option<Role2>")
  })

  test("field names are made legal and unique, with the wire name kept", () => {
    const out = schemaToBlood("1 row", {
      jsonSchema: {
        type: "object",
        required: ["type", "userId", "user_id", "9lives", "__", 'q"\\\n\r\t$\u0001'],
        properties: {
          type: str,
          userId: str,
          user_id: str,
          "9lives": str,
          __: str,
          'q"\\\n\r\t$\u0001': str,
          max: { type: "integer", maximum: 5 },
        },
      },
    })
    expect(out).toContain("pub struct T1Row {")
    expect(out).toContain('@json(rename: "type")\n  pub type_: str,')
    expect(out).toContain("pub user_id: str,")
    expect(out).toContain("pub user_id_2: str,")
    expect(out).toContain("pub _9lives: str,")
    expect(out).toContain("pub field: str,")
    expect(out).toContain('@json(rename: "q\\"\\\\\\n\\r\\t\\$\\u{1}")')
    expect(out).toContain("pub type T1RowMax = i64 where self <= 5")
    expect(out).toContain("pub max: Option<T1RowMax>,")
  })

  test("a cyclic schema ends in std.JsonValue", () => {
    const node: { type: "object"; properties: Record<string, BloodSchemaNode> } = {
      type: "object",
      properties: {},
    }
    node.properties.next = node
    expect(schemaToBlood("Node", node)).toContain("pub next: Option<std.JsonValue>,")
  })
})

test("route contracts are ordered by route id and aliases follow definitions", () => {
  const out = generateBloodRouteContracts([
    { routeId: "post /b", action: str },
    { routeId: "get /a", search: { type: "object", properties: {} } },
    { routeId: "///", params: str },
  ])
  expect(out.indexOf("pub struct GetASearch")).toBeGreaterThan(-1)
  expect(out).toContain("pub type PostBActionData = str")
  expect(out).toContain("pub type RouteParams = str")
  expect(out.indexOf("pub type RouteParams")).toBeLessThan(out.indexOf("pub type PostBActionData"))
})
