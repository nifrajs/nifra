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
      // The island walks this exact shape, so keep it free of whitespace between tags.
      children: html`<div><button type="button">-</button><output>${data.initial}</output><button type="button">+</button></div>`,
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
      data: { initial: 42 },
      clientEntry: "/client.js",
      title: "Nifra + @nifrajs/web-blood",
    }),
  )
  .get("/client.js", asset("target/web/client.js", "text/javascript"))
  .get(
    "/assets/nifra_blood_counter.wasm",
    asset("target/wasm32/release/nifra_blood_counter.wasm", "application/wasm"),
  )

if (import.meta.main) app.listen(Number(process.env.PORT ?? 3000))
