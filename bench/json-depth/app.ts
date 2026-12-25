import { server } from "@nifrajs/core/server"

const anyBody = {
  "~standard": { version: 1 as const, vendor: "bench", validate: (value: unknown) => ({ value }) },
}

export const makeApp = (off: boolean) =>
  server(off ? { maxJsonDepth: 0 } : {}).post("/p", { body: anyBody }, () => ({ ok: true }))
