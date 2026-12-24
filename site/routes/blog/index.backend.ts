import { t } from "@nifrajs/schema"
import { RELEASES, releaseSlug } from "../../shared/data/releases"
import { releaseCard } from "../../shared/release-schema"

export const hydrate = false
export const loaderOutput = t.object({ releases: t.array(releaseCard) })

export function loader() {
  return {
    releases: RELEASES.slice(0, 3).map(({ version, date, summary, changes }) => ({
      version,
      date,
      summary,
      slug: releaseSlug(version),
      count: changes.length,
    })),
  }
}
