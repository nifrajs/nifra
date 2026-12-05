import type { LoaderContext } from "../manifest.ts"

const lazyRequestAccessors = new WeakSet<object>()

// The binding travels as a property and is read through `this`, so a derived, proxied or
// descriptor-copied context reaches the same one.
const LOADER_API = Symbol("nifra.loaderApi")
type ApiReader = () => unknown
interface ApiHolder {
  readonly [LOADER_API]?: ApiReader
}

export function markLoaderContextWithLazyRequestAccessors(context: object): void {
  lazyRequestAccessors.add(context)
}

// biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: Only attachLoaderApi defines LOADER_API, always with a reader.
const apiReaderOf = (context: object): ApiReader | undefined => (context as ApiHolder)[LOADER_API]

const apiAccessor = {
  configurable: true,
  enumerable: true,
  get(this: ApiHolder): unknown {
    return this[LOADER_API]?.()
  },
  // Assigning replaces the accessor with an ordinary property, as on a plain context.
  set(this: object, value: unknown): void {
    Object.defineProperty(this, "api", {
      configurable: true,
      enumerable: true,
      writable: true,
      value,
    })
  },
}

export function attachLoaderApi(
  fields: Omit<LoaderContext, "api">,
  read: ApiReader,
): LoaderContext {
  Object.defineProperty(fields, LOADER_API, { value: read })
  Object.defineProperty(fields, "api", apiAccessor)
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: The fields plus the API getter complete LoaderContext.
  return fields as LoaderContext
}

/** A second context over `source`'s binding, which stays unread until one of them reads it. */
export function shareLoaderApi(
  source: LoaderContext,
  fields: Omit<LoaderContext, "api">,
): LoaderContext {
  const read = apiReaderOf(source)
  return read === undefined
    ? Object.assign(fields, { api: source.api })
    : attachLoaderApi(fields, read)
}

export function forkLoaderContext<T extends object>(context: T, overrides: Partial<T>): T
export function forkLoaderContext(context: object, overrides: object): object {
  if (!lazyRequestAccessors.has(context)) {
    const read = apiReaderOf(context)
    if (
      read === undefined ||
      Object.hasOwn(overrides, "api") ||
      Object.getOwnPropertyDescriptor(context, "api")?.get !== apiAccessor.get
    )
      return { ...context, ...overrides }
    // A spread would read `api`, binding it for a loader that may never ask.
    const fields = {}
    for (const key of Object.keys(context)) {
      if (key !== "api") Reflect.set(fields, key, Reflect.get(context, key))
    }
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: Every own field of a LoaderContext but `api` was just copied.
    return attachLoaderApi(Object.assign(fields, overrides) as LoaderContext, read)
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
  return fork
}
