import { expect, test } from "bun:test"
import {
  attachLoaderApi,
  forkLoaderContext,
  markLoaderContextWithLazyRequestAccessors,
  shareLoaderApi,
} from "../src/internal/loader-context.ts"
import type { LoaderContext } from "../src/manifest.ts"

test("ordinary loader contexts use the shallow-copy path", () => {
  const getOwnPropertyDescriptors = Object.getOwnPropertyDescriptors
  let descriptorCopies = 0
  const context = { request: "request", req: "request", search: "" }
  const fork = (() => {
    try {
      // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: the wrapper keeps Object's descriptor-copy signature and delegates unchanged.
      Object.getOwnPropertyDescriptors = ((target: object) => {
        descriptorCopies++
        return getOwnPropertyDescriptors(target)
      }) as typeof Object.getOwnPropertyDescriptors
      return forkLoaderContext(context, { search: "?page=1" })
    } finally {
      Object.getOwnPropertyDescriptors = getOwnPropertyDescriptors
    }
  })()

  expect(fork).not.toBe(context)
  expect(fork.search).toBe("?page=1")
  expect(fork.request).toBe(context.request)
  expect(descriptorCopies).toBe(0)
})

test("lazy request accessors stay lazy across loader-context forks", () => {
  let reads = 0
  const request = new Request("https://fixture.test/")
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: defineProperties adds getters matching the declared Request-valued context shape.
  const context = Object.defineProperties(
    { search: "" },
    {
      request: {
        configurable: true,
        enumerable: true,
        get: () => {
          reads++
          return request
        },
      },
      req: {
        configurable: true,
        enumerable: true,
        get: () => {
          reads++
          return request
        },
      },
    },
  ) as { request: Request; req: Request; search: string }
  markLoaderContextWithLazyRequestAccessors(context)

  const fork = forkLoaderContext(context, { search: "?page=1" })
  const nestedFork = forkLoaderContext(fork, { search: "?page=2" })

  expect(reads).toBe(0)
  expect(Object.getOwnPropertyDescriptor(nestedFork, "request")?.get).toBeDefined()
  expect(nestedFork.search).toBe("?page=2")
  expect(nestedFork.request).toBe(request)
  expect(reads).toBe(1)
})

const apiContext = (read: () => unknown) =>
  attachLoaderApi(Object.assign(Object.create(Object.prototype), { params: {}, search: {} }), read)

test("a derived, proxied or descriptor-copied context reaches the same api binding", () => {
  const client = {}
  const context = apiContext(() => client)
  const copy = Object.defineProperties({}, Object.getOwnPropertyDescriptors(context))
  for (const view of [Object.create(context), new Proxy(context, {}), copy]) {
    expect(view.api).toBe(client)
  }
})

test("assigning api replaces it, and a later fork carries the replacement", () => {
  const context = apiContext(() => "bound")
  const child: LoaderContext = Object.create(context)
  expect(Reflect.set(child, "api", "child")).toBe(true)
  expect([context.api, child.api]).toEqual(["bound", "child"])

  expect(Reflect.set(context, "api", "replaced")).toBe(true)
  expect(context.api).toBe("replaced")
  expect(forkLoaderContext(context, { api: "forked" }).api).toBe("forked")
  expect(forkLoaderContext(context, {}).api).toBe("replaced")
})

test("a fork keeps added fields and leaves the binding unread", () => {
  let reads = 0
  const context = apiContext(() => ++reads)
  const fork = forkLoaderContext(Object.assign(context, { user: "ada" }), { search: { q: "1" } })
  expect(reads).toBe(0)
  expect(fork.user).toBe("ada")
  expect(fork.search).toEqual({ q: "1" })
  expect(fork.api).toBe(1)
})

test("a second context shares the binding, or copies an unbound api", () => {
  let reads = 0
  const fields: LoaderContext = Object.create(null)
  const shared = shareLoaderApi(
    apiContext(() => ++reads),
    { ...fields },
  )
  expect(reads).toBe(0)
  expect(shared.api).toBe(1)
  expect(shareLoaderApi(Object.assign({ ...fields }, { api: "plain" }), { ...fields }).api).toBe(
    "plain",
  )
})
