/**
 * Shared route schemas + Rust `serde` contract codegen for `examples/web-rust`.
 *
 * Run with `bun examples/web-rust/contracts.ts` (or `nifra check` with `rustContracts` enabled)
 * to emit `.nifra/rust-contracts/mod.rs` so Rust UI crates share exact types with Nifra loaders.
 */
import { mkdirSync, writeFileSync } from "node:fs"
import { resolve } from "node:path"
import { t } from "@nifrajs/schema"
import { generateRouteContracts } from "@nifrajs/web-rust/contracts"

export const HomeLoaderSchema = t.object({
  title: t.string(),
  initialCount: t.integer(),
  features: t.array(t.string()),
})

export const MarketLoaderSchema = t.object({
  title: t.string(),
  totalRows: t.integer(),
  heatmapCells: t.integer(),
  symbols: t.array(t.string()),
  defaultMinPriceCents: t.integer(),
})

export const MarketFilterActionSchema = t.object({
  minPriceCents: t.integer(),
  symbolIndex: t.integer(),
  sortColumn: t.integer(),
  sortDesc: t.boolean(),
})

export const rustContractsSource = generateRouteContracts([
  {
    routeId: "home",
    loader: HomeLoaderSchema,
  },
  {
    routeId: "market",
    loader: MarketLoaderSchema,
    action: MarketFilterActionSchema,
  },
])

if (import.meta.main) {
  const outDir = resolve(process.cwd(), ".nifra/rust-contracts")
  mkdirSync(outDir, { recursive: true })
  const outFile = resolve(outDir, "mod.rs")
  writeFileSync(outFile, rustContractsSource, "utf8")
  console.log(`Wrote ${outFile}`)
}
