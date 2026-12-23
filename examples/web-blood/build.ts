// Compiles the island with Blood and bundles the browser entry: `bun run build.ts`.
import { buildBloodWasmCommand } from "@nifrajs/web-blood/plugin"

const plan = buildBloodWasmCommand({
  manifestPath: `${import.meta.dir}/package.blood`,
  packageName: "nifra-blood-counter",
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

const bundle = await Bun.build({
  entrypoints: [`${import.meta.dir}/client.ts`],
  outdir: `${import.meta.dir}/target/web`,
  target: "browser",
})
if (!bundle.success) throw new AggregateError(bundle.logs, "client bundle failed")
