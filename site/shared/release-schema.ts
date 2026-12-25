import { t } from "@nifrajs/schema"

/** One release as a list shows it. A loader sends only what its output schema declares. */
export const releaseCard = t.object({
  version: t.string(),
  date: t.string(),
  summary: t.string(),
  slug: t.string(),
  count: t.number(),
})
