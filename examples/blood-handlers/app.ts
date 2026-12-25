import { type InferOutput, server } from "@nifrajs/core/server"
import type { BloodHandlers } from "@nifrajs/web-blood/handlers"
import { QuoteInput, type QuoteOutput } from "./schemas.ts"

/** Nifra keeps routing and validation; the price is computed in Blood. */
export function createApp(pricing: BloodHandlers) {
  const quote = pricing.json<InferOutput<typeof QuoteInput>, InferOutput<typeof QuoteOutput>>(
    "quote",
  )
  return server().post("/quote", { body: QuoteInput }, (c) => quote(c.body))
}
