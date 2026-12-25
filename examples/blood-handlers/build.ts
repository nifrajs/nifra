// Writes the contracts, then compiles the handlers with Blood: `bun run build.ts`.
import { buildBloodWasmCommand } from "@nifrajs/web-blood/plugin"
import { contractsSource } from "./schemas.ts"

await Bun.write(`${import.meta.dir}/src/contracts.blood`, contractsSource())

const plan = buildBloodWasmCommand({
  manifestPath: `${import.meta.dir}/package.blood`,
  packageName: "nifra-blood-pricing",
  optimizeWasm: false,
})

for (const args of [plan.checkArgs, plan.buildArgs]) {
  const run = Bun.spawnSync([process.env.BLOOD ?? "blood", ...args], {
    cwd: plan.cwd,
    stdout: "inherit",
    stderr: "inherit",
  })
  if (run.exitCode !== 0) process.exit(run.exitCode ?? 1)
}
