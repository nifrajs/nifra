import { loadBloodHandlers } from "@nifrajs/web-blood/handlers"
import { createApp } from "./app.ts"

const wasm = `${import.meta.dir}/target/wasm32/release/nifra_blood_pricing.wasm`
export const app = createApp(await loadBloodHandlers(await Bun.file(wasm).bytes()))

if (import.meta.main) app.listen(Number(process.env.PORT ?? 3000))
