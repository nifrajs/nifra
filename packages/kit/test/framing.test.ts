import { expect, test } from "bun:test"
import { markTrustedBodyFraming, RAW_BODY_READERS } from "../src/server/body.ts"
import {
  crossSiteFormRefused,
  type FormOrigins,
  guardsBodylessForm,
  readBodyFramed,
  readBodyFramedNow,
  readBoundedJsonNow,
  readBoundedJsonSource,
  SCHEMA_BODY_READER,
} from "../src/server/body-lane.ts"
import { plainError } from "../src/server/http.ts"

import { isResponseResult, PRE_DECODED_BODY } from "../src/server/runtime-core.ts"
import type { RequestSource } from "../src/types.ts"

function source(type: string, header: Record<string, string> = {}, body = "{}") {
  const headers = new Headers(header)
  if (type) headers.set("content-type", type)
  return new Request("https://app.test/", { method: "POST", headers, body })
}
const json = "application/json"
const form = "application/x-www-form-urlencoded"
const status = (r: unknown) => (isResponseResult(r) ? r.toResponse().status : r)
const fail = (err: unknown): never => {
  throw err
}
const frame = (req: RequestSource, origins?: FormOrigins, schema?: object) =>
  readBodyFramed(req, 3, "reject", (v) => v, status, fail, schema, origins)
test("form origins and browser-managed credentials are checked even without a body schema", async () => {
  for (const method of ["GET", "QUERY", "HEAD", "OPTIONS", "TRACE", "get"])
    expect(guardsBodylessForm(method, false)).toBe(false)
  expect(guardsBodylessForm("POST", false)).toBe(true)
  expect(guardsBodylessForm("POST", true)).toBe(false)
  const origin = "https://other.test"
  for (const type of [
    "text/plain",
    "text/plain; charset=utf-8",
    form,
    "MULTIPART/FORM-DATA; boundary=a",
    "",
  ]) {
    const req = source(type, { origin })
    expect(crossSiteFormRefused(req, undefined)).toBe(true)
    expect(crossSiteFormRefused(req, [origin])).toBe(false)
    expect(crossSiteFormRefused(req, () => false)).toBe(true)
    expect(crossSiteFormRefused(req, (o) => o === origin)).toBe(false)
    expect(
      crossSiteFormRefused(source(type, { "sec-fetch-site": "same-origin", origin }), undefined),
    ).toBe(false)
    expect(crossSiteFormRefused(source(type, { origin: "https://app.test" }), undefined)).toBe(
      false,
    )
    expect(crossSiteFormRefused(source(type), undefined)).toBe(false)
    expect(crossSiteFormRefused(source(type, { "sec-fetch-site": "cross-site" }), () => true)).toBe(
      true,
    )
    expect(await frame(req)).toBe(type ? 403 : 415)
  }
  for (const auth of ["Basic a", "Digest b", "NTLM x", "negotiate a", "Bearer a", "BasicTest"])
    expect(crossSiteFormRefused(source("", { origin, authorization: auth }), undefined)).toBe(
      !["Bearer a", "BasicTest"].includes(auth),
    )
  expect(crossSiteFormRefused(source(json, { origin }), undefined)).toBe(false)
  expect(crossSiteFormRefused(source(form, { origin, authorization: "Bearer x" }), undefined)).toBe(
    true,
  )
  expect(await frame(source(form, { origin }, "x=y"), [origin])).toEqual({ x: "y" })
  expect(await frame(source(form, { origin }, "x=yz"), () => true)).toBe(413)
  expect(await frame(source(form, { origin }, "x=y"), [])).toBe(403)
  expect(await frame(source("application/xml"), undefined, {})).toBe(415)
  const reader = (v: unknown) => ({ [SCHEMA_BODY_READER]: async () => v })
  expect(await frame(source("other"), undefined, reader("ok"))).toBe("ok")
  expect(await frame(source("other"), undefined, reader(plainError(409, "no")))).toBe(409)
  for (const read of [
    () => {
      throw Error("reader")
    },
    () => Promise.reject(Error("reader")),
  ]) {
    await expect(frame(source("other"), undefined, { [SCHEMA_BODY_READER]: read })).rejects.toThrow(
      "reader",
    )
  }
})

function buffered(len: string, body = "{}") {
  return {
    method: "POST",
    url: "https://test",
    headers: new Headers({ "content-type": json, "content-length": len }),
    body: null,
    arrayBuffer: async () => new TextEncoder().encode(body).buffer,
    json: async () => JSON.parse(body),
  }
}
test("both JSON entrypoints agree across byte readers, pre-decoding and streamed reads", async () => {
  for (const [length, body, want] of [
    ["2", "{}", {}],
    ["-", "{}", 400],
    ["3", "{}", 413],
    ["1", "{}", 413],
    ["1", "!", 400],
  ] as const) {
    const base = buffered(length, body)
    const parsed = { value: {}, byteLength: body.length }
    for (const r of [
      base,
      { ...base, bytes: async () => new TextEncoder().encode(body) },
      { ...base, jsonNow: () => undefined },
      {
        ...base,
        jsonNow: () => {
          JSON.parse(body)
          return parsed
        },
      },
      {
        ...base,
        jsonWithByteLength: async () => {
          JSON.parse(body)
          return parsed
        },
      },
    ]) {
      expect(status(await readBoundedJsonSource(r, 2))).toEqual(want)
      expect(await readBoundedJsonSource(r, 2, "reject", status, fail)).toEqual(want)
    }
  }
  for (const len of [0, 2, 3]) {
    const pre = { ...buffered("-"), [PRE_DECODED_BODY]: { value: false, byteLength: len } }
    pre.headers.delete("content-type")
    expect(status(await readBoundedJsonSource(pre, 2))).toBe(len > 2 ? 413 : false)
    expect(readBodyFramedNow(pre, 2, "reject", (v) => v, status, fail)).toBe(len > 2 ? 413 : false)
  }
  const rejected = async (): Promise<never> => {
    throw Error("stop")
  }
  for (const r of [
    { ...buffered("2"), arrayBuffer: rejected },
    { ...buffered("2"), bytes: rejected },
    { ...buffered("2"), jsonWithByteLength: rejected },
  ]) {
    expect(status(await readBoundedJsonSource(r, 2))).toBe(400)
    expect(await readBoundedJsonSource(r, 2, "reject", status, fail)).toBe(400)
  }
  for (const [body, want] of [
    ["{}", {}],
    ["{", 400],
    ["null", 413],
  ] as const) {
    expect(await frame(source(json, {}, body))).toEqual(want)
    expect(status(await readBoundedJsonSource(source(json, {}, body), 3))).toEqual(want)
  }
  expect(status(await readBoundedJsonSource(new Request("https://app"), 2))).toBe(400)
  const now = { ...buffered("2"), jsonNow: () => ({ byteLength: 2, value: 3 }) }
  expect(readBoundedJsonNow(now, 2, "reject", status, fail)).toBe(3)
  expect(readBodyFramedNow(now, 2, "reject", status, status, fail)).toBe(3)
  const boom = () => {
    throw Error("continuation")
  }
  await expect(readBoundedJsonSource(now, 2, "reject", boom, fail)).rejects.toThrow("continuation")
  await expect(readBodyFramed(now, 2, "reject", boom, status, fail)).rejects.toThrow("continuation")
  const wrapped = { ...buffered("2", "!"), [RAW_BODY_READERS]: buffered("2") }
  expect(await frame(wrapped)).toEqual({})
})
test("trusted readers preserve transport errors and reject malformed JSON", async () => {
  for (const body of ["{}", "!", '{"__proto__":1}']) {
    const raw = { ...buffered("20", body), arrayBuffer: async () => new ArrayBuffer(0) }
    markTrustedBodyFraming(raw)
    const want = body === "{}" ? {} : 400
    expect(status(await readBoundedJsonSource(raw, 20))).toEqual(want)
    expect(await readBoundedJsonSource(raw, 20, "reject", status, fail)).toEqual(want)
    const r = {
      ...buffered("20"),
      jsonNow: () => ({ value: JSON.parse(body === "!" ? "null" : body), byteLength: body.length }),
    }
    if (body !== "!") expect(status(await readBoundedJsonSource(r, 20))).toEqual(want)
  }
  for (const trusted of [true, false]) {
    const r = {
      ...buffered("2"),
      body: new ReadableStream<Uint8Array>({
        start(c) {
          c.error(Error("disconnect"))
        },
      }),
    }
    r.headers.set("transfer-encoding", "chunked")
    r.headers.delete("content-length")
    if (trusted) markTrustedBodyFraming(r)
    if (trusted) expect(await frame(r)).toBe(400)
    else await expect(frame(r)).rejects.toThrow("disconnect")
  }
})

test("origin checks avoid unrelated header reads and reject disallowed browser forms", async () => {
  const checked: string[] = []
  const req = {
    ...buffered("1"),
    header(name: string) {
      checked.push(name)
      return null
    },
  }
  expect(crossSiteFormRefused(req, undefined)).toBe(false)
  expect(checked).toEqual(["origin", "sec-fetch-site"])
  checked.length = 0
  const typed = {
    ...req,
    header(name: string) {
      checked.push(name)
      return name === "origin" ? "https://other.test" : name === "content-type" ? form : null
    },
  }
  expect(crossSiteFormRefused(typed, undefined)).toBe(true)
  expect(checked).not.toContain("authorization")
  expect(
    await frame(source(form, { origin: "https://other.test" }), ["https://other.test"]),
  ).toEqual({ "{}": "" })
  for (const [request, schema] of [
    [source(form, {}, "x=y"), undefined],
    [source("other"), { [SCHEMA_BODY_READER]: async () => 42 }],
  ] as const) {
    expect(
      await readBodyFramed(
        request,
        4,
        "reject",
        () => "parsed",
        () => "refused",
        fail,
        schema,
      ),
    ).toBe("parsed")
  }
})
test("ready JSON preserves promise and continuation contracts even on parse failure", async () => {
  const ready = { ...buffered("1"), jsonNow: () => ({ byteLength: 1, value: 8 }) }
  const broken = {
    ...ready,
    jsonNow(): never {
      throw Error("bad")
    },
  }
  for (const src of [ready, broken]) {
    const value = readBoundedJsonSource(src, 1)
    expect(value).toBeInstanceOf(Promise)
    expect(status(await value)).toBe(src === ready ? 8 : 400)
    expect(await readBoundedJsonSource(src, 1, "reject", status, fail)).toBe(
      src === ready ? 8 : 400,
    )
  }
  class Extended extends Promise<number> {}
  const promise = Extended.resolve(8)
  for (const result of [
    readBodyFramed(
      ready,
      1,
      "reject",
      () => 8,
      () => 0,
      fail,
    ),
    readBoundedJsonSource(ready, 1, "reject", () => 8, fail),
  ])
    expect(result).toBeInstanceOf(Promise)
  expect(
    readBodyFramed(
      ready,
      1,
      "reject",
      () => promise,
      () => 0,
      fail,
    ),
  ).toBe(promise)
  expect(readBoundedJsonSource(ready, 1, "reject", () => promise, fail)).toBe(promise)
  const chunked = {
    ...ready,
    body: new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(new Uint8Array([55]))
        c.close()
      },
    }),
  }
  chunked.headers.set("transfer-encoding", "chunked")
  expect(await readBoundedJsonSource(chunked, 2)).toBe(7)
  const failed = () => ({
    ...buffered("1"),
    headers: new Headers(),
    body: new ReadableStream<Uint8Array>({
      start(c) {
        c.error(Error("closed"))
      },
    }),
  })
  await expect(readBoundedJsonSource(failed(), 2)).rejects.toThrow("closed")
  expect(await readBoundedJsonSource(failed(), 2, "reject", status, () => "failed")).toBe("failed")
})
test("JSON entrypoints distinguish ready bodies and streamed rejections", async () => {
  const ready = { ...buffered("1"), jsonNow: () => ({ byteLength: 1, value: 42 }) }
  const pending = readBoundedJsonNow(ready, 1, "reject")
  expect(pending).toBeInstanceOf(Promise)
  expect(await pending).toBe(42)
  const failed = {
    ...ready,
    headers: new Headers(),
    body: new ReadableStream<Uint8Array>({
      start(c) {
        c.error(Error("closed"))
      },
    }),
  }
  await expect(
    Promise.resolve(readBoundedJsonNow(failed, 1, "reject", undefined, () => 0)),
  ).rejects.toThrow("closed")
  expect(
    readBoundedJsonNow({ ...ready, headers: new Headers(), body: null }, 1, "reject", status),
  ).toBe(400)
  const trustedFailed = {
    ...ready,
    headers: new Headers(),
    body: new ReadableStream<Uint8Array>({
      start(c) {
        c.error(Error("closed"))
      },
    }),
  }
  markTrustedBodyFraming(trustedFailed)
  expect(status(await readBoundedJsonNow(trustedFailed, 1, "reject"))).toBe(400)
})
