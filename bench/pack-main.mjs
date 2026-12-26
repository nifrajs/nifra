// Packs core, node, node-engine and every @nifrajs package they depend on from a built checkout,
// and installs those tarballs into the benchmark's nifra app in place of the npm releases.
import { execFileSync } from "node:child_process"
import { readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"

const [repo, app, out] = process.argv.slice(2).map((p) => resolve(p))
const read = (file) => JSON.parse(readFileSync(file, "utf8"))
const dirs = new Map()
for (const name of readdirSync(join(repo, "packages"))) {
  try {
    dirs.set(read(join(repo, "packages", name, "package.json")).name, join(repo, "packages", name))
  } catch (error) {
    if (error.code !== "ENOENT" && error.code !== "ENOTDIR") throw error
  }
}
const specs = {}
const queue = ["@nifrajs/core", "@nifrajs/node", "@nifrajs/node-engine"]
while (queue.length > 0) {
  const name = queue.pop()
  if (name in specs) continue
  const dir = dirs.get(name)
  const manifest = read(join(dir, "package.json"))
  const file = join(out, `${name.replace("@", "").replace("/", "-")}.tgz`)
  execFileSync("bun", ["pm", "pack", "--filename", file], { cwd: dir, stdio: "inherit" })
  specs[name] = `file:${file}`
  // Platform addons are optional and unused here: the addon is named by NIFRA_RUST_ENGINE_PATH.
  const peers = Object.keys(manifest.peerDependencies ?? {}).filter(
    (peer) => manifest.peerDependenciesMeta?.[peer]?.optional !== true,
  )
  queue.push(...[...Object.keys(manifest.dependencies ?? {}), ...peers].filter((d) => dirs.has(d)))
}
rmSync(join(app, "node_modules"), { recursive: true, force: true })
rmSync(join(app, "package-lock.json"), { force: true })
writeFileSync(join(app, "package.json"), JSON.stringify({ dependencies: specs, overrides: specs }, null, 2))
execFileSync("npm", ["install", "--ignore-scripts", "--no-audit", "--no-fund"], { cwd: app, stdio: "inherit" })
for (const name of Object.keys(specs))
  execFileSync("diff", ["-r", join(dirs.get(name), "dist"), join(app, "node_modules", name, "dist")])
console.log(`installed from ${repo}: ${Object.keys(specs).sort().join(" ")}`)
