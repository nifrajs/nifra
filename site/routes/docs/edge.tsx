import { docsMeta } from "../../shared/meta"
import { CodeBlock } from "../../shared/highlight"
import { href } from "@nifrajs/web-react/router"

export const meta = docsMeta(
  "/docs/edge",
  "Nifra - Edge & bindings",
  "Typed platform bindings in Nifra: c.env, Platform<Env>, c.waitUntil, KV/D1 on the edge.",
)

const ENV = `// server<Env>() types the platform env end-to-end - c.env is your Env in every
// handler AND in derive/decorate middleware, with no cast.
interface Env { KV: KVNamespace; DB: D1Database }

const app = server<Env>()
  .get("/u/:id", async (c) => {
    const cached = await c.env.KV.get(c.params.id)   // c.env is typed Env
    return cached ?? "miss"
  })

export default { fetch: (req: Request, env: Env, ctx: ExecutionContext) =>
  app.fetch(req, { env, waitUntil: ctx.waitUntil.bind(ctx) }) }`

const WORKERS_ENV = `import { defineEnv, env as schemaEnv } from "@nifrajs/env"

// Select string bindings when the Workers env also contains KV/D1 objects.
type StringBindings = Record<string, string | undefined>

export default {
  fetch(_request: Request, bindings: StringBindings) {
    const config = defineEnv(
      { API_URL: schemaEnv.url(), API_TOKEN: schemaEnv.string() },
      { source: bindings },
    )
    return new Response(config.API_URL)
  },
}`

const WAIT = `// c.waitUntil keeps background work alive past the response (analytics, cache writes).
app.post("/event", (c) => {
  c.waitUntil(c.env.KV.put("last", Date.now().toString()))
  return { ok: true }   // returns immediately; the put finishes in the background
})`

const CRON = `// doc-check: skip - \`env.KV\` is typed by your app's \`Env\` (the ./app import), supplied by the reader.
import { toFetchHandler } from "@nifrajs/core/server"
import { app } from "./app"

// Export fetch + a cron handler. Wire the schedule in wrangler.toml: [triggers] crons = ["0 * * * *"]
export default toFetchHandler(app, {
  scheduled: (controller, { env, waitUntil }) =>
    waitUntil(env.KV.put("last-run", String(controller.scheduledTime))),
})`

export default function Edge() {
  return (
    <div className="prose">
      <h1 className="page">Edge &amp; bindings</h1>
      <p className="lead">
        On Cloudflare and other edge runtimes, your platform bindings (KV, D1, Durable Objects,
        secrets) reach handlers through a fully-typed <code>c.env</code>.
      </p>

      <h2>Typed c.env</h2>
      <p>
        <code>server&lt;Env&gt;()</code> threads your <code>Env</code> type through the whole app:{" "}
        <code>c.env</code> is <code>Env</code> in every handler <b>and</b> in{" "}
        <code>derive</code>/<code>decorate</code> middleware - read <code>c.env.KV</code> directly, no
        cast. <code>app.fetch(req, {"{ env }"})</code> / <code>toFetchHandler</code> type-check the
        bindings too. In <code>@nifrajs/web</code>, a route's loader/action gets the same typed{" "}
        <code>env</code>.
      </p>
      <CodeBlock code={ENV} />
      <p>
        For environment variables represented as strings, <code>@nifrajs/env</code> can validate the
        Workers binding object with <code>defineEnv(shape, {"{ source: bindings }"})</code>. If the
        platform env also contains KV, D1, or Durable Object bindings, select only the string keys
        into the source object; keep the full binding type on <code>server&lt;Env&gt;()</code> for{" "}
        <code>c.env</code>.
      </p>
      <CodeBlock code={WORKERS_ENV} lang="ts" />
      <p>
        Export through <code>toFetchHandler</code> rather than handing the app out directly. Besides{" "}
        <code>env</code> and <code>ctx.waitUntil</code>, it tells nifra the request came from the
        platform's own HTTP parser, which lets the{" "}
        <a href={href({ to: "/docs/security" })}>bounded-body cap</a> trust the declared{" "}
        <code>Content-Length</code> as a real transport frame instead of re-counting every JSON body.
        A bare <code>export default app</code> has no such signal and pays the extra pass unless you
        set <code>server({"{ trustBodyFraming: true }"})</code>.
      </p>

      <h2>Background work</h2>
      <p>
        <code>c.waitUntil(promise)</code> keeps work alive after the response is sent - cache writes,
        analytics, fan-out - without blocking the user. (Typing is not validation: platform bindings
        are trusted inputs; validate anything untrusted at the boundary.)
      </p>
      <CodeBlock code={WAIT} />

      <h2>Serverless Postgres on the edge</h2>
      <p>
        Edge runtimes cannot open raw TCP pools, so pair edge deployments with an HTTP/serverless
        driver like{" "}
        <a href="https://neon.com" rel="external">
          Neon
        </a>{" "}
        (<code>@neondatabase/serverless</code>). Scaffold it with{" "}
        <code>bun create nifra my-app --db drizzle-neon</code> and see{" "}
        <a href={`${href({ to: "/docs/database" })}#neon`}>Databases → Neon</a> for pooled vs direct
        URLs and Cloudflare Workers wiring.
      </p>

      <h2>Validation on the edge</h2>
      <p>
        Edge runtimes block dynamic code generation (<code>new Function</code>), which trips many
        schema libraries. Nifra's <code>t</code> handles it transparently: it compiles a fast
        validator on Bun and Node, and falls back to an eval-free checker on Cloudflare Workers,
        Vercel Edge, and Deno Deploy - <b>the same routes validate everywhere</b>, with no
        edge-specific schema module. Because core validates any{" "}
        <a href="https://standardschema.dev" rel="external">
          Standard Schema
        </a>
        , you can also bring Zod, Valibot, or ArkType (all eval-free) - only <code>t</code> also
        emits OpenAPI from the same definition.
      </p>
      <p>
        Size is the other edge axis. <code>t</code> is TypeBox-backed - it carries the whole JSON
        Schema type system - so a validated app on <code>t</code> is heavier than one on a lean
        validator. Validation is per route, so reach for <code>t</code> where you want the contract
        (OpenAPI/MCP for free) and Valibot where the Workers cold-start bundle is what matters: a
        minimal Valibot-validated Nifra app measures <b>about 38 KB gzipped</b>, against about 62 KB
        on <code>t</code> (<code>bun run bench:size</code>). Both are first-class, and you can mix
        them in one app.
      </p>

      <h2>Scheduled (cron)</h2>
      <p>
        Pass <code>scheduled</code> to <code>toFetchHandler</code> to also export a Workers cron
        handler for a <code>[triggers]</code> schedule. It gets the platform controller plus the same
        typed <code>env</code> and <code>waitUntil</code> as your request handlers.
      </p>
      <CodeBlock code={CRON} />
    </div>
  )
}
