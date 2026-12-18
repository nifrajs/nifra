import { server } from "@nifrajs/core"
import { refundBalance } from "./policy.ts"

interface CreateOrderInput {
  readonly amount: number
}

interface RefundInput {
  readonly balance: number
  readonly amount: number
}

const createOrderBody = {
  "~standard": {
    version: 1 as const,
    vendor: "verified-app",
    types: undefined as unknown as { input: CreateOrderInput; output: CreateOrderInput },
    validate(value: unknown) {
      if (
        typeof value === "object" &&
        value !== null &&
        typeof (value as { amount?: unknown }).amount === "number" &&
        Number.isInteger((value as { amount: number }).amount) &&
        (value as { amount: number }).amount >= 1 &&
        (value as { amount: number }).amount <= 10_000
      ) {
        return { value: value as CreateOrderInput }
      }
      return { issues: [{ message: "amount must be an integer between 1 and 10000" }] }
    },
  },
  jsonSchema: {
    type: "object",
    properties: {
      amount: { type: "integer", minimum: 1, maximum: 10_000 },
    },
    required: ["amount"],
    additionalProperties: false,
  },
}

const refundBody = {
  "~standard": {
    version: 1 as const,
    vendor: "verified-app",
    types: undefined as unknown as { input: RefundInput; output: RefundInput },
    validate(value: unknown) {
      if (typeof value === "object" || value !== null) {
        const record = value as { balance?: unknown; amount?: unknown }
        if (
          typeof record?.balance === "number" &&
          typeof record?.amount === "number" &&
          Number.isInteger(record.balance) &&
          Number.isInteger(record.amount) &&
          record.balance >= 0 &&
          record.amount >= 0 &&
          record.amount <= record.balance
        ) {
          return { value: { balance: record.balance, amount: record.amount } }
        }
      }
      return { issues: [{ message: "require integers with 0 <= amount <= balance" }] }
    },
  },
  jsonSchema: {
    type: "object",
    properties: {
      balance: { type: "integer", minimum: 0, maximum: 10_000 },
      amount: { type: "integer", minimum: 0, maximum: 10_000 },
    },
    required: ["balance", "amount"],
    additionalProperties: false,
  },
}

export const backend = server()
  .get("/health", () => ({ ok: true }))
  .post("/orders", { body: createOrderBody }, (c) => ({
    ok: true,
    amount: c.body.amount,
  }))
  .post("/orders/refund", { body: refundBody }, (c) => refundBalance(c.body.balance, c.body.amount))
