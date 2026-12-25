import { serve } from "@nifrajs/node"
import { makeApp } from "./app.ts"

await serve(makeApp(process.argv[3] === "off"), { port: Number(process.argv[2]) })
