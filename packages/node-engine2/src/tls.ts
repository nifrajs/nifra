/**
 * TLS option normalization (PEM buffers/strings/files), SNI entries, and
 * `getPeerCertificate(req)` mTLS X.509 parsing.
 */
import { X509Certificate } from "node:crypto"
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

function toCaBuffer(
  inline: PemInput | readonly PemInput[] | undefined,
  filePath: string | undefined,
): Buffer | undefined {
  if (inline !== undefined) {
    if (isPemList(inline)) {
      const parts = inline.map((item) => toPemBuffer(item, undefined, "ca"))
      return Buffer.concat(
        parts.flatMap((part, i) => (i === 0 ? [part] : [Buffer.from("\n"), part])),
      )
    }
    return toPemBuffer(inline, undefined, "ca")
  }
  if (filePath !== undefined) return readFileSync(filePath)
  return undefined
}

export function normalizeSniEntry(entry: TlsSniEntry): NativeTlsSniEntry {
  return {
    serverName: entry.serverName,
    certPem: toPemBuffer(entry.cert, entry.cert_file_name, `SNI cert (${entry.serverName})`),
    keyPem: toPemBuffer(entry.key, entry.key_file_name, `SNI key (${entry.serverName})`),
  }
}

export function normalizeTlsOptions(tls: TlsOptions): NativeTlsOptions {
  const certPem = toPemBuffer(tls.cert, tls.cert_file_name, "cert")
  const keyPem = toPemBuffer(tls.key, tls.key_file_name, "key")
  const caPem = toCaBuffer(tls.ca, tls.ca_file_name)
  const sni = tls.serverNames?.map(normalizeSniEntry)
  return {
    certPem,
    keyPem,
    ...(caPem !== undefined && { caPem }),
    ...(tls.requestCert !== undefined && { requestCert: tls.requestCert }),
    ...(tls.rejectUnauthorized !== undefined && { rejectUnauthorized: tls.rejectUnauthorized }),
    ...(tls.minVersion !== undefined && { minVersion: tls.minVersion }),
    ...(tls.maxVersion !== undefined && { maxVersion: tls.maxVersion }),
    ...(sni !== undefined && sni.length > 0 && { sni }),
  }
}

function parseCertChain(chain: readonly Buffer[], detailed: boolean): PeerCertificateInfo | null {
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
