import { describe, expect, test } from "bun:test"
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { releaseGroupNames } from "../packages/cli/src/verification-plan.ts"
import {
  changedPublicPackageVersions,
  isReleaseBranch,
  packagesMissingFromRegistry,
  pendingChangesetFiles,
  publicPackagesForRegistryCheck,
  registryHasPackage,
  releaseCheckBaseRef,
} from "./release-branch.ts"

describe("release branch policy", () => {
  test("accepts bounded release branch names only", () => {
    expect(isReleaseBranch("release/2026-09-29")).toBe(true)
    expect(isReleaseBranch("release/v3.6.0")).toBe(true)
    expect(isReleaseBranch("main")).toBe(false)
    expect(isReleaseBranch("release/")).toBe(false)
    expect(isReleaseBranch("release/../main")).toBe(false)
  })

  test("identifies pending changesets without treating README as a release entry", () => {
    expect(pendingChangesetFiles(["README.md", "config.json", "zeta.md", "alpha.md"])).toEqual([
      "alpha.md",
      "zeta.md",
    ])
  })

  test("requires a changed version on a public package", () => {
    const base = [
      { name: "@nifrajs/core", version: "3.5.0" },
      { name: "private-tool", version: "3.5.0", private: true },
    ]
    expect(
      changedPublicPackageVersions(base, [
        { name: "@nifrajs/core", version: "3.5.1" },
        { name: "private-tool", version: "3.5.1", private: true },
      ]),
    ).toEqual([{ name: "@nifrajs/core", baseVersion: "3.5.0", releaseVersion: "3.5.1" }])
  })

  test("includes newly introduced public packages in the registry check", () => {
    const base = [{ name: "@nifrajs/core", version: "3.5.0" }]
    expect(
      publicPackagesForRegistryCheck(base, [
        { name: "@nifrajs/core", version: "3.5.1" },
        { name: "@nifrajs/new", version: "1.0.0" },
        { name: "private-tool", version: "1.0.0", private: true },
      ]),
    ).toEqual(["@nifrajs/core", "@nifrajs/new"])
  })

  test("requires the associated pull request base SHA for merge checks", () => {
    const baseSha = "a".repeat(40)
    expect(releaseCheckBaseRef(true, baseSha, "ignored")).toBe(baseSha)
    expect(() => releaseCheckBaseRef(true, undefined, "ignored")).toThrow(
      "RELEASE_BASE_SHA to be a full commit SHA",
    )
    expect(() => releaseCheckBaseRef(true, "main", "ignored")).toThrow(
      "RELEASE_BASE_SHA to be a full commit SHA",
    )
    expect(releaseCheckBaseRef(false, undefined, "base-sha")).toBe("base-sha")
  })
})

test("release workflow verifies release PRs and never invokes Version Packages automation", () => {
  const workflow = readFileSync(
    new URL("../.github/workflows/release.yml", import.meta.url),
    "utf8",
  )
  expect(workflow).toContain("startsWith(github.event.pull_request.head.ref, 'release/')")
  expect(workflow).toContain(
    "github.event_name != 'pull_request' && github.event_name != 'merge_group' && 'publish'",
  )
  expect(workflow).toContain("queue: max")
  expect(workflow).toContain('.name == "release-verification"')
  expect(workflow).toContain("bun run release:check")
  expect(workflow).toContain("bun run changeset:publish")
  expect(workflow).not.toContain("changesets/action@")
})

test("a release PR run skips the publish queue and a newer push cancels its verification", () => {
  const release = readFileSync(new URL("../.github/workflows/release.yml", import.meta.url), "utf8")
  const workflow: unknown = Bun.YAML.parse(release)
  expect(workflow).toHaveProperty(["concurrency", "queue"], "max")
  expect(workflow).toHaveProperty(["concurrency", "cancel-in-progress"], false)
  expect(workflow).toHaveProperty(
    ["concurrency", "group"],
    expect.stringContaining("'publish' || github.run_id }}"),
  )
  expect(workflow).toHaveProperty(["jobs", "verify-release-pr", "concurrency"], {
    group: expect.stringContaining("release-verification-"),
    "cancel-in-progress": true,
  })
  expect(workflow).toHaveProperty(
    ["jobs", "verify-release-pr", "concurrency", "group"],
    expect.stringContaining("github.event.pull_request.number }}"),
  )
  const jobs: unknown =
    typeof workflow === "object" && workflow !== null ? Reflect.get(workflow, "jobs") : undefined
  const cancelling = Object.entries(typeof jobs === "object" && jobs !== null ? jobs : {})
    .filter(([, job]) => {
      const concurrency =
        typeof job === "object" && job !== null ? Reflect.get(job, "concurrency") : undefined
      return (
        typeof concurrency === "object" &&
        concurrency !== null &&
        Reflect.get(concurrency, "cancel-in-progress") === true
      )
    })
    .map(([name]) => name)
  expect(cancelling).toEqual(["verify-release-pr"])
})

test("release verification runs one job per plan group, and one check passes only when all did", () => {
  const release = readFileSync(new URL("../.github/workflows/release.yml", import.meta.url), "utf8")
  const workflow: unknown = Bun.YAML.parse(release)
  const matrix = (part: string): unknown =>
    ["jobs", "verify-release-pr", "strategy", "matrix", part].reduce<unknown>(
      (node, key) =>
        typeof node === "object" && node !== null ? Reflect.get(node, key) : undefined,
      workflow,
    )
  const listed = matrix("group")
  const sharded = matrix("include")
  if (!Array.isArray(listed) || !Array.isArray(sharded)) throw new Error("Missing release matrix")
  const shardGroups = new Set(sharded.map((entry) => String(Reflect.get(Object(entry), "group"))))
  expect([...listed, ...shardGroups]).toEqual([...releaseGroupNames()])
  expect(workflow).toHaveProperty(
    ["jobs", "verify-release-pr", "concurrency", "group"],
    expect.stringContaining("-${{ matrix.group }}"),
  )
  expect(workflow).toHaveProperty(["jobs", "release-verification", "name"], "release-verification")
  expect(workflow).toHaveProperty(
    ["jobs", "release-verification", "needs"],
    ["verify-release-pr", "build-native"],
  )
  expect(workflow).toHaveProperty(
    ["jobs", "release-verification", "if"],
    expect.stringContaining("!cancelled()"),
  )
  expect(release).toContain('test "$RESULT" = success')
  expect(release).toContain('bun run verify:release --shared-runner --group "$GROUP"')
})

test("release verification provisions the runtimes its gates run and leaves timing to the local run", () => {
  const read = (name: string): string =>
    readFileSync(new URL(`../.github/workflows/${name}`, import.meta.url), "utf8")
  const release = read("release.yml")
  const job = release.slice(
    release.indexOf("\n  verify-release-pr:"),
    release.indexOf("\n  prove-release:"),
  )
  const ci = read("ci.yml")
  expect(job).toContain("bun run verify:release --shared-runner")
  for (const pin of [
    /denoland\/setup-deno@\w+\s+with:\s+deno-version: \S+/,
    /actions\/setup-node@\w+\s+with:\s+node-version: \S+/,
  ]) {
    expect(job.match(pin)?.[0]).toBe(ci.match(pin)?.[0] ?? "missing from ci.yml")
  }
})

interface WorkflowStep {
  readonly id?: string
  readonly name?: string
  readonly uses?: string
  readonly run?: string
  readonly with?: Readonly<Record<string, unknown>>
  readonly env?: Readonly<Record<string, unknown>>
}

interface WorkflowJob {
  readonly outputs?: Readonly<Record<string, string>>
  readonly if?: string
  readonly needs?: string | readonly string[]
  readonly environment?: unknown
  readonly permissions?: Readonly<Record<string, string>>
  readonly steps?: readonly WorkflowStep[]
}

// Windows checks the workflows out with CRLF line endings.
const workflowText = (name: string): string =>
  readFileSync(new URL(`../.github/workflows/${name}`, import.meta.url), "utf8").replaceAll(
    "\r\n",
    "\n",
  )

const workflowJobs = (name: string): Readonly<Record<string, WorkflowJob | undefined>> =>
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: a checked-in workflow; a field it lacks reads undefined and fails the assertion on it
  (Bun.YAML.parse(workflowText(name)) as { jobs: Record<string, WorkflowJob> }).jobs

const setupNode = (job: WorkflowJob | undefined): WorkflowStep | undefined =>
  job?.steps?.find((step) => step.uses?.startsWith("actions/setup-node@"))

const NPM_GATE = "Check npm can publish through trusted publishing"

test("npm publishes through trusted publishing, and only a proven release holds that identity", () => {
  expect(workflowText("release.yml")).not.toMatch(/NPM_TOKEN|NODE_AUTH_TOKEN|_authToken/)
  const jobs = workflowJobs("release.yml")
  const { publish } = jobs
  const registry = jobs["publish-mcp-registry"]
  expect(publish?.needs).toEqual(["prove-release", "build-release", "build-native"])
  expect(publish?.if).toBe("needs.prove-release.outputs.is_release == 'true'")
  expect(publish?.environment).toBe("npm-publish")
  expect(publish?.permissions).toEqual({ contents: "read", "id-token": "write" })
  for (const [id, job] of Object.entries(jobs)) {
    if (id === "publish" || id === "publish-mcp-registry") continue
    expect({ id, environment: job?.environment, idToken: job?.permissions?.["id-token"] }).toEqual({
      id,
      environment: undefined,
      idToken: undefined,
    })
  }
  expect(registry?.needs).toEqual(["prove-release", "publish", "verify-published"])
  expect(registry?.if).toBe(publish?.if)
  expect(registry?.permissions).toEqual({ contents: "read", "id-token": "write" })
  expect(registry?.environment).toBeUndefined()
  const node = setupNode(publish)
  const ciNode = Object.values(workflowJobs("ci.yml")).map(setupNode).find(Boolean)
  expect(node?.uses).toBe(ciNode?.uses ?? "missing from ci.yml")
  expect(node?.with?.["node-version"]).toBe(ciNode?.with?.["node-version"])
  expect(node?.with?.["registry-url"]).toBe("https://registry.npmjs.org")
  const names = publish?.steps?.map((step) => step.name) ?? []
  expect(names.indexOf(NPM_GATE)).toBeGreaterThan(names.indexOf(node?.name))
  expect(names.indexOf(NPM_GATE)).toBeLessThan(names.indexOf("Publish versioned packages"))
})

test("the job that can publish runs no install script and nothing after the publish", () => {
  const { publish, "deploy-site": deploy } = workflowJobs("release.yml")
  const { scripts } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"))
  const installs = (publish?.steps ?? []).filter((step) => step.run?.includes("bun install"))
  expect(installs.map((step) => step.run?.trim().split("\n"))).toEqual([
    ["bun install --frozen-lockfile --ignore-scripts", scripts.postinstall],
  ])
  expect(publish?.steps?.at(-1)?.name).toBe("Publish versioned packages")
  // The registry smoke test and the wrangler deploy run after a publish, in a job without the identity.
  expect(deploy?.needs).toEqual(["prove-release", "publish"])
  expect(deploy?.steps?.map((step) => step.name)).toEqual(
    expect.arrayContaining([
      "Smoke test published registry packages",
      "Build the site",
      "Deploy site to Cloudflare Pages",
      "Probe production site",
    ]),
  )
})

test("the job that can publish runs no build tooling and publishes what the build job uploaded", () => {
  const { publish, "build-release": build } = workflowJobs("release.yml")
  const { scripts } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"))
  const runs = (publish?.steps ?? []).map((step) => step.run ?? "").join("\n")
  for (const script of [runs, scripts["changeset:publish"]]) {
    expect(script).not.toMatch(/\bbuild\b|gen:llms|\btsc\b|\bvite\b/)
  }
  const publishStep = publish?.steps?.find((step) => step.name === "Publish versioned packages")
  expect(publishStep?.env?.NPM_CONFIG_IGNORE_SCRIPTS).toBe("true")

  expect(build?.permissions).toEqual({ contents: "read" })
  expect(build?.if).toBe(publish?.if)
  expect(build?.steps?.some((step) => step.run?.trim() === "bun run release:build")).toBe(true)
  expect(scripts["release:build"]).toBe("bun run build && bun run gen:llms")
  const upload = build?.steps?.find((step) => step.uses?.startsWith("actions/upload-artifact@"))
  const download = publish?.steps?.find((step) =>
    step.uses?.startsWith("actions/download-artifact@"),
  )
  expect(upload?.id).toBe("upload")
  expect(build?.outputs?.artifact_id).toBe("${{ steps.upload.outputs.artifact-id }}")
  expect(download?.with?.["artifact-ids"]).toBe("${{ needs.build-release.outputs.artifact_id }}")
  expect(download?.with?.["digest-mismatch"]).toBe("error")
  expect(download?.with?.["merge-multiple"]).toBe(true)
  const names = publish?.steps?.map((step) => step.name) ?? []
  expect(names.indexOf(download?.name)).toBeGreaterThan(
    names.indexOf("Validate the merged release artifact"),
  )
  expect(names.indexOf(download?.name)).toBeLessThan(names.indexOf("Publish versioned packages"))
})

test.skipIf(process.platform === "win32")(
  "the publish stops before it runs an npm too old for trusted publishing",
  () => {
    const gate =
      workflowJobs("release.yml").publish?.steps?.find((step) => step.name === NPM_GATE)?.run ?? ""
    expect(gate).not.toBe("")
    const dir = mkdtempSync(join(tmpdir(), "release-npm-gate-"))
    try {
      const npm = join(dir, "npm")
      const outcomes = ["10.9.2", "11.5.0", "11.5.1", "11.12.0", "12.0.0"].map((version) => {
        writeFileSync(npm, `#!/bin/sh\necho ${version}\n`)
        chmodSync(npm, 0o755)
        const run = Bun.spawnSync(["bash", "-c", gate], {
          env: { PATH: `${dir}:${process.env.PATH ?? ""}` },
        })
        return `${version} ${run.exitCode === 0 ? "publishes" : "stops"}`
      })
      expect(outcomes).toEqual([
        "10.9.2 stops",
        "11.5.0 stops",
        "11.5.1 publishes",
        "11.12.0 publishes",
        "12.0.0 publishes",
      ])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  },
)

const releaseStep = (job: string, name: string): string =>
  workflowJobs("release.yml")[job]?.steps?.find((step) => step.name === name)?.run ?? ""

/** Writes `files` as executables into `dir`/bin; the PATH returned finds them before anything real. */
const fakeBin = (dir: string, files: Readonly<Record<string, string>>): string => {
  const bin = join(dir, "bin")
  mkdirSync(bin)
  for (const [name, body] of Object.entries(files)) {
    writeFileSync(join(bin, name), body)
    chmodSync(join(bin, name), 0o755)
  }
  return `${bin}:${dirname(process.execPath)}:${process.env.PATH ?? ""}`
}

const NPM_WAIT = "Wait for npm to serve the published versions"

test.skipIf(process.platform === "win32" || Bun.which("jq") === null)(
  "the smoke test waits until npm serves every published version",
  () => {
    const names = workflowJobs("release.yml")["deploy-site"]?.steps?.map((step) => step.name) ?? []
    expect(names.indexOf(NPM_WAIT)).toBeGreaterThan(-1)
    expect(names.indexOf(NPM_WAIT)).toBeLessThan(
      names.indexOf("Smoke test published registry packages"),
    )
    const dir = mkdtempSync(join(tmpdir(), "release-npm-wait-"))
    try {
      for (const [folder, manifest] of Object.entries({
        scoped: { name: "@scope/scoped", version: "2.0.0" },
        plain: { name: "plain", version: "2.0.0" },
        internal: { name: "internal", version: "9.9.9", private: true },
      })) {
        mkdirSync(join(dir, "packages", folder), { recursive: true })
        writeFileSync(join(dir, "packages", folder, "package.json"), JSON.stringify(manifest))
      }
      const served = join(dir, "served")
      // npm serves 2.0.0 once `served` exists, which the wait between rounds creates under PROPAGATE.
      const PATH = fakeBin(dir, {
        curl: `#!/bin/sh\necho "$*" >> "${join(dir, "curl.log")}"\nif [ -e "${served}" ]; then echo '{"versions":{"1.0.0":{},"2.0.0":{}}}'; else echo '{"versions":{"1.0.0":{}}}'; fi\n`,
        sleep: `#!/bin/sh\nif [ -n "$PROPAGATE" ]; then touch "${served}"; fi\n`,
      })
      const run = (env: Record<string, string>) =>
        Bun.spawnSync(["bash", "-c", releaseStep("deploy-site", NPM_WAIT)], {
          cwd: dir,
          env: { HOME: dir, PATH, ...env },
        })
      const stalled = run({})
      expect(stalled.exitCode).toBe(1)
      for (const spec of ["@scope/scoped@2.0.0", "plain@2.0.0"])
        expect(stalled.stderr.toString()).toContain(spec)
      expect(run({ PROPAGATE: "1" }).exitCode).toBe(0)
      const calls = readFileSync(join(dir, "curl.log"), "utf8")
      expect(calls).toContain("https://registry.npmjs.org/@scope%2fscoped")
      expect(calls).not.toContain("internal")
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  },
)

const BUILD = "Build the site"
const DEPLOY = "Deploy site to Cloudflare Pages"
const PROBE = "Probe production site"

test.skipIf(process.platform === "win32")(
  "the deployment carries its own stamp, written before wrangler deploys the site",
  () => {
    const steps = workflowJobs("release.yml")["deploy-site"]?.steps ?? []
    const stamps = [BUILD, PROBE].map(
      (name) => steps.find((step) => step.name === name)?.env?.DEPLOYMENT,
    )
    expect(stamps).toEqual([
      `\${{ github.run_id }}.\${{ github.run_attempt }}`,
      `\${{ github.run_id }}.\${{ github.run_attempt }}`,
    ])
    const dir = mkdtempSync(join(tmpdir(), "release-site-deploy-"))
    try {
      mkdirSync(join(dir, "site"))
      const PATH = fakeBin(dir, {
        bun: "#!/bin/sh\nmkdir -p dist/assets\necho built > dist/index.html\n",
        bunx: `#!/bin/sh\ncat dist/assets/deployment.txt > "${join(dir, "deployed.txt")}"\n`,
      })
      for (const name of [BUILD, DEPLOY]) {
        const step = Bun.spawnSync(["bash", "-e", "-c", releaseStep("deploy-site", name)], {
          cwd: join(dir, "site"),
          env: { HOME: dir, PATH, DEPLOYMENT: "2.1" },
        })
        expect(step.exitCode).toBe(0)
      }
      expect(readFileSync(join(dir, "deployed.txt"), "utf8")).toBe("2.1\n")
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  },
)

test.each(["release.yml", "site.yml"])(
  "%s gives the Cloudflare credentials to the deploy step alone, after the build has run",
  (file) => {
    const steps = workflowJobs(file)["deploy-site"]?.steps ?? []
    const holders = steps
      .filter((step) => Object.keys(step.env ?? {}).some((key) => key.startsWith("CLOUDFLARE_")))
      .map((step) => step.name)
    expect(holders).toEqual([DEPLOY])
    const names = steps.map((step) => step.name)
    expect(names.indexOf(BUILD)).toBeLessThan(names.indexOf(DEPLOY))
    expect(steps.find((step) => step.name === DEPLOY)?.run).not.toMatch(/\bbun run\b/)
    expect(JSON.stringify(steps.filter((step) => step.name !== DEPLOY))).not.toContain(
      "secrets.CLOUDFLARE",
    )
  },
)

test.skipIf(process.platform === "win32")(
  "the site check passes once a healthy nifra.dev serves this deployment's stamp, not just the same pages",
  () => {
    const dir = mkdtempSync(join(tmpdir(), "release-site-probe-"))
    try {
      const live = join(dir, "live")
      // Until `live` exists nifra.dev serves the previous deployment: the same pages and corpus, an older
      // stamp. A wait between rounds makes this deployment live under DEPLOYED.
      const PATH = fakeBin(dir, {
        curl: [
          "#!/bin/sh",
          'for arg; do url="$arg"; done',
          `if [ -e "${live}" ]; then stamp="$DEPLOYMENT"; else stamp="1.1"; fi`,
          'if [ -n "$BROKEN" ]; then title="502 Bad Gateway"; else title="Nifra - the same copy"; fi',
          'case "$url" in',
          '  */assets/deployment.txt) echo "$stamp" ;;',
          '  *) echo "<html><title>$title</title></html>" ;;',
          "esac",
          "",
        ].join("\n"),
        sleep: `#!/bin/sh\nif [ -n "$DEPLOYED" ]; then touch "${live}"; fi\n`,
      })
      const run = (env: Record<string, string>) =>
        Bun.spawnSync(["bash", "-c", releaseStep("deploy-site", PROBE)], {
          cwd: dir,
          env: { HOME: dir, PATH, DEPLOYMENT: "2.1", ...env },
        }).exitCode
      expect(run({})).toBe(1)
      expect(run({ DEPLOYED: "1" })).toBe(0)
      expect(run({ BROKEN: "1" })).toBe(1)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  },
)

// main merges through a merge queue: a workflow behind a required check that skips merge_group never
// reports that check there, and the queue stalls until it times out.
test("the workflows behind main's required checks run in the merge queue", () => {
  for (const name of ["ci.yml", "codeql.yml", "release.yml"]) {
    expect(Bun.YAML.parse(workflowText(name))).toHaveProperty(["on", "merge_group"])
  }
})

const SITE_GATE = "Require main and its passing push CI"
const CI_PASSED =
  '(.path | split("@")[0]) == ".github/workflows/ci.yml" and .conclusion == "success"'
const VALIDATED_RELEASE_SHA = `\${{ needs.prove-release.outputs.publish_sha }}`

const expectValidatedReleaseCheckout = (job: WorkflowJob | undefined): void => {
  const checkout = job?.steps?.find((step) => step.uses?.startsWith("actions/checkout@"))
  expect(checkout?.with?.ref).toBe("refs/heads/main")
  expect(checkout?.with?.["fetch-depth"]).toBe(0)
  expect(checkout?.with?.["persist-credentials"]).toBe(false)
  const select = job?.steps?.find((step) => step.name === "Select the validated release commit")
  expect(select?.env?.RELEASE_SHA).toBe(VALIDATED_RELEASE_SHA)
  expect(select?.run).toContain(`git rev-parse --verify "\${RELEASE_SHA}^{commit}"`)
  expect(select?.run).toContain('git checkout --detach "$expected_sha"')
}

test("site.yml deploys main by hand, in release.yml's publish queue, with deploy-site's steps", () => {
  const site: unknown = Bun.YAML.parse(workflowText("site.yml"))
  expect(site).toHaveProperty(["on"], { workflow_dispatch: null })
  expect(site).toHaveProperty(["permissions"], { contents: "read" })
  // The group release.yml evaluates to for every run but a pull request's or a merge queue's.
  expect(Bun.YAML.parse(workflowText("release.yml"))).toHaveProperty(
    ["concurrency", "group"],
    `release-\${{ github.event_name != 'pull_request' && github.event_name != 'merge_group' && 'publish' || github.run_id }}`,
  )
  expect(site).toHaveProperty(["concurrency"], {
    group: "release-publish",
    queue: "max",
    "cancel-in-progress": false,
  })
  const job = workflowJobs("site.yml")["deploy-site"]
  const twin = workflowJobs("release.yml")["deploy-site"]
  expect(job?.permissions).toEqual({ actions: "read", contents: "read" })
  expect(job?.steps?.map((step) => step.name)).toEqual([
    SITE_GATE,
    "Checkout main",
    "Set up Bun",
    "Install",
    "Build the packages",
    BUILD,
    DEPLOY,
    PROBE,
  ])
  const checkout = (steps: readonly WorkflowStep[] | undefined) =>
    steps?.find((step) => step.uses?.startsWith("actions/checkout@"))
  expect(checkout(job?.steps)?.uses).toBe(checkout(twin?.steps)?.uses ?? "missing from release.yml")
  expect(checkout(job?.steps)?.with?.["persist-credentials"]).toBe(false)
  const shared = job?.steps?.slice(2) ?? []
  expect(shared).toEqual(
    twin?.steps?.filter((step) => shared.some(({ name }) => name === step.name)) ?? [],
  )
})

test.skipIf(process.platform === "win32")(
  "site.yml refuses any ref but main, and a commit whose push CI did not pass",
  () => {
    const gate =
      workflowJobs("site.yml")["deploy-site"]?.steps?.find((step) => step.name === SITE_GATE)
        ?.run ?? ""
    expect(gate).toContain(CI_PASSED)
    const dir = mkdtempSync(join(tmpdir(), "site-gate-"))
    try {
      const log = join(dir, "gh.log")
      const PATH = fakeBin(dir, {
        gh: [
          "#!/bin/sh",
          `echo "$*" >> "${log}"`,
          'case "$*" in',
          '  *"/actions/runs?head_sha=$GREEN_SHA&event=push&branch=main"*) echo true ;;',
          "  *) echo false ;;",
          "esac",
          "",
        ].join("\n"),
      })
      const sha = "a".repeat(40)
      const run = (env: Record<string, string>) =>
        Bun.spawnSync(["bash", "-c", gate], {
          cwd: dir,
          env: {
            HOME: dir,
            PATH,
            GH_TOKEN: "test",
            REPOSITORY: "nifrajs/nifra",
            REF: "refs/heads/main",
            SHA: sha,
            GREEN_SHA: sha,
            ...env,
          },
        }).exitCode
      expect(run({})).toBe(0)
      expect(run({ GREEN_SHA: "b".repeat(40) })).toBe(1)
      rmSync(log)
      expect(run({ REF: "refs/heads/feature" })).toBe(1)
      expect(existsSync(log)).toBe(false)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  },
)

test("a failed publish is retried from main for a merged release SHA, under the same proofs", () => {
  const release = workflowText("release.yml")
  expect(release).toContain("  workflow_dispatch:\n    inputs:\n      merge_sha:")
  const dispatch = release.match(/ {2}workflow_dispatch:\n[\s\S]*?(?=\n\npermissions:)/)?.[0] ?? ""
  expect(dispatch).toContain("      publish_run_id:")
  expect(dispatch).not.toContain("      publish_sha:")
  const {
    "prove-release": prove,
    "build-release": build,
    publish,
    "deploy-site": deploy,
  } = workflowJobs("release.yml")
  expect(prove?.if).toContain(
    "(github.event_name == 'workflow_dispatch' && github.ref == 'refs/heads/main')",
  )
  const proof = prove?.steps?.find((step) => step.name === "Prove this is a merged release PR")?.run
  for (const check of [
    `compare/\${PUBLISH_SHA}...main`,
    CI_PASSED,
    '.name == "release-verification"',
  ])
    expect(proof).toContain(check)
  const merge = VALIDATED_RELEASE_SHA
  for (const job of [build, publish, deploy]) expectValidatedReleaseCheckout(job)
  expect(
    publish?.steps?.find((step) => step.run === "bun run release:check --merge")?.env
      ?.RELEASE_HEAD_SHA,
  ).toBe(merge)
  // Every later step reads the validated SHA, not the trigger's.
  expect(release.match(/workflow_run\.head_sha/g)).toHaveLength(1)
  const checkout = prove?.steps?.find((step) => step.uses?.startsWith("actions/checkout@"))
  expect(checkout?.with?.["fetch-depth"]).toBe(0)
  expect(checkout?.with?.["persist-credentials"]).toBe(false)
})

const GITHUB_RELEASE = "Publish the version's GitHub release"

test.skipIf(process.platform === "win32" || Bun.which("jq") === null)(
  "release recovery selects a green main CI run without changing the prepared release",
  () => {
    const dir = mkdtempSync(join(tmpdir(), "release-recovery-"))
    try {
      const git = (...args: string[]): string => {
        const result = Bun.spawnSync(["git", ...args], { cwd: dir })
        expect(result.exitCode).toBe(0)
        return result.stdout.toString().trim()
      }
      git("init", "-q", "-b", "main")
      const commit = (path: string, contents: string): string => {
        mkdirSync(dirname(join(dir, path)), { recursive: true })
        writeFileSync(join(dir, path), contents)
        git("add", path)
        git(
          "-c",
          "user.name=Release Test",
          "-c",
          "user.email=test@example.invalid",
          "commit",
          "-qm",
          path,
        )
        return git("rev-parse", "HEAD")
      }
      const base = commit("packages/core/package.json", '{"version":"4.0.2"}')
      const merge = commit("packages/core/package.json", '{"version":"5.0.0"}')
      const publish = commit(".github/workflows/ci.yml", "# CI fix\n")
      const releasePr = {
        merged_at: "2026-10-11T00:00:00Z",
        merge_commit_sha: merge,
        base: { ref: "main", sha: base, repo: { full_name: "nifrajs/nifra" } },
        head: { ref: "release/v5.0.0", sha: merge, repo: { full_name: "nifrajs/nifra" } },
      }
      const releaseCheck = {
        name: "release-verification",
        app: { slug: "github-actions" },
        head_sha: merge,
        conclusion: "success",
      }
      const dispatchRun = {
        id: 123,
        event: "push",
        head_branch: "main",
        head_repository: { full_name: "nifrajs/nifra" },
        path: ".github/workflows/ci.yml",
        conclusion: "success",
        head_sha: publish,
      }
      const runWithSha = (sha: string) => JSON.stringify({ ...dispatchRun, head_sha: sha })
      const PATH = fakeBin(dir, {
        gh: [
          "#!/bin/sh",
          'case "$*" in',
          '  *"/compare/"*) echo "$ON_MAIN" ;;',
          '  *"/actions/runs/"*) echo "$DISPATCH_CI_RUN_JSON" ;;',
          '  *"/actions/runs?"*) case "$*" in',
          '    *"head_sha=$EXPECTED_CI_SHA&"*) echo "$CI_GREEN" ;;',
          "    *) echo false ;;",
          "  esac ;;",
          '  *"/pulls"*) echo "$PR_JSON" ;;',
          '  *"/check-runs"*) echo "$CHECK_JSON" ;;',
          "  *) exit 1 ;;",
          "esac",
          "",
        ].join("\n"),
      })
      const run = (overrides: Record<string, string> = {}) => {
        const output = join(dir, "outputs")
        rmSync(output, { force: true })
        const result = Bun.spawnSync(
          ["bash", "-c", releaseStep("prove-release", "Prove this is a merged release PR")],
          {
            cwd: dir,
            env: {
              PATH,
              GH_TOKEN: "test",
              REPOSITORY: "nifrajs/nifra",
              EVENT_NAME: "workflow_dispatch",
              MERGE_SHA: merge,
              DISPATCH_CI_RUN_ID: "123",
              DISPATCH_CI_RUN_JSON: JSON.stringify(dispatchRun),
              EXPECTED_CI_SHA: publish,
              GITHUB_OUTPUT: output,
              ON_MAIN: "ahead",
              CI_GREEN: "true",
              PR_JSON: JSON.stringify([releasePr]),
              CHECK_JSON: JSON.stringify({ check_runs: [releaseCheck] }),
              ...overrides,
            },
          },
        )
        return {
          exitCode: result.exitCode,
          outputs: Bun.file(output).size ? readFileSync(output, "utf8") : "",
          error: result.stderr.toString(),
        }
      }
      const recovered = run()
      expect(recovered.exitCode).toBe(0)
      expect(recovered.outputs).toContain(`publish_sha=${publish}`)
      expect(recovered.outputs).toContain(`merge_sha=${merge}`)
      expect(recovered.outputs).toContain(`release_base_sha=${base}`)
      expect(run({ CI_GREEN: "false" }).exitCode).toBe(1)
      expect(run({ ON_MAIN: "diverged" }).exitCode).toBe(1)
      expect(run({ DISPATCH_CI_RUN_ID: "main" }).exitCode).toBe(1)
      expect(
        run({ DISPATCH_CI_RUN_JSON: JSON.stringify({ ...dispatchRun, event: "pull_request" }) })
          .exitCode,
      ).toBe(1)
      expect(run({ MERGE_SHA: "main" }).exitCode).toBe(1)
      expect(run({ CHECK_JSON: '{"check_runs":[]}' }).exitCode).toBe(1)
      expect(run({ PR_JSON: "[]" }).exitCode).toBe(1)
      expect(
        run({ PR_JSON: JSON.stringify([{ ...releasePr, merge_commit_sha: publish }]) }).exitCode,
      ).toBe(1)
      expect(run({ PR_JSON: JSON.stringify([{ ...releasePr, merged_at: null }]) }).exitCode).toBe(1)
      expect(
        run({
          PR_JSON: JSON.stringify([{ ...releasePr, base: { ...releasePr.base, ref: "other" } }]),
        }).exitCode,
      ).toBe(1)
      expect(
        run({
          PR_JSON: JSON.stringify([
            { ...releasePr, head: { ...releasePr.head, ref: "codex/fix" } },
          ]),
        }).exitCode,
      ).toBe(1)
      expect(
        run({
          PR_JSON: JSON.stringify([
            { ...releasePr, head: { ...releasePr.head, repo: { full_name: "fork/nifra" } } },
          ]),
        }).exitCode,
      ).toBe(1)
      for (const check of [
        { ...releaseCheck, conclusion: "failure" },
        { ...releaseCheck, head_sha: publish },
        { ...releaseCheck, app: { slug: "other-app" } },
      ])
        expect(run({ CHECK_JSON: JSON.stringify({ check_runs: [check] }) }).exitCode).toBe(1)

      // The normal retry still requires green CI on the original merge.
      expect(run({ DISPATCH_CI_RUN_ID: "", EXPECTED_CI_SHA: merge }).exitCode).toBe(0)
      // Automatic runs cannot turn a CI-fix PR into authorization to publish.
      const ordinary = run({ EVENT_NAME: "workflow_run", DISPATCH_CI_RUN_ID: "", PR_JSON: "[]" })
      expect(ordinary.exitCode).toBe(0)
      expect(ordinary.outputs).toBe("is_release=false\n")

      for (const path of [
        "packages/core/package.json",
        "packages/core/CHANGELOG.md",
        ".changeset/pending.md",
        "bun.lock",
        "package.json",
        "internal/tool/package.json",
        "packages/core/src/server.ts",
        "scripts/build.ts",
        ".github/workflows/release.yml",
      ]) {
        git("reset", "--hard", publish)
        const drift = commit(path, "changed release metadata\n")
        expect(
          run({ DISPATCH_CI_RUN_JSON: runWithSha(drift), EXPECTED_CI_SHA: drift }).exitCode,
        ).toBe(1)
      }
      git("checkout", "-q", "-b", "diverged", base)
      const unrelated = commit("unrelated.txt", "not descended from the release\n")
      expect(
        run({ DISPATCH_CI_RUN_JSON: runWithSha(unrelated), EXPECTED_CI_SHA: unrelated }).exitCode,
      ).toBe(1)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  },
  // Dozens of git and bash spawns: past the 5 s default on a loaded host, with nothing wrong.
  30_000,
)

test("a published version gets its GitHub release from the only job that may write", () => {
  const jobs = workflowJobs("release.yml")
  const release = jobs["github-release"]
  expect(release?.needs).toEqual(["prove-release", "publish"])
  expect(release?.permissions).toEqual({ contents: "write" })
  expect(
    Object.entries(jobs)
      .filter(([, job]) => job?.permissions?.contents === "write")
      .map(([id]) => id),
  ).toEqual(["github-release"])
  expectValidatedReleaseCheckout(release)
  expect(release?.steps?.filter((step) => step.run?.includes("install"))).toEqual([])
  expect(release?.steps?.find((step) => step.name === GITHUB_RELEASE)?.env?.MERGE_SHA).toBe(
    `\${{ needs.prove-release.outputs.publish_sha }}`,
  )
})

test.skipIf(process.platform === "win32")(
  "the release step creates the version's release once, at the merge, from its notes",
  () => {
    const step = releaseStep("github-release", GITHUB_RELEASE)
    expect(step).not.toBe("")
    const root = fileURLToPath(new URL("..", import.meta.url))
    const { version } = JSON.parse(readFileSync(join(root, "packages/core/package.json"), "utf8"))
    const dir = mkdtempSync(join(tmpdir(), "release-github-"))
    try {
      const log = join(dir, "gh.log")
      const PATH = fakeBin(dir, {
        gh: `#!/bin/sh\necho "$*" >> "${log}"\nif [ "$1 $2" = "release view" ]; then exit "$VIEW_EXIT"; fi\n`,
      })
      const sha = "a".repeat(40)
      const run = (viewExit: string) =>
        Bun.spawnSync(["bash", "-c", step], {
          cwd: root,
          env: {
            HOME: dir,
            PATH,
            GH_TOKEN: "test",
            MERGE_SHA: sha,
            REPOSITORY: "nifrajs/nifra",
            RUNNER_TEMP: dir,
            VIEW_EXIT: viewExit,
          },
        })
      // A rerun finds the release a first run made and leaves it alone.
      expect(run("0").exitCode).toBe(0)
      expect(readFileSync(log, "utf8")).not.toContain("release create")
      expect(run("1").exitCode).toBe(0)
      const notes = join(dir, "release-notes.md")
      expect(readFileSync(log, "utf8").trim().split("\n").at(-1)).toBe(
        `release create v${version} --repo nifrajs/nifra --target ${sha} --title v${version} --notes-file ${notes}`,
      )
      expect(readFileSync(notes, "utf8")).toStartWith(
        `All public packages are released together at ${version}.`,
      )
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  },
)

test("what npm serves is read back after the publish, without installing anything", () => {
  const job = workflowJobs("release.yml")["verify-published"]
  expect(job?.needs).toEqual(["prove-release", "publish"])
  expect(job?.permissions).toEqual({ contents: "read" })
  expect(job?.steps?.filter((step) => step.run?.includes("install"))).toEqual([])
  expectValidatedReleaseCheckout(job)
  expect(job?.steps?.at(-1)?.run).toBe("bun scripts/verify-published.ts --wait 900")
})

describe("packages npm has never seen", () => {
  test("a package the registry answers 404 for is named, sorted, and the rest pass", async () => {
    const onNpm = new Set(["@nifrajs/core", "@nifrajs/web"])
    const missing = await packagesMissingFromRegistry(
      ["@nifrajs/utils", "@nifrajs/core", "@nifrajs/node-uws", "@nifrajs/web"],
      async (name) => onNpm.has(name),
    )
    expect(missing).toEqual(["@nifrajs/node-uws", "@nifrajs/utils"])
    expect(await packagesMissingFromRegistry(["@nifrajs/core"], async () => true)).toEqual([])
  })

  test("the registry lookup escapes the scope, reads 200 and 404, and retries anything else", async () => {
    const urls: string[] = []
    const answers = [503, 200]
    const flaky = async (url: string) => {
      urls.push(url)
      return { status: answers.shift() ?? 200 }
    }
    expect(await registryHasPackage("@nifrajs/utils", flaky)).toBe(true)
    expect(urls).toEqual([
      "https://registry.npmjs.org/@nifrajs%2futils",
      "https://registry.npmjs.org/@nifrajs%2futils",
    ])
    expect(await registryHasPackage("@nifrajs/x", async () => ({ status: 404 }))).toBe(false)
    await expect(registryHasPackage("@nifrajs/x", async () => ({ status: 500 }))).rejects.toThrow(
      "npm answered 500 for @nifrajs/x",
    )
  })
})
