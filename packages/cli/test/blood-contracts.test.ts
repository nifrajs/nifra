import { describe, expect, it } from "bun:test"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { ReflectedRoute } from "@nifrajs/core/reflection"
import {
  BLOOD_CONTRACTS_FILE,
  checkBloodStoreHygiene,
  hasBloodUiProject,
  reflectedRoutesToBloodInputs,
  syncBloodContracts,
} from "../src/blood-contracts.ts"
import { legacyRules } from "../src/rules/legacy.ts"
import { projectFacts } from "./rule-facts.ts"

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
            age: { type: "integer", minimum: 0 },
          },
        },
      },
    },
  },
]

describe("nifra check Blood contract codegen integration", () => {
  it("maps ReflectedRoute schemas into Blood contract inputs", () => {
    const inputs = reflectedRoutesToBloodInputs(sampleRoutes)
    expect(inputs.length).toBe(1)
    expect(inputs[0]?.routeId).toBe("get /users/:id")
    expect(inputs[0]?.params).toBeDefined()
    expect(inputs[0]?.loader).toBeDefined()
  })

  it("writes deterministic .nifra/blood-contracts/contracts.blood and detects schema drift", () => {
    const dir = mkdtempSync(join(tmpdir(), "nifra-blood-contracts-"))
    try {
      expect(hasBloodUiProject(dir)).toBe(false)
      writeFileSync(
        join(dir, "package.json"),
        JSON.stringify({ dependencies: { "@nifrajs/web-blood": "workspace:^" } }),
      )
      expect(hasBloodUiProject(dir)).toBe(true)

      const first = syncBloodContracts(dir, sampleRoutes)
      expect(first.written).toBe(true)
      expect(first.stale).toBe(false)
      expect(first.routeCount).toBe(1)

      const onDisk = readFileSync(join(dir, BLOOD_CONTRACTS_FILE), "utf8")
      expect(onDisk).toContain("@derive(std.Json, Eq)")
      expect(onDisk).toContain("pub struct GetUsersIdLoaderData {")
      expect(onDisk).toContain('@std.Json(rename: "displayName")\n  pub display_name: str,')
      expect(onDisk).toContain("pub type GetUsersIdLoaderDataAge = i64 where self >= 0")

      // Idempotent second sync.
      const second = syncBloodContracts(dir, sampleRoutes)
      expect(second.written).toBe(false)
      expect(second.stale).toBe(false)

      // checkOnly detects drift without mutating disk.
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
      const driftCheck = syncBloodContracts(dir, driftedRoutes, { checkOnly: true })
      expect(driftCheck.written).toBe(false)
      expect(driftCheck.stale).toBe(true)

      // Non-git directory passes hygiene cleanly.
      expect(checkBloodStoreHygiene(dir).ok).toBe(true)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it("accepts a directory whose name only starts with two dots", () => {
    const dir = mkdtempSync(join(tmpdir(), "nifra-blood-dots-"))
    try {
      const outFile = "..contracts/c.blood"
      expect(syncBloodContracts(dir, sampleRoutes, { outFile }).written).toBe(true)
      expect(() => syncBloodContracts(dir, sampleRoutes, { outFile: "../c.blood" })).toThrow(
        "must stay inside",
      )
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it("finds a tracked store at any depth", () => {
    const dir = mkdtempSync(join(tmpdir(), "nifra-blood-store-"))
    try {
      const git = (...args: string[]) => Bun.spawnSync(["git", ...args], { cwd: dir })
      git("init", "-q")
      mkdirSync(join(dir, "ui/.blood/objects"), { recursive: true })
      writeFileSync(join(dir, "ui/.blood/objects/nested"), "x")
      git("add", "-f", "ui/.blood/objects/nested")

      const result = checkBloodStoreHygiene(dir)
      expect(result.ok).toBe(false)
      expect(result.trackedFiles).toEqual(["ui/.blood/objects/nested"])

      // The command the message prescribes clears it.
      const command = /`git (rm [^`]+)`/.exec(result.message ?? "")?.[1] ?? ""
      git(...command.split(" ").map((part) => part.replaceAll("'", "")))
      expect(checkBloodStoreHygiene(dir).ok).toBe(true)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it("reports a tracked store without the contract snapshot recipe", async () => {
    const rule = legacyRules.find((candidate) => candidate.code === "NF-K001")
    const facts = projectFacts("backend/app.ts", "")
    const project = {
      ...facts,
      check: { ...facts.check, contracts: { ...facts.check.contracts, trackedStore: "tracked" } },
    }
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: the contract rule reads only `ctx.project`.
    const found = await rule?.scan({ project } as never)
    expect(found?.[0]).toMatchObject({ severity: "error", message: "tracked" })
    expect(found?.[0]?.fix).toBeUndefined()
  })
})
