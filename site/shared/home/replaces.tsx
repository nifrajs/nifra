import { href } from "@nifrajs/web-react/router"

// One honest row per shipped capability - the stack you'd otherwise assemble vs the package that
// covers it. No overselling: rows only exist where the Nifra package genuinely does that job.
const REPLACE_GROUPS: ReadonlyArray<{
  title: string
  rows: ReadonlyArray<readonly [string, string]>
}> = [
  {
    title: "API & server",
    rows: [
      ["express / fastify / hono", "@nifrajs/core"],
      ["helmet + cors + express-rate-limit", "@nifrajs/middleware"],
      ["swagger-jsdoc", "@nifrajs/schema/openapi"],
    ],
  },
  {
    title: "Typed client & data",
    rows: [
      ["tRPC / OpenAPI client codegen", "@nifrajs/client"],
      ["TanStack Query (loader cache + mutations)", "@nifrajs/web"],
      ["socket.io + refetch glue (live page data)", "@nifrajs/web/live"],
    ],
  },
  {
    title: "Background work",
    rows: [
      ["BullMQ (single-node jobs)", "@nifrajs/jobs"],
      ["node-cron", "@nifrajs/cron"],
    ],
  },
  {
    title: "Files & media",
    rows: [
      ["multer", "@nifrajs/uploads"],
      ["flydrive (fs + R2 blob storage)", "@nifrajs/storage"],
      ["sharp + srcset glue (responsive images)", "@nifrajs/image"],
    ],
  },
  {
    title: "App services",
    rows: [
      ["dotenv + envalid", "@nifrajs/env"],
      ["keyv / node-cache", "@nifrajs/cache"],
      ["i18next (locale + ICU formatting)", "@nifrajs/i18n"],
      ["contentlayer", "@nifrajs/content"],
    ],
  },
  {
    title: "Testing & mocks",
    rows: [
      ["supertest", "@nifrajs/testing"],
      ["json-server (contract mocks)", "@nifrajs/mock"],
    ],
  },
]

export function Replaces() {
  return (
    <section id="sec-replaces" className="home-section" aria-labelledby="sec-replaces-title">
      <div className="home-head">
        <p className="kicker">One typed stack</p>
        <h2 id="sec-replaces-title">One framework in place of a stack you wire together.</h2>
        <p>
          Keep the pieces your app needs. Nifra&apos;s optional packages cover the glue between your
          API, UI, jobs, files, and tests.
        </p>
      </div>
      <div className="replace-groups">
        {REPLACE_GROUPS.map((group) => (
          <div key={group.title} className="replace-cat">
            <h3 className="replace-cat-head">{group.title}</h3>
            {group.rows.map(([old, pkg]) => (
              <div key={old} className="replace-row">
                <span className="replace-old">{old}</span>
                <span className="replace-arrow" aria-hidden="true">
                  →
                </span>
                <code className="replace-pkg">{pkg}</code>
              </div>
            ))}
          </div>
        ))}
      </div>
      <a className="home-link" href={href({ to: "/docs/integrations" })}>
        Browse every package
      </a>
    </section>
  )
}
