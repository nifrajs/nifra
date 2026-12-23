/**
 * One blog post per release, from `releases.json`, which `scripts/gen-releases.ts` writes from the
 * package CHANGELOGs. Import from `.backend.ts` or scripts only: the data is every release's notes.
 */
import data from "./releases.json"

export type ChangeKind = "major" | "minor" | "patch"

export interface ReleaseChange {
  readonly kind: ChangeKind
  readonly packages: readonly string[]
  /** Rendered from the CHANGELOG markdown with raw HTML escaped. */
  readonly html: string
}

export interface Release {
  readonly version: string
  readonly date: string
  readonly summary: string
  readonly changes: readonly ReleaseChange[]
}

// biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: scripts/gen-releases.test.ts holds the file to what the generator writes, which is typed as Release[].
export const RELEASES = data as unknown as readonly Release[]

/** No dots: a static host reads `/x/5.20.0` as a request for a `.0` file. */
export const releaseSlug = (version: string): string => `v${version.replaceAll(".", "-")}`

export const releaseBySlug = (slug: string): Release | undefined =>
  RELEASES.find((release) => releaseSlug(release.version) === slug)
