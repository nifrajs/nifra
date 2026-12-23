import { expect, test } from "bun:test"
import { readBoundedBytes } from "../src/server/body.ts"

const BORROWED = Symbol.for("nifra.body.borrowedBytes")

/** A buffered source that says which of its readers answered. */
function source(borrows: boolean) {
  const reader = (name: string) => () => Promise.resolve(new TextEncoder().encode(name))
  const plain = {
    headers: new Headers({ "content-length": "8" }),
    body: null,
    arrayBuffer: () => Promise.resolve(new ArrayBuffer(0)),
    bytes: reader("copy"),
  }
  return borrows ? Object.assign(plain, { [BORROWED]: reader("borrowed") }) : plain
}

const read = async (borrows: boolean, borrow?: boolean) => {
  const result = await readBoundedBytes(source(borrows), 1024, borrow)
  return result.ok ? new TextDecoder().decode(result.bytes) : result.error
}

test("only a caller that asks to borrow gets a transport's own bytes", async () => {
  expect(await read(true)).toBe("copy")
  expect(await read(true, true)).toBe("borrowed")
  expect(await read(false, true)).toBe("copy")
})
