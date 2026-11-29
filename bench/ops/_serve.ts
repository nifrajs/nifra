/** Server entry shared by the ops benches. A child prints one readiness line and optional RSS samples. */
import { app } from "./_app.ts"

const port = Number(process.env.PORT ?? 0)
const hostname = "127.0.0.1"
const runtime = process.env.OPS_RUNTIME ?? "bun"
const running = await (async () => {
  switch (runtime) {
    case "bun":
      return app.listen(port, { hostname })
    case "node": {
      const { serve } = await import("../../packages/node/dist/index.js")
      return serve(app, { port, hostname })
    }
    case "engine": {
      const { serve } = await import("../../packages/node-engine/dist/index.js")
      return serve(app, { port, hostname, validateHost: true })
    }
    case "uws": {
      const { serve } = await import("../../packages/node-uws/dist/index.js")
      return serve(app, { port, hostname })
    }
    case "deno": {
      const { serve } = await import("../../packages/deno/dist/index.js")
      return serve(app, { port, hostname })
    }
    default:
      throw new Error(`Unknown ops benchmark runtime: ${runtime}`)
  }
})()
console.log(`ready ${running.port}`)

const every = Number(process.env.RSS_EVERY_MS ?? 0)
if (every > 0) {
  setInterval(() => {
    console.log(`rss ${process.memoryUsage().rss}`)
  }, every)
}
