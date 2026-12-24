import { CodeBlock } from "../../shared/highlight"
import { docsMeta } from "../../shared/meta"

export const meta = docsMeta(
  "/docs/verification",
  "Nifra - Verification ladder",
  "Six cumulative levels, from a typed contract to formal proofs, that say what a Nifra project actually proves.",
)

const LEVELS = `# What does this project prove right now?
nifra levels

# Fail CI below a level the project already reached.
nifra levels --min 2

# The same report an agent reads over MCP (nifra_levels).
nifra levels --json`

const OUTPUT = `L0  typed contract        ok
L1  route assurance       ok
L2  capability lockfile   ok
L3  route manifest        FAIL  manifest drifted from routes: run \`nifra manifest emit\`
L4  invariant-tested      FAIL  no isolated invariant executor configured
L5  formally verified     FAIL  NF-V301: Proof Certificate missing (nifra.proof.json)

achieved: 2`

const CONFIG = `// nifra.assurance.ts
// doc-check: skip - policy rules and the isolated executor are app-specific
import { defineAssuranceConfig } from "@nifrajs/core/assurance"
import { backend } from "./backend"

export default defineAssuranceConfig({
  source: backend,
  policy: { rules: [/* ... */] },
  capabilities: { lockfile: "capabilities.lock.json", policy: { /* ... */ } },
  manifest: { path: "nifra.manifest.json" },
  invariants: {
    // L4 fuzzes the contract, so it needs an app you are willing to throw hostile
    // input at. Point this at an isolated instance, never a live one.
    executor: (request) => backend.fetch(request),
  },
})`

const FIXTURES = `// nifra.assurance.ts
// doc-check: skip - the backend and its seed data are app-specific
import { defineAssuranceConfig } from "@nifrajs/core/assurance"
import { createBackend } from "./backend"

export default defineAssuranceConfig({
  source: createBackend({ rows: new Map() }),
  policy: { rules: [/* ... */] },
  invariants: {
    // Called once per L4 run, before its first case - never when this file is imported, so
    // \`nifra check\` and \`nifra assure\` provision nothing.
    setup: async () => {
      const id = crypto.randomUUID()
      const rows = new Map([[id, { id, owner: "fixture" }]])
      const target = createBackend({ rows })
      return {
        executor: (request) => target.fetch(request),
        // Names the row this run created, so no executor rewrites a placeholder id.
        witnesses: { "PATCH /rows/:id": { params: { id }, body: { title: "ok" } } },
        teardown: () => rows.clear(), // runs after a failing run too
      }
    },
    // Known-good inputs for schemas L4 cannot synthesize, when they are known up front.
    witnesses: { "POST /rows": { body: { title: "ok" } } },
    // Attach what the app needs on every case: a session, a signed token.
    prepareRequest: (request) => {
      const headers = new Headers(request.headers)
      headers.set("cookie", "session=fixture")
      return new Request(request, { headers })
    },
  },
})`

const VERIFY = `# Prove everything and write nifra.proof.json.
nifra verify --emit-cert

# Fail unless the committed certificate still matches the source.
nifra verify --verify-cert

# The full ladder, L0 through L5.
nifra levels --min 5`

const POLICY = `// backend/policy.ts
"use nifra-verified"

// Automatic extraction reads named interfaces, not inline object types.
export interface OrderActor {
  readonly tenantId: string
  readonly role: "admin" | "member" | "guest"
}

export interface OrderResource {
  readonly tenantId: string
}

export function canReadOrder(actor: OrderActor, resource: OrderResource): boolean {
  return actor.role !== "guest" && actor.tenantId === resource.tenantId
}

export function refundBalance(balance: number, amount: number): { readonly remaining: number } {
  return { remaining: balance - amount }
}`

const PROOF = `// nifra.assurance.ts
// doc-check: skip - the backend and policy modules are app-specific
import { defineAssuranceConfig } from "@nifrajs/core/assurance"
import { defineContractProof, v } from "@nifrajs/verify"
import { backend } from "./backend/app.ts"
import { refundBalance } from "./backend/policy.ts"

const refundProof = defineContractProof({
  id: "orders.refund.non-negative-balance",
  module: "backend/policy.ts",
  input: { balance: v.int({ min: 0 }), amount: v.int({ min: 0 }) },
  requires: (balance, amount) => amount <= balance,
  handler: refundBalance,
  ensures: (balance, amount, result) =>
    result.remaining >= 0 && result.remaining + amount === balance,
})

export default defineAssuranceConfig({
  source: backend,
  policy: { rules: [{ name: "verified-api", match: {}, require: [] }] },
  // Only what L5 adds. L2 to L4 still need capabilities, manifest and invariants, as above.
  verification: {
    // On by default: obligations are also extracted from your code.
    auto: true,
    proofs: [refundProof],
  },
})`

const CONTRACTS = `// nifra.assurance.ts
// doc-check: skip - the backend is app-specific
import { defineAssuranceConfig, NIFRA_ASSURANCE } from "@nifrajs/core/assurance"
import { backend } from "./backend"

export default defineAssuranceConfig({
  source: backend,
  policy: {
    rules: [/* first match owns each route: classify by path, method, capability ... */],
    // Checked on every route it matches, whichever rule owns the route.
    baseline: [
      {
        name: "response-contract",
        match: { hasResponse: true },
        require: [NIFRA_ASSURANCE.RESPONSE_CONTRACT],
      },
    ],
  },
})`

export default function Verification() {
  return (
    <div className="prose">
      <h1 className="page">Verification ladder</h1>
      <p className="lead">
        "It compiles" and "it is secure" are different claims. The ladder makes the difference
        legible: six levels, each earned, so a project can state what it proves instead of what it
        hopes.
      </p>

      <h2>The six levels</h2>
      <p>
        Levels are <strong>cumulative</strong>. A level only counts when every level below it holds,
        so <code>achieved</code> is the highest rung with unbroken support underneath, and it is{" "}
        <code>-1</code> when even L0 fails.
      </p>
      <ul>
        <li>
          <strong>L0 typed contract</strong> - <code>nifra check</code> passes and the compiler
          confirms the types across the frontend and backend.
        </li>
        <li>
          <strong>L1 route assurance</strong> - every route is classified, and the enforcement a rule
          requires is actually installed.
        </li>
        <li>
          <strong>L2 capability lockfile</strong> - declared effects match a reviewed lockfile, so a
          route that starts writing to the database shows up in review.
        </li>
        <li>
          <strong>L3 route manifest</strong> - the committed trust artifact still matches the routes,
          evidence, effects, and response classification it was emitted from.
        </li>
        <li>
          <strong>L4 invariant-tested</strong> - contract-derived invariants ran against an isolated
          executor with nothing skipped.
        </li>
        <li>
          <strong>L5 formally verified</strong> - the proof obligations are discharged by the Z3
          solver and the model checkers, and a current Proof Certificate records them.
        </li>
      </ul>

      <h2>Run it</h2>
      <CodeBlock code={LEVELS} lang="sh" />
      <CodeBlock code={OUTPUT} lang="text" />
      <p>
        Every level that does not hold explains itself, so the output is a work list rather than a
        verdict. <code>--min &lt;n&gt;</code> is the CI floor: pin it to the level you have reached and
        the build fails when a change quietly costs you a rung.
      </p>

      <h2>Wiring the levels</h2>
      <p>
        L0 needs nothing. L1 through L5 hang off <code>nifra.assurance.ts</code>, and each one you
        configure is a level you can start claiming.
      </p>
      <CodeBlock code={CONFIG} lang="ts" />
      <p>
        L4 requires an <strong>explicit</strong> executor. Invariant runs send deliberately hostile
        input, so Nifra will not guess which app to point them at; a level that fuzzed your live
        server by default would be a footgun, and a skipped route is reported rather than passed over
        in silence.
      </p>
      <p>
        An app that needs a session, real row ids or signed tokens passes them to the runner instead of
        rewriting requests inside the executor: <code>witnesses</code>, <code>prepareRequest</code>,{" "}
        <code>isRejected</code>, <code>include</code> and <code>maxMutationsPerInput</code> on{" "}
        <code>invariants</code> reach every L4 run, from <code>nifra levels</code> and the{" "}
        <code>nifra_levels</code> MCP tool alike. <code>setup</code> provisions a throwaway target only
        when L4 runs: it is called once, before the run generates its first case, and its{" "}
        <code>teardown</code> always runs after the run, a failing one included. What a success
        witness must name often exists only once the target is up - a real slug, a row id, a
        signed-in session - so <code>setup</code> may return <code>witnesses</code> and{" "}
        <code>prepareRequest</code> too. Its witnesses are merged over the static ones, a{" "}
        <code>"METHOD /path"</code> in both taking the setup&apos;s, and validated the same way; its{" "}
        <code>prepareRequest</code> replaces the static one. <code>nifra levels</code> lists the
        witnesses that came from <code>setup</code> under L4, and the <code>nifra_levels</code> result
        carries them as <code>setupWitnesses</code>. A harness that runs L4 itself merges a setup
        result with <code>applyInvariantSetup</code> from <code>@nifrajs/core/assurance</code>. The
        example keeps its target in memory; a database or container belongs in your own{" "}
        <code>setup</code>.
      </p>
      <CodeBlock code={FIXTURES} lang="ts" />

      <h2>Response contracts</h2>
      <p>
        Next to the ladder, <code>nifra levels</code> counts the routes that declare a{" "}
        <code>response</code> or <code>errors</code> schema and how each is held at runtime:{" "}
        <i>enforced</i>, <i>warn-only</i> (checked, original payload still sent) or <i>typed-only</i>{" "}
        (no <code>responseContract()</code> covers it). A typed-only route is usually registered on a
        server other than the one the plugin is installed on, or before it; the report names the routes
        and says which.
      </p>
      <p>
        The count does not fail a level on its own. To make L1 require enforcement, add a{" "}
        <code>baseline</code> rule selecting <code>hasResponse: true</code>: unlike{" "}
        <code>rules</code>, where the first match owns a route, a baseline rule is checked on every
        route it matches, so one entry covers every class. A new app from <code>create-nifra</code>{" "}
        ships this baseline in its <code>nifra.assurance.ts</code>, beside the{" "}
        <code>responseContract(&quot;enforce&quot;)</code> its backend installs.{" "}
        <code>nifra assure --strict</code> also fails while any declared route is typed-only or
        warn-only.
      </p>
      <CodeBlock code={CONTRACTS} lang="ts" />

      <h2 id="formal-verification">L5: formal verification</h2>
      <p>
        L4 tries many inputs. L5 proves a property for every input the proof covers, and returns a
        counterexample when it does not hold. The CLI includes the verifier. Add{" "}
        <code>@nifrajs/verify</code> to write proofs of your own, and install{" "}
        <a href="https://github.com/Z3Prover/z3">Z3</a>; set <code>NIFRA_Z3_PATH</code> when the
        binary is not in a standard place.
      </p>
      <CodeBlock code={"bun add -d @nifrajs/verify"} lang="sh" />

      <h3>What gets checked</h3>
      <ul>
        <li>
          Modules marked <code>"use nifra-verified"</code> must stay inside a TypeScript subset the
          prover can model.
        </li>
        <li>Policy and contract proofs, solved by Z3.</li>
        <li>Frontend state machines and predictive UI convergence, explored by a model checker.</li>
        <li>A static check that SQL queries are scoped to a tenant.</li>
      </ul>
      <p>
        With <code>verification.auto</code>, obligations are extracted from your code without extra
        proof files. Write a proof yourself for an invariant only your domain knows:
      </p>
      <CodeBlock code={POLICY} />
      <CodeBlock code={PROOF} />

      <h3>Run it</h3>
      <CodeBlock code={VERIFY} lang="sh" />
      <p>
        <code>--sign &lt;key-ref&gt;</code> signs the certificate with Ed25519, and{" "}
        <code>requireSignature</code> makes L5 fail without a valid signature.{" "}
        <code>--sarif</code> writes diagnostics for code scanning. <code>requireRouteProofs</code>{" "}
        makes every matching route carry a proof. <code>nifra verify</code> no longer runs your
        package scripts; use <code>nifra verify --release</code> for that.
      </p>

      <h3>What a pass does not mean</h3>
      <ul>
        <li>
          Model checks are bounded: they cover the states and inputs the proof declares, up to{" "}
          <code>maxStates</code>.
        </li>
        <li>
          Reachability is not termination. Proving that some path leads back to idle does not prove
          that every run settles.
        </li>
        <li>
          Declared boundaries around external I/O are assumptions. The certificate lists them as
          assumed, not proved.
        </li>
      </ul>
      <p>
        <code>examples/verified-app</code> reaches L5 across a backend and a frontend.{" "}
        <code>@nifrajs/verify-core</code> is the same engine without the Nifra adapter.
      </p>

      <h2>For coding agents</h2>
      <p>
        The <code>nifra_levels</code> MCP tool returns the same{" "}
        <code>{"{ achieved, levels[] }"}</code> report. An agent can read what its change proved, and a
        level that regressed comes back with the reason it broke. <code>nifra_verify</code> returns{" "}
        <code>NF-V###</code> diagnostics with counterexamples or the shortest failing trace. Signing
        is available from the CLI only.
      </p>
    </div>
  )
}
