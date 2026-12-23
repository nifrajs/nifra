import { rawHref } from "@nifrajs/web-react/router"
import { BlogTabs, type ReleaseCard, ReleaseSeries } from "../../../shared/blog"
import { breadcrumbs, FEED_LINK, pageMeta } from "../../../shared/meta"

export const meta = pageMeta(
  "Nifra - Release notes",
  "Every Nifra release: what is new, what changed and what was fixed, package by package.",
  "/blog/releases",
  {
    link: [FEED_LINK],
    structuredData: [
      breadcrumbs([
        { name: "Blog", path: "/blog" },
        { name: "Releases", path: "/blog/releases" },
      ]),
    ],
  },
)

export default function Releases(props: { data: { releases: readonly ReleaseCard[] } }) {
  return (
    <>
      <header className="blog-hero">
        <h1>Releases</h1>
        <p>
          Every Nifra release, newest first. <a href={rawHref("/rss.xml")}>RSS</a>
        </p>
        <BlogTabs current="/blog/releases" />
      </header>
      <ReleaseSeries releases={props.data.releases} />
    </>
  )
}
