import { server } from "@nifrajs/core/server"
import { renderPage } from "@nifrajs/web"
import { type BloodRenderResult, bloodIsland, createBloodAdapter, html } from "@nifrajs/web-blood"

const adapter = createBloodAdapter({ wasmUrl: "/assets/nifra_blood_counter.wasm" })

const Layout = ({ children }: { readonly children?: BloodRenderResult }) => html`
  <main id="main-content">${children}</main>
`

const Page = ({ data }: { readonly data: { readonly initial: number } }) => html`
  <section>
    <h1>Nifra + Blood WASM Island</h1>
    ${bloodIsland({
      name: "counter",
      wasmUrl: "/assets/nifra_blood_counter.wasm",
      strategy: "visible",
      props: { initial: data.initial },
      children: html`<div data-counter>${data.initial}</div>`,
    })}
  </section>
`

export const app = server().get("/", () =>
  renderPage({
    adapter,
    chain: [Layout, Page],
    data: { initial: 42 },
    clientEntry: "/client.js",
    title: "Nifra + @nifrajs/web-blood",
  }),
)
