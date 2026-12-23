/**
 * Deno's buffered body read, driven in Bun through a stand-in request slot. The real slot is covered
 * by the Deno adapter's server tests.
 */
import { expect, test } from "bun:test"
import { markTrustedBodyFraming } from "../src/server/body.ts"
import { jsonSourceReader } from "../src/server/body-lane.ts"

const INNER = Symbol("request")
const read = jsonSourceReader(true, { inner: INNER, headers: Symbol("headers cache") })

/** A runtime-framed request whose slot answers `consumeTextBody`; `reads` counts `text()` calls. */
function framed(consumeTextBody: unknown, body = '{"from":"text"}') {
  const request = new Request("http://localhost/x", {
    method: "POST",
    headers: { "content-length": String(new TextEncoder().encode(body).byteLength) },
    body,
  })
  markTrustedBodyFraming(request)
  const text = request.text.bind(request)
  const seen = { reads: 0 }
  request.text = () => {
    seen.reads++
    return text()
  }
  Object.defineProperty(request, INNER, { value: { consumeTextBody } })
  return { request, seen }
}

const refused = { plain: { status: 400 } }

test("a fully received body is read from the slot, one byte order mark dropped", async () => {
  for (const held of ['{"name":"Ada"}', '\ufeff{"name":"Ada"}']) {
    const { request, seen } = framed(() => held)
    expect(await read(request, 100)).toEqual({ name: "Ada" })
    expect(seen.reads).toBe(0)
  }
  // A second mark is not JSON, as it is not for `text()`.
  expect(await read(framed(() => "\ufeff\ufeff1").request, 100)).toMatchObject(refused)
})

test("a body the slot cannot answer for is read by text()", async () => {
  for (const unavailable of [() => null, () => undefined, undefined]) {
    const { request, seen } = framed(unavailable)
    expect(await read(request, 100)).toEqual({ from: "text" })
    expect(seen.reads).toBe(1)
  }
})

test("bad JSON, a prototype key and a failed read are refused without a second read", async () => {
  const failed = () => {
    throw new Error("connection reset")
  }
  for (const consume of [() => "{", () => "", () => '{"__proto__":{}}', failed]) {
    const { request, seen } = framed(consume)
    expect(await read(request, 100)).toMatchObject(refused)
    expect(seen.reads).toBe(0)
  }
})

test("the continuation gets the value, and its own throw is not reported as bad JSON", async () => {
  const seen = await read(
    framed(() => '{"a":1}').request,
    100,
    "reject",
    (value) => ({ value }),
    () => null,
  )
  expect(seen).toEqual({ value: { a: 1 } })

  const failure = new Error("handler failed")
  await expect(
    read(
      framed(() => "{}").request,
      100,
      "reject",
      () => {
        throw failure
      },
      () => undefined,
    ),
  ).rejects.toBe(failure)
})
