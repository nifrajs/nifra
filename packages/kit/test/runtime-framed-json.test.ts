import { describe, expect, test } from "bun:test"
import { markTrustedBodyFraming, RAW_BODY_READERS } from "../src/server/body.ts"
import { runtimeFramedJson } from "../src/server/body-lane.ts"

const BODY = '{"a":1}'
const request = (headers: Record<string, string>): Request => {
  const req = new Request("http://localhost/", { method: "POST", body: BODY, headers })
  markTrustedBodyFraming(req)
  return req
}
const json = { "content-type": "application/json", "content-length": "7" }

describe("runtimeFramedJson", () => {
  test("hands back a framed JSON request whose length fits the cap", () => {
    const req = request(json)
    expect(runtimeFramedJson(req, 7)).toBe(req)
  })

  test("leaves every other request to the general lane", () => {
    const unframed = new Request("http://localhost/", { method: "POST", body: BODY, headers: json })
    expect(runtimeFramedJson(unframed, 7)).toBeUndefined()
    expect(runtimeFramedJson(request(json), 6)).toBeUndefined()
    expect(runtimeFramedJson(request({ "content-type": "application/json" }), 7)).toBeUndefined()
    expect(runtimeFramedJson(request({ "content-length": "7" }), 7)).toBeUndefined()
    expect(runtimeFramedJson(request({ ...json, "content-type": "text/plain" }), 7)).toBeUndefined()
    expect(runtimeFramedJson(request({ ...json, "content-length": "-1" }), 7)).toBeUndefined()
    const shadowed = request(json)
    Object.assign(shadowed, { [RAW_BODY_READERS]: request(json) })
    expect(runtimeFramedJson(shadowed, 7)).toBeUndefined()
  })
})
