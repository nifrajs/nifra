import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { buildClient, prerenderRoutes } from "../src/build.ts"
import { buildClientVite } from "../src/build-vite.ts"
import {
  assertNoSecrets,
  buildEnvironment,
  createRedactor,
  emittedScanFiles,
  formatSecretFindings,
  graphScanInput,
  originName,
  publicScanFiles,
  type SecretExemption,
  SecretScanError,
  type SecretScanInput,
  scanForSecrets,
  textOf,
} from "../src/internal/secret-scan.ts"
import type { RouteEntry } from "../src/manifest.ts"
import { createZoneClassifier } from "../src/zones.ts"

// Every credential below is assembled at runtime, so this file never carries one a scanner (ours, or a
// host's push protection) would flag.
const join2 = (...parts: string[]): string => parts.join("")
const STRIPE = join2("sk_", "live_", "4eC39HqLyjWDarjtT1zdp7dc")
const AWS = join2("AKIA", "IOSFODNN7EXAMPLE")
const KEY = join2("c0ffee1234567890", "deadbeefcafebabe12345678")
const GITHUB = join2("ghp_", "16C7e42F292c6912E7710c838347Ae178B4a")
const PEM = join2(
  "-----BEGIN ",
  "PRIVATE KEY-----\n",
  "MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC7VJTUt9Us8cKj\n",
  "MzEfYyjiWA4R4/M2bS1GB4t7NXp98C3SC6dVMvDuictGeurT8jNbvJZHtCSuYEvu\n",
  "-----END ",
  "PRIVATE KEY-----",
)
const jwt = (payload: object): string =>
  [
    btoa(JSON.stringify({ alg: "HS256", typ: "JWT" })),
    btoa(JSON.stringify(payload)),
    "c2lnbmF0dXJlLWJ5dGVzLWhlcmUtMTIzNDU2",
  ]
    .join(".")
    .replaceAll("=", "")

const artifact = (text: string, input: Partial<SecretScanInput> = {}) =>
  scanForSecrets({ ...input, artifacts: [{ name: "assets/app.js", text }] })
const rules = (findings: readonly { rule: string; what: string }[]): string[] =>
  findings.map((finding) => `${finding.rule}: ${finding.what}`)

describe("format rules", () => {
  test("known secret formats are found; publishable ones are not", () => {
    const text = [
      `const a = "${STRIPE}"`,
      `const b = "${AWS}"`,
      `const c = "${GITHUB}"`,
      `const pk = "${join2("pk_", "live_", "51H8xQ2Lk3Jd9aZ")}"`,
      `const maps = "${join2("AIza", "SyD-9tSrke72PouQMnMX-a7eZSW0jkFMBWY")}"`,
    ].join("\n")
    expect(rules(artifact(text))).toEqual([
      "key-format: Stripe secret key",
      "key-format: AWS access key id",
      "key-format: GitHub token",
    ])
  })

  test("a private key needs a body; a parser's header constant is not one", () => {
    expect(rules(artifact(`const pem = ${JSON.stringify(PEM)}`))).toEqual([
      "private-key: private key",
    ])
    expect(artifact('const HEADER = "-----BEGIN PRIVATE KEY-----"')).toEqual([])
  })

  test("a URL with a password, but not a placeholder or a dev default", () => {
    const real = join2("postgres://app:", "Xk29vLq8Rt", "@db.internal:5432/app")
    expect(rules(artifact(`fetch("${real}")`))).toEqual(["credential-url: URL with a password"])
    for (const placeholder of [
      "postgres://user:password@localhost/db",
      "postgres://postgres:postgres@localhost/db",
      "redis://default:${REDIS_PASSWORD}@cache:6379",
      "mysql://root:<password>@localhost/db",
    ]) {
      expect(artifact(placeholder)).toEqual([])
    }
  })

  test("a service-role JWT is a key; an anon one is public by design", () => {
    expect(rules(artifact(`const k = "${jwt({ role: "service_role", iss: "x" })}"`))).toEqual([
      "key-format: service-role JWT",
    ])
    expect(artifact(`const k = "${jwt({ role: "anon", iss: "x" })}"`)).toEqual([])
  })

  test("an inline source map is decoded first", async () => {
    const { emittedScanFiles } = await import("../src/internal/secret-scan.ts")
    const map = btoa(JSON.stringify({ sourcesContent: [`const key = "${STRIPE}"`] }))
    const files = emittedScanFiles(
      "app.js",
      `x()\n//# sourceMappingURL=data:application/json;base64,${map}`,
    )
    expect(scanForSecrets({ artifacts: files }).map((finding) => finding.file)).toEqual([
      "app.js (inline source map)",
    ])
  })
})

describe("assigned secrets", () => {
  const source = (text: string, firstParty = true) =>
    scanForSecrets({ sources: [{ name: "frontend/config.ts", text, firstParty }] })

  test("a random literal assigned to a secret-like name, in first-party source only", () => {
    const text = 'export const config = { apiKey: "Zq8mW2vX9pLr4TbN7yKc3HdF" }'
    expect(rules(source(text))).toEqual(['assigned-secret: literal assigned to "apiKey"'])
    expect(source(text, false)).toEqual([])
    expect(artifact(text)).toEqual([])
  })

  test("labels, words and public keys are not secrets", () => {
    for (const text of [
      'const passwordLabel = "Enter your password"',
      'const tokenKey = "nifra_session_token"',
      `const apiKey = "${join2("AIza", "SyD-9tSrke72PouQMnMX-a7eZSW0jkFMBWY")}"`,
      'const clientSecret = "changeme"',
      "const secret = `${prefix}Zq8mW2vX9pLr4TbN7yKc3HdF`",
    ]) {
      expect(source(text)).toEqual([])
    }
  })

  test("a ternary's branches are not assignments; a key inside one still is", () => {
    for (const text of [
      'autoComplete={mode === "signup" ? "new-password" : "current-password"}',
      'const key = ready ? apiKey : "Zq8mW2vX9pLr4TbN7yKc3HdF"',
      'const key = ready\n  ? config.apiKey\n  : "Zq8mW2vX9pLr4TbN7yKc3HdF"',
      'const key = ready ? "apiKey" : "Zq8mW2vX9pLr4TbN7yKc3HdF"',
    ]) {
      expect(source(text)).toEqual([])
    }
    for (const text of [
      'const config = ready ? { apiKey: "Zq8mW2vX9pLr4TbN7yKc3HdF" } : null',
      'export default { "apiKey": "Zq8mW2vX9pLr4TbN7yKc3HdF" }',
      'config.apiKey = "Zq8mW2vX9pLr4TbN7yKc3HdF"',
    ]) {
      expect(rules(source(text))).toEqual(['assigned-secret: literal assigned to "apiKey"'])
    }
  })

  test("a long unbroken word run, such as inlined base64, scans in linear time", () => {
    for (const run of ["a".repeat(100_000), `"${"a-".repeat(50_000)}"`, "a-".repeat(50_000)]) {
      const text = `${run} x; const apiKey = "Zq8mW2vX9pLr4TbN7yKc3HdF"`
      const started = performance.now()
      expect(rules(source(text))).toEqual(['assigned-secret: literal assigned to "apiKey"'])
      expect(performance.now() - started).toBeLessThan(1000)
    }
  })

  test("a quoted header name may carry hyphens", () => {
    expect(rules(source(`fetch(url, { headers: { "x-api-key": "${KEY}" } })`))).toEqual([
      'assigned-secret: literal assigned to "x-api-key"',
    ])
    expect(rules(source(`const headers = { 'x-auth-token': '${KEY}' }`))).toEqual([
      'assigned-secret: literal assigned to "x-auth-token"',
    ])
    expect(rules(source(`const headers = { "X-Signing-Key": "${KEY}" }`))).toEqual([
      'assigned-secret: literal assigned to "X-Signing-Key"',
    ])
    expect(rules(source(`const SIGNING_KEY = "${KEY}"`))).toEqual([
      'assigned-secret: literal assigned to "SIGNING_KEY"',
    ])
  })

  test("a hyphenated name is not a target when unquoted, half-quoted or a ternary branch", () => {
    for (const text of [
      `const headers = { "x-api-key": "${join2("AIza", "SyD-9tSrke72PouQMnMX-a7eZSW0jkFMBWY")}" }`,
      `const headers = { "x-api-key": "${join2("pk_", "live_", "51H8xQ2Lk3Jd9aZ")}" }`,
      'const headers = { "x-api-key": "<your-api-key-here>" }',
      'const headers = { "x-api-key": "xxxxxxxxxxxxxxxxxxxx" }',
      `const header = mode ? "x-api-key" : "${KEY}"`,
      `const headers = { 'x-api-key": "${KEY}" }`,
      `const hint = { "paste x-api-key": "${KEY}" }`,
    ]) {
      expect(source(text)).toEqual([])
    }
  })

  test("a header set by a call or written as a pair", () => {
    for (const [text, name] of [
      [`headers.set("x-api-key", "${KEY}")`, "x-api-key"],
      [`init.headers?.append('x-auth-token', '${KEY}')`, "x-auth-token"],
      [`new Headers([["accept", "application/json"], ["x-api-key", "${KEY}"]])`, "x-api-key"],
      [`new Map([ [ "apiKey" , "${KEY}" ] ])`, "apiKey"],
      [`cookies.set("session_token", "${KEY}", { secure: true })`, "session_token"],
      ['request.headers.set("Authorization", "Bearer Zq8mW2vX9pLr4TbN7yKc3HdF")', "Authorization"],
    ] as const) {
      expect(rules(source(text))).toEqual([`assigned-secret: literal assigned to "${name}"`])
    }
    for (const text of [
      'const pair = ["password", "passwordConfirmation"]',
      'const rename = new Map([["refresh_token", "refresh_token_expiry"]])',
      'const required = ["CLOUDFLARE_API_TOKEN", "CLOUDFLARE_ACCOUNT_ID"]',
      `const fields = ["email", "token", "${KEY}"]`,
      `log("x-api-key", "${KEY}")`,
      `headers.reset("x-api-key", "${KEY}")`,
      `headers.set("x-request-id", "${KEY}")`,
      'headers.set("x-api-key", "<your-api-key-here>")',
      `new Headers([["x-api-key", "${join2("AIza", "SyD-9tSrke72PouQMnMX-a7eZSW0jkFMBWY")}"]])`,
    ]) {
      expect(source(text)).toEqual([])
    }
  })

  test("a random value in a URL query or a cookie is a credential", () => {
    const token = "Zq8mW2vX9pLr4TbN7yKc3HdF"
    const cases: ReadonlyArray<readonly [string, string]> = [
      [`const url = "https://api.example.com/v1?api_key=${token}"`, 'query parameter "api_key"'],
      [`const url = "https://api.example.com/v1?key=${token}&page=2"`, 'query parameter "key"'],
      [
        `fetch("https://api.example.com/v1?id=42&access_token=${token}")`,
        'query parameter "access_token"',
      ],
      [`const headers = { Cookie: "session=${token}; theme=dark" }`, 'cookie "session"'],
      [`document.cookie = "auth_token=${token}"`, 'cookie "auth_token"'],
      [`headers.set("cookie", "key=${token}")`, 'cookie "key"'],
      [`const header = "Set-Cookie: session=${token}; Path=/; HttpOnly"`, 'cookie "session"'],
      [
        `const url = "https://api.example.com/v1?token=${encodeURIComponent(token)}"`,
        'query parameter "token"',
      ],
    ]
    for (const [text, what] of cases) {
      expect(rules(source(text))).toEqual([`assigned-secret: ${what}`])
    }
    expect(source(`const url = "https://api.example.com/v1?api_key=${token}"`, false)).toEqual([])
  })

  test("a query or cookie name must be secret-like and its value random", () => {
    for (const text of [
      'const url = "https://api.example.com/v1?id=Zq8mW2vX9pLr4TbN7yKc3HdF"',
      'const url = "https://api.example.com/v1?page=2&theme=dark"',
      'const url = "https://api.example.com/v1?token=changeme"',
      'const url = "https://api.example.com/v1?token=<your-token-here>"',
      `const url = "https://api.example.com/v1?api_key=${join2("AIza", "SyD-9tSrke72PouQMnMX-a7eZSW0jkFMBWY")}"`,
      'const headers = { Cookie: "theme=dark; lang=en" }',
      'const headers = { Cookie: "session=short" }',
      'const headers = { Cookie: "session=your_session_here" }',
      'const key = "Zq8mW2vX9pLr4TbN7yKc3HdF"',
      'const monkey = "Zq8mW2vX9pLr4TbN7yKc3HdF"',
    ]) {
      expect(source(text)).toEqual([])
    }
  })

  test("an Authorization literal carrying a Bearer token or a Basic password", () => {
    const token = "Zq8mW2vX9pLr4TbN7yKc3HdF"
    const [bearer] = source(`const headers = { Authorization: "Bearer ${token}" }`)
    expect(bearer).toMatchObject({
      what: 'literal assigned to "Authorization"',
      preview: "Zq8m... (24 chars)",
    })
    expect(
      rules(source(`const headers = { "authorization": "Basic ${btoa("app:Xk29vLq8Rt")}" }`)),
    ).toEqual(['assigned-secret: literal assigned to "authorization"'])
    for (const text of [
      'const headers = { Authorization: "Bearer <your-access-token>" }',
      'const headers = { Authorization: "Bearer xxxxxxxxxxxxxxxxxxxx" }',
      'const headers = { authorization: "Bearer definitely-wrong" }',
      `const headers = { Authorization: "Basic ${btoa("user:password")}" }`,
      `const headers = { Authorization: "Basic ${btoa("admin:admin")}" }`,
      `const headers = { Authorization: "${token}" }`,
      'const hint = { authorization: "Required on every request" }',
    ]) {
      expect(source(text)).toEqual([])
    }
  })
})

describe("message catalogs and placeholders", () => {
  const scan = (text: string, more: Partial<SecretScanInput> = {}) =>
    rules(
      scanForSecrets({
        ...more,
        sources: [{ name: "frontend/locales/is.ts", text, firstParty: true }],
      }),
    )
  const prose = Array.from(
    { length: 10 },
    (_, i) => `  line${i}: "Vistaðu breytingarnar áður en þú heldur áfram (${i})",`,
  )
  const catalog = (...entries: string[]): string =>
    ["export const messages = {", ...prose, ...entries, "}", ""].join("\n")

  test("a word-cased label in a message catalog names a field, in any language", () => {
    expect(
      scan(
        catalog(
          '  password: "Lykilorðsverndarstillingar",',
          '  "vaultPassword": "Eyðublaðalykilorð",',
          '  settings: { signingSecret: "Undirskriftar-Lykill" },',
          "  // a comment with a quote ' and a brace {",
          '  hint: /[/"]{2}/.test("x") ? "já" : "nei",',
          '  apiToken: "API-Aðgangslyklastjórnun",',
        ),
      ),
    ).toEqual([])
  })

  test("the label outside a catalog, or among values that are mostly single words, is a finding", () => {
    const finding = ['assigned-secret: literal assigned to "password"']
    expect(scan('export const labels = { password: "Lykilorðsverndarstillingar" }\n')).toEqual(
      finding,
    )
    const words = Array.from({ length: 10 }, (_, i) => `  w${i}: "Vista${i}",`)
    expect(
      scan(
        [
          "export const messages = {",
          ...words,
          '  password: "Lykilorðsverndarstillingar",',
          "}",
        ].join("\n"),
      ),
    ).toEqual(finding)
    // A catalog nested in a function is not a top-level object, so it is not recognized.
    expect(
      scan(
        `export function messages() {\n  return ${catalog('  password: "Lykilorðsverndarstillingar",')}}\n`,
      ),
    ).toEqual(finding)
  })

  test("a catalog still fails on random data, a key format and a private environment value", () => {
    expect(scan(catalog('  password: "Zq8mW2vX9pLr4TbN7yKc3HdF",'))).toEqual([
      'assigned-secret: literal assigned to "password"',
    ])
    expect(scan(catalog('  password: "LykilordsVerndarStillingXyZ",'))).toEqual([
      'assigned-secret: literal assigned to "password"',
    ])
    expect(scan(catalog(`  stripe: "${STRIPE}",`))).toEqual(["key-format: Stripe secret key"])
    expect(
      scan(catalog('  password: "Lykilorðsverndarstillingar",'), {
        env: { VAULT_PASSWORD: "Lykilorðsverndarstillingar" },
      }),
    ).toEqual(["private-env-value: value of VAULT_PASSWORD"])
  })

  test("a placeholder segment marks a documentation value; a word that only contains one does not", () => {
    for (const value of [
      "your_signing_secret_goes_here",
      join2("sig_", "generated_on_first_run"),
      "Sample-Webhook-Secret-Value-0001",
    ])
      expect(scan(`export const docs = { secret: "${value}" }\n`)).toEqual([])
    expect(scan('export const docs = { secret: "yourselfZq8mW2vX9pLr4Tb" }\n')).toEqual([
      'assigned-secret: literal assigned to "secret"',
    ])
  })
})

describe("private environment values", () => {
  const VALUE = "Hunter2#Correct+Horse-9"
  const env = { DATABASE_PASSWORD: VALUE }
  const found = (text: string, more: Partial<SecretScanInput> = {}) =>
    rules(artifact(text, { env, ...more }))

  test("raw, URL-encoded, JSON-escaped, HTML-escaped and base64 forms", () => {
    expect(found(`x="${VALUE}"`)).toEqual(["private-env-value: value of DATABASE_PASSWORD"])
    expect(found(encodeURIComponent(VALUE))).toEqual([
      "private-env-value: value of DATABASE_PASSWORD (URL-encoded)",
    ])
    const quoted = 'Tr"ick\\y-Value-42'
    expect(
      rules(artifact(JSON.stringify({ v: quoted }), { env: { API_TOKEN: quoted } })),
    ).toContain("private-env-value: value of API_TOKEN (JSON-escaped)")
    const html = "Amp&ersand<Value>-77"
    expect(
      rules(artifact('<div title="Amp&amp;ersand&lt;Value&gt;-77">', { env: { API_TOKEN: html } })),
    ).toEqual(["private-env-value: value of API_TOKEN (HTML-escaped)"])
    // Inside a larger base64 blob the value lands at any of three byte alignments.
    for (const prefix of ["", "a", "ab", "abc"]) {
      const blob = btoa(`${prefix}${VALUE}-and-some-trailing-bytes`)
      expect(found(blob)).toEqual(["private-env-value: value of DATABASE_PASSWORD (base64)"])
    }
  })

  test("public, ambient and plain values are not secrets", () => {
    const text = "/Users/dev/app /usr/local/bin:/usr/bin abc1234def5678abc1234def5678abc1234def567"
    expect(
      artifact(text, {
        env: {
          PUBLIC_API_URL: "https://api.example.com",
          HOME: "/Users/dev/app",
          PATH: "/usr/local/bin:/usr/bin",
          GITHUB_SHA: "abc1234def5678abc1234def5678abc1234def567",
          SITE_NAME: "my-app",
        },
      }),
    ).toEqual([])
    // The same value under a public name is public by declaration.
    expect(
      artifact("https://api.example.com/v1", {
        env: {
          API_URL_SECRET: "https://api.example.com",
          PUBLIC_API_URL: "https://api.example.com",
        },
      }),
    ).toEqual([])
  })

  test("an unnamed value that looks random still counts", () => {
    const value = "Zq8mW2vX9pLr4TbN7yKc3HdF"
    expect(rules(artifact(value, { env: { UPSTREAM: value } }))).toEqual([
      "private-env-value: value of UPSTREAM",
    ])
    expect(artifact(value, { env: { UPSTREAM: value }, publicEnvPrefix: "UP" })).toEqual([])
  })
})

describe("exemptions and reports", () => {
  const exempt = (exemptions: SecretExemption[]) =>
    scanForSecrets({
      sources: [{ name: "frontend/a.ts", text: `const k = "${STRIPE}"`, firstParty: true }],
      artifacts: [{ name: "assets/a-123.js", text: `var k="${STRIPE}";var d="${AWS}"` }],
      exemptions,
    })

  test("a source finding is reported at the source, once", () => {
    expect(exempt([]).map((finding) => `${finding.file}: ${finding.what}`)).toEqual([
      "assets/a-123.js: AWS access key id",
      "frontend/a.ts: Stripe secret key",
    ])
  })

  test("an exemption covers its rule at its file, and the same text in the bundle", () => {
    const reason = "a documented test-mode fixture"
    const findings = exempt([{ rule: "key-format", file: "frontend/a.ts", reason }])
    expect(findings.map((finding) => finding.what)).toEqual(["AWS access key id"])
    // The wrong rule, or another file, covers nothing.
    expect(exempt([{ rule: "credential-url", file: "frontend/a.ts", reason }])).toHaveLength(2)
    expect(exempt([{ rule: "key-format", file: "frontend/b.ts", reason }])).toHaveLength(2)
  })

  test("an environment value is exempted by its variable", () => {
    const env = { SIGNING_KEY: "Zq8mW2vX9pLr4TbN7yKc3HdF" }
    const text = env.SIGNING_KEY
    expect(artifact(text, { env })).toHaveLength(1)
    expect(
      artifact(text, {
        env,
        exemptions: [
          { rule: "private-env-value", env: "SIGNING_KEY", reason: "a public demo key" },
        ],
      }),
    ).toEqual([])
  })

  test("an exemption must name its rule, its location and its reason", () => {
    const scan = (exemption: unknown) => () =>
      artifact("", { exemptions: [exemption as SecretExemption] })
    expect(scan({ rule: "key-format", file: "a.ts", reason: " " })).toThrow("needs a reason")
    expect(scan({ rule: "key-format", reason: "why" })).toThrow(
      /\[nifra\/web\] secretExemptions\[0\] must name a file$/,
    )
    expect(scan({ rule: "key-format", env: "X", reason: "why" })).toThrow(
      /\[nifra\/web\] secretExemptions\[0\] must name a file$/,
    )
    expect(scan({ rule: "private-env-value", reason: "why" })).toThrow(
      "[nifra/web] secretExemptions[0] must name a file or an env variable; env exemptions cover every finding from that variable",
    )
    expect(scan({ rule: "everything", file: "a.ts", reason: "why" })).toThrow("rule must be one of")
  })

  test("a bundle finding names the module it came from", () => {
    const dir = mkdtempSync(`${import.meta.dir}/.tmp-secret-origin-`)
    try {
      const file = join(dir, "vendor.js")
      writeFileSync(file, `// a vendored helper\nexport const k = "${STRIPE}"\n`)
      const [finding] = scanForSecrets({
        artifacts: [
          {
            name: "assets/vendor-9f8e.js",
            text: `var k="${STRIPE}"`,
            origins: [{ name: "node_modules/helper/vendor.js", path: file }],
          },
        ],
      })
      expect(finding).toMatchObject({
        file: "node_modules/helper/vendor.js",
        line: 2,
        via: "assets/vendor-9f8e.js",
      })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("the report never prints the value", () => {
    const message = formatSecretFindings(artifact(`"${STRIPE}" "${AWS}"`)) ?? ""
    expect(message).toContain("Stripe secret key [key-format] sk_l... (32 chars)")
    expect(message).not.toContain(STRIPE)
    expect(message).not.toContain(AWS)
    const env = formatSecretFindings(
      artifact("Hunter2!Correct-Horse-9", { env: { DB_PASS: "Hunter2!Correct-Horse-9" } }),
    )
    expect(env).toContain("value of DB_PASS [private-env-value] 23 chars")
    expect(env).not.toContain("Hunter2")
  })
})

// Real builds: the scan fails them before anything is written.
const TMP = `${import.meta.dir}/.tmp-secret-build-`
let root: string
const write = (path: string, text: string): void => {
  const file = join(root, path)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, text)
}
const options = (extra: object = {}) => ({
  routesDir: join(root, "routes"),
  outDir: join(root, "dist"),
  clientModule: join(root, "frontend/client-stub.ts"),
  publicDir: join(root, "public"),
  minify: false,
  ...extra,
})
async function failure(run: () => Promise<unknown>): Promise<string> {
  try {
    await run()
  } catch (error) {
    return (error as Error).message
  }
  throw new Error("the build passed")
}

beforeEach(() => {
  root = mkdtempSync(TMP)
  write("frontend/client-stub.ts", "export function mountRouter() {}\n")
  write("routes/index.tsx", "export default function Home() { return null }\n")
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

describe("client builds", () => {
  test("Bun: a key in browser source fails the build, naming the source, and writes nothing", async () => {
    write("frontend/pay.ts", `export const stripe = "${STRIPE}"\n`)
    write(
      "routes/index.tsx",
      'import { stripe } from "../frontend/pay.ts"\nexport default () => stripe\n',
    )
    const message = await failure(() => buildClient(options()))
    expect(message).toContain("frontend/pay.ts:1 Stripe secret key [key-format]")
    expect(existsSync(join(root, "dist")) ? readdirSync(join(root, "dist")) : []).toEqual([])
    const exemptions: SecretExemption[] = [
      { rule: "key-format", file: "frontend/pay.ts", reason: "test fixture" },
    ]
    await buildClient(options({ secretExemptions: exemptions }))
  })

  test("Bun: a hyphenated header key in a shared module fails the build", async () => {
    write(
      "shared/billing.ts",
      [
        "export const charge = (body: string) =>",
        '  fetch("/api/charge", {',
        '    method: "POST",',
        `    headers: { "x-api-key": "${KEY}" },`,
        "    body,",
        "  })",
        "",
      ].join("\n"),
    )
    write(
      "routes/index.tsx",
      'import { charge } from "../shared/billing.ts"\nexport default () => charge\n',
    )
    expect(await failure(() => buildClient(options()))).toContain(
      'shared/billing.ts:4 literal assigned to "x-api-key" [assigned-secret]',
    )
  })

  test("Bun: a public/ file and a define both count", async () => {
    write("public/.env", `DATABASE_URL=${join2("postgres://app:", "Xk29vLq8Rt", "@db:5432/app")}\n`)
    expect(await failure(() => buildClient(options()))).toContain(
      "public/.env:1 URL with a password [credential-url]",
    )
    rmSync(join(root, "public"), { recursive: true })
    const name = "NIFRA_TEST_SESSION_SECRET"
    process.env[name] = "Zq8mW2vX9pLr4TbN7yKc3HdF"
    try {
      write("routes/index.tsx", "export default () => __SESSION__\n")
      const message = await failure(() =>
        buildClient(options({ define: { __SESSION__: JSON.stringify(process.env[name]) } })),
      )
      expect(message).toContain(`value of ${name} [private-env-value]`)
    } finally {
      delete process.env[name]
    }
  })

  test("Vite: the same scan, with public/ included", async () => {
    write("public/keys.txt", `${AWS}\n`)
    const message = await failure(() => buildClientVite({ ...options(), root }))
    expect(message).toContain("public/keys.txt:1 AWS access key id [key-format]")
    rmSync(join(root, "public"), { recursive: true })
    write("shared/config.ts", 'export const config = { apiKey: "Zq8mW2vX9pLr4TbN7yKc3HdF" }\n')
    write(
      "routes/index.tsx",
      'import { config } from "../shared/config.ts"\nexport default () => config.apiKey\n',
    )
    expect(await failure(() => buildClientVite({ ...options(), root }))).toContain(
      'shared/config.ts:1 literal assigned to "apiKey" [assigned-secret]',
    )
  }, 60_000)
})

describe("prerender", () => {
  test("a page carrying a private value is never written", async () => {
    const out = join(root, "out")
    const route = {
      id: "/",
      pattern: "/",
      file: "index.tsx",
      layoutIds: [],
      load: async () => ({ default: () => null, prerender: true }),
    } as unknown as RouteEntry
    const app = {
      fetch: () => new Response("<p>Zq8mW2vX9pLr4TbN7yKc3HdF</p>", { status: 200 }),
    }
    const message = await failure(() =>
      prerenderRoutes({
        app,
        routes: [route],
        outDir: out,
        secrets: { env: { SESSION_SECRET: "Zq8mW2vX9pLr4TbN7yKc3HdF" } },
      }),
    )
    expect(message).toContain("index.html:1 value of SESSION_SECRET [private-env-value]")
    expect(existsSync(join(out, "index.html"))).toBe(false)
  })
})

describe("secret-scan boundary and encoding edge cases", () => {
  test("base64url variant is detected when standard base64 contains + or /", () => {
    const raw = "aa>aa?synthetic-token-99"
    const base64url = btoa(raw).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "")
    expect(base64url).not.toBe(btoa(raw).replaceAll("=", ""))
    const findings = scanForSecrets({
      artifacts: [{ name: "assets/app.js", text: `const s = "${base64url}"` }],
      env: { API_SECRET: raw },
    })
    expect(rules(findings)).toEqual(["private-env-value: value of API_SECRET (base64)"])
  })

  test("env needles enforce minimum length 8 and empty publicEnvPrefix does not exempt secrets", () => {
    const short7 = "Ab3!x9Z"
    const exact8 = "Ab3!x9Zq"
    expect(
      scanForSecrets({
        artifacts: [{ name: "assets/app.js", text: `${short7} ${exact8}` }],
        env: { SHORT_SECRET: short7, EXACT_SECRET: exact8 },
        publicEnvPrefix: "",
      }).map((f) => f.what),
    ).toEqual(["value of EXACT_SECRET"])
  })

  test("exemption on emitted bundle suppresses finding attributed to an origin module", () => {
    const dir = mkdtempSync(`${import.meta.dir}/.tmp-secret-origin-exempt-`)
    try {
      const file = join(dir, "vendor.js")
      writeFileSync(file, `export const k = "${STRIPE}"\n`)
      const findings = scanForSecrets({
        artifacts: [
          {
            name: "assets/vendor-exempt.js",
            text: `var k="${STRIPE}"`,
            origins: [{ name: "node_modules/helper/vendor.js", path: file }],
          },
        ],
        exemptions: [
          { rule: "key-format", file: "assets/vendor-exempt.js", reason: "exempt emitted bundle" },
        ],
      })
      expect(findings).toEqual([])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("covers createRedactor, assertNoSecrets, SecretScanError, textOf, emittedScanFiles, originName, publicScanFiles, graphScanInput, and catalogSpans", () => {
    const redact = createRedactor({
      LONG_SECRET: "Zq8mW2vX9pLr4TbN7yKc3HdF",
      EXACT8_SECRET: "Ab3!x9Zq",
    })
    expect(redact("1234567")).toBe("1234567")
    expect(redact("Ab3!x9Zq")).toBe("[redacted:EXACT8_SECRET]")
    expect(redact("Bearer AbcDefGhIjKlMnOpQrSt")).toBe("Bearer [redacted]")
    expect(redact("https://alice:s3cr3tPass@db.internal/app")).toBe(
      "https://alice:[redacted]@db.internal/app",
    )
    expect(redact("https://alice:alice@db.internal/app")).toBe(
      "https://alice:alice@db.internal/app",
    )

    expect(() => assertNoSecrets({ artifacts: [] })).not.toThrow()
    let caught: unknown
    try {
      assertNoSecrets({ artifacts: [{ name: "a.js", text: STRIPE }] })
    } catch (e) {
      caught = e
    }
    expect(caught).toBeInstanceOf(SecretScanError)
    if (caught instanceof SecretScanError) expect(caught.name).toBe("SecretScanError")

    expect(textOf(new Uint8Array([0x41, 0x00, 0x42]))).toBeUndefined()
    expect(textOf(new Uint8Array([0x41, 0x42]))).toBe("AB")

    const noOrigins = emittedScanFiles("app.js", "console.log(1)")
    expect(noOrigins).toHaveLength(1)
    expect("origins" in noOrigins[0]!).toBe(false)

    const withMap = emittedScanFiles(
      "app.js",
      `console.log(1)\n//# sourceMappingURL=data:application/json;base64,${btoa('{"sources":[]}')}`,
      [{ name: "src/a.ts", path: "/app/src/a.ts" }],
    )
    expect(withMap).toHaveLength(2)
    expect(withMap[0]?.origins).toHaveLength(1)
    expect(withMap[1]?.name).toBe("app.js (inline source map)")

    expect(originName("/app", "/app/src/a.ts")).toBe("src/a.ts")
    expect(originName("/app", "/repo/node_modules/pkg/index.js")).toBe("node_modules/pkg/index.js")
    expect(originName("/app", "/other/lib.ts")).toBe("/other/lib.ts")
    expect(typeof buildEnvironment()).toBe("object")

    // publicScanFiles reads nested subdirectories and skips binary files
    const pubDir = mkdtempSync(`${import.meta.dir}/.tmp-pub-scan-`)
    try {
      mkdirSync(join(pubDir, "sub"), { recursive: true })
      writeFileSync(join(pubDir, "sub", "hello.txt"), "hi")
      writeFileSync(join(pubDir, "bin.dat"), new Uint8Array([0, 1, 2]))
      const scanned = publicScanFiles(pubDir, "public")
      expect(scanned).toEqual([{ name: "public/sub/hello.txt", text: "hi" }])
    } finally {
      rmSync(pubDir, { recursive: true, force: true })
    }

    // graphScanInput filters zones and maps chunk origins by basename
    const gDir = mkdtempSync(`${import.meta.dir}/.tmp-graph-scan-`)
    try {
      const feFile = join(gDir, "frontend", "app.ts")
      const beFile = join(gDir, "backend", "db.ts")
      mkdirSync(join(gDir, "frontend"), { recursive: true })
      mkdirSync(join(gDir, "backend"), { recursive: true })
      writeFileSync(feFile, "export const x = 1")
      writeFileSync(beFile, "export const secret = 'x'")
      const classifier = createZoneClassifier({
        appRoot: gDir,
        routesDir: join(gDir, "routes"),
      })
      const gOut = graphScanInput(
        {
          modules: {
            [feFile]: { imports: [] },
            [beFile]: { imports: [] },
            "virtual:mod": { imports: [] },
          },
          chunks: {
            "dist/main-123.js": { modules: [feFile] },
          },
        },
        (id) => (id.startsWith("virtual:") ? { kind: "virtual", id } : { kind: "file", file: id }),
        classifier,
      )
      expect(gOut.sources.map((s) => s.name)).toEqual(["frontend/app.ts"])
      expect(gOut.originsOf("assets/main-123.js")).toEqual([
        { name: "frontend/app.ts", path: feFile },
      ])
    } finally {
      rmSync(gDir, { recursive: true, force: true })
    }

    // catalogSpans skips comments, regexes with [/] char classes, and requires >= 10 values & > 50% prose
    const catalogSource = [
      "// { password: 'Lykilorð' }",
      "/* { password: 'Lykilorð' } */",
      "const re = /[/]/",
      "const messages = {",
      "  a: 'Hello world', b: 'Second line', c: 'Third line', d: 'Fourth line', e: 'Fifth line',",
      "  f: 'Sixth line', g: 'Seventh line', h: 'Eighth line', i: 'Ninth line',",
      "  password: 'Lykilorðwordonly',",
      "}",
    ].join("\n")
    const randomPass = "Zq8mW2vX9pLr4TbN"
    expect(
      scanForSecrets({
        sources: [{ name: "src/i18n.ts", text: catalogSource, firstParty: true }],
      }),
    ).toEqual([])
    const catalog10 = [
      "const re = /[\\/]/",
      "export default {",
      "  a: 'Hello world', b: 'Second line', c: 'Third line', d: 'Fourth line', e: 'Fifth line',",
      "  f: 'Sixth line', g: 'Seventh line', h: 'Eighth line', i: 'Ninth line',",
      `  password: 'Passwordwordhere',`,
      "}",
    ].join("\n")
    expect(
      scanForSecrets({
        sources: [{ name: "src/i18n-10.ts", text: catalog10, firstParty: true }],
      }),
    ).toEqual([])
    // Non-catalog (only 9 prose values) flags assigned-secret for non-label value, while path/URL values are ignored by looksRandom
    const nineOnly = [
      "const obj = {",
      "  a: '1 2', b: '1 2', c: '1 2', d: '1 2', e: '1 2', f: '1 2', g: '1 2', h: '1 2', i: '1 2',",
      `  apiKey: '${randomPass}',`,
      "  tokenPath: '/etc/ssl/private/very-long-path-name',",
      "  secretUrl: 'https://example.com/very-long-public-url',",
      "}",
    ].join("\n")
    expect(
      scanForSecrets({
        sources: [{ name: "src/cfg.ts", text: nineOnly, firstParty: true }],
      }).map((f) => f.what),
    ).toEqual(['literal assigned to "apiKey"'])
  })
})
