/** Supply signing or verification material for a manifest. */
export interface NifraManifestSigner {
  readonly algorithm: "Ed25519"
  readonly keyId: string
  sign(payload: Uint8Array): ArrayBuffer | Uint8Array | Promise<ArrayBuffer | Uint8Array>
}
