import { expect, test } from "bun:test"
import { createHmac } from "node:crypto"
import { sha256Hex } from "../src/internal/hex.ts"
import { computeEffectDigest, cryptoBytes, randomEffectDigestKey } from "../src/ledger/digest.ts"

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

test("a digest covers the selected byte ranges for raw keys and CryptoKeys", async () => {
  const raw = randomEffectDigestKey()
  expect(raw.byteLength).toBe(32)
  const key = raw.subarray(5, 21)
  const data = new Uint8Array([255, 1, 2, 3, 255]).subarray(1, 4)
  const expected = createHmac("sha256", key).update(data).digest("hex")
  const shared = new Uint8Array(new SharedArrayBuffer(raw.length))
  shared.set(raw)
  expect(await computeEffectDigest(shared.subarray(5, 21), data)).toBe(expected)
  const imported = await crypto.subtle.importKey(
    "raw",
    cryptoBytes(key),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  )
  expect(await computeEffectDigest(imported, data)).toBe(expected)
  await expect(computeEffectDigest(key.subarray(1), data)).rejects.toThrow(TypeError)
  const verifyOnly = await crypto.subtle.importKey(
    "raw",
    cryptoBytes(key),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["verify"],
  )
  await expect(computeEffectDigest(verifyOnly, data)).rejects.toThrow(TypeError)
})

test("ledger hash inputs use UTF-8 and lowercase hexadecimal", async () => {
  expect(await sha256Hex("abc")).toBe(
    "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
  )
})
