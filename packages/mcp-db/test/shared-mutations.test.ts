import { describe, expect, test } from "bun:test"
import {
  exactInteger,
  fitToBytes,
  gateSqliteStatement,
  sqliteCteNames,
  toJsonCell,
} from "../src/internal/shared.ts"

describe("mcp-db shared SQL parser and gate boundary tests", () => {
  test("sqliteCteNames handles quoted identifiers, bracket identifiers, and SQL comments", () => {
    const sql = `
      -- leading line comment with WITH fake AS (SELECT 1)
      /* block comment with AS (SELECT 2) */
      WITH "my""cte" AS (SELECT 1),
           [bracket_cte] AS (SELECT 2),
           plain_cte(a, b) AS (SELECT 3, 4)
      SELECT * FROM "my""cte" JOIN [bracket_cte] JOIN plain_cte
    `
    expect(sqliteCteNames(sql)).toEqual(['my"cte', "bracket_cte", "plain_cte"])
  })

  test("gateSqliteStatement strips comments, enforces exposed tables, and skips CTE names", () => {
    const allowed = new Set(["users", "orders"])
    const isExposed = (relation: string) => allowed.has(relation)
    const ok = gateSqliteStatement(
      "-- comment\nWITH recent AS (SELECT id FROM users) SELECT * FROM recent JOIN orders ON recent.id = orders.id",
      isExposed,
    )
    expect(ok.ok).toBe(true)

    const refused = gateSqliteStatement(
      "SELECT * FROM users, secret_tokens WHERE users.id = secret_tokens.user_id",
      isExposed,
    )
    expect(refused.ok).toBe(false)
    if (!refused.ok) {
      expect(refused.reason).toBe("unexposed")
      expect(refused.relation).toBe("secret_tokens")
    }
  })

  test("exactInteger preserves safe integers as numbers and bigints outside range as strings", () => {
    expect(exactInteger(0n)).toBe(0)
    expect(exactInteger(BigInt(Number.MAX_SAFE_INTEGER))).toBe(Number.MAX_SAFE_INTEGER)
    expect(exactInteger(BigInt(Number.MAX_SAFE_INTEGER) + 1n)).toBe("9007199254740992")
    expect(exactInteger(BigInt(Number.MIN_SAFE_INTEGER) - 1n)).toBe("-9007199254740992")
  })

  test("fitToBytes and toJsonCell enforce byte limits and redaction", () => {
    const rows = [{ a: "12345" }, { a: "67890" }, { a: "abcdef" }]
    const fitted = fitToBytes(rows.length, (shown) => rows.slice(0, shown), 25)
    expect(fitted).toBeDefined()
    expect(fitted?.shown).toBeLessThan(3)
    expect(toJsonCell(new Uint8Array([1, 2, 3]))).toBe("<3 bytes>")
  })
})
