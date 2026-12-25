import { rawHref } from "@nifrajs/web-react/router"
import { BlogTabs, type ReleaseCard, ReleaseCards } from "../../shared/blog"
import { POSTS } from "../../shared/data/posts"
import { breadcrumbs, FEED_LINK, pageMeta } from "../../shared/meta"

export const meta = pageMeta(
  "Nifra - Blog",
  "Engineering notes from building Nifra: agent-native framework design, SSR performance, and honest benchmarking.",
  "/blog",
  {
    link: [FEED_LINK],
    structuredData: [
      // A `Blog` with its posts inline: the index is how a crawler discovers all nine URLs and their
      // dates in one fetch, independent of whether it follows the links.
      {
        "@context": "https://schema.org",
        "@type": "Blog",
        name: "Nifra Blog",
        description: "Engineering notes from building Nifra.",
        url: "https://nifra.dev/blog",
        blogPost: POSTS.map((post) => ({
          "@type": "BlogPosting",
          headline: post.title,
          description: post.summary,
          datePublished: post.date,
          url: `https://nifra.dev/blog/${post.slug}`,
        })),
      },
      breadcrumbs([{ name: "Blog", path: "/blog" }]),
    ],
  },
)

export default function BlogIndex(props: { data: { releases: readonly ReleaseCard[] } }) {
  return (
    <>
      <header className="blog-hero">
        <h1>Blog</h1>
        <p>
          Engineering notes from building Nifra. <a href={rawHref("/rss.xml")}>RSS</a>
        </p>
        <BlogTabs current="/blog" />
      </header>

      <h2 className="blog-section">Latest releases</h2>
      <ReleaseCards releases={props.data.releases} />

      <h2 className="blog-section">Articles</h2>
      <ul className="blog-list">
        {POSTS.map((post) => (
          <li key={post.slug}>
            <a className="blog-card" href={rawHref(`/blog/${post.slug}`)}>
              {/* `<time dateTime>` rather than a bare string: the visible date and the machine-readable
                  one stay the same value, so the index agrees with each post's JSON-LD. */}
              <span className="blog-meta">
                <time dateTime={post.date}>{post.date}</time>
              </span>
              <strong>{post.title}</strong>
              <p>{post.summary}</p>
            </a>
          </li>
        ))}
      </ul>
    </>
  )
}
