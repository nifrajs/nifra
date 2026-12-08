import { describe, expect, test } from "bun:test"
import { server } from "../src/index.ts"
import { markTrustedBodyFraming } from "../src/server/body.ts"

const accepts = {
  "~standard": { version: 1, vendor: "test", validate: (value: unknown) => ({ value }) },
} as const

const JSON_TYPE = "application/json"
const LIMIT = 64
const bodies = [
  '{"a":1}',
  "[1,2]",
  "null",
  "{",
  "",
  '{"__proto__":{"x":1}}',
  '{"a":{"constructor":{"prototype":{}}}}',
  JSON.stringify({ a: "x".repeat(LIMIT) }),
]
const lengths = ["exact", "absent", "not a number", "over the limit"] as const
const types = [JSON_TYPE, "application/json; charset=utf-8", "application/xml", ""]

const lengthOf = (kind: (typeof lengths)[number], body: string): string | undefined =>
  ({
    exact: String(Buffer.byteLength(body)),
    absent: undefined,
    "not a number": "1e3",
    "over the limit": String(LIMIT + 1),
  })[kind]

// A marked request may skip work an unmarked one does, never change the answer.
describe.each(["reject", "strip", "ignore"] as const)("protoPoisoning %s", (protoPoisoning) => {
  const app = server({ protoPoisoning }).post("/r", { body: accepts, bodyLimit: LIMIT }, (c) => ({
    got: c.body,
  }))

  const answer = async (body: string, headers: Record<string, string>, trusted: boolean) => {
    const request = new Request("http://x/r", { method: "POST", headers, body })
    if (trusted) markTrustedBodyFraming(request)
    const response = await app.fetch(request)
    return `${response.status} ${await response.text()}`
  }

  test.each(lengths)("a content-length that is %s", async (kind) => {
    for (const body of bodies) {
      for (const type of types) {
        const length = lengthOf(kind, body)
        const headers: Record<string, string> = { "content-type": type }
        if (length !== undefined) headers["content-length"] = length
        expect([body, type, await answer(body, headers, true)]).toEqual([
          body,
          type,
          await answer(body, headers, false),
        ])
      }
    }
  })
})
