import {
  adoptionsOf,
  type HookKind,
  type HookOrigin,
  hookOriginOf,
  hookScopeOf,
  hookSourceOf,
  staticHeadersOf,
} from "../internal/hook-origins.ts"
import {
  catalogOf,
  HOOK_FIELD_NAMES,
  type HookFrame,
  type HookProbe,
  type HookStep,
  isServerRecord,
  joinPath,
  listOf,
  type ReflectedHook,
  type ReflectedHookReport,
  type ReflectedRouteHooks,
  type ReflectedUnmatchedHooks,
  UNMATCHED_PROBE,
} from "./origins.ts"
import { recordOf } from "./schema.ts"

/** Every hook that actually runs for each route, and for each prefix's unmatched paths, with the plugin that registered it and where: the app, a `group()`, a `merge()`d server, or a `mount()`ed one. */
export function reflectHooks(source: unknown): ReflectedHookReport {
  if (!isServerRecord(source)) return { complete: true, routes: [], unmatched: [] }
  const labels = new Map<object, string>()
  let merges = 0
  const label = (server: object, context: string): void => {
    for (const adoption of adoptionsOf(server)) {
      if (labels.has(adoption.source)) continue
      if (adoption.prefix === undefined) merges += 1
      const own = adoption.prefix !== undefined ? `group ${adoption.prefix}` : `merge #${merges}`
      const full = context === "" ? own : `${context} > ${own}`
      labels.set(adoption.source, full)
      label(adoption.source, adoption.prefix !== undefined ? context : full)
    }
  }
  labels.set(source, "app")
  label(source, "")

  let complete = true
  const siteOf = (owner: object): string => {
    const site = labels.get(owner)
    if (site === undefined) complete = false
    return site ?? "unknown"
  }
  const pluginsOf = (owner: object): readonly (readonly [string, unknown])[] => {
    const plugins = recordOf(owner)?.appliedPlugins
    return plugins instanceof Map ? [...plugins.entries()] : []
  }
  const nameOf = (hook: unknown, origin: HookOrigin): string => {
    if (origin.plugin !== undefined) return origin.plugin
    const candidates: unknown[] = [hook]
    for (let next = hookSourceOf(hook); next !== undefined; next = hookSourceOf(next)) {
      candidates.push(next)
    }
    for (const [name, plugin] of pluginsOf(origin.owner)) {
      const bundle = recordOf(plugin)
      if (bundle === undefined) continue
      const fields = Object.values(bundle)
      if (candidates.some((candidate) => fields.includes(candidate))) return name
    }
    for (const candidate of candidates) {
      const name = typeof candidate === "function" ? candidate.name : ""
      if (name !== "" && !HOOK_FIELD_NAMES.has(name)) return name
    }
    const id = recordOf(hook)?.id
    return typeof id === "string" && id !== "" ? id : "(anonymous)"
  }
  const staticEntries = (server: object): ReflectedHook[] =>
    staticHeadersOf(server).map((tag) => {
      let name = tag.plugin
      if (name === undefined) {
        for (const [pluginName, plugin] of pluginsOf(tag.owner)) {
          if (recordOf(plugin)?.responseHeaders === tag.source) name = pluginName
        }
      }
      return {
        kind: "responseHeaders",
        name: name ?? "(static)",
        site: siteOf(tag.owner),
        headers: tag.names,
      }
    })
  const entriesOf = (hook: unknown, kind: HookKind): ReflectedHook[] => {
    const origin = hookOriginOf(hook)
    if (origin === undefined) {
      complete = false
      const name = typeof hook === "function" && hook.name !== "" ? hook.name : "(anonymous)"
      return [{ kind, name, site: "unknown" }]
    }
    if (origin.statics === true) return staticEntries(origin.owner)
    return [{ kind: origin.kind, name: nameOf(hook, origin), site: siteOf(origin.owner) }]
  }
  // The hook a scoped wrapper gates, or undefined when the probe falls outside its scope.
  const inScope = (hook: unknown, probe: HookProbe): unknown => {
    let current = hook
    for (let scope = hookScopeOf(current); scope !== undefined; scope = hookScopeOf(current)) {
      const covered =
        "prefix" in scope
          ? probe.path === scope.prefix || probe.path.startsWith(`${scope.prefix}/`)
          : probe.matched &&
            scope.routes.some((route) => route.method === probe.method && route.path === probe.path)
      if (!covered) return undefined
      current = scope.inner
    }
    return current
  }
  const scoped = (hooks: readonly unknown[], kind: HookKind, probe: HookProbe): ReflectedHook[] =>
    hooks.flatMap((hook) => {
      const inner = inScope(hook, probe)
      return inner === undefined ? [] : entriesOf(inner, kind)
    })
  const probesOf = (
    frames: readonly HookFrame[],
    path: string,
    method: string,
    matched: boolean,
  ): readonly HookStep[] =>
    frames.map((frame, index) => {
      // Each frame sees the path its own mount stripped; the innermost frame's path is `path`.
      const inner = frames
        .slice(index + 1)
        .reduceRight((acc, next) => joinPath(next.base, acc), path)
      return {
        server: frame.server,
        probe: { method, path: inner, matched: matched && index === frames.length - 1 },
      }
    })
  const requestPhase = (steps: readonly HookStep[]) =>
    steps.flatMap(({ server, probe }) =>
      scoped(listOf(server, "onRequestHooks"), "onRequest", probe),
    )
  const responsePhase = (steps: readonly HookStep[]) =>
    steps
      .map(({ server, probe }) => [
        ...staticEntries(server),
        ...scoped(listOf(server, "onResponseHooks"), "onResponse", probe),
        ...scoped(listOf(server, "onResponseFinalizedHooks"), "onResponseFinalized", probe),
      ])
      .reverse()
      .flat()

  const routes: ReflectedRouteHooks[] = []
  const unmatched: ReflectedUnmatchedHooks[] = []
  const visit = (frames: readonly HookFrame[], frame: HookFrame): void => {
    const reportPath = (path: string) =>
      frames.reduceRight((acc, current) => joinPath(current.base, acc), path)
    for (const route of catalogOf(frame.server)) {
      const probes = probesOf(frames, route.path, route.method, true)
      const entry = recordOf(route.entry)
      const chain = (field: string, kind: HookKind) =>
        entry === undefined ? [] : listOf(entry, field).flatMap((hook) => entriesOf(hook, kind))
      // A runtime is pinned into the route when it registers (or is merged), so it is listed with the
      // route's site rather than a hook's; the mode is the name so a warn -> enforce change shows.
      const mode = recordOf(recordOf(entry?.responseContract)?.runtime)?.mode
      const pinned = (present: boolean, kind: HookKind, name: string): ReflectedHook[] =>
        present ? [{ kind, name, site: "route" }] : []
      routes.push({
        method: route.method,
        path: reportPath(route.path),
        hooks: [
          ...requestPhase(probes),
          ...chain("around", "around"),
          ...pinned(entry?.ledgered !== undefined, "effectLedger", "effectLedger"),
          ...chain("authStages", "authenticate"),
          ...chain("derives", "derive"),
          ...chain("beforeHandle", "beforeHandle"),
          ...pinned(entry?.idempotent !== undefined, "idempotency", "idempotency"),
          ...chain("afterHandle", "afterHandle"),
          ...pinned(typeof mode === "string", "responseContract", String(mode)),
          ...chain("onError", "onError"),
          ...responsePhase(probes),
        ],
      })
    }
    // A handshake runs the request hooks and the route chain up to `upgrade()`: no `around`, no
    // `afterHandle`, and no response phase, since an accepted handshake sends no response through it.
    for (const candidate of listOf(frame.server, "wsRoutes")) {
      const socket = recordOf(candidate)
      const chain = recordOf(socket?.chain)
      if (typeof socket?.path !== "string" || chain === undefined) continue
      const entries = (field: string, kind: HookKind) =>
        listOf(chain, field).flatMap((hook) => entriesOf(hook, kind))
      routes.push({
        method: "WS",
        path: reportPath(socket.path),
        hooks: [
          ...requestPhase(probesOf(frames, socket.path, "WS", true)),
          ...entries("authStages", "authenticate"),
          ...entries("derives", "derive"),
          ...entries("beforeHandle", "beforeHandle"),
          ...entries("onError", "onError"),
        ],
      })
    }
    const prefixes = new Set<string>(["/"])
    const collect = (server: object): void => {
      for (const adoption of adoptionsOf(server)) {
        if (adoption.prefix !== undefined) prefixes.add(adoption.prefix)
        collect(adoption.source)
      }
    }
    collect(frame.server)
    const mounts = listOf(frame.server, "fetchMounts").flatMap((candidate) => {
      const mount = recordOf(candidate)
      return typeof mount?.path === "string"
        ? [{ path: mount.path, app: mount.app, stripPrefix: mount.stripPrefix === true }]
        : []
    })
    for (const prefix of prefixes) {
      const probePath = `${prefix === "/" ? "" : prefix}/${UNMATCHED_PROBE}`
      const probes = probesOf(frames, probePath, "GET", false)
      unmatched.push({
        prefix: reportPath(prefix),
        hooks: [...requestPhase(probes), ...responsePhase(probes)],
      })
    }
    for (const { path, ...mount } of mounts) {
      // A server already on this request's path (a self-mount, or two servers mounting each other)
      // is listed like a plain fetch mount: followed, the walk would never end.
      const cyclic = frames.some((outer) => outer.server === mount.app)
      if (isServerRecord(mount.app) && !cyclic) {
        const child = mount.app
        if (!labels.has(child)) {
          const context = `mount ${reportPath(path)}`
          labels.set(child, context)
          label(child, context)
        }
        const next = { server: child, base: mount.stripPrefix ? path : "" }
        visit([...frames, next], next)
      } else {
        const probes = probesOf(frames, `${path}/${UNMATCHED_PROBE}`, "GET", false)
        unmatched.push({
          prefix: reportPath(path),
          hooks: [...requestPhase(probes), ...responsePhase(probes)],
        })
      }
    }
  }
  const root = { server: source, base: "" }
  visit([root], root)
  const byPath = (a: { readonly path: string }, b: { readonly path: string }) =>
    a.path < b.path ? -1 : a.path > b.path ? 1 : 0
  routes.sort((a, b) => byPath(a, b) || (a.method < b.method ? -1 : a.method > b.method ? 1 : 0))
  unmatched.sort((a, b) => byPath({ path: a.prefix }, { path: b.prefix }))
  return { complete, routes, unmatched }
}
