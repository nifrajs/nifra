import { expect, test } from "bun:test"
import { cryptoBytes } from "../src/ledger/digest.ts"

test("digest input preserves an ordinary subarray without copying", () => {
  const view = new Uint8Array([1, 2, 3, 4]).subarray(1, 3)
  expect(cryptoBytes(view)).toBe(view)
})

test("digest input snapshots only the selected range of a shared buffer", () => {
  const source = new Uint8Array(new SharedArrayBuffer(4))
  source.set([1, 2, 3, 4])
  const view = cryptoBytes(source.subarray(1, 3))
  source.fill(0)
  expect(view.buffer).toBeInstanceOf(ArrayBuffer)
  expect([...view]).toEqual([2, 3])
})
