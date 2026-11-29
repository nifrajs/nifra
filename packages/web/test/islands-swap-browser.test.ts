import { expect, test } from "bun:test"
import { setTimeout } from "node:timers/promises"
import { fileURLToPath } from "node:url"
import {
  CHROME_LAUNCH_TIMEOUT_MS,
  findChrome,
  launchChrome,
} from "../../cli/test/headless-chrome.ts"

const chrome = findChrome()
if (chrome === undefined && process.env.CI !== undefined) {
  throw new Error("islands-swap-browser needs Chrome in CI: set NIFRA_TEST_CHROME to its binary")
}

const pageHTML = `<!doctype html>
<a id="replace" href="/replace" data-swap="replace:results">Replace</a>
<a id="slow" href="/slow" data-swap="replace:results">Slow</a>
<form id="filters" action="/form" data-swap="replace:results">
  <input name="q" value="two words">
  <button id="get" name="submit" value="get">Filter</button>
  <button id="post" formmethod="post">Save</button>
</form>
<div data-swap-slot="results" id="results">
  <span id="kept">First page</span>
  <div id="old" data-island="counter"><a id="more" href="/append" data-swap="append:results">More</a></div>
</div>
<script type="module">
  import { enableSwap } from "/swap.js"
  window.lifecycle = []
  const request = window.fetch.bind(window)
  window.fetch = (url, init) => {
    if (url.pathname === "/slow") {
      init.signal.addEventListener("abort", () => { window.slowAborted = true }, { once: true })
    }
    return request(url, init)
  }
  window.disposeSwap = enableSwap({ counter: element => {
    window.lifecycle.push("mount " + element.id)
    return () => window.lifecycle.push("unmount " + element.id)
  } })
</script>`

test.skipIf(chrome === undefined)(
  "island swaps preserve native forms, history, cancellation and island ownership",
  async () => {
    if (chrome === undefined) throw new Error("[test] Chrome is unavailable")
    const bundle = await Bun.build({
      entrypoints: [fileURLToPath(new URL("../src/islands-swap.ts", import.meta.url))],
      target: "browser",
    })
    const script = bundle.outputs[0]
    if (script === undefined) throw new Error("[test] no island swap bundle")
    const slowStarted = Promise.withResolvers<void>()
    const releaseSlow = Promise.withResolvers<void>()
    const requests: string[] = []
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(request) {
        const url = new URL(request.url)
        if (url.pathname === "/swap.js") return new Response(script)
        if (url.pathname === "/favicon.ico") return new Response(null, { status: 204 })
        const slot = request.headers.get("x-nifra-swap")
        if (slot === null)
          return new Response(pageHTML, { headers: { "content-type": "text/html" } })
        requests.push(url.pathname + url.search)
        if (url.pathname === "/slow") {
          slowStarted.resolve()
          await releaseSlow.promise
        }
        return new Response(
          `<span id="${url.pathname.slice(1)}-result" data-island="counter">Updated</span>`,
          {
            headers: { "content-type": "text/html", "x-nifra-swap": "results" },
          },
        )
      },
    })

    const page = await launchChrome(chrome).catch((error: unknown) => {
      server.stop(true)
      throw error
    })
    try {
      await page.goto(`http://127.0.0.1:${server.port}/`)
      await page.waitFor("typeof window.disposeSwap === 'function'")

      await page.evaluate("document.querySelector('#more').click()")
      await page.waitFor("document.querySelector('#append-result')")
      expect(
        await page.evaluate(
          "[location.pathname, !!document.querySelector('#kept'), !!document.querySelector('#more'), window.lifecycle]",
        ),
      ).toEqual(["/", true, false, ["mount old", "unmount old", "mount append-result"]])

      await page.evaluate("document.querySelector('#slow').click()")
      await Promise.race([
        slowStarted.promise,
        setTimeout(10_000, undefined, { ref: false }).then(() => {
          throw new Error("[test] the slow swap did not reach the server")
        }),
      ])
      expect(
        await page.evaluate("document.querySelector('#results').getAttribute('aria-busy')"),
      ).toBe("true")
      await page.evaluate("document.querySelector('#replace').click()")
      await page.waitFor("document.querySelector('#replace-result')")
      expect(await page.evaluate("window.slowAborted")).toBe(true)
      releaseSlow.resolve()
      expect(
        await page.evaluate(
          "[location.pathname, history.state.nifraSwap, document.querySelector('#results').hasAttribute('aria-busy')]",
        ),
      ).toEqual(["/replace", ["results"], false])

      expect(
        await page.evaluate(`document.querySelector('#filters').dispatchEvent(new SubmitEvent('submit', {
        bubbles: true, cancelable: true, submitter: document.querySelector('#post'),
      }))`),
      ).toBe(true)
      await page.evaluate(
        "document.querySelector('#filters').requestSubmit(document.querySelector('#get'))",
      )
      await page.waitFor("document.querySelector('#form-result')")
      expect(requests).toEqual(["/append", "/slow", "/replace", "/form?q=two+words&submit=get"])
      expect(await page.evaluate("location.search")).toBe("?q=two+words&submit=get")

      await page.evaluate("window.disposeSwap()")
      expect(await page.evaluate("window.lifecycle.slice(-4)")).toEqual([
        "mount replace-result",
        "unmount replace-result",
        "mount form-result",
        "unmount form-result",
      ])
      expect(page.errors).toEqual([])
    } finally {
      releaseSlow.resolve()
      server.stop(true)
      await page.close()
    }
  },
  CHROME_LAUNCH_TIMEOUT_MS + 30_000,
)
