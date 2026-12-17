import { FRAMEWORK_NAME } from "@nifrajs/kit/internal/brand"

const MIN_SECRET_BYTES = 32
const SECRET_ENCODER = new TextEncoder()

/** Enforce the shared HMAC minimum in UTF-8 bytes at startup. */
export function requireSecretBytes(secret: string | Uint8Array, label: string): void {
  const length =
    typeof secret === "string" ? SECRET_ENCODER.encode(secret).length : secret.byteLength
  if (length < MIN_SECRET_BYTES) {
    throw new Error(
      `[${FRAMEWORK_NAME}] ${label} secret must be at least ${MIN_SECRET_BYTES} bytes (256-bit); got ${length}. Generate one with: openssl rand -base64 32`,
    )
  }
}
