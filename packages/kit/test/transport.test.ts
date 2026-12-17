import { expect, test } from "bun:test"
import {
  applyTransportCap,
  assertByteLimit,
  capBodyBytes,
  clientBodyErrorCode,
  drainCapped,
  hasTrustedBodyFraming,
  markTransportCap,
  markTrustedBodyFraming,
  parseContentLength,
  RAW_BODY_READERS,
  rawBodySourceOf,
  readBoundedBytes,
  transportCapOf,
} from "../src/server/body.ts"
import { requestLocal } from "../src/server/request-local.ts"

const bytes = (s: string) => new TextEncoder().encode(s)
const stream = (...parts: string[]) =>
  new ReadableStream<Uint8Array>({
    start(c) {
      for (const p of parts) c.enqueue(bytes(p))
      c.close()
    },
  })
function post(body: string, headers: Record<string, string> = {}) {
  return new Request("https://app/", { method: "POST", headers, body })
}
function capped(req: Request, limit: number) {
  markTransportCap(req, limit)
  applyTransportCap(req, req)
  return req
}
test("strict lengths and inclusive limits count actual bytes", async () => {
  for (const n of [0, 1, Number.MAX_SAFE_INTEGER]) expect(() => assertByteLimit(n)).not.toThrow()
  for (const n of [-1, 0.5, NaN, Infinity, 2 ** 53])
    expect(() => assertByteLimit(n, "size")).toThrow("size")
  for (const s of ["", "9/", "9:", "1.2", "+1", " -1", "1 ", "x", "10,10"])
    expect(parseContentLength(s)).toBeUndefined()
  for (const s of ["0", "00090", "123456789", "9007199254740991", "9007199254740992"])
    expect(parseContentLength(s)).toBe(s === "9007199254740992" ? Infinity : Number.parseInt(s, 10))
  for (const input of [[], ["abc"], ["a", "b", "c"], ["a", "bc"], ["", "a", "bc"]]) {
    expect(await drainCapped(stream(...input), 3)).toEqual({
      ok: true,
      bytes: bytes(input.join("")),
    })
  }
  expect(await drainCapped(stream("a", "é"), 2)).toMatchObject({ status: 413 })
  for (const [length, limit, status] of [
    ["-", 3, 400],
    ["4", 3, 413],
    ["2", 3, 413],
    ["3", 3, 200],
    ["4", 4, 200],
  ] as const) {
    const req = post("abc", { "content-length": length })
    const r = await readBoundedBytes(req, limit)
    expect(r.ok ? 200 : r.status).toBe(status)
    if (status === 400 || limit < Number(length)) expect(req.bodyUsed).toBe(false)
  }
  const bodyless = new Request("https://test/")
  expect(await readBoundedBytes(bodyless, 0)).toEqual({ ok: true, bytes: new Uint8Array() })
  expect(capBodyBytes(bodyless, 0)).toBe(bodyless)
  const base = {
    headers: new Headers({ "content-length": "1" }),
    body: stream("aa"),
    arrayBuffer: async () => new ArrayBuffer(1),
  }
  expect(await readBoundedBytes(base, 1)).toEqual({ ok: true, bytes: new Uint8Array(1) })
  base.headers.set("transfer-encoding", "chunked")
  expect(await readBoundedBytes(base, 1)).toMatchObject({ status: 413 })
})
test("only unspent trusted transport failures are client errors", async () => {
  for (const trusted of [false, true]) {
    for (const before of [false, true]) {
      for (const after of [true, false]) {
        let used = before
        const req = {
          headers: new Headers({ "content-length": "1" }),
          body: null,
          get bodyUsed() {
            return used
          },
          async arrayBuffer() {
            used = after
            throw Error("disconnect")
          },
        }
        if (trusted) markTrustedBodyFraming(req)
        const read = readBoundedBytes(req, 1)
        if (trusted && !before && after)
          expect(await read).toMatchObject({ status: 400, error: "invalid_body" })
        else await expect(read).rejects.toThrow("disconnect")
      }
    }
    for (const locked of [true, false]) {
      const body = new ReadableStream<Uint8Array>({
        start(c) {
          c.error(Error("disconnect"))
        },
      })
      if (locked) body.getReader()
      const req = { headers: new Headers(), body, arrayBuffer: async () => new ArrayBuffer(0) }
      if (trusted) markTrustedBodyFraming(req)
      if (trusted && !locked) expect(await readBoundedBytes(req, 2)).toMatchObject({ status: 400 })
      else await expect(readBoundedBytes(req, 2)).rejects.toThrow()
    }
  }
})
test("compact transport cap carries request locals and rejects declared and streamed excess", async () => {
  const slot = requestLocal<string>()
  const r = post("abc", { "content-length": "3" })
  slot.set(r, "yes")
  const c = capBodyBytes(r, 3)
  expect(slot.get(c)).toBe("yes")
  expect(await c.text()).toBe("abc")
  for (const [len, status] of [
    ["-", 400],
    ["4", 413],
    ["", 413],
  ] as const) {
    const req = post(len ? "x" : "éé", len ? { "content-length": len } : {})
    await expect(capBodyBytes(req, 3).text()).rejects.toMatchObject({ status })
  }
})
test("a request and its clones keep the original direct-read limit", async () => {
  const untouched = post("hello")
  expect(transportCapOf(untouched)).toBeUndefined()
  applyTransportCap({}, untouched)
  expect(rawBodySourceOf(untouched)).toBe(untouched)
  const req = capped(untouched, 4)
  expect(transportCapOf(req)).toBe(4)
  const first = rawBodySourceOf(req)
  expect(first).not.toBe(req)
  applyTransportCap(req, req)
  expect(rawBodySourceOf(req)).toBe(first)
  await expect(req.clone().text()).rejects.toMatchObject({ status: 413 })
  await expect(req.text()).rejects.toMatchObject({ status: 413 })
  const trusted = post('{"n":1}', { "content-type": "application/json", "content-length": "7" })
  markTrustedBodyFraming(trusted)
  const ok = capped(trusted, 7)
  expect(hasTrustedBodyFraming(rawBodySourceOf(ok))).toBe(true)
  expect(await ok.json()).toEqual({ n: 1 })
  expect(await ok.text()).toBe('{"n":1}')
  const data = await ok.bytes()
  data.fill(0)
  expect(new Uint8Array(await ok.arrayBuffer())).toEqual(bytes('{"n":1}'))
  const b = await ok.blob()
  expect(b.type).toStartWith("application/json")
  expect(await b.text()).toBe('{"n":1}')
  expect(await new Response(ok.body).text()).toBe('{"n":1}')
  expect(await rawBodySourceOf(ok).json()).toEqual({ n: 1 })
  expect(capped(new Request("https://test/"), 0).body).toBeNull()
})
test("transport source provides a byte slice with no access to neighboring bytes", async () => {
  const original = bytes("x123y")
  const raw = {
    headers: new Headers({ "content-length": "3" }),
    body: null,
    bytes: async () => original.subarray(1, 4),
    arrayBuffer: async () => original.buffer,
    json: async () => 0,
  }
  const provider = {
    rawBodyReaders() {
      return raw
    },
  }
  markTransportCap(provider, 3)
  const request = post("x")
  applyTransportCap(provider, request)
  expect(Object.is(rawBodySourceOf(request), raw)).toBe(true)
  expect(Reflect.get(provider, RAW_BODY_READERS)).toBe(raw)
  expect(new Uint8Array(await request.arrayBuffer())).toEqual(bytes("123"))
  expect((await request.blob()).size).toBe(3)
})
test("form and JSON body error classification is by object identity", async () => {
  for (const name of ["formData", "json"] as const) {
    const error = await capped(post("!"), 1)
      [name]()
      .catch((e: unknown) => e)
    expect(error).toBeInstanceOf(Error)
    expect(clientBodyErrorCode(error)).toBe(name === "json" ? "invalid_json" : "invalid_form")
  }
  expect(clientBodyErrorCode(null)).toBeUndefined()
  expect(clientBodyErrorCode(Error())).toBeUndefined()
  const form = capped(post("a=b", { "content-type": "application/x-www-form-urlencoded" }), 3)
  expect((await form.formData()).get("a")).toBe("b")
})
test("streaming stays lazy, rejects the first over-limit chunk and propagates cancellation", async () => {
  for (const cap of [2, 3]) {
    const req = capped(post("abc"), cap)
    const body = req.body
    expect(req.body).toBe(body)
    expect(req.bodyUsed).toBe(false)
    const read = new Response(body).text()
    if (cap === 2) await expect(read).rejects.toMatchObject({ status: 413 })
    else expect(await read).toBe("abc")
    await expect(req.text()).rejects.toThrow()
  }
  for (const pulled of [false, true]) {
    let cancel: unknown
    const raw = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(bytes("a"))
      },
      cancel(reason) {
        cancel = reason
      },
    })
    const req = post("x")
    Object.defineProperty(req, "body", { configurable: true, value: raw })
    const reader = capped(req, 2).body?.getReader()
    if (pulled) await reader?.read()
    await reader?.cancel("stop")
    expect(cancel).toBe("stop")
  }
})

test("invalid budgets fail before reading, and excess data cancels its producer", async () => {
  await expect(drainCapped(stream(), -1)).rejects.toThrow()
  await expect(readBoundedBytes(new Request("https://app"), -1)).rejects.toThrow()
  for (const direct of [false, true]) {
    let cancelled = false
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(bytes("123"))
      },
      cancel() {
        cancelled = true
      },
    })
    if (direct) {
      const r = post("unused")
      Object.defineProperty(r, "body", { value: body, configurable: true })
      await expect(capped(r, 2).body!.getReader().read()).rejects.toMatchObject({ status: 413 })
    } else expect(await drainCapped(body, 2)).toMatchObject({ ok: false })
    expect(cancelled).toBe(true)
  }
  const raw = {
    body: null,
    headers: new Headers({ "content-length": "1" }),
    arrayBuffer: async () => {
      throw Error("lost")
    },
  }
  const wrapper = { ...raw, [RAW_BODY_READERS]: raw }
  markTrustedBodyFraming(wrapper)
  expect(await readBoundedBytes(wrapper, 2)).toEqual({
    ok: false,
    status: 400,
    error: "invalid_body",
  })
})
test("an exact body view reuses its buffer while subviews never expose adjacent bytes", async () => {
  for (const [offset, length] of [
    [0, 4],
    [0, 3],
    [1, 3],
    [1, 2],
  ] as const) {
    const storage = bytes("1234")
    const view = storage.subarray(offset, offset + length)
    const r = post("x", { "content-length": String(length) })
    Object.assign(r, { bytes: async () => view })
    const buf = await capped(r, 4).arrayBuffer()
    expect(buf === storage.buffer).toBe(length === 4)
    expect(new Uint8Array(buf)).toEqual(view)
  }
  const native = post("a", { "content-length": "1" })
  Reflect.set(native, "bytes", undefined)
  Reflect.set(native, "clone", undefined)
  const raw = rawBodySourceOf(capped(native, 3))
  expect(raw.bytes).toBeUndefined()
  expect(raw.bodyUsed).toBe(false)
  expect(await native.text()).toBe("a")
  expect(raw.bodyUsed).toBe(true)
  expect(Reflect.getOwnPropertyDescriptor(native, "body")?.configurable).toBe(true)
  expect(transportCapOf({})).toBeUndefined()
  const trusted = post("x")
  markTrustedBodyFraming(trusted)
  expect(hasTrustedBodyFraming(rawBodySourceOf(capped(trusted, 2)))).toBe(true)
  expect(hasTrustedBodyFraming(rawBodySourceOf(capped(post("x"), 2)))).toBe(false)
})
test("capping a clone twice keeps the original raw readers and the first cap", async () => {
  const existing = capped(post("abc"), 2)
  const r = post("x")
  Object.assign(r, { clone: () => existing })
  const clone = capped(r, 4).clone()
  expect(clone).toBe(existing)
  await expect(clone.text()).rejects.toMatchObject({ status: 413 })
})
test("shadow readers install once even if a clone returns a capped object", () => {
  const existing = capped(post("abc"), 2)
  const previous = existing.text
  const r = post("x")
  Object.assign(r, { clone: () => existing })
  expect(capped(r, 4).clone().text).toBe(previous)
  const req = post("x")
  let installs = 0
  let current: unknown
  Object.defineProperty(req, RAW_BODY_READERS, {
    get: () => current,
    set(value) {
      current = value
      installs++
    },
  })
  capped(req, 1)
  expect(installs).toBe(1)
})
