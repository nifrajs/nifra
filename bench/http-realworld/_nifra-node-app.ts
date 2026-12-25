/** The app every nifra Node row serves, whichever server is under it. */
import { responseObserver } from "../../packages/core/dist/response-observer.js"
import { makeNifraApp } from "./_nifra-app.ts"
import { hash } from "./body-hash.ts"

/** The shared app, with the body-hash middleware when `body` is set. */
export function makeNifraNodeApp(body: boolean): ReturnType<typeof makeNifraApp> {
  const app = makeNifraApp()
  if (body) {
    app.use(responseObserver()).onResponseBody(
      (body, headers) => {
        headers.set("x-body-hash", hash(body))
        return undefined
      },
      (body, res) => {
        res.headers ??= {}
        res.headers["x-body-hash"] = hash(body)
        return undefined
      },
    )
  }
  return app
}
