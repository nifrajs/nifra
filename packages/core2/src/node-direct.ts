import type { NodeOutcomeRuntime } from "./server/node-outcome-hook.ts"
import {
  nodeOutcomeFromResponse,
  nodeOutcomeToResponse,
  toNodeOutcome,
} from "./server/node-response.ts"
import type { IdentityPlugin } from "./server/runtime-config.ts"
import { INSTALL_NODE_DIRECT } from "./server/runtime-config.ts"

const NODE_OUTCOME_RUNTIME: NodeOutcomeRuntime = {
  toOutcome: toNodeOutcome,
  toResponse: nodeOutcomeToResponse,
  fromResponse: nodeOutcomeFromResponse,
  jsonContentType: "application/json;charset=utf-8",
  timeout: () => ({
    kind: "response",
    response: Response.json({ ok: false, error: "request_timeout" }, { status: 503 }),
  }),
}

/** The install seam a server exposes so the `nodeDirect()` plugin can hand it the renderer. */
interface NodeDirectInstallable {
  [INSTALL_NODE_DIRECT](runtime: NodeOutcomeRuntime): void
}

/** Enable `app.resolveNode()` for direct callers. Applying it twice is a no-op (named plugin dedupe). */
export function nodeDirect(): IdentityPlugin {
  const apply = <S extends object>(app: S): S => {
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: The plugin receives a Server with this internal Symbol.for installer.
    ;(app as S & NodeDirectInstallable)[INSTALL_NODE_DIRECT](NODE_OUTCOME_RUNTIME)
    return app
  }
  return Object.assign(apply, { pluginName: "nifra:node-direct" })
}

export type { NodeServeOutcome } from "./server/node-response.ts"
