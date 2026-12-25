import { t } from "@nifrajs/schema"
import { schemaToBlood } from "@nifrajs/web-blood/contracts"

// The bounds keep the total inside both Blood's i64 and JavaScript's safe integers.
const Line = t.object({
  cents: t.integer({ minimum: 0, maximum: 100_000_000 }),
  qty: t.integer({ minimum: 1, maximum: 10_000 }),
})
export const QuoteInput = t.object({ lines: t.array(Line, { maxItems: 500 }) })
export const QuoteOutput = t.object({ total_cents: t.integer(), discount_cents: t.integer() })

/** The Blood side of the two schemas above. */
export function contractsSource(): string {
  return [
    "// Generated from schemas.ts by build.ts.",
    "namespace contracts",
    schemaToBlood("QuoteInput", QuoteInput),
    schemaToBlood("QuoteOutput", QuoteOutput),
    "",
  ].join("\n\n")
}
