import { t } from "@nifrajs/schema"
import { RELEASES, releaseBySlug, releaseSlug } from "../../../shared/data/releases"

export const hydrate = false

const neighbour = t.object({ version: t.string(), slug: t.string() })

export const loaderOutput = t.object({
  release: t.object({
    version: t.string(),
    date: t.string(),
    summary: t.string(),
    changes: t.array(
      t.object({ kind: t.string(), packages: t.array(t.string()), html: t.string() }),
    ),
  }),
  newer: t.optional(neighbour),
  older: t.optional(neighbour),
})

export function loader({ params }: { params: { version: string } }) {
  const release = releaseBySlug(params.version)
  if (release === undefined) throw new Response("", { status: 404 })
  const at = RELEASES.indexOf(release)
  const link = (key: "newer" | "older", index: number) => {
    const other = RELEASES[index]
    // An absent neighbour leaves the key out: the output guard refuses an explicit `undefined`.
    return other === undefined
      ? {}
      : { [key]: { version: other.version, slug: releaseSlug(other.version) } }
  }
  return { release, ...link("newer", at - 1), ...link("older", at + 1) }
}
