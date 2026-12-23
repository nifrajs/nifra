import type { MetaArgs } from "@nifrajs/web"
import { rawHref } from "@nifrajs/web-react/router"
import type { ChangeKind, Release } from "../../../shared/data/releases"
import { breadcrumbs, FEED_LINK, pageMeta } from "../../../shared/meta"

interface Neighbour {
  readonly version: string
  readonly slug: string
}

interface Data {
  readonly release: Release
  readonly newer?: Neighbour
  readonly older?: Neighbour
}

const HEADINGS: readonly (readonly [ChangeKind, string])[] = [
  ["major", "Breaking changes"],
  ["minor", "New"],
  ["patch", "Fixes and improvements"],
]

export function meta({ data, params }: MetaArgs<Data>) {
  const { version, date, summary } = data.release
  const path = `/blog/releases/${params.version}`
  return pageMeta(`Nifra ${version} - release notes`, summary, path, {
    ogType: "article",
    meta: [{ property: "article:published_time", content: date }],
    link: [FEED_LINK],
    structuredData: [
      {
        "@context": "https://schema.org",
        "@type": "BlogPosting",
        headline: `Nifra ${version}`,
        description: summary,
        datePublished: date,
        url: `https://nifra.dev${path}`,
        author: { "@type": "Organization", name: "Nifra", url: "https://nifra.dev" },
      },
      breadcrumbs([
        { name: "Blog", path: "/blog" },
        { name: "Releases", path: "/blog/releases" },
        { name: version, path },
      ]),
    ],
  })
}

export default function ReleasePost(props: { data: Data }) {
  const { release, newer, older } = props.data
  const sections = HEADINGS.map(([kind, heading]) => ({
    kind,
    heading,
    changes: release.changes.filter((change) => change.kind === kind),
  })).filter((section) => section.changes.length > 0)
  const packages = new Set(release.changes.flatMap((change) => change.packages)).size
  return (
    <article className="prose">
      <header className="blog-hero">
        <p className="blog-meta">
          <a href={rawHref("/blog/releases")}>Releases</a>
          <time dateTime={release.date}>{release.date}</time>
        </p>
        <h1>Nifra {release.version}</h1>
        <p>{release.summary}</p>
        <ul className="release-stats">
          {sections.map(({ kind, heading, changes }) => (
            <li key={kind}>
              <a href={`#${kind}`}>
                <strong>{changes.length}</strong>
                {heading}
              </a>
            </li>
          ))}
          <li>
            <span>
              <strong>{packages}</strong>
              {packages === 1 ? "Package" : "Packages"}
            </span>
          </li>
        </ul>
      </header>

      {sections.map(({ kind, heading, changes }) => (
        <section key={kind} id={kind} className={`release-kind ${kind}`}>
          <h2>{heading}</h2>
          {changes.map((change) => (
            <div className="release-change" key={change.html}>
              {/* biome-ignore lint/security/noDangerouslySetInnerHtml: generated from our CHANGELOGs with raw HTML escaped. */}
              <div dangerouslySetInnerHTML={{ __html: change.html }} />
              <div className="release-packages">
                {change.packages.map((name) => (
                  <span key={name}>{name}</span>
                ))}
              </div>
            </div>
          ))}
        </section>
      ))}

      <nav className="release-nav" aria-label="Other releases">
        {older !== undefined && (
          <a href={rawHref(`/blog/releases/${older.slug}`)}>← {older.version}</a>
        )}
        {newer !== undefined && (
          <a href={rawHref(`/blog/releases/${newer.slug}`)}>{newer.version} →</a>
        )}
      </nav>
    </article>
  )
}
