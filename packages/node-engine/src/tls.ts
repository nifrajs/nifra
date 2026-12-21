/** TLS PEM/passphrase normalization and peer certificate chain conversion. */
import { createPrivateKey, X509Certificate } from "node:crypto"
import { readFileSync } from "node:fs"
import type { RustTlsOptions, RustTlsSniEntry } from "./abi.ts"
import type { PeerCertificateInfo, TlsOptions, TlsSniEntry } from "./options.ts"

export function pemToString(
  value: string | ArrayBuffer | Uint8Array | undefined,
): string | undefined {
  if (value === undefined) return undefined
  if (typeof value === "string") return value
  if (value instanceof ArrayBuffer) return Buffer.from(new Uint8Array(value)).toString("utf8")
  return Buffer.from(value.buffer, value.byteOffset, value.byteLength).toString("utf8")
}

export function pemBundleToString(
  value:
    | string
    | ArrayBuffer
    | Uint8Array
    | readonly (string | ArrayBuffer | Uint8Array)[]
    | undefined,
): string | undefined {
  if (value === undefined) return undefined
  if (Array.isArray(value)) {
    return value.map((item) => pemToString(item) ?? "").join("\n")
  }
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: narrowed non-array PEM union by Array.isArray
  return pemToString(value as string | ArrayBuffer | Uint8Array)
}

export function toTicketBuffer(
  value: string | ArrayBuffer | Uint8Array | undefined,
): Buffer | undefined {
  if (value === undefined) return undefined
  if (typeof value === "string") return Buffer.from(value)
  if (Buffer.isBuffer(value)) return value
  if (value instanceof ArrayBuffer) return Buffer.from(new Uint8Array(value))
  return Buffer.from(value.buffer, value.byteOffset, value.byteLength)
}

function decryptKeyIfNeeded(
  keyPem: string | undefined,
  keyFileName: string | undefined,
  passphrase: string | undefined,
): { readonly key: string | undefined; readonly keyFileName: string | undefined } {
  if (passphrase === undefined) return { key: keyPem, keyFileName }
  if (typeof passphrase !== "string") {
    throw new TypeError("@nifrajs/node-engine: `tls.passphrase` must be a string")
  }
  const sourcePem =
    keyPem ?? (keyFileName === undefined ? undefined : readFileSync(keyFileName, "utf8"))
  if (sourcePem === undefined) return { key: undefined, keyFileName }
  const exported = createPrivateKey({
    key: sourcePem,
    format: "pem",
    passphrase,
  }).export({ format: "pem", type: "pkcs8" })
  return { key: exported, keyFileName: undefined }
}

export function toRustTlsSni(entry: TlsSniEntry): RustTlsSniEntry {
  if (typeof entry.serverName !== "string" || entry.serverName.length === 0) {
    throw new TypeError("@nifrajs/node-engine: `tls.serverNames[].serverName` must be non-empty")
  }
  const cert = pemToString(entry.cert)
  const rawKey = pemToString(entry.key)
  const { key, keyFileName } = decryptKeyIfNeeded(rawKey, entry.key_file_name, entry.passphrase)
  return {
    serverName: entry.serverName,
    cert,
    key,
    certFileName: entry.cert_file_name,
    keyFileName,
  }
}

export function toRustTls(tls: TlsOptions): RustTlsOptions {
  if (tls.requestCert !== undefined && typeof tls.requestCert !== "boolean") {
    throw new TypeError("@nifrajs/node-engine: `tls.requestCert` must be a boolean")
  }
  if (tls.rejectUnauthorized !== undefined && typeof tls.rejectUnauthorized !== "boolean") {
    throw new TypeError("@nifrajs/node-engine: `tls.rejectUnauthorized` must be a boolean")
  }
  if (
    tls.minVersion !== undefined &&
    tls.minVersion !== "TLSv1.2" &&
    tls.minVersion !== "TLSv1.3"
  ) {
    throw new TypeError('@nifrajs/node-engine: `tls.minVersion` must be "TLSv1.2" or "TLSv1.3"')
  }
  if (
    tls.maxVersion !== undefined &&
    tls.maxVersion !== "TLSv1.2" &&
    tls.maxVersion !== "TLSv1.3"
  ) {
    throw new TypeError('@nifrajs/node-engine: `tls.maxVersion` must be "TLSv1.2" or "TLSv1.3"')
  }
  if (tls.ciphers !== undefined && typeof tls.ciphers !== "string") {
    throw new TypeError("@nifrajs/node-engine: `tls.ciphers` must be a string")
  }
  if (tls.ciphersuites !== undefined && typeof tls.ciphersuites !== "string") {
    throw new TypeError("@nifrajs/node-engine: `tls.ciphersuites` must be a string")
  }
  if (tls.ecdhCurve !== undefined && typeof tls.ecdhCurve !== "string") {
    throw new TypeError("@nifrajs/node-engine: `tls.ecdhCurve` must be a string")
  }
  if (tls.serverNames !== undefined && !Array.isArray(tls.serverNames)) {
    throw new TypeError("@nifrajs/node-engine: `tls.serverNames` must be an array")
  }
  const cert = pemToString(tls.cert)
  const rawKey = pemToString(tls.key)
  const { key, keyFileName } = decryptKeyIfNeeded(rawKey, tls.key_file_name, tls.passphrase)
  const ca = pemBundleToString(tls.ca)
  const crl = pemBundleToString(tls.crl)
  const serverNames = tls.serverNames?.map(toRustTlsSni)
  const ticketKeys = toTicketBuffer(tls.ticketKeys)
  return {
    cert,
    key,
    certFileName: tls.cert_file_name,
    keyFileName,
    ca,
    caFileName: tls.ca_file_name,
    crl,
    crlFileName: tls.crl_file_name,
    requestCert: tls.requestCert,
    rejectUnauthorized: tls.rejectUnauthorized,
    minVersion: tls.minVersion,
    maxVersion: tls.maxVersion,
    ciphers: tls.ciphers,
    ciphersuites: tls.ciphersuites,
    ecdhCurve: tls.ecdhCurve,
    serverNames,
    ticketKeys,
  }
}

export function buildPeerCertificate(
  derChain: readonly Buffer[],
  detailed: boolean,
  index = 0,
): PeerCertificateInfo | null {
  const der = derChain[index]
  if (der === undefined) return null
  const x509 = new X509Certificate(der)
  const next = detailed ? buildPeerCertificate(derChain, true, index + 1) : null
  const info: PeerCertificateInfo = {
    subject: x509.subject,
    issuer: x509.issuer,
    subjectAltName: x509.subjectAltName,
    validFrom: x509.validFrom,
    validTo: x509.validTo,
    serialNumber: x509.serialNumber,
    fingerprint: x509.fingerprint,
    fingerprint256: x509.fingerprint256,
    fingerprint512: x509.fingerprint512,
    raw: x509.raw,
    x509,
  }
  return next === null ? info : { ...info, issuerCertificate: next }
}
