import { server } from "@nifrajs/core/server"
import { renderPage } from "@nifrajs/web"
import { type BloodRenderResult, bloodIsland, createBloodAdapter, html } from "@nifrajs/web-blood"

const WASM_URL = "/assets/nifra_blood_search.wasm"
const products = ["apple", "apricot", "banana", "blueberry", "cherry", "grape"]
const adapter = createBloodAdapter({ wasmUrl: WASM_URL })

const Layout = ({ children }: { readonly children?: BloodRenderResult }) => html`
  <main id="main-content">${children}</main>
`

const Page = ({ data }: { readonly data: { readonly names: readonly string[] } }) => html`
  <section>
    <h1>Nifra + Blood search and signup</h1>
    ${bloodIsland({
      name: "search",
      wasmUrl: WASM_URL,
      strategy: "load",
      props: { names: data.names, email: "" },
      // The island walks this exact shape, so keep it free of whitespace between tags.
      children: html`<div><input type="search" aria-label="Filter products"><p>${`Showing ${data.names.length}`}</p><form novalidate><input type="email" aria-label="Email"><button>Join</button><output>Join the list.</output></form><ul>${data.names.map((name) => html`<li>${name}</li>`)}</ul></div>`,
    })}
  </section>
`

const asset = (path: string, type: string) => () =>
  new Response(Bun.file(`${import.meta.dir}/${path}`), { headers: { "content-type": type } })

export const app = server()
  .get("/", () =>
    renderPage({
      adapter,
      chain: [Layout, Page],
      data: { names: products },
      clientEntry: "/client.js",
      title: "Nifra + Blood search",
    }),
  )
  .get("/client.js", asset("target/web/client.js", "text/javascript"))
  .get(WASM_URL, asset("target/wasm32/release/nifra_blood_search.wasm", "application/wasm"))

if (import.meta.main) app.listen(Number(process.env.PORT ?? 3000))
