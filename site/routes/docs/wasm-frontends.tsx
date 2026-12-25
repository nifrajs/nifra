import { href } from "@nifrajs/web-react/router"
import { CodeBlock } from "../../shared/highlight"
import { docsMeta } from "../../shared/meta"

export const meta = docsMeta(
  "/docs/wasm-frontends",
  "Nifra - Rust and Blood frontends",
  "Server-rendered native HTML with Rust or Blood WebAssembly islands, a shared binary DOM bridge and contract types generated from your route schemas.",
)

const INSTALL = `bun add @nifrajs/web-rust

# Blood releases are published under the experimental dist-tag.
bun add @nifrajs/web-blood@experimental`

const SERVER = `import { server } from "@nifrajs/core/server"
import { renderPage } from "@nifrajs/web"
import { html, type RustRenderResult, rustAdapter } from "@nifrajs/web-rust"
import { rustIsland } from "@nifrajs/web-rust/islands"

const Layout = ({ children }: { children?: RustRenderResult }) => html\`
  <main id="main-content">\${children}</main>
\`

const Page = ({ data }: { data: { totalRows: number } }) => html\`
  <section>
    \${rustIsland({
      name: "market-grid",
      wasmUrl: "/assets/app.wasm",
      strategy: "load",
      props: { totalRows: data.totalRows },
      children: html\`<div role="grid" aria-rowcount="\${data.totalRows}">Loading...</div>\`,
    })}
  </section>
\`

export const app = server().get("/", () =>
  renderPage({
    adapter: rustAdapter,
    chain: [Layout, Page],
    data: { totalRows: 100_000 },
    clientEntry: "/client.js",
    title: "Market",
  }),
)`

const CLIENT = `// client.ts
// doc-check: skip - browser entry; the sample checker has no DOM lib
import { hydrateRustIslands } from "@nifrajs/web-rust/islands"

hydrateRustIslands(document)`

const CARGO = `[lib]
crate-type = ["cdylib", "rlib"]

[dependencies]
# Paths into a checkout of the nifra repository.
nifra-ui-reactive = { path = "../nifra/native/nifra-engine/crates/nifra-ui-reactive" }
nifra-ui-dom = { path = "../nifra/native/nifra-engine/crates/nifra-ui-dom" }
nifra-ui-macro = { path = "../nifra/native/nifra-engine/crates/nifra-ui-macro" }`

const TEMPLATE = `use nifra_ui_dom::TemplateSpec;
use nifra_ui_macro::template;

const COUNTER_TPL: TemplateSpec = template! {
    <div class="counter-island">
        <button type="button" aria-label="Decrement count" on:click={0}>"-"</button>
        <output aria-live="polite">{1}</output>
        <button type="button" aria-label="Increment count" on:click={2}>"+"</button>
    </div>
};`

const RUST_BUILD = `cargo build --release --target wasm32-unknown-unknown`

const BLOOD_SERVER = `import { bloodIsland, createBloodAdapter, html } from "@nifrajs/web-blood"

export const adapter = createBloodAdapter({ wasmUrl: "/assets/nifra_blood_counter.wasm" })

export const Page = ({ data }: { readonly data: { readonly initial: number } }) => html\`
  <section>
    \${bloodIsland({
      name: "counter",
      wasmUrl: "/assets/nifra_blood_counter.wasm",
      strategy: "visible",
      props: { initial: data.initial },
      // The island walks this exact shape, so keep it free of whitespace between tags.
      children: html\`<div><button type="button">-</button><output>\${data.initial}</output><button type="button">+</button></div>\`,
    })}
  </section>
\``

const BLOOD_BUILD = `// build.ts
import { buildBloodWasmCommand } from "@nifrajs/web-blood/plugin"

const plan = buildBloodWasmCommand({
  manifestPath: \`\${import.meta.dir}/package.blood\`,
  packageName: "nifra-blood-counter",
  optimizeWasm: false,
})

// The planner does not run the compiler; your build script does.
for (const args of [plan.checkArgs, plan.buildArgs]) {
  const run = Bun.spawnSync(["blood", ...args], {
    cwd: plan.cwd,
    stdout: "inherit",
    stderr: "inherit",
  })
  if (run.exitCode !== 0) process.exit(run.exitCode ?? 1)
}`

export default function WasmFrontends() {
  return (
    <div className="prose">
      <h1 className="page">Rust and Blood frontends</h1>
      <p className="lead">
        Write the interactive parts of a page in Rust or Blood, compiled to WebAssembly. The server
        still renders real HTML, and routing, auth, CSRF, body limits and data loading stay in Nifra.
      </p>

      <h2>Which one</h2>
      <table>
        <thead>
          <tr>
            <th>Package</th>
            <th>Island language</th>
            <th>Status</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>
              <code>@nifrajs/web-rust</code>
            </td>
            <td>Rust</td>
            <td>The guest crates are used from the repository; they are not on crates.io.</td>
          </tr>
          <tr>
            <td>
              <code>@nifrajs/web-blood</code>
            </td>
            <td>
              <a href="https://github.com/anomalyco/blood">Blood</a>
            </td>
            <td>
              Experimental. Blood is pre-alpha, with no backward compatibility before 1.0, known
              ownership-checker gaps and unaudited cryptography and TLS.
            </td>
          </tr>
        </tbody>
      </table>
      <CodeBlock code={INSTALL} lang="sh" />

      <h2>How it fits together</h2>
      <ul>
        <li>
          The adapter renders pages from <code>html</code> templates on the server, with layouts,{" "}
          <a href={href({ to: "/docs/keep-alive" })}>keep-alive</a> and{" "}
          <a href={href({ to: "/docs/partial-prerendering" })}>partial prerendering</a>.
        </li>
        <li>
          An island wraps server-rendered markup. Its <code>.wasm</code> module loads according to the
          island strategy and attaches to that markup. See{" "}
          <a href={href({ to: "/docs/islands" })}>Islands</a>.
        </li>
        <li>
          The module changes the DOM through a bounds-checked binary bridge that both packages share.
        </li>
      </ul>
      <blockquote>
        [!WARNING] Load only modules you built or fully trust. The bridge parses a module's template
        HTML into the live page, so inline event handlers in it run. A CSP without{" "}
        <code>'unsafe-inline'</code> in <code>script-src</code> blocks them.
      </blockquote>

      <h2>Rust</h2>
      <h3>Server and client</h3>
      <CodeBlock code={SERVER} />
      <CodeBlock code={CLIENT} />
      <p>
        Your server also serves the two assets the page asks for: <code>/client.js</code>, bundled
        from <code>client.ts</code>, and <code>/assets/app.wasm</code>, the crate&apos;s build output.{" "}
        <code>examples/web-rust/server.ts</code> does both.
      </p>

      <h3>The island crate</h3>
      <CodeBlock code={CARGO} lang="text" filename="Cargo.toml" />
      <p>
        <code>template!</code> splits static HTML from dynamic slots at compile time, and the build
        fails on a missing <code>alt</code>, an unlabeled icon button, a clickable{" "}
        <code>&lt;div&gt;</code> without a role and tab index, nested interactive elements or invalid
        ARIA attributes.
      </p>
      <CodeBlock code={TEMPLATE} lang="text" filename="Rust" />
      <CodeBlock code={RUST_BUILD} lang="sh" />
      <p>
        <code>examples/web-rust</code> is a complete app with the crate, the server, a 100,000-row{" "}
        <code>VirtualList</code> and a canvas heatmap island (
        <code>@nifrajs/web-rust/canvas</code>) for views that need thousands of primitives.
      </p>

      <h2>Blood</h2>
      <p>
        You need Blood 0.0.23, Clang 16 or newer and <code>wasm-ld</code>.
      </p>
      <h3>Server</h3>
      <CodeBlock code={BLOOD_SERVER} />
      <h3>Build</h3>
      <CodeBlock code={BLOOD_BUILD} />
      <p>
        In the browser entry, call <code>hydrateBloodIslands(document)</code> from{" "}
        <code>@nifrajs/web-blood/islands</code>. <code>examples/web-blood</code> is a working counter
        island, including the Blood encoder for the DOM bridge.
      </p>

      <h3>What a module imports and exports</h3>
      <table>
        <thead>
          <tr>
            <th>Direction</th>
            <th>Name</th>
            <th>Purpose</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>import</td>
            <td>
              <code>env.nifra_flush</code>, <code>env.nifra_init_strings</code>
            </td>
            <td>
              Declared with <code>extern service</code>; needs{" "}
              <code>ld_flags: ["--allow-undefined"]</code>.
            </td>
          </tr>
          <tr>
            <td>import</td>
            <td>
              <code>env.nifra_save(ptr, len)</code>, <code>env.nifra_load(ptr, len)</code>
            </td>
            <td>Keep bytes between events. Load returns their length and writes only if they fit.</td>
          </tr>
          <tr>
            <td>export</td>
            <td>
              <code>nifra_init_props(json: [u8])</code>
            </td>
            <td>Receives the island props.</td>
          </tr>
          <tr>
            <td>export</td>
            <td>
              <code>on_evt(event, handler, key, mods) -&gt; i32</code>
            </td>
            <td>A non-zero result prevents the default action.</td>
          </tr>
          <tr>
            <td>export</td>
            <td>
              <code>on_str_evt(event, handler, ptr, len) -&gt; i32</code>
            </td>
            <td>Receives the value of an input or change event.</td>
          </tr>
          <tr>
            <td>export</td>
            <td>
              <code>blood_alloc</code>, <code>blood_free</code>
            </td>
            <td>Emitted by Blood; the loader places strings with them.</td>
          </tr>
        </tbody>
      </table>
      <p>
        Input and change events arrive at <code>on_str_evt</code> with the field&apos;s value. Blood has
        no mutable globals, so an island saves what it needs between events with{" "}
        <code>env.nifra_save</code> and reads it back with <code>env.nifra_load</code>.{" "}
        <code>examples/web-blood-search</code> does both.
      </p>

      <h3>Blood safety controls</h3>
      <ul>
        <li>
          <code>.wasm</code> URLs must be same-origin unless an HTTPS origin is allowlisted.
        </li>
        <li>
          Island props are capped in bytes, depth and key count, and prototype keys are rejected.
        </li>
        <li>
          Release builds use an isolated <code>--db</code> store, and <code>nifra check</code> fails on
          git-tracked <code>.blood/</code> files.
        </li>
        <li>
          Call <code>auditBloodBrowserEffects</code> from your build script to catch host I/O or
          unaudited crypto in modules meant for the browser.
        </li>
      </ul>

      <h2>Types from your route schemas</h2>
      <p>
        <code>nifra contracts snapshot</code> generates types for the island from each route&apos;s{" "}
        <code>response</code>, <code>body</code>, <code>params</code> and <code>query</code> schemas,
        so a backend change that the island does not handle fails to compile. Run it once in a new
        project: it also writes <code>contracts.lock.json</code>, and with that lock present{" "}
        <code>nifra check</code> refreshes the types too.
      </p>
      <table>
        <thead>
          <tr>
            <th>Project uses</th>
            <th>Generated file</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>
              <code>@nifrajs/web-rust</code>
            </td>
            <td>
              <code>.nifra/rust-contracts/mod.rs</code> (<code>serde</code> structs)
            </td>
          </tr>
          <tr>
            <td>
              <code>@nifrajs/web-blood</code>
            </td>
            <td>
              <code>.nifra/blood-contracts/contracts.blood</code>
            </td>
          </tr>
        </tbody>
      </table>

      <p>
        Bridge and option errors are listed in <a href={href({ to: "/docs/errors" })}>Error codes</a>.
      </p>
    </div>
  )
}
