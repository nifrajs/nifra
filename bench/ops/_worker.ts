import { toFetchHandler } from "@nifrajs/core/server"
import { app } from "./_app.ts"

export default toFetchHandler(app)
