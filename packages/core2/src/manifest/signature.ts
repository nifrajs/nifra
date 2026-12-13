import { hasControlCharacter } from "../internal/control-character.ts"
import { sha256Hex } from "../internal/hex.ts"
import { base64Url, fromBase64Url } from "./encoding.ts"
import { canonicalManifest, encoder } from "./format.ts"
import type { NifraManifestSigner } from "./signer.ts"
import type { NifraManifest, NifraManifestSignature } from "./types.ts"

/** Sign without handling private keys: the operator-supplied signer may call KMS/HSM/local WebCrypto. */
export async function signNifraManifest(
  manifest: NifraManifest,
  signer: NifraManifestSigner,
): Promise<NifraManifestSignature> {
  const canonical = canonicalManifest(manifest)
  if ((await sha256Hex(canonical)) !== manifest.contentHash) {
    throw new Error("nifra manifest: contentHash does not match canonical content")
  }
  if (
    signer.algorithm !== "Ed25519" ||
    signer.keyId.trim() !== signer.keyId ||
    signer.keyId.length === 0 ||
    signer.keyId.length > 255 ||
    hasControlCharacter(signer.keyId)
  ) {
    throw new TypeError("nifra manifest: signer requires Ed25519 and a non-empty keyId")
  }
  const signed = await signer.sign(encoder.encode(canonical))
  if (signed.byteLength !== 64) {
    throw new TypeError("nifra manifest: Ed25519 signer must return a 64-byte signature")
  }
  return Object.freeze({
    nifraManifestSignature: 1,
    algorithm: "Ed25519",
    keyId: signer.keyId,
    contentHash: manifest.contentHash,
    signature: base64Url(new Uint8Array(signed)),
  })
}

/** Verify the hash first, then the detached Ed25519 signature. Malformed/tampered input returns false. */
export async function verifyNifraManifestSignature(
  manifest: NifraManifest,
  signature: NifraManifestSignature,
  publicKey: CryptoKey,
): Promise<boolean> {
  try {
    const canonical = canonicalManifest(manifest)
    const contentHash = await sha256Hex(canonical)
    if (
      contentHash !== manifest.contentHash ||
      signature.nifraManifestSignature !== 1 ||
      signature.algorithm !== "Ed25519" ||
      signature.contentHash !== contentHash
    ) {
      return false
    }
    return await crypto.subtle.verify(
      "Ed25519",
      publicKey,
      fromBase64Url(signature.signature),
      encoder.encode(canonical),
    )
  } catch {
    return false
  }
}
