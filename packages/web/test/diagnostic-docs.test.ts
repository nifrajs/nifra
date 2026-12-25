import { expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { classify, DIAGNOSTIC_CATALOG } from "../src/diagnostic.ts"

// The overlay, nifra_explain and nifra_errors hand out `docsAnchor`; each must land on a section.
test("every catalog code has its section on the error codes page", () => {
  const page = readFileSync(join(import.meta.dir, "../../../site/routes/docs/errors.tsx"), "utf8")
  for (const entry of DIAGNOSTIC_CATALOG) {
    const [path, id] = entry.docsAnchor.split("#")
    expect(path).toBe("errors")
    expect(page).toContain(`<h3 id="${id}">${entry.code}</h3>`)
  }
})

test.each([
  [
    '@nifrajs/web-blood: rejected disallowed wasmUrl "//x.invalid/a.wasm" (must be a root-relative .wasm path or an allowlisted HTTPS origin)',
    "NIFRA_BLOOD_OPTION",
  ],
  ["@nifrajs/web-blood: failed to fetch /assets/invalid_type.wasm (404)", "NIFRA_BLOOD_FETCH"],
  ['@nifrajs/web-blood/handlers: "quote" trapped', "NIFRA_BLOOD_HANDLER"],
])("a Blood message wins over the generic matchers: %s", (message, code) => {
  expect(classify("Error", message, true).code).toBe(code)
})
