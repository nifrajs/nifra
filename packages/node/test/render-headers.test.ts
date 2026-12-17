import { expect, test } from "bun:test"
import { plainRenderHeaders } from "../src/generated/render-headers.ts"

test("a plain render's own header replaces an ambient one, in any spelling", () => {
  expect(plainRenderHeaders(undefined, { "x-a": "1" })).toEqual({ "x-a": "1" })
  expect(plainRenderHeaders({ "x-a": "2" }, undefined)).toEqual({ "x-a": "2" })
  expect(plainRenderHeaders({ "X-A": "2" }, { "x-a": "1", "x-b": "3" })).toEqual({
    "x-b": "3",
    "X-A": "2",
  })
  expect(plainRenderHeaders({ "x-a": "2" }, { "X-A": "1" })).toEqual({ "x-a": "2" })
})
