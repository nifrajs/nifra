import { describe, expect, it } from "bun:test"
import {
  type BloodSchemaNode,
  generateBloodRouteContracts,
  schemaToBlood,
} from "../src/contracts.ts"

describe("@nifrajs/web-blood/contracts", () => {
  it("emits deterministic @derive(std.Json, Eq) structs, enums, refinements, and keyword renames", () => {
    const output = generateBloodRouteContracts([
      {
        routeId: "post /orders/:id",
        params: {
          type: "object",
          required: ["id"],
          properties: { id: { type: "string" } },
        },
        action: {
          type: "object",
          required: ["needs", "quantity", "status"],
          properties: {
            needs: { type: "string" },
            quantity: { type: "integer", minimum: 1, maximum: 99 },
            status: { enum: ["pending", "in-progress", "done"] },
            note: { type: "string" },
          },
        },
      },
    ])

    expect(output).toContain("@derive(std.Json, Eq)")
    expect(output).toContain("pub struct PostOrdersIdActionData {")
    expect(output).toContain('@std.Json(rename: "needs")\n  pub needs_: str,')
    expect(output).toContain(
      "pub type PostOrdersIdActionDataQuantity = i64 where self >= 1 && self <= 99",
    )
    expect(output).toContain("pub quantity: PostOrdersIdActionDataQuantity,")
    expect(output).toContain("pub note: Option<str>,")
    expect(output).toContain("pub enum PostOrdersIdActionDataStatus {")
    expect(output).toContain('@std.Json(rename: "in-progress")\n  InProgress,')
    expect(output).not.toContain("\nimport ")
    expect(output).not.toContain("\nuse ")
  })

  it("handles nullable unions, arrays, maps, and dollar-sign escaping in string literals", () => {
    const out = schemaToBlood("Metrics", {
      type: "object",
      required: ["tags", "meta"],
      properties: {
        $cost: { type: ["number", "null"] },
        tags: { type: "array", items: { type: "string" } },
        meta: { type: "object", additionalProperties: { type: "boolean" } },
      },
    })

    expect(out).toContain('@std.Json(rename: "$$cost")')
    expect(out).toContain("pub cost: Option<f64>,")
    expect(out).toContain("pub tags: Vec<str>,")
    expect(out).toContain("pub meta: Map<str, bool>,")

    const numericRoute = generateBloodRouteContracts([
      {
        routeId: "404",
        loader: { type: "object", properties: { msg: { type: "string" } } },
      },
    ])
    expect(numericRoute).toContain("pub struct T404LoaderData {")

    const props: Record<string, BloodSchemaNode> = {}
    const cyclic: BloodSchemaNode = { type: "object", properties: props }
    props.selfRef = cyclic
    const cyclicOut = schemaToBlood("Node", cyclic)
    expect(cyclicOut).toContain("pub self_ref: Option<std.json.Value>,")
  })
})
