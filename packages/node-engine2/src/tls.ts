/**
 * TLS option normalization (PEM buffers/strings/files, passphrase decryption,
 * CRLs, cipher/curve policy, shared session ticket keys), SNI entries, and
 * `getPeerCertificate(req)` mTLS X.509 parsing.
 */
import { createPrivateKey, X509Certificate } from "node:crypto"
import { readFileSync } from "node:fs"
import type {
  NativeTlsOptions,
  NativeTlsSniEntry,
  PeerCertificateInfo,
  TlsOptions,
  TlsSniEntry,
} from "./abi.ts"
import { getRequestSource } from "./requests.ts"

type PemInput = string | ArrayBuffer | Uint8Array

function isPemList(v: PemInput | readonly PemInput[]): v is readonly PemInput[] {
  return Array.isArray(v)
}

function toPemBuffer(
  inline: PemInput | undefined,
  filePath: string | undefined,
  label: string,
): Buffer {
  if (inline !== undefined) {
    if (typeof inline === "string") return Buffer.from(inline, "utf8")
    if (inline instanceof Uint8Array) {
      return Buffer.from(inline.buffer, inline.byteOffset, inline.byteLength)
    }
    return Buffer.from(inline)
  }
  if (filePath !== undefined) {
    return readFileSync(filePath)
  }
  throw new TypeError(`@nifrajs/node-engine2: TLS ${label} is required`)
}

function toPemBundleBuffer(
  inline: PemInput | readonly PemInput[] | undefined,
  filePath: string | undefined,
  label: string,
): Buffer | undefined {
  if (inline !== undefined) {
    if (isPemList(inline)) {
      const parts = inline.map((item) => toPemBuffer(item, undefined, label))
      return Buffer.concat(
        parts.flatMap((part, i) => (i === 0 ? [part] : [Buffer.from("\n"), part])),
      )
    }
    return toPemBuffer(inline, undefined, label)
  }
  if (filePath !== undefined) return readFileSync(filePath)
  return undefined
}

function toTicketBuffer(value: PemInput | undefined): Buffer | undefined {
  if (value === undefined) return undefined
  if (typeof value === "string") return Buffer.from(value)
  if (Buffer.isBuffer(value)) return value
  if (value instanceof Uint8Array) {
    return Buffer.from(value.buffer, value.byteOffset, value.byteLength)
  }
  return Buffer.from(new Uint8Array(value))
}

function decryptKeyIfNeeded(keyPem: Buffer, passphrase: string | undefined): Buffer {
  if (passphrase === undefined) return keyPem
  if (typeof passphrase !== "string") {
    throw new TypeError("@nifrajs/node-engine2: `tls.passphrase` must be a string")
  }
  const exported = createPrivateKey({
    key: keyPem,
    format: "pem",
    passphrase,
  }).export({ format: "pem", type: "pkcs8" })
  return typeof exported === "string" ? Buffer.from(exported, "utf8") : Buffer.from(exported)
}

export function normalizeSniEntry(entry: TlsSniEntry): NativeTlsSniEntry {
  if (typeof entry.serverName !== "string" || entry.serverName.length === 0) {
    throw new TypeError("@nifrajs/node-engine2: `tls.serverNames[].serverName` must be non-empty")
  }
  const rawKey = toPemBuffer(entry.key, entry.key_file_name, `SNI key (${entry.serverName})`)
  return {
    serverName: entry.serverName,
    certPem: toPemBuffer(entry.cert, entry.cert_file_name, `SNI cert (${entry.serverName})`),
    keyPem: decryptKeyIfNeeded(rawKey, entry.passphrase),
  }
}

export function normalizeTlsOptions(tls: TlsOptions): NativeTlsOptions {
  if (tls.ciphers !== undefined && typeof tls.ciphers !== "string") {
    throw new TypeError("@nifrajs/node-engine2: `tls.ciphers` must be a string")
  }
  if (tls.ciphersuites !== undefined && typeof tls.ciphersuites !== "string") {
    throw new TypeError("@nifrajs/node-engine2: `tls.ciphersuites` must be a string")
  }
  if (tls.ecdhCurve !== undefined && typeof tls.ecdhCurve !== "string") {
    throw new TypeError("@nifrajs/node-engine2: `tls.ecdhCurve` must be a string")
  }
  if (tls.rejectUnauthorized === false) {
    throw new TypeError(
      "@nifrajs/node-engine2: `tls.rejectUnauthorized: false` is not supported; pass trusted CAs via `tls.ca`",
    )
  }
  const certPem = toPemBuffer(tls.cert, tls.cert_file_name, "cert")
  const rawKeyPem = toPemBuffer(tls.key, tls.key_file_name, "key")
  const keyPem = decryptKeyIfNeeded(rawKeyPem, tls.passphrase)
  const caPem = toPemBundleBuffer(tls.ca, tls.ca_file_name, "ca")
  const crlPem = toPemBundleBuffer(tls.crl, tls.crl_file_name, "crl")
  const ticketKeys = toTicketBuffer(tls.ticketKeys)
  const sni = tls.serverNames?.map(normalizeSniEntry)
  return {
    certPem,
    keyPem,
    ...(caPem !== undefined && { caPem }),
    ...(crlPem !== undefined && { crlPem }),
    ...(tls.requestCert !== undefined && { requestCert: tls.requestCert }),
    ...(tls.rejectUnauthorized !== undefined && { rejectUnauthorized: tls.rejectUnauthorized }),
    ...(tls.minVersion !== undefined && { minVersion: tls.minVersion }),
    ...(tls.maxVersion !== undefined && { maxVersion: tls.maxVersion }),
    ...(tls.ciphers !== undefined && { ciphers: tls.ciphers }),
    ...(tls.ciphersuites !== undefined && { ciphersuites: tls.ciphersuites }),
    ...(tls.ecdhCurve !== undefined && { ecdhCurve: tls.ecdhCurve }),
    ...(ticketKeys !== undefined && { ticketKeys }),
    ...(sni !== undefined && sni.length > 0 && { sni }),
  }
}

export function parseCertChain(
  chain: readonly Buffer[],
  detailed: boolean,
): PeerCertificateInfo | null {
  const leaf = chain[0]
  if (leaf === undefined) return null
  const toInfo = (der: Buffer, issuerCert?: PeerCertificateInfo): PeerCertificateInfo => {
    const x509 = new X509Certificate(der)
    return {
      subject: x509.subject,
      issuer: x509.issuer,
      subjectAltName: x509.subjectAltName,
      validFrom: x509.validFrom,
      validTo: x509.validTo,
      serialNumber: x509.serialNumber,
      fingerprint: x509.fingerprint,
      fingerprint256: x509.fingerprint256,
      fingerprint512: x509.fingerprint512,
      raw: Buffer.from(der),
      x509,
      ...(issuerCert !== undefined && { issuerCertificate: issuerCert }),
    }
  }
  if (!detailed || chain.length === 1) return toInfo(leaf)
  let current: PeerCertificateInfo | undefined
  for (let i = chain.length - 1; i >= 0; i--) {
    const der = chain[i]
    if (der !== undefined) current = toInfo(der, current)
  }
  return current ?? null
}

/**
 * Returns parsed mTLS peer certificate information for an active request, or `null`
 * if the connection is plaintext or no client certificate was presented.
 */
export function getPeerCertificate(request: Request, detailed = false): PeerCertificateInfo | null {
  const source = getRequestSource(request)
  if (source === undefined) return null
  const chain = source.peerCerts()
  if (chain === null || chain.length === 0) return null
  return parseCertChain(chain, detailed)
}
