import { href } from "@nifrajs/web-react/router"
import { CodeBlock } from "../shared/highlight"
import { FrameworkSwitcher } from "../shared/home/frameworks"
import { Hero } from "../shared/home/hero"
import { InstallWidget } from "../shared/home/install"
import { Performance } from "../shared/home/performance"
import { Proof } from "../shared/home/proof"
import { Replaces } from "../shared/home/replaces"
import { homeStyles } from "../shared/home/styles"
import { Walkthrough } from "../shared/home/walkthrough"
import { pageMeta, softwareApplication } from "../shared/meta"

export const meta = pageMeta(
  "Nifra - Full-stack TypeScript framework",
  "Build typed APIs and server-rendered apps with Nifra. Infer your client from server routes, connect coding agents through MCP, and run on Bun, Node.js, Deno, or the edge.",
  "/",
  // The one page that describes the project rather than a document, so the SoftwareApplication and
  // the site-wide Organization record both live here and nowhere else.
  {
    structuredData: [
      softwareApplication(),
      {
        "@context": "https://schema.org",
        "@type": "Organization",
        name: "Nifra",
        url: "https://nifra.dev",
        logo: "https://nifra.dev/assets/logo-mark.png",
        sameAs: ["https://github.com/nifrajs/nifra", "https://www.npmjs.com/org/nifrajs"],
        contactPoint: {
          "@type": "ContactPoint",
          contactType: "technical support",
          url: "https://nifra.dev/contact",
        },
      },
    ],
  },
)

const GUIDES = [
  {
    title: "Server components",
    to: "/docs/server-components",
    icon: "M3 3h18v7H3zM3 14h18v7H3zM6 6.5h2M6 17.5h2",
    body: "Render views on the server and hydrate just the interactive parts.",
  },
  {
    title: "Partial prerendering",
    to: "/docs/partial-prerendering",
    icon: "M3 3h18v18H3zM3 9h18M9 9v12M12 15h6m-3-3v6",
    body: "Serve a static shell immediately and stream in request-specific content.",
  },
  {
    title: "Live data",
    to: "/docs/live",
    icon: "M2 12h5l3-8 4 16 3-8h5",
    body: "Refresh page data when the records behind it change.",
  },
  {
    title: "Edge bindings",
    to: "/docs/edge",
    icon: "M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20M2 12h20M12 2q-9 10 0 20 9-10 0-20",
    body: "Use typed storage and database bindings in route handlers.",
  },
  {
    title: "Testing",
    to: "/docs/testing",
    icon: "M8 3h8M10 3v7l-6 10h16l-6-10V3M8 14h8",
    body: "Exercise your routes in process without opening a network port.",
  },
  {
    title: "Deployment",
    to: "/docs/deployment",
    icon: "M12 16V3m-6 6 6-6 6 6M3 15v6h18v-6",
    body: "Package the same application for a server, a worker, or a static host.",
  },
] as const

const BACKEND_CODE = `import { server } from "@nifrajs/core/server"
import { t } from "@nifrajs/schema"

const body = t.object({ name: t.string() })

export const app = server()
  .post("/users", { body }, (c) => ({
    id: crypto.randomUUID(),
    name: c.body.name,
  }))`

const CLIENT_CODE = `import { client } from "@nifrajs/client"
import type { app } from "./server"

const api = client<typeof app>("")
const res = await api.users.post({ name: "Ada" })

if (res.ok && "id" in res.data) {
  console.log(res.data.id)
  console.log(res.data.name)
}`

const ASSURE_CODE = `// nifra.assurance.ts - security posture as policy, not convention
import {
  defineAssuranceConfig,
  NIFRA_ASSURANCE,
} from "@nifrajs/core/assurance"
import { backend } from "./backend/app"

export default defineAssuranceConfig({
  source: backend,
  capabilities: {
    definitions: [{ id: "db.write", zone: "domain", access: "write" }],
    provenance: {
      // Classification needs a capability definition and static
      // provenance coverage for the effect it protects.
      imports: [{ specifier: "./db/write.ts", capabilities: ["db.write"] }],
      forbiddenImports: [],
    },
  },
  policy: {
    rules: [
      {
        // Every domain write must prove authentication.
        name: "authenticated-write",
        match: { access: "write", zone: "domain" },
        require: [NIFRA_ASSURANCE.AUTHENTICATED],
      },
    ],
  },
})

// $ nifra assure
// ✖ POST /notes (authenticated-write) is missing nifra.authenticated`

// Runtime targets - the same app ships everywhere via Web-standard fetch.
const RUNTIME_CARDS = [
  { name: "Bun", deploy: "export default { fetch: app.fetch }" },
  { name: "Node", deploy: "serve(app, { port: 3000 })" },
  { name: "Deno", deploy: "serve(app, { port: 3000 })" },
  { name: "Cloudflare", deploy: "export default toFetchHandler(app)" },
  { name: "Vercel", deploy: "export default toFetchHandler(app)" },
] as const

const GATES = [
  {
    command: "nifra check",
    body: "Find type errors, API contract changes, and backend imports in browser code.",
  },
  {
    command: "nifra assure",
    body: "Check each route against your policy and list missing evidence.",
  },
  {
    command: "nifra levels",
    body: "See which checks cover your app, from typed routes to locked capabilities.",
  },
] as const

const MORE_LINKS = [
  { href: "/docs/types-first", label: "Types-first guide" },
  { href: "/docs/security", label: "Security model" },
  { href: "/benchmarks", label: "Benchmarks and method" },
  { href: "/docs/webmcp", label: "WebMCP" },
  { href: "/compare", label: "Compare" },
] as const

export default function Home() {
  return (
    <>
      <style>{homeStyles}</style>
      <Hero />
      <Proof />
      <Replaces />
      <section id="sec-client" className="home-section">
        <div className="home-head">
          <p className="kicker">End-to-end types</p>
          <h2>One route. Both sides.</h2>
          <p>
            Define the request body on the server. TypeScript infers the client call and its
            response from the same route, with no code generation.
          </p>
        </div>
        <div className="home-duo">
          <CodeBlock code={BACKEND_CODE} lang="ts" filename="server.ts" />
          <CodeBlock code={CLIENT_CODE} lang="ts" filename="client.ts" />
        </div>
      </section>

      <section id="sec-agent" className="home-section home-split">
        <div className="home-copy">
          <p className="kicker">Coding agents</p>
          <h2>Give your agent the live route table.</h2>
          <p>
            Connect Claude Code, Cursor, or another MCP client to your app. Your agent can inspect
            schemas, scaffold routes, and run the same checks as CI.
          </p>
          <p>
            Step through a field rename to see how Nifra flags a broken client and a missing
            authentication check.
          </p>
          <InstallWidget
            command="claude mcp add nifra -- bunx @nifrajs/cli mcp"
            label="Copy the MCP setup command"
          />
          <div className="home-band-links">
            <a href={href({ to: "/docs/agents" })}>Agent guide</a>
            <a href={href({ to: "/docs/webmcp" })}>WebMCP</a>
          </div>
        </div>
        <Walkthrough />
      </section>
      <section id="sec-video" className="home-section">
        <div className="home-head">
          <p className="kicker">nifra check</p>
          <h2>Watch it catch a broken change.</h2>
          <p>
            An agent's edit fails <code>nifra check</code>, then <code>nifra assure</code>, then
            passes both.
          </p>
        </div>
        <figure className="home-film">
          {/* biome-ignore lint/a11y/useMediaCaption: a silent recording, so there is no audio to caption; the label and the figcaption describe it. */}
          <video
            controls
            preload="none"
            playsInline
            poster="/assets/media/agent-gate.jpg"
            width={1280}
            height={840}
            aria-label="Terminal recording: an agent's change fails nifra check, then nifra assure, then passes both"
          >
            <source src="/assets/media/agent-gate.mp4" type="video/mp4" />
          </video>
          <figcaption>
            A 60-second terminal recording against a real app. The agent's edits are replayed from
            commits with the original CLI output.
          </figcaption>
        </figure>
      </section>

      <section id="sec-assure" className="home-section home-split">
        <div className="home-copy">
          <p className="kicker">Route assurance</p>
          <h2>Check access rules at build time.</h2>
          <p>
            Require authentication for every database write. When a route lacks the required
            middleware, <code>nifra assure</code> identifies the route and the rule it broke.
          </p>
        </div>

        <div>
          <ul className="home-list">
            {GATES.map((gate) => (
              <li key={gate.command}>
                <code>{gate.command}</code>
                <span>{gate.body}</span>
              </li>
            ))}
          </ul>
          <CodeBlock code={ASSURE_CODE} lang="ts" filename="nifra.assurance.ts" />
        </div>
      </section>
      <section id="sec-runtime" className="home-section home-split">
        <div className="home-copy">
          <p className="kicker">Portability</p>
          <h2>Choose your UI and runtime.</h2>
          <p>
            Use the same loaders, actions, streaming, and islands with React, Solid, Vue, Preact, or
            Svelte. Choose a deployment adapter when you're ready to ship.
          </p>
          <ul className="home-runtimes">
            {RUNTIME_CARDS.map((runtime) => (
              <li key={runtime.name}>
                <strong>{runtime.name}</strong>
                <div>
                  <code>{runtime.deploy}</code>
                </div>
              </li>
            ))}
          </ul>
          <a className="home-link" href={href({ to: "/frameworks" })}>
            See the five-framework demo
          </a>
        </div>
        <FrameworkSwitcher />
      </section>

      <Performance />
      <section id="sec-play" className="home-section">
        <div className="home-head">
          <p className="kicker">Playground</p>
          <h2>Run Nifra in your browser.</h2>
          <p>
            Edit a route, then press Run to see the response. The playground runs locally in this
            tab.
          </p>
        </div>
        <div className="home-play">
          <iframe src="/play?embed=1" title="Nifra playground" loading="lazy" />
        </div>
        <a className="home-link" href={href({ to: "/play" })}>
          Open the full playground
        </a>
      </section>
      <section id="sec-ecosystem" className="home-section">
        <div className="home-head">
          <p className="kicker">Ecosystem</p>
          <h2>Explore the framework.</h2>
        </div>
        <div className="guide-grid">
          {GUIDES.map((guide) => (
            <a key={guide.to} href={href({ to: guide.to })}>
              <svg
                width="26"
                height="26"
                viewBox="0 0 24 24"
                stroke="currentColor"
                fill="none"
                strokeWidth="1.6"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d={guide.icon} />
              </svg>
              <h3>
                {guide.title} <span aria-hidden="true">↗</span>
              </h3>
              <p>{guide.body}</p>
            </a>
          ))}
        </div>
        <a className="home-link" href={href({ to: "/docs/integrations" })}>
          Browse every package
        </a>
      </section>

      <section id="sec-cta" className="home-end">
        <div className="home-copy">
          <h2>Start with one route.</h2>
          <p>Create a Nifra project and make your first typed API call.</p>
          <div className="home-actions">
            <InstallWidget command="bun create nifra my-app" label="Copy the install command" />
            <a className="button primary" href={href({ to: "/docs" })}>
              Get started
            </a>
          </div>
        </div>
        <ul className="home-more">
          {MORE_LINKS.map((link) => (
            <li key={link.href}>
              <a href={link.href}>
                {link.label}
                <span aria-hidden="true">→</span>
              </a>
            </li>
          ))}
        </ul>
      </section>
    </>
  )
}
