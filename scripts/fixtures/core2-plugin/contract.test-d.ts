import { client } from "@nifrajs/client"
import { type AnyServer, definePlugin, server } from "@nifrajs/core"
import { server as edge } from "@nifrajs/edge"
import type { PluginHost } from "@nifrajs/kit"
import type { Equal, Expect } from "@nifrajs/test-utils"
import type { ServerTypeUnpinned } from "../../../packages/core/src/server/plugin.ts"

const base = server().get("/users/:id", (c) => ({ id: c.params.id }))
export type Unpinned = Expect<Equal<ServerTypeUnpinned<AnyServer>, true>>
export type Pinned = Expect<Equal<ServerTypeUnpinned<typeof base>, false>>
const unpinned = definePlugin("collapsed", (app) => app)
// @ts-expect-error An unpinned core callback has erased the route registry.
base.use(unpinned)
// @ts-expect-error A non-server callback cannot register as a plugin.
definePlugin("nothing", (app: { x: string }) => app)

const edgeApp = edge()
const edgeOnly = definePlugin("edge", (app: typeof edgeApp) => app)
export type EdgeOnly = Expect<Equal<ReturnType<typeof edgeOnly>, typeof edgeApp>>
const portable = definePlugin("portable", <Host extends PluginHost>(app: Host) => app)
const afterEdge = portable(edgeApp)
const afterCore = portable(base)
export type EdgePreserved = Expect<Equal<typeof afterEdge, typeof edgeApp>>
export type CorePreserved = Expect<Equal<typeof afterCore, typeof base>>

const user = definePlugin("user", (app: typeof base) => app.decorate("name", "guest"))
const app = afterCore.use(user).get("/profile", (c) => ({ name: c.name }))
const api = client<typeof app>("")
const response = await api.users({ id: "3" }).get()
if (response.ok) {
  const id: string = response.data.id
  void id
  // @ts-expect-error The route response must not widen into an unchecked object.
  response.data.missing
}
// @ts-expect-error The users route still requires an id.
api.users({}).get()
const profile = await api.profile.get()
if (profile.ok) {
  const name: string = profile.data.name
  void name
  // @ts-expect-error The context-derived field is a string.
  const numeric: number = profile.data.name
  void numeric
}

const installed = base.use(portable)
export type RegistryPreserved = Expect<Equal<typeof installed, typeof base>>
const explicit = definePlugin<typeof base, typeof base>("explicit", (app) => app)
export type Explicit = Expect<Equal<ReturnType<typeof explicit>, typeof base>>
