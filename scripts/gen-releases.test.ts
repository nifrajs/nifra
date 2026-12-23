import { describe, expect, test } from "bun:test"
import { changesOf, publishedChangelogs, readReleases, releasesFrom } from "./gen-releases.ts"

const log = (body: string) => `# pkg\n\n## 2.0.0\n\n${body}\n`

describe("release posts", () => {
  test("an entry several packages carry is listed once, without hashes or dependency bumps", () => {
    const changes = changesOf("2.0.0", [
      {
        name: "@nifrajs/web",
        changelog: log("### Minor Changes\n\n- abc1234: Add a thing.\n\n  More on it."),
      },
      {
        name: "@nifrajs/core",
        changelog: log(
          "### Minor Changes\n\n- abc1234: Add a thing.\n\n  More on it.\n\n### Patch Changes\n\n- Updated dependencies [abc1234]\n  - @nifrajs/kit@2.0.0",
        ),
      },
    ])
    expect(changes).toStrictEqual([
      {
        kind: "minor",
        packages: ["@nifrajs/core", "@nifrajs/web"],
        markdown: "Add a thing.\n\nMore on it.",
      },
    ])
  })

  test("raw HTML in an entry is rendered as text", () => {
    const [release] = releasesFrom(
      [{ name: "a", changelog: log("### Patch Changes\n\n- Escape <script>alert(1)</script>.") }],
      () => "2026-01-01",
    )
    expect(release?.changes[0]?.html).not.toContain("<script>")
  })

  test("releases.json is what the CHANGELOGs generate", () => {
    const committed = readReleases()
    const dates = new Map(committed.map((release) => [release.version, release.date]))
    expect(
      releasesFrom(publishedChangelogs(), (version) => dates.get(version) ?? ""),
      "stale: run `bun scripts/gen-releases.ts`",
    ).toStrictEqual(committed)
  })
})
