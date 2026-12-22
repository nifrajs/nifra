import { generateKeyPairSync } from "node:crypto"

// Minimal self-contained DER helpers so mTLS tests generate real X.509 CA + signed client/server certs.
function lenBytes(len: number): Uint8Array {
  if (len < 0x80) return new Uint8Array([len])
  const bytes: number[] = []
  let n = len
  while (n > 0) {
    bytes.unshift(n & 0xff)
    n >>= 8
  }
  return new Uint8Array([0x80 | bytes.length, ...bytes])
}
function der(tag: number, ...parts: readonly Uint8Array[]): Uint8Array {
  const body = Buffer.concat(parts)
  return Buffer.concat([new Uint8Array([tag]), lenBytes(body.byteLength), body])
}
const seq = (...p: readonly Uint8Array[]) => der(0x30, ...p)
const set = (...p: readonly Uint8Array[]) => der(0x31, ...p)
const derInt = (b: Uint8Array) =>
  der(0x02, b.length > 0 && (b[0] ?? 0) >= 0x80 ? Buffer.concat([new Uint8Array([0]), b]) : b)
const oid = (dotted: string) => {
  const n = dotted.split(".").map(Number)
  const out = [(n[0] ?? 0) * 40 + (n[1] ?? 0)]
  for (const v of n.slice(2)) {
    const g: number[] = []
    let x = v
    do {
      g.unshift(x & 0x7f)
      x >>>= 7
    } while (x > 0)
    for (let i = 0; i < g.length - 1; i++) g[i] = (g[i] ?? 0) | 0x80
    out.push(...g)
  }
  return der(0x06, new Uint8Array(out))
}
const utf8 = (s: string) => der(0x0c, Buffer.from(s))
const bitString = (b: Uint8Array) => der(0x03, Buffer.concat([new Uint8Array([0]), b]))
const utcTime = (d: Date) => {
  const p = (n: number) => String(n).padStart(2, "0")
  const s = `${p(d.getUTCFullYear() % 100)}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}Z`
  return der(0x17, Buffer.from(s, "ascii"))
}
const x509Name = (cn: string) => seq(set(seq(oid("2.5.4.3"), utf8(cn))))
const pem = (label: string, body: Uint8Array) =>
  `-----BEGIN ${label}-----\n${(
    Buffer.from(body)
      .toString("base64")
      .match(/.{1,64}/g) ?? []
  ).join("\n")}\n-----END ${label}-----\n`

async function signTbs(tbs: Uint8Array, privateKeyPem: string): Promise<Uint8Array> {
  const { sign } = await import("node:crypto")
  const sigAlg = seq(oid("1.2.840.10045.4.3.2"))
  return seq(tbs, sigAlg, bitString(sign("sha256", Buffer.from(tbs), privateKeyPem)))
}

export async function generateMtlsBundle() {
  const caKeys = generateKeyPairSync("ec", {
    namedCurve: "prime256v1",
    publicKeyEncoding: { type: "spki", format: "der" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  })
  const now = Date.now()
  const day = 86_400_000
  const sigAlg = seq(oid("1.2.840.10045.4.3.2"))
  const bc = seq(
    oid("2.5.29.19"),
    der(0x01, new Uint8Array([0xff])),
    der(0x04, seq(der(0x01, new Uint8Array([0xff])))),
  )
  const ku = seq(
    oid("2.5.29.15"),
    der(0x01, new Uint8Array([0xff])),
    der(0x04, bitString(new Uint8Array([0x06]))),
  )
  const caTbs = seq(
    der(0xa0, derInt(new Uint8Array([2]))),
    derInt(new Uint8Array([1])),
    sigAlg,
    x509Name("Test Root CA"),
    seq(utcTime(new Date(now - day)), utcTime(new Date(now + 30 * day))),
    x509Name("Test Root CA"),
    caKeys.publicKey,
    der(0xa3, seq(bc, ku)),
  )
  const caCert = pem("CERTIFICATE", await signTbs(caTbs, caKeys.privateKey))

  const issue = async (cn: string, serial: number, clientAuth: boolean) => {
    const kp = generateKeyPairSync("ec", {
      namedCurve: "prime256v1",
      publicKeyEncoding: { type: "spki", format: "der" },
      privateKeyEncoding: { type: "pkcs8", format: "pem" },
    })
    const san = seq(
      oid("2.5.29.17"),
      der(
        0x04,
        seq(der(0x82, Buffer.from("localhost")), der(0x87, new Uint8Array([127, 0, 0, 1]))),
      ),
    )
    const eku = seq(
      oid("2.5.29.37"),
      der(0x04, seq(oid(clientAuth ? "1.3.6.1.5.5.7.3.2" : "1.3.6.1.5.5.7.3.1"))),
    )
    const tbs = seq(
      der(0xa0, derInt(new Uint8Array([2]))),
      derInt(new Uint8Array([serial])),
      sigAlg,
      x509Name("Test Root CA"),
      seq(utcTime(new Date(now - day)), utcTime(new Date(now + 30 * day))),
      x509Name(cn),
      kp.publicKey,
      der(0xa3, seq(san, eku)),
    )
    return {
      cert: pem("CERTIFICATE", await signTbs(tbs, caKeys.privateKey)),
      key: kp.privateKey,
    }
  }
  return {
    ca: caCert,
    server: await issue("localhost", 2, false),
    client: await issue("client-alice", 3, true),
  }
}
