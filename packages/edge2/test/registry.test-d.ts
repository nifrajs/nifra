import { client, type RegistryOf } from "@nifrajs/client"
import type { Equal, Expect } from "@nifrajs/test-utils"
import { type StandardSchemaV1, server } from "../src/index.ts"

declare const schema: StandardSchemaV1<string, number>
const app = server()
  .get("/users/:id", (c) => ({ id: c.params.id }))
  .post("/count", { body: schema }, (c) => c.body.toFixed())
type Routes = RegistryOf<typeof app>
export type UserOutput = Expect<Equal<Routes["/users/:id"]["GET"]["output"], { id: string }>>
export type CountInput = Expect<Equal<Routes["/count"]["POST"]["body"], string>>
const api = client<typeof app>("")
api.users({ id: "a" }).get()
api.count.post("123")
// @ts-expect-error A validated output cannot be sent as the wire input.
api.count.post(123)
// @ts-expect-error The dynamic segment requires its id.
api.users({}).get()
// @ts-expect-error The app has no delete route.
api.count.delete()
