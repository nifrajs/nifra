import { describe, expect, it } from "bun:test"
import {
  auditBloodBrowserEffects,
  isAllowedWasmUrl,
  validatePropsPayload,
} from "../src/security.ts"

describe("@nifrajs/web-blood/security", () => {
  it("enforces same-origin or allowlisted HTTPS .wasm URLs including encoded traversal checks", () => {
    expect(isAllowedWasmUrl("/assets/counter.wasm")).toBe(true)
    expect(isAllowedWasmUrl("/assets/counter.wasm?v=1")).toBe(true)
    expect(isAllowedWasmUrl("//untrusted.invalid/counter.wasm")).toBe(false)
    expect(isAllowedWasmUrl(`${"https:"}//untrusted.invalid/counter.wasm`)).toBe(false)
    expect(isAllowedWasmUrl(`${"javascript:"}alert(1).wasm`)).toBe(false)
    expect(isAllowedWasmUrl(`${"data:"}application/wasm;base64,AAAA`)).toBe(false)
    expect(isAllowedWasmUrl("/assets/../secret.wasm")).toBe(false)
    expect(isAllowedWasmUrl("/assets/%2e%2e/secret.wasm")).toBe(false)
    expect(isAllowedWasmUrl("/assets/%252e%252e/secret.wasm")).toBe(false)
    expect(isAllowedWasmUrl("/assets/%2525252e%2525252e/secret.wasm")).toBe(false)
    expect(isAllowedWasmUrl("/assets/..%2fsecret.wasm")).toBe(false)
    expect(isAllowedWasmUrl("/assets/bad%0a.wasm")).toBe(false)
    expect(isAllowedWasmUrl("/assets/%zz.wasm")).toBe(false)
    expect(isAllowedWasmUrl("/assets/not-wasm.js")).toBe(false)

    const trustedOrigin = `${"https:"}//cdn.nifra.dev`
    expect(
      isAllowedWasmUrl(`${trustedOrigin}/assets/counter.wasm`, {
        allowedOrigins: [trustedOrigin],
      }),
    ).toBe(true)
    const insecureOrigin = `${"http:"}//cdn.nifra.dev`
    expect(
      isAllowedWasmUrl(`${insecureOrigin}/assets/counter.wasm`, {
        allowedOrigins: [insecureOrigin],
      }),
    ).toBe(false)
  })

  it("blocks prototype pollution, oversized payloads, non-serializable values, and excessive keys (Hash DoS guard)", () => {
    expect(validatePropsPayload({ count: 1, label: "ok" }).ok).toBe(true)
    expect(validatePropsPayload(() => {}).ok).toBe(false)
    expect(() => validatePropsPayload({ a: 1 }, { maxBytes: Number.NaN })).toThrow(RangeError)

    const polluted = validatePropsPayload('{"__proto__":{"admin":true}}')
    expect(polluted.ok).toBe(false)
    expect(polluted.reason).toContain("prototype-pollution")

    const oversized = validatePropsPayload({ big: "a".repeat(200) }, { maxBytes: 64 })
    expect(oversized.ok).toBe(false)
    expect(oversized.reason).toContain("exceeds limit")

    const manyKeys: Record<string, number> = {}
    for (let i = 0; i < 20; i++) manyKeys[`k${i}`] = i
    const hashDos = validatePropsPayload(manyKeys, { maxKeys: 10 })
    expect(hashDos.ok).toBe(false)
    expect(hashDos.reason).toContain("key count")
  })

  it("audits single-line and multi-line Blood needs clauses while ignoring comments and strings", () => {
    const clean = `
      pub fn tick(x: i32) -> i32 { x + 1 }
      let doc = "needs { std.sys.Fs } inside string literal is ignored"
      // needs { std.sys.Fs } in line comment is ignored
      /* needs { std.net.Tcp } in block comment is ignored */
    `
    expect(auditBloodBrowserEffects(clean)).toEqual([])

    const leaky = `
      let quote = '"'
      let glob = "/assets/*"
      fn read_secret() -> str needs {
        std.sys.Fs,
        std.crypto.Hash
      } {
        ""
      }
      fn query() -> i64 needs { sql.sqlite } { 0 }
    `
    expect(auditBloodBrowserEffects(leaky)).toEqual([
      { effect: "std.sys.Fs", line: 5 },
      { effect: "std.crypto.Hash", line: 6 },
      { effect: "sql.sqlite", line: 10 },
    ])
  })
})
