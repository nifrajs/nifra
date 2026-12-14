import { describe, expect, it } from "bun:test"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { ReflectedRoute } from "@nifrajs/core/reflection"
import {
  hasRustUiProject,
  RUST_CONTRACTS_FILE,
  reflectedRoutesToRustInputs,
  syncRustContracts,
} from "../src/rust-contracts.ts"

const sampleRoutes: readonly ReflectedRoute[] = [
  {
    method: "GET",
    path: "/users/:id",
    schema: {
      params: {
        standard: undefined,
        fields: undefined,
        jsonSchema: {
          type: "object",
          required: ["id"],
          properties: { id: { type: "string" } },
        },
      },
      response: {
        standard: undefined,
        fields: undefined,
        jsonSchema: {
          type: "object",
          required: ["displayName", "age"],
          properties: {
            displayName: { type: "string" },
            age: { type: "integer" },
          },
        },
      },
    },
  },
]

describe("nifra check Rust contract codegen integration", () => {
  it("maps ReflectedRoute schemas into Rust contract inputs", () => {
    const inputs = reflectedRoutesToRustInputs(sampleRoutes)
    expect(inputs.length).toBe(1)
    expect(inputs[0]?.routeId).toBe("get /users/:id")
    expect(inputs[0]?.params).toBeDefined()
    expect(inputs[0]?.loader).toBeDefined()
  })

  it("writes deterministic .nifra/rust-contracts/mod.rs and detects schema drift", () => {
    const dir = mkdtempSync(join(tmpdir(), "nifra-rust-contracts-"))
    try {
      expect(hasRustUiProject(dir)).toBe(false)
      writeFileSync(
        join(dir, "package.json"),
        JSON.stringify({ dependencies: { "@nifrajs/web-rust": "workspace:^" } }),
      )
      expect(hasRustUiProject(dir)).toBe(true)

      const first = syncRustContracts(dir, sampleRoutes)
      expect(first.written).toBe(true)
      expect(first.stale).toBe(false)
      expect(first.routeCount).toBe(1)

      const onDisk = readFileSync(join(dir, RUST_CONTRACTS_FILE), "utf8")
      expect(onDisk).toContain("pub struct GetUsersIdLoaderData {")
      expect(onDisk).toContain('#[serde(rename = "displayName")]\n    pub display_name: String,')
      expect(onDisk).toContain("pub struct GetUsersIdParams {")

      // Second sync is idempotent (no rewrite).
      const second = syncRustContracts(dir, sampleRoutes)
      expect(second.written).toBe(false)
      expect(second.stale).toBe(false)

      // checkOnly detects schema drift without modifying disk.
      const driftedRoutes: readonly ReflectedRoute[] = [
        {
          method: "GET",
          path: "/users/:id",
          schema: {
            response: {
              standard: undefined,
              fields: undefined,
              jsonSchema: {
                type: "object",
                required: ["displayName", "role"],
                properties: {
                  displayName: { type: "string" },
                  role: { enum: ["admin", "member"] },
                },
              },
            },
          },
        },
      ]
      const driftCheck = syncRustContracts(dir, driftedRoutes, { checkOnly: true })
      expect(driftCheck.written).toBe(false)
      expect(driftCheck.stale).toBe(true)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
