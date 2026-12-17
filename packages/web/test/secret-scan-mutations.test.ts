import { describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  createRedactor,
  emittedScanFiles,
  formatSecretFindings,
  graphScanInput,
  originName,
  publicScanFiles,
  scanForSecrets,
} from "../src/internal/secret-scan.ts"
import { createZoneClassifier } from "../src/zones.ts"

const LABEL_SECRET = "Abcd-Efgh-Ijkl-Mnop"

const makeProseEntries = (count: number, prefix = "p"): string =>
  Array.from({ length: count }, (_, i) => `  ${prefix}${i}: "hello world ${i}",`).join("\n")

const makeWordEntries = (count: number, prefix = "w"): string =>
  Array.from({ length: count }, (_, i) => `  ${prefix}${i}: "word${i}",`).join("\n")

describe("secret-scan mutation boundaries", () => {
  describe("looksRandom boundaries", () => {
    test("rejects whitespace, paths, URLs, single-class, and low-entropy strings; accepts exact 2-class 3.5-bit entropy", () => {
      const source = [
        'const a = { apiKey: "Ab3!Cd4@Ef5#Gh6 Ij7$" }', // contains whitespace
        'const b = { apiKey: "/usr/local/Ab3!Cd4@Ef5#Gh6$" }', // path prefix /
        'const c = { apiKey: "https://Ab3!Cd4@Ef5#Gh6$.test" }', // URL scheme
        'const d = { apiKey: "abcdefghijklmnpqrstuvwxyz" }', // 1 class, high entropy
        'const e = { apiKey: "aaaaaaaaaaaaaaaaBBBB" }', // 2 classes, low entropy (< 3.5)
        // Exact 3.5 bits entropy: 4 chars x 2 (a,b,c,d) + 8 chars x 1 (E..L), 2 classes, length 16
        'const f = { apiKey: "aabbccddEFGHIJKL" }',
      ].join("\n")

      const findings = scanForSecrets({
        sources: [{ name: "src/random.ts", text: source, firstParty: true }],
      })

      expect(findings).toHaveLength(1)
      expect(findings[0]?.line).toBe(6)
      expect(findings[0]?.rule).toBe("assigned-secret")
    })

    test("enforces minLength=20 for unnamed env vars", () => {
      // 19 chars, high entropy, 3 classes — below minLength 20 for unnamed env vars
      const shortVal = "Ab3!Cd4@Ef5#Gh6$Ij7"
      // 20 chars, high entropy, 3 classes — at minLength 20
      const okVal = "Ab3!Cd4@Ef5#Gh6$Ij7%"
      const findings = scanForSecrets({
        env: {
          UNNAMED_SHORT: shortVal,
          UNNAMED_EXACT: okVal,
        },
        artifacts: [{ name: "app.js", text: `${shortVal} ${okVal}` }],
      })

      expect(findings).toHaveLength(1)
      expect(findings[0]?.what).toContain("UNNAMED_EXACT")
    })
  })

  describe("opensAPair and namesTheTarget boundaries", () => {
    test("accepts .set with trailing comma and rejects non-pair call continuations", () => {
      const source = [
        'headers.set("x-api-key", "Ab3!Cd4@Ef5#Gh6$Ij7%", extra)',
        'headers.set("x-api-key", "Ab3!Cd4@Ef5#Gh6$Ij7%" + suffix)',
        'otherFn("x-api-key", "Ab3!Cd4@Ef5#Gh6$Ij7%")',
      ].join("\n")

      const findings = scanForSecrets({
        sources: [{ name: "src/pairs.ts", text: source, firstParty: true }],
      })

      expect(findings).toHaveLength(1)
      expect(findings[0]?.line).toBe(1)
    })
  })

  describe("envNeedles and base64Variants boundaries", () => {
    test("detects unnamed credential URL env var and skips plain unnamed env var", () => {
      const credUrl = "postgres://app:s3cr3tPass@db.internal/app"
      const plain = "aaaaaaaaaaaaaaaaaaaa"
      const findings = scanForSecrets({
        env: {
          CUSTOM_ENDPOINT: credUrl,
          CUSTOM_LABEL: plain,
        },
        artifacts: [{ name: "app.js", text: `${credUrl}\n${plain}` }],
      })

      expect(
        findings.some((f) => f.rule === "private-env-value" && f.what.includes("CUSTOM_ENDPOINT")),
      ).toBe(true)
      expect(findings.some((f) => f.what.includes("CUSTOM_LABEL"))).toBe(false)
    })

    test("matches exact 8-char unshifted base64 core and URL-safe base64 variant", () => {
      // 8-byte secret: shift=0 core has exact length 8; includes bytes producing '+' or '/' in base64
      const secret = "S3cr?>~9"
      const b64 = btoa(secret)
      const shift0Core = b64.slice(0, 8)
      const urlSafeCore = shift0Core.replaceAll("+", "-").replaceAll("/", "_")
      expect(shift0Core.length).toBe(8)
      expect(urlSafeCore).not.toBe(shift0Core)

      const rawHit = scanForSecrets({
        env: { APP_SECRET: secret },
        artifacts: [{ name: "a.js", text: `const x = "${shift0Core}"` }],
      })
      expect(rawHit).toHaveLength(1)
      expect(rawHit[0]?.what).toBe("value of APP_SECRET (base64)")

      const urlHit = scanForSecrets({
        env: { APP_SECRET: secret },
        artifacts: [{ name: "b.js", text: `const y = "${urlSafeCore}"` }],
      })
      expect(urlHit).toHaveLength(1)
      expect(urlHit[0]?.what).toBe("value of APP_SECRET (base64)")
    })
  })

  describe("createRedactor ordering", () => {
    test("redacts longer overlapping env needle before shorter substring", () => {
      const redact = createRedactor({
        SHORT_SECRET: "Ab3!Cd4@Ef5#Gh6$",
        LONG_SECRET: "prefix_Ab3!Cd4@Ef5#Gh6$_suffix",
      })
      expect(redact("leaked prefix_Ab3!Cd4@Ef5#Gh6$_suffix here")).toBe(
        "leaked [redacted:LONG_SECRET] here",
      )
    })
  })

  describe("helpers: formatSecretFindings, originName, emittedScanFiles, publicScanFiles, scan origins, graphScanInput", () => {
    test("formatSecretFindings includes (in via) when via is set", () => {
      const formatted = formatSecretFindings([
        {
          rule: "key-format",
          file: "src/a.ts",
          line: 2,
          via: "assets/chunk.js",
          what: "AWS access key id",
          preview: "AKIA... (20 chars)",
        },
      ])
      expect(formatted).toContain("src/a.ts:2 (in assets/chunk.js)")
    })

    test("originName returns original path when outside appRoot without node_modules", () => {
      expect(originName("/tmp/app", "/opt/shared/lib.ts")).toBe("/opt/shared/lib.ts")
      expect(originName("/tmp/app", "/opt/pkg/node_modules/foo/index.js")).toBe(
        "node_modules/foo/index.js",
      )
    })

    test("emittedScanFiles omits inline map entry when none is present", () => {
      const files = emittedScanFiles("bundle.js", "console.log(1)")
      expect(files).toHaveLength(1)
      expect(files[0]?.name).toBe("bundle.js")
    })

    test("publicScanFiles skips subdirectories and reads nested text files", () => {
      const dir = mkdtempSync(join(tmpdir(), "nifra-secret-pub-"))
      try {
        mkdirSync(join(dir, "nested"))
        writeFileSync(join(dir, "nested", "info.txt"), "hello")
        const files = publicScanFiles(dir, "public")
        expect(files).toEqual([{ name: "public/nested/info.txt", text: "hello" }])
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    })

    test("scanForSecrets skips unreadable origins and non-matching origins before matching real origin", () => {
      const dir = mkdtempSync(join(tmpdir(), "nifra-secret-orig-"))
      try {
        const cleanPath = join(dir, "clean.ts")
        const hitPath = join(dir, "hit.ts")
        const key = "AKIAIOSFODNN7EXAMPLE"
        writeFileSync(cleanPath, "export const ok = 1\n")
        writeFileSync(hitPath, `export const k = "${key}"\n`)

        const findings = scanForSecrets({
          artifacts: [
            {
              name: "assets/bundle.js",
              text: `const a = "${key}"`,
              origins: [
                { name: "src/missing.ts", path: join(dir, "does-not-exist.ts") },
                { name: "src/clean.ts", path: cleanPath },
                { name: "src/hit.ts", path: hitPath },
              ],
            },
          ],
        })
        expect(findings).toHaveLength(1)
        expect(findings[0]?.file).toBe("src/hit.ts")
        expect(findings[0]?.via).toBe("assets/bundle.js")
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    })

    test("graphScanInput skips virtual modules", () => {
      const dir = realpathSync(mkdtempSync(join(tmpdir(), "nifra-secret-graph-")))
      try {
        const frontendDir = join(dir, "frontend")
        mkdirSync(frontendDir)
        const realFile = join(frontendDir, "page.ts")
        const derivedFile = join(frontendDir, "derived.ts")
        writeFileSync(realFile, "export const x = 1\n")
        writeFileSync(derivedFile, "export const y = 2\n")
        const classifier = createZoneClassifier({ appRoot: dir })
        const result = graphScanInput(
          {
            modules: {
              "virtual:entry": { imports: [] },
              "virtual:derived": { imports: [] },
              [realFile]: { imports: [] },
            },
            chunks: {
              "assets/main.js": { modules: ["virtual:entry", realFile], imports: [] },
            },
          },
          (id) =>
            id === "virtual:entry"
              ? { kind: "virtual", id }
              : id === "virtual:derived"
                ? { kind: "virtual", file: derivedFile }
                : { kind: "file", file: id },
          classifier,
        )
        expect(result.sources.map((s) => s.name)).toEqual(["frontend/page.ts"])
        expect(result.originsOf("assets/main.js").map((o) => o.name)).toEqual(["frontend/page.ts"])
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    })
  })

  describe("catalogSpans lexer and boundary rules", () => {
    test("enforces exact CATALOG_VALUES (10) and prose * 2 > values boundaries", () => {
      // 9 values total (8 prose + label) -> NOT a catalog -> flagged
      const nineValues = `export default {\n${makeProseEntries(8)}\n  password: "${LABEL_SECRET}",\n}\n`
      expect(
        scanForSecrets({ sources: [{ name: "a.ts", text: nineValues, firstParty: true }] }),
      ).toHaveLength(1)

      // 10 values total, 5 prose (5*2 === 10, not > 10) -> NOT a catalog -> flagged
      const halfProse = `export default {\n${makeProseEntries(5)}\n${makeWordEntries(4)}\n  password: "${LABEL_SECRET}",\n}\n`
      expect(
        scanForSecrets({ sources: [{ name: "b.ts", text: halfProse, firstParty: true }] }),
      ).toHaveLength(1)

      // 10 values total, 6 prose (6*2 > 10) -> IS a catalog -> suppressed
      const exactCatalog = `export default {\n${makeProseEntries(6)}\n${makeWordEntries(3)}\n  password: "${LABEL_SECRET}",\n}\n`
      expect(
        scanForSecrets({ sources: [{ name: "c.ts", text: exactCatalog, firstParty: true }] }),
      ).toHaveLength(0)
    })

    test("resets counters between top-level objects and enforces span bounds", () => {
      // First object has 8 prose values (not a catalog). Second has 4 prose values + label (not a catalog).
      // If values/prose/start are not reset on '{', second object would inherit counts and falsely suppress.
      const twoObjects = [
        `const first = {\n${makeProseEntries(8, "f")}\n}`,
        `const second = {\n${makeProseEntries(4, "s")}\n  password: "${LABEL_SECRET}",\n}`,
      ].join("\n")
      expect(
        scanForSecrets({ sources: [{ name: "two.ts", text: twoObjects, firstParty: true }] }),
      ).toHaveLength(1)

      // Label placed right after a valid catalog must still be flagged
      const afterCatalog = [
        `const cat = {\n${makeProseEntries(10)}\n}`,
        `const password = "${LABEL_SECRET}"`,
      ].join("\n")
      expect(
        scanForSecrets({ sources: [{ name: "after.ts", text: afterCatalog, firstParty: true }] }),
      ).toHaveLength(1)
    })

    test("handles comments, regex literals with char classes, division, escaped quotes, template literals, and nested braces inside catalogs", () => {
      const trickyCatalog = [
        "const ratio = a / b // division after identifier, not regex",
        "export default {",
        '  // line comment with } and "unclosed',
        "  /* block comment with } and 'unclosed */",
        '  escaped: "hello \\"world\\" } still string",',
        "  single: 'single quoted prose value',",
        "  tpl: `multiline\n  template with } inside`,",
        "  re: /foo\\/bar[}/]baz/,",
        "  nested: {",
        '    n1: "nested prose one",',
        '    n2: "nested prose two",',
        "  },",
        makeProseEntries(7),
        `  password: "${LABEL_SECRET}",`,
        "}",
        "// trailing comment without newline",
      ].join("\n")

      expect(
        scanForSecrets({ sources: [{ name: "tricky.ts", text: trickyCatalog, firstParty: true }] }),
      ).toHaveLength(0)

      // Unterminated block comment at EOF does not break catalog before it
      const eofBlockComment = [
        "export default {",
        makeProseEntries(10),
        `  password: "${LABEL_SECRET}",`,
        "}",
        "/* unterminated comment",
      ].join("\n")
      expect(
        scanForSecrets({
          sources: [{ name: "eof.ts", text: eofBlockComment, firstParty: true }],
        }),
      ).toHaveLength(0)

      // Non-literal block (function body) with 10+ prose strings must NOT suppress
      const fnBody = [
        "function make() {",
        "  const x = {",
        makeProseEntries(10),
        `  password: "${LABEL_SECRET}",`,
        "  }",
        "  return x",
        "}",
      ].join("\n")
      expect(
        scanForSecrets({ sources: [{ name: "fn.ts", text: fnBody, firstParty: true }] }),
      ).toHaveLength(1)

      // Regex with ] closing character class before / followed by } outside catalog
      const regexBeforeCatalog = [
        "const r = /[}]/",
        "export default {",
        `  password: "${LABEL_SECRET}",`,
        makeProseEntries(10),
        "}",
      ].join("\n")
      expect(
        scanForSecrets({
          sources: [{ name: "re.ts", text: regexBeforeCatalog, firstParty: true }],
        }),
      ).toHaveLength(0)
    })
  })
})

describe("structured-string decoding, locations, and catalog edges", () => {
  const TOKEN = "Zq8mW2vX9pLr4TbN7yKc3HdF"
  const scan = (text: string) =>
    scanForSecrets({ sources: [{ name: "src/edges.ts", text, firstParty: true }] })

  test("decodes an encoded value only as a fallback, and tolerates a malformed escape", () => {
    for (const [text, what] of [
      [
        `const url = "https://api.example.com/v1?authorization=Bearer%20${TOKEN}"`,
        'query parameter "authorization"',
      ],
      [`const headers = { Cookie: "authorization=Bearer%20${TOKEN}" }`, 'cookie "authorization"'],
      [`const url = "https://api.example.com/v1?token=${TOKEN}%ZZ"`, 'query parameter "token"'],
    ] as const) {
      expect(scan(text).map((finding) => finding.what)).toEqual([what])
    }
    for (const text of [
      'const url = "https://api.example.com/v1?authorization=Bearer%20not-a-token"',
      'const url = "https://api.example.com/v1?token=./changeme%ZZAAAAAA"',
    ]) {
      expect(scan(text)).toEqual([])
    }
  })

  test("reports a pair, a cookie, or a query pair on the line it is written on", () => {
    const text = [
      "const first = 1",
      `headers.set("x-api-key", "${TOKEN}")`,
      `document.cookie = "theme=paddingpaddingpadding; session=${TOKEN}"`,
      `// Set-Cookie: theme=paddingpaddingpadding; session=${TOKEN.slice(0, 20)}XyZ`,
      "const url = `https://api.example.com/v1",
      `?api_key=${TOKEN}\``,
    ].join("\n")
    expect(scan(text).map((finding) => finding.line)).toEqual([2, 3, 4, 6])
  })

  test("a named value whose encoded spellings repeat the raw form is reported once", () => {
    const findings = scanForSecrets({
      env: { APP_SECRET: "AbCdEfGh12345678" },
      artifacts: [{ name: "assets/app.js", text: 'const v = "AbCdEfGh12345678"' }],
    })
    expect(findings).toHaveLength(1)
  })

  test("a needle that starts on a newline keeps the line of the newline", () => {
    const findings = scanForSecrets({
      env: { APP_SECRET: `\n${TOKEN}` },
      artifacts: [{ name: "assets/app.js", text: `const v = "${TOKEN}"\n${TOKEN}` }],
    })
    expect(findings).toHaveLength(1)
    expect(findings[0]?.line).toBe(1)
  })

  test("a comment, a multiplication, or a slash-brace string does not change a catalog", () => {
    const catalog = (preamble: string) =>
      [
        preamble,
        "export default {",
        makeProseEntries(10),
        `  password: "${LABEL_SECRET}",`,
        "}",
      ].join("\n")
    expect(scan(catalog("const x = foo() /* { */"))).toEqual([])
    expect(scan(catalog("const area = width * height"))).toEqual([])
    expect(
      scan(
        [
          "export default {",
          makeProseEntries(10),
          '  note: "see /docs/ } not",',
          `  password: "${LABEL_SECRET}",`,
          "}",
        ].join("\n"),
      ),
    ).toEqual([])
  })

  test("a regex value and the catalog's closing brace on one line stay a catalog", () => {
    const text = [
      "export default {",
      makeProseEntries(10),
      `  password: "${LABEL_SECRET}",`,
      '  matcher: /[/"]/ }',
    ].join("\n")
    expect(scan(text)).toEqual([])
  })

  test("top-level objects reset their value and prose counts", () => {
    const valuesInherited = [
      "const first = {",
      makeProseEntries(8, "f"),
      "}",
      "const second = {",
      makeProseEntries(8, "s"),
      `  password: "${LABEL_SECRET}",`,
      "}",
    ].join("\n")
    expect(scan(valuesInherited)).toHaveLength(1)

    const proseInherited = [
      "const first = {",
      makeProseEntries(10, "f"),
      "}",
      "const second = {",
      makeWordEntries(10, "s"),
      `  password: "${LABEL_SECRET}",`,
      "}",
    ].join("\n")
    expect(scan(proseInherited)).toHaveLength(1)
  })

  test("a label between two top-level catalogs is outside both spans", () => {
    const text = [
      "const first = {",
      makeProseEntries(10, "f"),
      "}",
      `const password = "${LABEL_SECRET}"`,
      "const second = {",
      makeProseEntries(10, "s"),
      "}",
    ].join("\n")
    expect(scan(text)).toHaveLength(1)
  })

  test("a regex value does not count as a catalog string value", () => {
    const text = [
      "export default {",
      makeProseEntries(8),
      "  matcher: /[a-z]+/,",
      `  password: "${LABEL_SECRET}",`,
      "}",
    ].join("\n")
    expect(scan(text)).toHaveLength(1)
  })
})

describe("catalog lexer edges, pair locations, and redactor formats", () => {
  const TOKEN = "Zq8mW2vX9pLr4TbN7yKc3HdF"
  const scan = (text: string) =>
    scanForSecrets({ sources: [{ name: "src/edges.ts", text, firstParty: true }] })
  const catalog = (preamble: string, entries: string) =>
    [preamble, "export default {", entries, `  password: "${LABEL_SECRET}",`, "}"].join("\n")

  test("a block comment whose close overlaps its open does not break the catalog", () => {
    expect(scan(catalog("const z = a */* { */", makeProseEntries(10)))).toEqual([])
  })

  test("an unterminated string at the end of the text ends the scan", () => {
    const text = [`const password = "${LABEL_SECRET}"`, 'const note = "unterminated'].join("\n")
    expect(scan(text)).toHaveLength(1)
  })

  test("a string value broken by a newline does not swallow the next value", () => {
    const text = [
      "export default {",
      '  a: "unterminated prose here',
      '  b: "hello world",',
      makeProseEntries(9, "q"),
      `  password: "${LABEL_SECRET}",`,
      "}",
    ].join("\n")
    expect(scan(text)).toEqual([])
  })

  test("a division after a string is not a regular expression", () => {
    const text = [
      'const r = "x" / 2; export default {',
      makeProseEntries(10),
      `  password: "${LABEL_SECRET}",`,
      "}",
    ].join("\n")
    expect(scan(text)).toEqual([])
  })

  test("top-level objects do not inherit each other's value counts", () => {
    const text = [
      "const first = {",
      makeWordEntries(2, "f"),
      "}",
      "const second = {",
      makeProseEntries(8, "s"),
      `  password: "${LABEL_SECRET}",`,
      "}",
    ].join("\n")
    const findings = scan(text)
    expect(findings).toHaveLength(1)
    expect(findings[0]?.what).toContain("password")
  })

  test("a stray closing brace does not unbalance the catalog that follows", () => {
    expect(scan(catalog("const stray = }", makeProseEntries(10)))).toEqual([])
  })

  test("a cookie pair is reported on the line its context starts on", () => {
    const context = ["const first = 1", `document.cookie = "session=${TOKEN}"`].join("\n")
    expect(scan(context).map((f) => [f.line, f.what])).toEqual([[2, 'cookie "session"']])
    const line = ["const first = 1", `Set-Cookie: session=${TOKEN}`].join("\n")
    expect(scan(line).map((f) => [f.line, f.what])).toEqual([[2, 'cookie "session"']])
    const longName = ["const first = 1", `Cookie: authSessionToken=${TOKEN}`].join("\n")
    expect(scan(longName).map((f) => [f.line, f.what])).toEqual([[2, 'cookie "authSessionToken"']])
  })

  test("a query pair at the start of a line is reported on that line", () => {
    const text = ["const first = 1", `?api_key=${TOKEN}`].join("\n")
    expect(scan(text).map((f) => f.line)).toEqual([2])
  })

  test("the redactor scrubs private keys, known key formats, and JWTs", () => {
    const redact = createRedactor({})
    const keyBody = "QUJDREVGR0hJSktMTU5PUFFSU1RVVldZWg==".repeat(2)
    expect(redact(`key: -----BEGIN PRIVATE KEY-----\n${keyBody}\n-----END`)).toBe(
      "key: [redacted:private key]",
    )
    expect(redact("the key AKIAIOSFODNN7EXAMPLE is here")).toBe(
      "the key [redacted:AWS access key id] is here",
    )
    expect(
      redact(
        "token eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3AAAA end",
      ),
    ).toBe("token [redacted:JWT] end")
  })

  test("a regex without a character class before a same-line catalog does not hide the catalog", () => {
    const sameLineCatalog = `const re = /x/; export default { ${makeProseEntries(10).replaceAll("\n", " ")} password: "${LABEL_SECRET}" }`
    expect(scan(sameLineCatalog)).toEqual([])
  })

  test("encoded placeholders and public values stay excluded, and query + decodes form spaces", () => {
    expect(scan(`const u = "https://example.com/?token=%3Cyour-token-here%3E"`)).toEqual([])
    expect(scan(`document.cookie = "session=%3Cyour-token-here%3E"`)).toEqual([])
    expect(scan(`const u = "https://example.com/?api_key=pk%5Flive%5F51H8abcdef123456"`)).toEqual(
      [],
    )
    expect(scan(`const u = "https://example.com/?authorization=Bearer+${TOKEN}"`)).toHaveLength(1)
    expect(
      scan(`const u = "https://example.com/?authorization=Bearer+pk%5Flive%5F51H8abcdef123456"`),
    ).toEqual([])
    expect(scan(`const u = "https://example.com/?token=Zq8mW2vX9pLr4TbN+7yKc3HdF"`)).toHaveLength(1)
    expect(scan(`document.cookie = "authorization=Bearer+${TOKEN}"`)).toEqual([])
    expect(scan(`const u = "https://example.com/?token=Zq8mW2vX9pLr4TbN%2B7yKc3HdF"`)).toHaveLength(
      1,
    )
    expect(scan(`const u = "https://example.com/?token=Zq8mW2vX9p_example).";`)).toEqual([])
  })

  test("originName keeps lexical app-relative paths and falls back to realpath for symlinked roots", () => {
    const base = realpathSync.native(mkdtempSync(join(tmpdir(), "nifra-origin-sym-")))
    try {
      const appDir = join(base, "app")
      const outsideDir = join(base, "outside")
      const linkRoot = join(base, "app-link")
      mkdirSync(appDir)
      mkdirSync(outsideDir)
      mkdirSync(join(appDir, "real"))
      writeFileSync(join(outsideDir, "ext.ts"), "export const x = 1\n")
      writeFileSync(join(appDir, "real", "in.ts"), "export const y = 2\n")
      symlinkSync(outsideDir, join(appDir, "linked"), "junction")
      symlinkSync(appDir, linkRoot, "junction")

      // Lexical path inside appRoot wins even when a directory symlink points outside.
      expect(originName(appDir, join(appDir, "linked", "ext.ts"))).toBe("linked/ext.ts")
      // Symlinked appRoot falls back to realpathSync.native so real files resolve inside the app.
      expect(originName(linkRoot, join(appDir, "real", "in.ts"))).toBe("real/in.ts")
    } finally {
      rmSync(base, { recursive: true, force: true })
    }
  })
})
