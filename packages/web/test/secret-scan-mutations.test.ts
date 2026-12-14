import { describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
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
        writeFileSync(realFile, "export const x = 1\n")
        const classifier = createZoneClassifier({ appRoot: dir })
        const result = graphScanInput(
          {
            modules: {
              "virtual:entry": { imports: [] },
              [realFile]: { imports: [] },
            },
            chunks: {
              "assets/main.js": { modules: ["virtual:entry", realFile], imports: [] },
            },
          },
          (id) => (id === "virtual:entry" ? { kind: "virtual", id } : { kind: "file", file: id }),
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
