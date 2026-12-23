import { describe, expect, it } from "bun:test"
import { defineTlaModelProof, isTlaAvailable, verifyTlaModel } from "../src/index.ts"

describe("Optional tla-ts model-checker adapter", () => {
  it("fails closed with NF-V301 when optional tla package is not installed", async () => {
    expect(await isTlaAvailable("nonexistent-tla-pkg-xyz")).toBe(false)

    const proof = defineTlaModelProof({
      id: "ui.checkout.tla",
      module: "frontend/checkout.tla.ts",
      fileName: "checkout.tla.ts",
      source: `
let auth = false;
let submitting = false;
export const signIn = () => { auth = true; };
export const submit = () => { if (!auth) return; submitting = true; };
export const noUnauthSubmit = () => !(submitting && !auth);
`,
    })

    const report = await verifyTlaModel(proof, {
      tlaModuleSpecifier: "nonexistent-tla-pkg-xyz",
    })
    expect(report.ok).toBe(false)
    expect(report.obligations[0]?.kind).toBe("tla-model")
    expect(report.obligations[0]?.status).toBe("error")
    expect(report.diagnostics[0]?.code).toBe("NF-V301")
  })
})
