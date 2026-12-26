import { type InferOutput, server } from "@nifrajs/core/server"
import type { BloodHandlers } from "@nifrajs/web-blood/handlers"
import { QuoteInput, type QuoteOutput } from "./schemas.ts"

const JSON_REPLY = { headers: { "content-type": "application/json" } }

export function createApp(pricing: BloodHandlers) {
  const quote = pricing.json<InferOutput<typeof QuoteInput>, InferOutput<typeof QuoteOutput>>(
    "quote",
  )
  const quoteBytes = pricing.bytes("quote")
  const decoder = new TextDecoder()

  return (
    server()
      // Nifra validates the body; the price is computed in Blood.
      .post("/quote", { body: QuoteInput }, (c) => quote(c.body))
      // Blood reads and validates the body itself, so JavaScript never parses it.
      .post("/quote/raw", { wire: "raw" }, async (c) =>
        c.text(decoder.decode(quoteBytes(await c.boundedBody())), JSON_REPLY),
      )
  )
}
