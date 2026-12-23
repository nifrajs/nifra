import { defineAssuranceConfig } from "@nifrajs/core/assurance"
import { defineContractProof, v } from "@nifrajs/verify"
import { backend } from "./backend/app.ts"
import { refundBalance } from "./backend/policy.ts"

/**
 * Custom cross-field domain arithmetic invariant (`amount <= balance`).
 *
 * Everything else in this app — `canReadOrder` (Z3 tenant/guest policy), `checkoutTransition`
 * (UI safety + liveness state machine), and `predictCart`/`reconcileCart` (out-of-order
 * predictive UI convergence) — is auto-extracted and proved with zero boilerplate via
 * `verification.auto` (enabled by default).
 */
const refundContractProof = defineContractProof({
  id: "orders.refund.non-negative-balance",
  module: "backend/policy.ts",
  input: {
    balance: v.int({ min: 0 }),
    amount: v.int({ min: 0 }),
  },
  requires: (balance, amount) => amount <= balance,
  handler: refundBalance,
  ensures: (balance, amount, result) =>
    result.remaining >= 0 && result.remaining + amount === balance,
})

export default defineAssuranceConfig({
  source: backend,
  policy: {
    rules: [{ name: "verified-api", match: {}, require: [] }],
  },
  capabilities: {
    definitions: [],
    provenance: {
      imports: [],
      forbiddenImports: [],
    },
  },
  invariants: {
    executor: (request) => backend.fetch(request),
    witnesses: {
      "POST /orders": { body: { amount: 25 } },
      "POST /orders/refund": { body: { balance: 100, amount: 25 } },
    },
  },
  verification: {
    auto: true,
    proofs: [refundContractProof],
  },
})
