import type { LoaderContext } from "../manifest.ts"

const lazyRequestAccessors = new WeakSet<object>()
const lazyApiReaders = new WeakMap<object, () => unknown>()

export function markLoaderContextWithLazyRequestAccessors(context: object): void {
  lazyRequestAccessors.add(context)
}

const apiAccessor = {
  configurable: true,
  enumerable: true,
  get(this: object): unknown {
    return lazyApiReaders.get(this)?.()
  },
}

export function attachLoaderApi(
  fields: Omit<LoaderContext, "api">,
  read: () => unknown,
): LoaderContext {
  Object.defineProperty(fields, "api", apiAccessor)
  lazyApiReaders.set(fields, read)
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: The fields plus the API getter complete LoaderContext.
  return fields as LoaderContext
}

export function forkLoaderContext<T extends object>(context: T, overrides: Partial<T>): T
export function forkLoaderContext(context: object, overrides: object): object {
  if (!lazyRequestAccessors.has(context)) {
    const readApi = lazyApiReaders.get(context)
    if (readApi === undefined || Object.hasOwn(overrides, "api"))
      return { ...context, ...overrides }
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: Only attachLoaderApi marks a LoaderContext in this map.
    const loader = context as LoaderContext
    // Copy the fields the executor supplies while carrying one shared, unread API binding.
    return attachLoaderApi(
      {
        params: loader.params,
        request: loader.request,
        req: loader.req,
        env: loader.env,
        draft: loader.draft,
        search: loader.search,
        set: loader.set,
        live: loader.live,
        ...overrides,
      },
      readApi,
    )
  }

  const fork: object = Object.create(Object.getPrototypeOf(context))
  Object.defineProperties(fork, Object.getOwnPropertyDescriptors(context))
  for (const [key, value] of Object.entries(overrides)) {
    Object.defineProperty(fork, key, {
      configurable: true,
      enumerable: true,
      writable: true,
      value,
    })
  }
  lazyRequestAccessors.add(fork)
  const readApi = lazyApiReaders.get(context)
  if (readApi !== undefined) lazyApiReaders.set(fork, readApi)
  return fork
}
