import { isList } from "../internal/list.ts"
import type { AssuranceAttachment } from "../internal/route-assurance.ts"
import {
  NIFRA_ASSURANCE_IDS,
  normalizeAssuranceDeclarations,
  withRouteAssurance,
} from "../internal/route-assurance.ts"

/** Canonical evidence ids emitted by Nifra's official middleware modules. */
export const NIFRA_ASSURANCE = NIFRA_ASSURANCE_IDS

/** The seam `assure()` writes through: an evidence-only middleware bundle, applied like any other. */
interface AssurableServer {
  use(middleware: object): unknown
}

/** Publish enforcement evidence from OUTSIDE the plugin chain - the deployment shell that wraps the app, the mount site, or the call that hands it to `serve`. */
export function assure(
  app: unknown,
  evidence: AssuranceAttachment | readonly AssuranceAttachment[],
): void {
  const values: readonly AssuranceAttachment[] = isList(evidence) ? evidence : [evidence]
  const declarations = normalizeAssuranceDeclarations(
    values.map((item) => ({
      ...item,
      scope: item.scope ?? "global",
      provenance: "declared" as const,
    })),
  )
  for (const declaration of declarations) {
    if (declaration.scope === "plugin") {
      throw new Error('assure(): scope "plugin" may only annotate a plugin function')
    }
  }
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: The optional plugin installer is checked below before calling it.
  const target = app as Partial<AssurableServer>
  if (typeof target.use !== "function") {
    throw new TypeError("assure(): expected a nifra server")
  }
  // An evidence-only bundle: `use()` already reads declarations off what it applies, and a bundle
  // with no hooks registers nothing on any lifecycle array - so the kernel needs no seam of its own,
  // the request path is untouched, and an app that never calls `assure()` carries none of this.
  target.use(withRouteAssurance({}, declarations))
}
