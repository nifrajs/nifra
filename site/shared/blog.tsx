import { rawHref } from "@nifrajs/web-react/router"

export interface ReleaseCard {
  readonly version: string
  readonly date: string
  readonly summary: string
  readonly slug: string
  readonly count: number
}

const TABS = [
  ["/blog", "Articles"],
  ["/blog/releases", "Releases"],
] as const

export function BlogTabs(props: { current: "/blog" | "/blog/releases" }) {
  return (
    <nav className="blog-tabs" aria-label="Blog sections">
      {TABS.map(([path, label]) => (
        <a
          key={path}
          href={rawHref(path)}
          aria-current={props.current === path ? "page" : undefined}
        >
          {label}
        </a>
      ))}
    </nav>
  )
}

export function ReleaseCards(props: { releases: readonly ReleaseCard[] }) {
  return (
    <ul className="blog-list releases">
      {props.releases.map((release) => (
        <li key={release.version}>
          <a className="blog-card" href={rawHref(`/blog/releases/${release.slug}`)}>
            <span className="blog-meta">
              <time dateTime={release.date}>{release.date}</time>
              <span className="blog-pill">
                {release.count} {release.count === 1 ? "change" : "changes"}
              </span>
            </span>
            <strong>Nifra {release.version}</strong>
            <p>{release.summary}</p>
          </a>
        </li>
      ))}
    </ul>
  )
}

/** Releases under one heading per major series, newest series first. */
export function ReleaseSeries(props: { releases: readonly ReleaseCard[] }) {
  const series = Map.groupBy(props.releases, ({ version }) =>
    version.slice(0, version.indexOf(".")),
  )
  return (
    <>
      {[...series].map(([major, releases]) => (
        <section key={major} id={`v${major}`}>
          <h2 className="blog-section">
            {major}.x <span>{releases.length} releases</span>
          </h2>
          <ReleaseCards releases={releases} />
        </section>
      ))}
    </>
  )
}
