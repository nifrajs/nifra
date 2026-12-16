import { CodeBlock } from "../../shared/highlight"
import { docsMeta } from "../../shared/meta"
import { href } from "@nifrajs/web-react/router"

export const meta = docsMeta(
  "/docs/security",
  "Nifra - security & hardening",
  "Bounded request bodies, JSON prototype-poisoning defense, magic-byte file-upload validation, constant-time webhook verification, security response headers, and idempotency-key replay - the hardening primitives every production app needs, built in.",
)

const RESPONSE_CONTRACT = `import { server } from "@nifrajs/core/server"
import { responseContract } from "@nifrajs/core/response-contract"
import { t } from "@nifrajs/schema"

const PublicUser = t.object({ id: t.string(), name: t.string() })

// "warn" logs and changes nothing; "enforce" makes the contract the upper bound too.
// Not installing the plugin is "off" - and keeps the lane out of your bundle entirely.
export const app = server().use(responseContract("enforce", { extra: "strip" })).get(
  "/me",
  { response: PublicUser },
  async () => {
    // Every column, including the ones the contract never declared.
    const user = { id: "u1", name: "Ada", email: "a@b.c", passwordHash: "..." }
    return user
  },
)

// off                          -> 200 {"id":"u1","name":"Ada","email":"a@b.c","passwordHash":"..."}
// enforce                      -> 500 {"ok":false,"error":"internal_error"}
//                                 (t.object is closed; the log names email and passwordHash)
// enforce, { extra: "strip" }  -> 200 {"id":"u1","name":"Ada"}`

const CONTRACT_REPORTS = `import { server } from "@nifrajs/core/server"
import { responseContract } from "@nifrajs/core/response-contract"

const counts = new Map<string, number>()

export const app = server().use(
  responseContract("enforce", {
    extra: "strip",
    // Every report, where the log speaks once per route. \`route\` is the pattern, so the keys stay bounded.
    onReport: ({ kind, method, route }) => {
      const key = \`\${kind} \${method} \${route}\`
      counts.set(key, (counts.get(key) ?? 0) + 1)
    },
  }),
)`

const BOUNDED = `import { server } from "@nifrajs/core/server"

const app = server()

// Every route is bounded, including raw-body / file / BYO-validation routes that
// read c.req directly. Raise the route cap when this endpoint needs more than the default:
app.post("/import", { bodyLimit: 5 * 1024 * 1024 }, async (c) => {
  const bytes = await c.req.arrayBuffer() // the direct read is capped at 5 MiB
  // An over-cap Content-Length is rejected BEFORE buffering; chunked bodies are
  // aborted mid-stream. Both answer a flat 413 through the request lifecycle.
  return { received: bytes.byteLength } // a returned object is serialized as JSON 200
})

app.post("/rpc", async (c) => {
  const body = await c.boundedJson<{ method: string }>() // default: the server's maxBodyBytes
  // …bad JSON → 400. Then validate \`body\` with your schema before trusting it.
  return { method: body.method }
})`

const PROTO = `import { server } from "@nifrajs/core/server"

// Default is "reject". A JSON body with an own \`__proto__\` key - or a \`constructor\`
// carrying a \`prototype\` - is the exact shape that turns a later innocent { ...body }
// merge or Object.assign into prototype pollution. It answers the SAME flat 400 as
// malformed JSON, so an attacker learns nothing from the response.
const app = server({ protoPoisoning: "reject" }) // "strip" | "ignore" also available

app.post("/profile", async (c) => {
  const body = await c.boundedJson<{ name: string }>() // and the schema-route path
  // Reached only for a clean payload. Under "strip" the offending keys are deleted and
  // the handler sees the cleaned object; under "ignore" the body passes through as-is.
  return { name: body.name }
})`

const SECURITY_HEADERS = `import { server } from "@nifrajs/core/server"
import { securityHeaders } from "@nifrajs/middleware"

// Always on (covering errors and 404s too): X-Content-Type-Options: nosniff,
// X-Frame-Options: DENY, Referrer-Policy: no-referrer. The rest are opt-in - each is a
// deliberate cross-origin decision, so nifra never turns them on behind your back:
const app = server().use(securityHeaders({
  crossOriginOpenerPolicy: "same-origin",      // isolate the browsing-context group
  crossOriginResourcePolicy: "same-origin",    // block cross-origin embedding of your responses
  crossOriginEmbedderPolicy: "require-corp",   // enable crossOriginIsolated (SharedArrayBuffer, …)
  permissionsPolicy: "camera=(), geolocation=()",
  contentSecurityPolicy: "default-src 'self'",
  hsts: { maxAge: 63072000, includeSubDomains: true, preload: true }, // opt in once HTTPS-only
}))`

const FORM = `import { server } from "@nifrajs/core/server"
import { t } from "@nifrajs/schema/form"

const app = server()

app.post(
  "/listings",
  {
    body: t.form(
      {
        title: t.string({ minLength: 1, maxLength: 120 }),
        price: t.integer({ minimum: 0 }), // form values arrive as text; "1200" becomes 1200
        cover: t.file({ maxBytes: 5_000_000, accept: ["image/png", "image/jpeg"] }),
        photos: t.array(t.file({ maxBytes: 5_000_000, accept: ["image/*"] }), { maxItems: 8 }),
        floorPlan: t.optional(t.file({ accept: ["application/pdf"] })),
      },
      { maxFiles: 10, maxFields: 20 },
    ),
    bodyLimit: 50_000_000, // the default body cap is 1 MB: raise it on the routes that take files
  },
  (c) => {
    const { title, cover, photos } = c.body // cover: File, photos: File[], floorPlan?: File
    // Name the stored object yourself. \`cover.name\` is whatever the client typed.
    const key = \`\${crypto.randomUUID()}.\${cover.type === "image/png" ? "png" : "jpg"}\`
    return { title, key, photos: photos.length }
  },
)`

const FORM_CLIENT = `// doc-check: skip - fragment: \`app\` is the server above; \`input\` is a file input on your page.
import { client } from "@nifrajs/client"

const api = client<typeof app>("https://api.example.com")
const files = [...(input.files ?? [])]

// A body that holds a File is sent as multipart/form-data. The call is typed like any other.
const { data, error } = await api.listings.post({
  title: "Two rooms by the park",
  price: 1200,
  cover: files[0],
  photos: files.slice(1),
})`

const FORM_BYO = `// doc-check: skip - fragment: \`app\` is your server; zod is your own dependency.
import { multipartBody } from "@nifrajs/core/multipart"
import { z } from "zod"

const Upload = z.object({ title: z.string(), attachment: z.instanceof(File) })

// Any Standard Schema can validate a form. \`multipartBody\` is what tells the route to read one.
app.post("/attachments", { body: multipartBody(Upload, { maxFiles: 1 }) }, (c) => c.body.title)`

const BODY_PARSER = `// doc-check: skip - fragment: \`app\` is your server; \`Pipeline\` is your schema; yaml is your own dependency.
import { bodyParser } from "@nifrajs/core/body-parser"
import { parse } from "yaml"

const utf8 = new TextDecoder("utf-8", { fatal: true })

app.post(
  "/pipelines",
  {
    body: bodyParser(Pipeline, {
      types: ["application/yaml"],
      // Handed the bytes, already within bodyLimit. Bound the decoder too: alias count, nesting.
      parse: (bytes) => parse(utf8.decode(bytes), { maxAliasCount: 0 }),
    }),
  },
  (c) => c.body.name, // validated by Pipeline, whatever format it arrived in
)`

const UPLOADS = `// doc-check: skip - fragment: \`app\`, \`save\`, \`id\`, and \`env\` are your application's.
import { validateUpload, signDownloadUrl } from "@nifrajs/uploads"

app.post(
  "/avatar",
  { bodyLimit: 2_100_000 }, // request cap includes multipart framing around a 2 MB file
  async (c) => {
    const form = await c.req.formData()
    const file = form.get("file")
    if (!(file instanceof Blob)) { c.set.status = 400; return { ok: false, error: "no_file" } }

    // Size cap + REAL type by magic bytes - a .exe renamed .png (or a spoofed
    // Content-Type) is caught, because the bytes win. An oversized Blob is rejected
    // by its .size BEFORE it's buffered into memory.
    const result = await validateUpload(file, {
      maxBytes: 2_000_000,
      accept: ["image/png", "image/jpeg"], // exact, or "image/*"
    })
    if (!result.ok) { c.set.status = 400; return { ok: false, error: result.reason } }
    //  reason: "too_large" | "empty" | "unrecognized" | "type_not_allowed"

    await save(result.bytes, \`\${id}.\${result.ext}\`) // result.mime / .ext are trustworthy

    // Hand back a short-TTL, tamper-evident URL (HMAC over path + expiry):
    const url = await signDownloadUrl(\`/files/\${id}\`, env.FILE_SECRET, { expiresInSeconds: 300 })
    return { ok: true, url } // a returned object is serialized as JSON 200
  },
)`

const STRIP = `// doc-check: skip - fragment: continues the upload handler above (\`result.bytes\`).
import { stripImageMetadata } from "@nifrajs/uploads"
import { bunImageBackend } from "@nifrajs/image/backends"

// Drop EXIF/GPS by re-encoding through any @nifrajs/image backend. @nifrajs/uploads keeps
// ZERO dependency on @nifrajs/image - the backend is passed in (structural type), so this
// also works with sharpImageBackend(sharp) on Node or wasmImageBackend(...) on the edge.
const clean = await stripImageMetadata(result.bytes, bunImageBackend())`

const WEBHOOK = `// doc-check: skip - fragment: \`app\`, \`env\`, \`StripeEvent\`, and the rotation keys are your application's.
import { verifyWebhook } from "@nifrajs/core/webhook"

app.post("/webhooks/stripe", async (c) => {
  // Reads the raw body BOUNDED (DoS guard), verifies the HMAC CONSTANT-TIME, and only
  // then returns the payload. Never JSON.parse a webhook before the signature checks out.
  const r = await verifyWebhook(c.req, env.STRIPE_WEBHOOK_SECRET, { provider: "stripe" })
  if (!r.ok) { c.set.status = 400; return { ok: false, error: r.reason } }
  //  reason: "missing_signature" | "invalid_signature" | "timestamp_out_of_tolerance"
  //        | "malformed_signature" | "payload_too_large" | "invalid_content_length"

  const event = StripeEvent.parse(JSON.parse(r.payload)) // validate at the trust boundary
  // …handle event… (pair with idempotency below so a redelivery doesn't double-process)
  return { ok: true }
})

// GitHub (sha256=…hex), or any provider via the generic preset:
await verifyWebhook(c.req, env.GH_SECRET, { provider: "github" })
await verifyWebhook(c.req, [next, current], {            // an array accepts either during a rotation
  header: "x-signature", encoding: "base64", prefix: "v1=",
})`

const IDEMPOTENCY = `// doc-check: skip - fragment: \`app\`, \`chargeCard\`, and \`id\` are your application's.
import { idempotency, MemoryIdempotencyStore } from "@nifrajs/middleware"

// Dev / single-instance. In production use a SHARED store (Redis, etc.) with an atomic
// claim - MemoryIdempotencyStore throws under NODE_ENV=production unless you opt in.
app.use(idempotency({ store: new MemoryIdempotencyStore() }))

app.post("/charge", async (c) => {
  await chargeCard(/* … */) // the side effect
  return { ok: true, id }
})

// A client retrying POST /charge with the same \`Idempotency-Key\` header gets the FIRST
// response replayed (\`Idempotent-Replayed: true\`) - the charge runs once. A concurrent
// retry, while the first is still in flight, gets 409 { error: "idempotency_in_progress" }.
// Transient 5xx are NOT cached (a failed call stays retryable).`

const GATING = `import { server } from "@nifrajs/core/server"
import { jwt, csrf, ipRestriction, bodyLimit } from "@nifrajs/middleware"

const app = server()
  // JWT: the algorithm allowlist is REQUIRED; alg:none and RSA/HMAC confusion are rejected; exp enforced.
  .use(jwt({ key: process.env.JWT_SECRET!, algorithms: ["HS256"], issuer: "my-app" }))
  // Signed double-submit CSRF (HMAC) + Origin/Referer check on unsafe methods. Secret must be >= 32 bytes.
  .use(csrf({ secret: process.env.CSRF_SECRET! }))
  // Allow/deny by IPv4/IPv6 + CIDR, judged against c.clientIp: the socket peer, or the chain your
  // server({ clientIp }) trust declaration names. FAILS CLOSED with no caller IP; a raw
  // X-Forwarded-For is never believed.
  .use(ipRestriction({ allow: ["10.0.0.0/8", "::1"] }))
  // Reject oversized bodies at the EDGE by Content-Length, before routing - fails closed (411) on a
  // length-less body. This is the cheap pre-filter; the route's cap on direct and
  // framework reads is the read-time guard.
  .use(bodyLimit({ maxBytes: 1_000_000 }))`

const ASSURANCE = `// doc-check: skip - configuration file imports your application backend.
// nifra.assurance.ts
import { defineAssuranceConfig, NIFRA_ASSURANCE } from "@nifrajs/core/assurance"
import { app } from "./backend.ts"

export default defineAssuranceConfig({
  source: app,
  policy: {
    // First match owns the route: put narrow exceptions before broad defaults.
    rules: [
      { name: "health", match: { paths: ["/health"] }, require: [],
        forbid: [NIFRA_ASSURANCE.AUTHENTICATED] },
      // Every method but these, so a custom one such as PURGE is a mutation too.
      { name: "mutation", match: { exceptMethods: ["GET", "HEAD", "OPTIONS", "WS"] },
        require: [NIFRA_ASSURANCE.AUTHENTICATED, NIFRA_ASSURANCE.CSRF,
          NIFRA_ASSURANCE.BODY_BOUNDED] },
      { name: "read", match: { methods: ["GET", "HEAD"] },
        require: [NIFRA_ASSURANCE.AUTHENTICATED] },
      // WebSocket routes reflect under the pseudo-method "WS".
      { name: "socket", match: { methods: ["WS"] },
        require: [NIFRA_ASSURANCE.AUTHENTICATED] },
    ],
  },
})

// CI: nifra assure              # human diagnostics
// CI: nifra assure --json       # complete machine-readable report`

const CAPABILITIES = `// doc-check: skip - combines route and assurance-config excerpts.
// route: exact effect declaration + correlated execution at the owned adapter seam
import { executeCapability } from "@nifrajs/core/capabilities"

app.aroundCapability(async (effect, next) => {
  // Ask an entitlement service or short-lived approval gate using token-only metadata.
  // effect.signal aborts on request cancellation or the interceptor timeout.
  if (!policyAllows(effect.capability, effect.target)) return // deny fail-closed
  await next()
}, { timeoutMs: 5_000 })

app.post("/orders", { capabilities: ["db.write"] }, async (c) => {
  return executeCapability(
    c,
    "db.write",
    { target: "repo:orders" },
    ({ signal }) => orders.write(c.body, { signal }),
  )
})

// in nifra.assurance.ts, alongside policy:
capabilities: {
  definitions: [
    { id: "db.read", zone: "domain", access: "read" },
    { id: "db.write", zone: "domain", access: "write", idempotency: "request" },
    { id: "telemetry.write", zone: "operational", access: "write" },
  ],
  provenance: {
    // Use effect-specific facades. A broad module that mixes reads/writes cannot prove either.
    imports: [
      { specifier: "@app/db/read", capabilities: ["db.read"] },
      { specifier: "@app/db/write", capabilities: ["db.write"] },
    ],
    forbiddenImports: [
      { specifier: "postgres", reason: "use the tenant-scoped DB facade" },
    ],
  },
}

// developer: nifra capabilities snapshot
// CI:        nifra check && nifra assure && nifra capabilities check`

const DURABLE_EFFECTS = `// doc-check: skip - durable store implementations are deployment-specific.
import {
  createApprovalCoordinator,
  createDurableEffectJournal,
  createSagaEngine,
} from "@nifrajs/core/durable-execution"
import { effectTracing } from "@nifrajs/otel/effects"

const effects = effectTracing({ exporter })
app.use(effects)

const approval = createApprovalCoordinator({
  store: durableApprovalStore, // must declare durability: "durable"
  secret: approvalHmacKey,     // 32+ random bytes, stored separately
})
const journal = createDurableEffectJournal({ store: durableEffectStore })

await executeCapability(c, "payments.charge", {
  target: "provider:stripe",
  digest,
  journal,
  approval: {
    gate: approval,
    tenantId: c.principal.tenantId,
    principalId: c.principal.userId,
    resumeToken,
  },
}, ({ effectId, signal }) => payments.charge(input, { idempotencyKey: effectId, signal }))

const sagas = createSagaEngine({
  store: durableSagaStore,
  observer: effects.observer,
})`

const LOGGING = `import { server, jsonLogger, commonSecretPatterns } from "@nifrajs/core/server"

// The default logger redacts sensitive keys and scans string values and messages.
const app = server({
  logger: jsonLogger(),
})

// logger.error("auth failed for user@example.com with Bearer abc.def")
//   → { ...,"message":"auth failed for [REDACTED] with [REDACTED]" }
// Add your own: { valuePatterns: [...commonSecretPatterns, /\\bord_[a-z0-9]+/g] }`

const SECRET_EXEMPTIONS = `// nifra.config.ts
// doc-check: skip - exemptions name your own findings; there is nothing to run
export const secretExemptions = [
  {
    rule: "key-format",
    file: "routes/docs.tsx",
    reason: "the sample literally spells an AWS access key id",
  },
  // A file exemption covers this rule throughout the named file. An env exemption covers every
  // finding from that variable anywhere in scanned output; use it only when that is intended.
  {
    rule: "private-env-value",
    env: "SIGNING_SALT",
    reason: "this value is intentionally published wherever it appears; it shapes a public nonce",
  },
]`

export default function Security() {
  return (
    <div className="prose">
      <h1 className="page">Security &amp; hardening</h1>
      <p className="lead">
        The pieces every production endpoint needs - a body-size cap for raw routes, real file-type
        validation, constant-time webhook verification, and idempotent retries - ship as first-party
        primitives. All are <b>edge-safe</b> (WebCrypto, no <code>node:crypto</code>) and run unchanged
        on Bun, Node, Deno, and Workers. For how these defaults stack up against Hono, Fastify,
        Express, and Elysia, see <a href={href({ to: "/docs/security-comparison" })}>security posture, compared</a>.
      </p>

      <h2 id="response-contract">Responses that cannot leak more than they declare</h2>
      <p>
        A <code>response</code> schema is a <strong>lower</strong> bound: it says &ldquo;at least these
        fields&rdquo;, never &ldquo;only these&rdquo;. A handler returning a database row that satisfies
        it also ships every other column, and nothing points at it - TypeScript&rsquo;s
        excess-property check does not reach a handler&rsquo;s return position, and the client&rsquo;s
        type reports the contract rather than the bytes. So the leak is invisible from both ends, and it
        can appear with no code change at all: add a column, and the next deploy ships it to browsers.
      </p>
      <CodeBlock code={RESPONSE_CONTRACT} lang="ts" />
      <p>
        Not installing the plugin is &ldquo;off&rdquo;, which is exactly today&rsquo;s behaviour and
        keeps the lane out of your bundle rather than shipping a disabled branch to everyone.{" "}
        <code>&quot;warn&quot;</code> checks every response, logs the undeclared fields by name, and
        serves the payload <strong>unchanged</strong> - so turning it on in staging can never be the
        thing that broke production. <code>&quot;enforce&quot;</code> serializes the validated value
        instead of the raw result. Both cover a returned value, a <code>status(...)</code> result and
        a <code>c.json(...)</code> reply alike, whether the handler returns or throws it, a hook
        returns it early, or <code>onError</code> answers with it; only a hand-built{" "}
        <code>Response</code> (a redirect, a stream) passes unchecked. Install it before the routes it
        should cover: like{" "}
        <code>idempotency()</code>, the decision is made per route at registration.
      </p>
      <p>
        By default, enforcement follows your schema&rsquo;s own semantics, because Standard Schema
        exposes <code>validate</code> and no way to enumerate declared keys. A <em>stripping</em> schema
        (Zod, Valibot) yields a cleaned value, so the extra fields are dropped. A <em>strict</em> one
        (<code>@nifrajs/schema</code>&rsquo;s <code>t.object</code>) reports them as issues, so the
        response becomes a 500 and the detail goes to the logger, never to the caller.{" "}
        <code>{`{ extra: "strip" }`}</code> changes that for <code>t</code> schemas: they carry their
        JSON Schema, which does list the declared keys, so the payload is projected onto them - nested
        objects, arrays and records included - before it is validated. A union is projected when a
        value can meet only one of its branches: a single object branch, or object branches that all
        require one key holding literals no two of them share, such as <code>ok: true</code> and{" "}
        <code>ok: false</code>. Other unions are left to the validator. In <code>&quot;warn&quot;</code>{" "}
        mode the same option makes the log name the fields <code>&quot;enforce&quot;</code> would drop.
      </p>
      <p>
        Stripping is silent by design. To see a field the contract does not declare - a new column -
        before someone asks where it went, pass <code>{`logStripped: true`}</code> with{" "}
        <code>&quot;enforce&quot;</code>: the log names each stripped field, nested ones as{" "}
        <code>user.email</code> and array items as <code>items[].cost</code>, once per route for each
        distinct set of names. Values are never logged.
      </p>
      <p>
        For a metric or an alert, pass <code>onReport</code>. It receives every response the
        contract has something to say about: <code>violation</code> (enforce mode, a 500 went out
        instead), <code>warn</code> (warn mode, sent anyway, with the undeclared keys in{" "}
        <code>fields</code> when they are the reason) and <code>stripped</code> (enforce mode, sent
        without <code>fields</code>). Each report carries the route&rsquo;s method and pattern and
        the log line&rsquo;s message, never a value. A hook that throws or rejects is logged once and
        changes no response.
      </p>
      <CodeBlock code={CONTRACT_REPORTS} lang="ts" />
      <p>
        A <code>merge()</code>d server&rsquo;s routes are covered by a contract the parent installed
        before the merge, as long as the route declares a response and its own server installed none.
        See <a href={href({ to: "/docs/plugins", hash: "parent-use" })}>what a parent&rsquo;s use() covers</a>.
      </p>
      <p>
        The check itself is essentially free: with a compiled validator it measures in the
        ~100ns-per-response range, and a realistic middleware-carrying route benchmarks within noise
        of the same route with no contract at all, on Bun and Node alike. What a contracted route
        does give up is the bare-route fused lane - the check needs the handler&rsquo;s value before
        it becomes bytes - and a route with any middleware, derive, or lifecycle hook has already
        left that lane. If a route looks like production, the contract costs nothing: declare it.
      </p>

      <h2>Bounded request bodies</h2>
      <p>
        Every HTTP route has a body limit, defaulting to <code>maxBodyBytes</code> (1,000,000 bytes).{" "}
        Nifra enforces it when the body is read, including direct <code>c.req</code>/<code>c.request</code> reads
        such as <code>json()</code>, <code>arrayBuffer()</code>, <code>text()</code>, and the raw stream. A route
        can explicitly opt out with <code>bodyLimit: &quot;unlimited&quot;</code>. Framework helpers, including{" "}
        <code>verifyWebhook</code> and <code>c.boundedBody(maxBytes?)</code>, read through their own bounded-reader
        paths. <code>verifyWebhook</code> defaults to 1 MiB, and an explicit <code>c.boundedBody(maxBytes)</code>
        value can exceed the route&rsquo;s <code>bodyLimit</code>. Set helper limits explicitly when the route-wide
        cap must apply to those reads. <code>c.boundedJson&lt;T&gt;(maxBytes?)</code> reads under that cap and parses JSON.
      </p>
      <CodeBlock code={BOUNDED} />
      <p>
        An over-cap read is rejected with a flat <code>413</code>; a malformed{" "}
        <code>Content-Length</code> gets a <code>400</code>. <code>c.boundedJson</code> also returns{" "}
        <code>400</code> for malformed or rejected JSON. Set a larger finite route{" "}
        <code>bodyLimit</code> for an upload, or a smaller <code>maxBytes</code> to tighten an individual read.
      </p>
      <p>
        The cap is enforced on the bytes actually <b>delivered</b>, never on the number the caller wrote in{" "}
        <code>Content-Length</code>. That distinction is the whole defense: an adapter that rebuilds a
        request from an event envelope, or any code assembling a <code>Request</code> by hand, can carry a
        header claiming 5 bytes over a payload of five megabytes. A runtime HTTP parser cannot lie that way,
        because it framed the body at the declared length itself, so nifra's ingress adapters mark their
        requests as runtime-framed and skip the recount entirely:{" "}
        <code>listen()</code> on Bun, <code>toFetchHandler(app)</code> on Workers and edge,{" "}
        <code>@nifrajs/deno</code>, and <code>@nifrajs/node</code> (which reads exact byte counts in the
        first place). Nothing to configure on any of them.
      </p>
      <p>
        Only a request arriving through a path nifra ships no adapter for pays the extra pass over the body.
        If you serve an edge runtime by exporting the app directly rather than through{" "}
        <code>toFetchHandler</code>, <code>server({"{ trustBodyFraming: true }"})</code> asserts that every{" "}
        <code>app.fetch</code> request came from the platform's own parser. It is an assertion about
        deployment topology, so do not set it on an app whose <code>fetch</code> is also called with
        requests built from untrusted input. It trusts the <i>frame</i>, never the cap: an over-cap declared
        length is still a <code>413</code>, and a body with no <code>Content-Length</code> still goes
        through the streaming guard.
      </p>

      <h2>Prototype-poisoning defense</h2>
      <p>
        The schema body reader and <code>c.boundedJson</code> screen parsed JSON for the prototype-pollution
        shape: an own <code>__proto__</code> key, or a <code>constructor</code> whose value carries a{" "}
        <code>prototype</code>. <code>JSON.parse</code>
        creates these as ordinary data properties, and the damage lands later, when innocent code does{" "}
        <code>{"{ ...body }"}</code>, <code>Object.assign(target, body)</code>, or a deep merge and
        walks that key onto a real prototype. This screen is on by default for those guarded readers.
      </p>
      <p>
        Direct <code>c.req.json()</code> reads are still subject to the body-size cap, but do not apply the{" "}
        <code>protoPoisoning</code> policy. Treat their parsed object keys as untrusted before merging; use{" "}
        <code>c.boundedJson</code> when you want Nifra to apply that policy.
      </p>
      <CodeBlock code={PROTO} lang="ts" />
      <p>
        <code>protoPoisoning</code> is a server option with three settings.
        <code> &quot;reject&quot;</code> (the default) answers the same flat <code>400</code> as
        malformed JSON - indistinguishable on the wire, so a probe learns nothing.{" "}
        <code>&quot;strip&quot;</code> deletes the offending keys and hands the handler the cleaned
        value, siblings intact. <code>&quot;ignore&quot;</code> parses as-is, for a route you are sure
        never merges body input into another object. A string <i>value</i> of <code>&quot;__proto__&quot;</code>{" "}
        is legal data and never triggers - only an own key of that name does. A WebSocket route with a{" "}
        <code>messageSchema</code> parses each frame under the same policy; under{" "}
        <code>&quot;reject&quot;</code> a poisoned frame reaches <code>onInvalidMessage</code> as invalid
        JSON.
      </p>
      <p>
        The check is sound against escape smuggling: a <code>__proto__</code>-spelled key
        parses to the same own property, so it is caught the same way. And it is cheap: one walk over the
        objects the parse already built, with no reviver and no pre-scan of the raw text.
      </p>

      <h2>Forms and file uploads - <code>t.form</code></h2>
      <p>
        A <code>multipart/form-data</code> body is declared like any other: text fields and files side by
        side, validated before the handler runs, typed in <code>c.body</code>. The constructors live on
        the <code>t</code> of <code>@nifrajs/schema/form</code> - the same builder as{" "}
        <code>@nifrajs/schema</code> plus <code>t.file</code> and <code>t.form</code> - so an app that
        takes no uploads ships none of this.
      </p>
      <CodeBlock code={FORM} lang="ts" />
      <p>
        <code>t.file</code> checks the size before it reads a byte, and <code>accept</code> is matched
        against the file&rsquo;s <b>leading bytes</b>, never the type the client claimed: a script renamed{" "}
        <code>photo.png</code> fails validation. With <code>accept</code> set, the file the handler
        receives carries the detected type. A type that has no signature to check (<code>text/csv</code>,{" "}
        <code>image/svg+xml</code>) is refused when the schema is built, not silently let through. Text
        fields are coerced from their string form, a repeated field becomes a list, and a field the form
        does not declare fails validation unless <code>additionalProperties</code> is set.
      </p>
      <p>
        The body is bounded before any of it is validated. The route&rsquo;s <code>bodyLimit</code> caps
        the whole request; <code>maxFields</code> (100), <code>maxFiles</code> (10),{" "}
        <code>maxFieldBytes</code> (64 KiB) and <code>maxFileBytes</code> cap what it may carry. A request
        over one is answered <code>413</code> with the limit it crossed (<code>payload_too_large</code>,{" "}
        <code>too_many_parts</code>, <code>too_many_fields</code>, <code>too_many_files</code>,{" "}
        <code>field_too_large</code>, <code>file_too_large</code>); a body that is not a well-formed form
        is a <code>400</code> <code>invalid_multipart</code>, and any other content type a{" "}
        <code>415</code>. A body that ends before its closing delimiter is refused rather than read as the
        parts that did arrive. Field names are screened by the same <code>protoPoisoning</code> policy as
        JSON keys.
      </p>
      <p>
        The typed client needs nothing extra: a body that holds a <code>File</code> or <code>Blob</code>{" "}
        goes out as a form.
      </p>
      <CodeBlock code={FORM_CLIENT} lang="ts" />
      <p>
        Bringing your own validator? <code>multipartBody</code> marks any Standard Schema as a form body
        and takes the same limits. <code>t.form</code> has already done this for itself.
      </p>
      <CodeBlock code={FORM_BYO} lang="ts" />
      <p>What a validated file does and does not tell you:</p>
      <ul>
        <li>
          <b>The signature is all that was checked.</b> A file can open as a PNG and still carry another
          format behind it, and <code>application/zip</code> is also what a <code>.docx</code> or{" "}
          <code>.xlsx</code> is. Re-encode images you will serve back, and scan what you will open.
        </li>
        <li>
          <b>
            <code>file.name</code> is the client&rsquo;s.
          </b>{" "}
          Path separators and control characters are removed, and that is all. Generate the storage key;
          never build a path from the name.
        </li>
        <li>
          <b>
            Without <code>accept</code>, <code>file.type</code> is the client&rsquo;s too.
          </b>{" "}
          It is the part&rsquo;s <code>Content-Type</code>, lower-cased, or <code>text/plain</code> when
          the part names none. Only a type that <code>accept</code> matched is one the bytes proved.
        </li>
        <li>
          <b>Serve uploads as downloads.</b> Send <code>content-disposition: attachment</code> and{" "}
          <code>x-content-type-options: nosniff</code>, from a separate origin where you can.
        </li>
        <li>
          <b>A form post is a simple cross-origin request.</b> A browser sends{" "}
          <code>multipart/form-data</code>, urlencoded and <code>text/plain</code> with cookies and no
          preflight. Core refuses one whose <code>Origin</code> is another site&rsquo;s with{" "}
          <code>403</code> on a body-schema route before reading it, and on any other{" "}
          <code>POST</code>, <code>PUT</code>, <code>PATCH</code> or <code>DELETE</code> route before
          the handler runs. A route without a body schema refuses a request with no content type from
          such a site too, unless it carries an <code>Authorization</code> header a script set (a
          browser re-sends <code>Basic</code>, <code>Digest</code>, <code>Negotiate</code> and{" "}
          <code>NTLM</code> credentials from its own cache, so those do not count). List a site that
          must post to the app in the server&rsquo;s <code>formOrigins</code>; the origins{" "}
          <code>cors()</code> and <code>csrf({"{ origins }"})</code> name are trusted without a second
          list, for that server&rsquo;s own routes only: a mounted server keeps its own policy, a
          parent must list the same sites itself, and a web page action checks the backend&rsquo;s{" "}
          <code>allowedOrigins</code> instead. Audit those origins: one named there may post a form
          whatever methods or credentials the CORS policy allows. Without an <code>Origin</code> header,
          Core still rejects forms marked <code>same-site</code> or <code>cross-site</code> by{" "}
          <code>Sec-Fetch-Site</code>. Keep <code>csrf()</code> on cookie-authenticated upload routes.
        </li>
        <li>
          <b>The form is held in memory.</b> Budget roughly twice <code>bodyLimit</code> per request in
          flight. Past tens of megabytes, hand the client a presigned URL and let it upload to storage
          directly.
        </li>
      </ul>
      <p>
        An input nobody filled in is not a file: a zero-byte file part, or an empty text part in a file
        field, counts as absent, so it fails a required field and leaves an optional one{" "}
        <code>undefined</code>. A required list nobody filled in is <code>[]</code>; bound it with{" "}
        <code>minItems</code> if one entry is mandatory. A browser checkbox submits <code>&quot;on&quot;</code>,
        which is not a boolean - give the input <code>value=&quot;true&quot;</code>. And a form with no
        required file also accepts the same fields as JSON or <code>application/x-www-form-urlencoded</code>,
        so one route serves a plain HTML form and a script.
      </p>
      <p>
        In tests, send forms through <code>inProcessClient</code> or <code>testClient</code>: they encode
        the form first, so the request arrives with the <code>Content-Length</code> a network peer would
        send. A <code>Request</code> built straight from a <code>FormData</code> and passed to{" "}
        <code>app.fetch</code> has none, and on Node 26 the runtime raises an unhandled rejection when the
        app stops reading such a body early, as it does for one over the limit.
      </p>

      <h2>Other body formats - <code>bodyParser</code></h2>
      <p>
        A route reads JSON and urlencoded bodies and answers <code>415</code> to everything else.{" "}
        <code>bodyParser</code> from <code>@nifrajs/core/body-parser</code> names the other media types
        one route reads and the function that decodes them. What it decodes is validated by the same
        schema, so the handler sees one typed body whatever format it arrived in.
      </p>
      <CodeBlock code={BODY_PARSER} lang="ts" />
      <p>
        The route opts in, not the app: a parser registered once for every route would widen what each
        of them accepts. Before <code>parse</code> runs, the request&rsquo;s media type has matched one
        of <code>types</code> in full (case folded, parameters set aside) and the body has been read
        under the route&rsquo;s <code>bodyLimit</code>, counted on the bytes delivered. After it, and
        before the schema:
      </p>
      <ul>
        <li>
          <b>A parser that throws is a <code>400</code>.</b> The answer is <code>invalid_body</code>; the
          parser&rsquo;s own message is not sent.
        </li>
        <li>
          <b>The value must be a tree.</b> An object or array reached twice is what an alias or a cycle
          decodes to, and a few bytes of it can describe a value that takes minutes to walk. It is
          refused with a <code>400</code> under every <code>protoPoisoning</code> setting.
        </li>
        <li>
          <b>
            The <code>protoPoisoning</code> policy applies.
          </b>{" "}
          A <code>__proto__</code> key, a <code>constructor</code> that carries a <code>prototype</code>,
          and an object whose prototype the decoder replaced with data are rejected or stripped, as for
          JSON. An instance of a class, such as a <code>Date</code> or a <code>Uint8Array</code>, is
          passed through without being looked into.
        </li>
      </ul>
      <p>
        What stays yours is the decoder&rsquo;s own limits: nesting depth, alias expansion, and the size
        of a number or a string are spent inside <code>parse</code>, before anything above can look.
        Configure it for untrusted input.
      </p>
      <p>
        <code>types</code> takes full media types only, and refuses four: JSON, urlencoded and multipart
        already have readers, and <code>text/plain</code> is a body a browser sends from any site with
        the user&rsquo;s cookies and no preflight. Every type it does accept is one a browser must
        preflight, so your CORS policy sees the request first. The generated OpenAPI document lists
        each type under the operation&rsquo;s request body. The typed client keeps sending JSON, which
        the route still reads; send another format with <code>fetch</code>.
      </p>

      <h2>File uploads - <code>@nifrajs/uploads</code></h2>
      <p>
        A small package for the upload-hardening basics. <code>validateUpload</code> enforces a
        size cap and sniffs the <b>real</b> type from magic bytes - never the client-set{" "}
        <code>Content-Type</code>, which is trivially forged - against an optional allow-list. An oversized{" "}
        <code>Blob</code> is rejected by its <code>.size</code> before it's ever buffered.
      </p>
      <CodeBlock code={UPLOADS} />
      <p>
        Direct request reads already follow the route&rsquo;s body limit. Use <code>c.boundedBody</code> to
        set an explicit cap for the bytes you pass to <code>validateUpload</code>. The detection alone is{" "}
        <code>detectFileType(bytes)</code> from{" "}
        <code>@nifrajs/core/file-type</code> (returns <code>{`{ mime, ext }`}</code> or <code>null</code>),
        covering common image / A-V / archive types.
      </p>
      <p>
        <code>signDownloadUrl</code> / <code>verifyDownloadUrl</code> mint short-TTL, tamper-evident
        download links (HMAC-SHA256 over the path, ordered query parameters, and expiry, with
        constant-time verification). And{" "}
        <code>stripImageMetadata</code> drops EXIF/GPS by re-encoding the image - through any{" "}
        <a href={href({ to: "/docs/images" })}>@nifrajs/image</a> backend, with no dependency on it:
      </p>
      <CodeBlock code={STRIP} />

      <h2>Webhooks - <code>verifyWebhook</code></h2>
      <p>
        The cardinal webhook rule: <b>verify before you parse</b>. A handler that{" "}
        <code>JSON.parse</code>s the body before checking the signature is acting on an unauthenticated
        payload. <code>verifyWebhook</code> reads the raw body bounded, verifies the HMAC, and hands back
        the verified text for you to parse with your own schema.
      </p>
      <CodeBlock code={WEBHOOK} />
      <p>
        Verification is <b>constant-time</b> - the provider's signature goes straight into{" "}
        <code>crypto.subtle.verify</code>, so a wrong signature can't be discovered byte-by-byte through
        timing. Presets cover <b>Stripe</b> (parses <code>t=…,v1=…</code> and enforces a 5-minute replay
        window on the signed timestamp) and <b>GitHub</b> (<code>sha256=…</code>); the <code>generic</code>{" "}
        preset takes an explicit header, encoding (<code>"hex"</code>, <code>"base64"</code> or{" "}
        <code>"base64url"</code>, padded or not), and prefix for anything else. A signature that does not
        decode is refused as <code>malformed_signature</code>, never thrown. Pass an array of secrets to
        accept either during a key rotation.
      </p>

      <h2>Idempotency - <code>idempotency()</code> middleware</h2>
      <p>
        A dropped connection or an impatient double-tap shouldn't double-charge a card. With an{" "}
        <code>Idempotency-Key</code> header, a retried unsafe request replays the first response instead of
        re-running the side effect. The key is claimed in <code>onRequest</code>, so a concurrent retry gets
        a <code>409</code>; the stored response is replayed just before the handler, <i>after</i> the
        route's authentication, validation and every guard accept the retry - a guard registered before
        or after the middleware alike - so a credential revoked since the first request gets the
        route's current answer. Install it before every route that uses a covered method, public or
        protected; installing it after one throws. A
        request no covered route handles, such as one a mounted app or an earlier hook answers, is not
        deduplicated. Older stored records without an admission marker are refused.
      </p>
      <CodeBlock code={IDEMPOTENCY} />
      <ul>
        <li>
          <b>Production needs a shared store.</b> <code>MemoryIdempotencyStore</code> is per-instance and{" "}
          refuses to start under <code>NODE_ENV=production</code> unless you pass{" "}
          <code>{`{ allowInProduction: true }`}</code>. Implement <code>IdempotencyStore</code> over Redis
          (etc.) with an <b>atomic</b> claim (<code>SET key NX PX</code>) so two retries can't both proceed.
        </li>
        <li>
          <b>Pair it with a DB uniqueness constraint.</b> The middleware stops the <i>retry</i>; the
          constraint is the source of truth for genuinely-concurrent <i>distinct</i> requests. Belt and
          braces - the constraint is the belt.
        </li>
        <li>
          <b><code>Set-Cookie</code> is never cached or replayed.</b> A session cookie is caller-specific;
          replaying it to a second caller (key collision or abuse) would leak/fixate a session. The first
          caller still gets their cookie - replays just don't carry it.
        </li>
        <li>
          Stores can implement <code>renew(key, reservation, lockTtlMs)</code> to keep active work's lease
          alive, for up to <code>ttlMs</code>. Without renewal, pending reservations last at least <code>ttlMs</code>. A lost lease or
          failed completion returns <code>503 idempotency_reservation_lost</code>; external effects still
          need their own durable deduplication or fencing.
        </li>
        <li>
          A cacheable response over <code>maxBytes</code> reaches its first caller intact, while its key
          retains a terminal record. Retries receive <code>507 idempotency_response_too_large</code> and
          never repeat the operation. A response-body capture failure also retains a terminal outcome. A
          response <code>shouldCache</code> declines, such as a <code>5xx</code>, releases its key at any
          size, so a retry runs again.
        </li>
        <li>
          Caching buffers the response body, so apply it to JSON/API routes, not streaming SSR responses.
          Transient <code>5xx</code> aren't cached, and neither are <code>401</code>, <code>403</code>,{" "}
          <code>408</code>, <code>409</code>, <code>425</code>, or <code>429</code>: each says the call
          stays retryable under the same key by default. A handler can fail after an effect: use the
          core route-level idempotency lane or an appropriate <code>shouldCache</code> policy for those
          operations.
        </li>
        <li>
          The key is not bound to the body: a key reused with a different body replays the first answer. A
          route that needs that check declares <code>schema.idempotency</code>, which fingerprints the
          request and refuses a mismatched reuse with <code>409</code>.
        </li>
      </ul>

      <h2>Edge gating - <code>jwt</code>, <code>csrf</code>, <code>ipRestriction</code>, <code>bodyLimit</code></h2>
      <p>
        <code>@nifrajs/middleware</code> ships the request-gating set, applied with <code>app.use()</code>.
        Every one is constant-time where it compares secrets and <b>fails closed</b> by default.
      </p>
      <CodeBlock code={GATING} />
      <ul>
        <li>
          <code>jwt</code> - WebCrypto verification with a <b>required</b> <code>algorithms</code> allowlist;{" "}
          <code>alg:none</code> and RSA/HMAC confusion are rejected, <code>exp</code>/<code>nbf</code>/
          <code>iss</code>/<code>aud</code> are checked. Rotating keys via <code>jwks({`{ url }`})</code>{" "}
          (HTTPS-only, cached). Read claims with <code>auth.requireClaims(c.req)</code>.
        </li>
        <li>
          <code>csrf</code> - signed double-submit token (HMAC, secret ≥ 32 bytes) plus an Origin/Referer
          check on unsafe methods; both the token match and signature are verified constant-time.
        </li>
        <li>
          <code>ipRestriction</code> - IPv4/IPv6 exact + CIDR allow/deny. It <b>fails closed</b> when no
          trustworthy client IP can be derived, and never trusts <code>X-Forwarded-For</code> unless you set{" "}
          <code>trustedProxies</code> to the number of proxies in front of the app.
        </li>
        <li>
          <code>bodyLimit</code> - a cheap <code>Content-Length</code> pre-filter that rejects oversized
          bodies before routing (fails closed with <code>411</code> on a length-less body). The route&rsquo;s
          read-time body limit applies to direct reads, schema validation, and bounded readers.
        </li>
      </ul>

      <h2>Security response headers - <code>securityHeaders</code></h2>
      <p>
        <code>securityHeaders()</code> sets a safe-by-default response header set on every response,
        errors and 404s included. Three are always on - <code>X-Content-Type-Options: nosniff</code>,{" "}
        <code>X-Frame-Options: DENY</code>, and <code>Referrer-Policy: no-referrer</code>. The
        cross-origin isolation headers (<code>COOP</code>/<code>COEP</code>/<code>CORP</code>),{" "}
        <code>Permissions-Policy</code>, <code>Content-Security-Policy</code>, and <code>HSTS</code> are
        opt-in, because each one can break a working app (embedding, popups, HTTP) and so is a
        deliberate choice, never a silent default.
      </p>
      <CodeBlock code={SECURITY_HEADERS} lang="ts" />
      <p>
        Every value is fixed at construction, so the headers are declared statically rather than
        written by a response hook - an app whose response middleware is only this keeps the fused
        native response lanes. A route that sets one of these names itself keeps its own value. A
        group can apply its own configuration over the app&apos;s - <code>{`admin.use(securityHeaders({ contentSecurityPolicy: "default-src 'none'" }))`}</code>{" "}
        inside <code>app.group("/admin", ...)</code> - and each header it sets replaces the app&apos;s
        value on the group&apos;s routes only.
      </p>
      <p>
        A fixed <code>Content-Security-Policy</code> here cannot allow nifra&apos;s inline scripts by
        nonce. For a strict <code>script-src</code> on web pages, give <code>createWebApp</code> a{" "}
        <code>csp</code> from <code>createCspPolicy</code>: it allows the framework&apos;s constant
        scripts by hash and adds a nonce only to a page that needs one, so every other page sends the
        same header and stays cacheable under <code>withISR</code> or a CDN. See{" "}
        <a href={href({ to: "/docs/contract", hash: "strict-csp" })}>A strict CSP that still caches</a>.
      </p>

      <h2>Route assurance - prove every route is guarded</h2>
      <p>
        Installing security middleware is not the same as proving it covers every route. Nifra&apos;s
        official auth, CSRF, body-limit, rate-limit, idempotency, IP-restriction, and security-header
        modules publish reflection-safe evidence at the hook where they enforce it. A policy then
        classifies every route and fails closed when evidence is missing or forbidden.
      </p>
      <CodeBlock code={ASSURANCE} />
      <p>
        Evidence follows real lifecycle semantics: pre-routing and response hooks cover the whole app,
        while authentication and other order-scoped hooks cover only routes registered after them.
        Method and path filters prevent a narrow guard from claiming broader coverage. The evaluation
        runs only through reflection or <code>nifra assure</code>, so requests pay no assurance cost.
      </p>
      <p>
        WebSocket routes are reflected under the pseudo-method <code>"WS"</code>, so a policy classifies
        every socket too. A handshake runs the auth guards registered before the socket and the
        app&apos;s request hooks, so a socket carries authentication and rate-limit evidence from them.
        It never claims evidence whose enforcement its message handlers bypass, such as a durable
        command journal. A socket declares its effects with{" "}
        <code>app.ws(path, {"{ capabilities }"})</code>, and capability assurance checks them against
        the module that registers it.
      </p>

      <h2>Effect assurance - declared capability versus provenance</h2>
      <p>
        Authentication does not reveal what a route can do. Capability assurance compares an exact
        route declaration against every approved effect import reachable through that route&apos;s local
        module graph. Static, dynamic, <code>require</code>, and re-export edges are scanned; raw provider
        imports fail <code>nifra check</code>. Runtime beacons add denial at owned adapters, but are never
        treated as a substitute for static provenance.
      </p>
      <CodeBlock code={CAPABILITIES} />
      <p>
        Domain writes on <code>GET</code>/<code>HEAD</code> are hard violations. Each write definition may
        require request idempotency or durable command/provider-key evidence. The lockfile contains only
        method, path, and capability tokens-no payloads or tenant data-and CI never rewrites it.
      </p>

      <h2>Durable approval, compensation, and reconciliation</h2>
      <p>
        The durable execution subpath turns the capability boundary into a crash-visible workflow.
        Approval resumes are HMAC-signed, expire, bind to the tenant, principal, capability, target, and
        digest, and are consumed atomically once. The effect journal marks execution before the provider
        call, so a crash after an external commit remains <code>ambiguous</code> for reconciliation instead
        of being retried blindly. Typed sagas persist compensation arguments separately from the sealed
        token-only ledger and compensate committed steps in reverse order with retry/backoff state. One{" "}
        <code>resume</code> or <code>compensate</code> call owns a saga at a time through a lease every
        transition renews (<code>leaseMs</code>, default 5 minutes): a second call meanwhile throws{" "}
        <code>SagaConcurrencyError</code> and changes nothing, and a call that died is taken over once its
        lease lapses.
      </p>
      <CodeBlock code={DURABLE_EFFECTS} />

      <h2>Already built in</h2>
      <p>
        These add to Nifra's standing defaults: strict-by-default schema validation (unknown fields
        rejected), SSR serialization that escapes every inline-script value,{" "}
        <code>__Host-</code>/<code>__Secure-</code> cookie-prefix enforcement (a cookie whose
        attributes violate its prefix contract fails at serialization rather than being silently
        dropped by the browser), signed-cookie sessions + CSRF + route guards
        (<a href={href({ to: "/docs/auth" })}>@nifrajs/auth</a>), bearer/apiKey auth + a shared-store rate
        limiter (<a href={href({ to: "/docs/plugins" })}>@nifrajs/middleware</a>), and a hardened image-resize endpoint
        (<a href={href({ to: "/docs/images" })}>@nifrajs/image/server</a>).
      </p>

      <h2>Redacting logs</h2>
      <p>
        The built-in <code>jsonLogger</code> redacts values under sensitive <b>keys</b>{" "}
        (<code>password</code>, <code>authorization</code>, <code>token</code>, …) and applies
        <code>commonSecretPatterns</code> to string values and messages. It covers bearer tokens,
        JWTs, emails, and several well-known key formats. Pass <code>valuePatterns</code> to set your
        own rules or extend the defaults:
      </p>
      <CodeBlock code={LOGGING} />

      <h2>Credentials that reach the browser - NF-C032</h2>
      <p>
        The zone rules keep <code>backend/</code> halves and server-only imports out of the browser
        bundle; the credential scan is the net under them - for a credential typed straight into
        browser code, one a dependency carries, and a server-only environment value that reached the
        output some other way (a <code>define</code>, a prerendered page, a copied{" "}
        <code>public/</code> file). <code>nifra check</code> (NF-C032, an error) scans each app&apos;s
        browser-zone modules and every file in <code>public/</code>; the build runs the same net on
        what it publishes - every emitted file with its inline source maps decoded, every{" "}
        <code>public/</code> copy, every prerendered page - and matches the values of the build
        environment&apos;s non-public variables there, raw and URL-, base64-, JSON- and
        HTML-encoded. A <code>PUBLIC_</code>-prefixed variable is public by declaration.
      </p>
      <p>Five rules:</p>
      <ul>
        <li>
          <b>Known token formats</b> - AWS access keys, Stripe secret keys and webhook secrets,
          GitHub, Slack (tokens and webhook URLs), OpenAI, Anthropic, SendGrid, Twilio, Mailgun, npm,
          and a Supabase service-role JWT.
        </li>
        <li>
          <b>PEM private keys</b> - a block with a body present, not a parser&apos;s bare{" "}
          <code>-----BEGIN PRIVATE KEY-----</code> constant.
        </li>
        <li>
          <b>URLs with a password</b> - <code>{"postgres://user:password@host"}</code>, unless the
          password is a placeholder.
        </li>
        <li>
          <b>Assigned secrets</b> - a random literal given to a secret-like name, in first-party
          source only: <code>{`apiKey: "..."`}</code>, a quoted header name including its hyphens (
          <code>{`"x-api-key": "..."`}</code>), a header set by call (
          <code>{`headers.set("x-api-key", ...)`}</code>), a pair in{" "}
          <code>new Headers([...])</code>, and <code>Authorization</code> read into its{" "}
          <code>Bearer</code> token or <code>Basic</code> credentials. A credential written as a URL
          query parameter (<code>{`?api_key=...`}</code>) or a cookie pair (
          <code>{`Cookie: session=...`}</code>, <code>document.cookie</code>) is found the same way,
          including a URL-encoded value (a percent-encoded parameter name, such as{" "}
          <code>api%5Fkey</code>, is not matched).
        </li>
        <li>
          <b>Private env values</b> - the value of a build variable whose name says secret (
          <code>TOKEN</code>, <code>API_KEY</code>, <code>DATABASE_URL</code>, …) or that looks
          random, in any encoding above. A defined set of recognized ambient shell, OS and CI names
          is skipped unless the name itself looks secret-like. Other names are scanned when they
          look secret-like, contain a credential URL, or hold a random-looking value.
        </li>
      </ul>
      <p>
        Deliberate skips: keys public by design (Stripe <code>pk_</code>, Google <code>AIza</code>,
        reCAPTCHA <code>6L</code>, <code>G-</code> and <code>UA-</code> ids), placeholders (
        <code>changeme</code>, <code>&lt;your-key-here&gt;</code>, a whole-value stand-in such as{" "}
        <code>your_signing_secret</code> or an interpolated shell value), low-entropy and word-shaped
        values, and labels inside a message catalog (<code>{`password: "Lykilorð"`}</code>). A
        finding never prints the value: the rule, the location, and a preview of the first few
        characters plus the length. When a match sits in a content-hashed output file, the build
        names the module it came from.
      </p>
      <p>
        A reviewed false positive can be exempted in <code>nifra.config.ts</code>. A <code>file</code>{" "}
        exemption suppresses that rule throughout the named file, so the same credential in another
        file still fails. For <code>private-env-value</code>, an <code>env</code> exemption suppresses
        every finding from that variable anywhere in scanned output; use it only when publishing that
        value everywhere it appears is intended. Every exemption needs its rule and reason, or the
        build refuses:
      </p>
      <CodeBlock code={SECRET_EXEMPTIONS} />
      <p>
        The net is a heuristic, not a guarantee. A credential inside a longer string is found when it
        sits in a URL query parameter or a cookie pair with a secret-like name; a random value given
        to a name the scan does not judge secret-like is not the <code>assigned-secret</code> rule&apos;s
        target. Keep credentials in a route&apos;s backend half or under <code>backend/</code>, and
        rotate any that were ever committed.
      </p>
    </div>
  )
}
