import { bytesToHex } from "../internal/hex.ts"

/** Preserve ordinary byte views and make a local copy of shared memory for Web Crypto. */
export function cryptoBytes(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  if (!(bytes.buffer instanceof ArrayBuffer)) return new Uint8Array(bytes)
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: The buffer check excludes shared memory while preserving the view offset and length.
  return bytes as Uint8Array<ArrayBuffer>
}

/** Minimum digest key material. A short key would make the keyed digest brute-forceable. */
export const MIN_DIGEST_KEY_BYTES = 16

/** Fresh random digest key (32 bytes). Per-process by default - persist one externally to correlate across restarts. */
export function randomEffectDigestKey(): Uint8Array {
  const bytes = new Uint8Array(32)
  crypto.getRandomValues(bytes)
  return bytes
}

/** Keyed HMAC-SHA-256 digest (hex) of an effect payload, for replay/reconciliation matching without storing the payload. */
export async function computeEffectDigest(
  key: Uint8Array | CryptoKey,
  payload: Uint8Array,
): Promise<string> {
  let cryptoKey: CryptoKey
  if (key instanceof Uint8Array) {
    if (key.byteLength < MIN_DIGEST_KEY_BYTES) {
      throw new TypeError(
        `effect ledger: digest key must be at least ${MIN_DIGEST_KEY_BYTES} bytes`,
      )
    }
    cryptoKey = await crypto.subtle.importKey(
      "raw",
      cryptoBytes(key),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"],
    )
  } else {
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: HMAC metadata is optional on generic KeyAlgorithm and validated below.
    const algorithm = key.algorithm as {
      readonly name?: unknown
      readonly hash?: { readonly name?: unknown }
      readonly length?: unknown
    }
    if (
      algorithm.name !== "HMAC" ||
      algorithm.hash?.name !== "SHA-256" ||
      typeof algorithm.length !== "number" ||
      algorithm.length < MIN_DIGEST_KEY_BYTES * 8 ||
      !key.usages.includes("sign")
    ) {
      throw new TypeError(
        "effect ledger: CryptoKey must be an HMAC-SHA-256 signing key of at least 128 bits",
      )
    }
    cryptoKey = key
  }
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", cryptoKey, cryptoBytes(payload)))
  return bytesToHex(mac)
}
