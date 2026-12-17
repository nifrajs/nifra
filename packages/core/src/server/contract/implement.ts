import type { RouteSchema } from "../context.ts"
import type { EmptyRegistry, Registry } from "../registry.ts"
import { Server } from "../server.ts"
import type { ContractShape, HandlersFor, RegistryFromImpl } from "./types.ts"
/** Register every contract operation against the middleware already installed on the host. */
export function implement<
  const C extends ContractShape,
  H extends HandlersFor<C, Ctx>,
  R extends Registry = EmptyRegistry,
  Ctx = NonNullable<unknown>,
  HookOutput = never,
>(
  contract: C,
  handlers: H,
  app?: Server<R, Ctx, HookOutput>,
): Server<R & RegistryFromImpl<C, H, Ctx, HookOutput>, Ctx, HookOutput> {
  const target = app ?? new Server<R, Ctx, HookOutput>()
  const routes = Object.entries(contract).map(([name, op]) => {
    const errors =
      op.responses === undefined
        ? undefined
        : Object.fromEntries(
            Object.entries(op.responses)
              .filter(
                ([status, response]) => !status.startsWith("2") && response.schema !== undefined,
              )
              .map(([status, response]) => [Number(status), response.schema!]),
          )
    // Preserve the absence of a schema on routes that use the bare dispatch path.
    const schema: RouteSchema | undefined =
      op.params !== undefined ||
      op.headers !== undefined ||
      op.cookies !== undefined ||
      op.body !== undefined ||
      op.wire !== undefined ||
      op.validationOrder !== undefined ||
      op.query !== undefined ||
      op.response !== undefined ||
      (errors !== undefined && Object.keys(errors).length > 0) ||
      op.capabilities !== undefined ||
      op.idempotency !== undefined ||
      op.bodyLimit !== undefined ||
      op.classification !== undefined ||
      op.assurance !== undefined ||
      op.family !== undefined
        ? {
            ...(op.params !== undefined ? { params: op.params } : undefined),
            ...(op.headers !== undefined ? { headers: op.headers } : undefined),
            ...(op.cookies !== undefined ? { cookies: op.cookies } : undefined),
            ...(op.body !== undefined ? { body: op.body } : undefined),
            ...(op.wire !== undefined ? { wire: op.wire } : undefined),
            ...(op.validationOrder !== undefined
              ? { validationOrder: op.validationOrder }
              : undefined),
            ...(op.query !== undefined ? { query: op.query } : undefined),
            ...(op.response !== undefined ? { response: op.response } : undefined),
            ...(errors !== undefined && Object.keys(errors).length > 0 ? { errors } : undefined),
            ...(op.capabilities !== undefined ? { capabilities: op.capabilities } : undefined),
            ...(op.idempotency !== undefined ? { idempotency: op.idempotency } : undefined),
            ...(op.bodyLimit !== undefined ? { bodyLimit: op.bodyLimit } : undefined),
            ...(op.bodyLimitReason !== undefined
              ? { bodyLimitReason: op.bodyLimitReason }
              : undefined),
            ...(op.classification !== undefined
              ? { classification: op.classification }
              : undefined),
            ...(op.assurance !== undefined ? { assurance: op.assurance } : undefined),
            ...(op.family !== undefined ? { family: op.family } : undefined),
          }
        : undefined
    return {
      method: op.method,
      path: op.path,
      schema,
      handler: handlers[name]!,
    }
  })
  target.registerBatch(routes)
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: registerBatch installs exactly the operations reflected in RegistryFromImpl.
  return target as Server<R & RegistryFromImpl<C, H, Ctx, HookOutput>, Ctx, HookOutput>
}
