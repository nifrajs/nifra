import type { IdentityPlugin } from "../runtime-config.ts"
import { INSTALL_RESPONSE_CONTRACT } from "../runtime-config.ts"
import { checkContract, KEEP, STRIP, schemaFor } from "./check.ts"
import { jsonSchemaOf } from "./projection.ts"
import { firstReport, strippedMessage } from "./report.ts"
import type {
  ResponseContractDefinition,
  ResponseContractMode,
  ResponseContractOptions,
  ResponseContractOutcome,
  ResponseContractReport,
  ResponseContractRuntime,
} from "./types.ts"
import { wireValueOf } from "./wire.ts"

interface ResponseContractInstallable {
  [INSTALL_RESPONSE_CONTRACT](runtime: ResponseContractRuntime): void
}

/** What the plugin reads off a server it was applied to, to name a route and to log a failing hook. */
interface ContractHost {
  readonly catalog: {
    entries(): readonly {
      readonly method: string
      readonly path: string
      readonly entry: { readonly responseContract?: { readonly definition: object } }
    }[]
  }
  readonly logger: { error(message: string, fields: { detail: string }): void }
}

/**
 * Hold every route's declared `response` schema to what the handler actually returned.
 *
 *     app.use(responseContract("enforce"))                      // a closed t.object -> 500 on extras
 *     app.use(responseContract("enforce", { extra: "strip" }))  // extras dropped, declared fields sent
 *
 * Install it before the routes it should cover - like `idempotency()`, the decision is made per route
 * at registration, so routes registered earlier are not retroactively covered. It covers routes on
 * the server it is installed on, its `group()`s, and servers `merge()`d into it afterwards.
 *
 * The check itself is cheap - with a compiled validator it measures in the ~100ns-per-response
 * range, within benchmark noise of an uncontracted route on any route that carries middleware or a
 * derive. What a contracted route does give up is the bare-route fused lane (the check needs the
 * handler's value before it becomes bytes), which only a route with NO other lifecycle steps was
 * taking anyway. Opt-in because not installing the plugin keeps the lane out of the bundle, not
 * because enforcement is expensive.
 */
export function responseContract(
  mode: ResponseContractMode = "warn",
  options: ResponseContractOptions = {},
): IdentityPlugin {
  if (options.extra !== undefined && options.extra !== "reject" && options.extra !== "strip") {
    throw new TypeError(
      `responseContract(): extra must be "reject" or "strip", got ${JSON.stringify(options.extra)}`,
    )
  }
  if (options.logStripped !== undefined && typeof options.logStripped !== "boolean") {
    throw new TypeError(
      `responseContract(): logStripped must be a boolean, got ${JSON.stringify(options.logStripped)}`,
    )
  }
  const onReport = options.onReport
  const strip = options.extra === "strip"
  const quiet = strip ? STRIP : KEEP
  const reported =
    options.logStripped === true && mode === "enforce"
      ? new WeakMap<ResponseContractDefinition, Set<string>>()
      : undefined
  const hosts: ContractHost[] = []
  // A definition is compiled per route into the catalog of a server this plugin was applied to (a
  // `group()`'s and a `merge()`d server's routes are adopted into it), so the route is found there
  // and naming it costs the kernel nothing.
  const routes = new WeakMap<object, { readonly method: string; readonly path: string }>()
  let failed = false
  // A hook that throws or rejects (or is not a function) is logged once and never reaches a response.
  const fail = (error: unknown): void => {
    if (!failed)
      hosts[0]?.logger.error("response contract onReport threw", { detail: String(error) })
    failed = true
  }
  const runtime: ResponseContractRuntime = {
    mode,
    write: (definition, body, status) => {
      const schema = schemaFor(definition, status ?? 200)
      return schema === undefined ? body : wireValueOf(body, jsonSchemaOf(schema) !== undefined)
    },
    check: (definition, result, context) => {
      const jsonReply =
        result instanceof Response && result === context?.jsonReply
          ? { body: context.jsonBody }
          : undefined
      const logged =
        reported === undefined
          ? undefined
          : (fields: readonly string[]) => firstReport(reported, definition, fields)
      if (onReport === undefined)
        return checkContract(
          definition,
          result,
          mode,
          jsonReply,
          logged === undefined ? quiet : { strip, report: logged },
        )
      const send = (
        kind: ResponseContractReport["kind"],
        message: string,
        fields?: readonly string[],
      ) => {
        if (!routes.has(definition))
          for (const host of hosts)
            for (const route of host.catalog.entries()) {
              const owned = route.entry.responseContract?.definition
              if (owned !== undefined) routes.set(owned, route)
            }
        const route = routes.get(definition)
        try {
          const returned: unknown = onReport({
            kind,
            method: route?.method ?? "",
            route: route?.path ?? "",
            fields,
            message,
          })
          if (returned instanceof Promise) returned.catch(fail)
        } catch (error) {
          fail(error)
        }
      }
      const outcome = checkContract(definition, result, mode, jsonReply, {
        strip,
        report: (fields) => {
          if (fields.length > 0) send("stripped", strippedMessage(fields), fields)
          return logged?.(fields)
        },
      })
      const observe = (settled: ResponseContractOutcome): ResponseContractOutcome => {
        // An enforce-mode warn is the stripped-field log line, already reported as `stripped`.
        if (settled.kind === "violation") send("violation", settled.message)
        else if (settled.kind === "warn" && mode === "warn")
          send("warn", settled.message, settled.fields)
        return settled
      }
      return outcome instanceof Promise ? outcome.then(observe) : observe(outcome)
    },
  }
  const apply = <S extends object>(app: S): S => {
    // A server also holds the route catalog and the logger ContractHost reads.
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: The plugin receives a Server with this internal Symbol.for installer.
    const host = app as S & ResponseContractInstallable & ContractHost
    host[INSTALL_RESPONSE_CONTRACT](runtime)
    if (!hosts.includes(host)) hosts.push(host)
    return app
  }
  return Object.assign(apply, { pluginName: "nifra:response-contract" })
}
