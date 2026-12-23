import { expect, test } from "bun:test"
import { isAuthenticatedRequest, markAuthenticatedRequest } from "../src/server/auth.ts"
import { capBodyBytes } from "../src/server/body.ts"
import {
  originalRequestOf,
  recordRequestReplacement,
  replacedRequestOf,
  requestState,
} from "../src/server/request-local.ts"

const post = () => new Request("http://t.test/x", { method: "POST", body: "{}" })

test("a body-capped copy stands for the request it copies", () => {
  const arrived = post()
  const request = post()
  recordRequestReplacement(request, arrived)
  const slot = requestState<string>()
  const copy = capBodyBytes(request, 100)
  expect(originalRequestOf(copy)).toBe(request)
  expect(replacedRequestOf(copy)).toBe(arrived)
  slot.set(copy, "value")
  expect([slot.has(request), slot.get(request)]).toEqual([true, "value"])
  expect(slot.delete(request)).toBe(true)
  expect(slot.has(copy)).toBe(false)
  markAuthenticatedRequest(copy)
  expect(isAuthenticatedRequest(request)).toBe(true)
})

test("any other request stands for itself", () => {
  const request = post()
  const other = new Request("http://t.test/other", request)
  expect(originalRequestOf(other)).toBe(other)
  markAuthenticatedRequest(request)
  expect(isAuthenticatedRequest(other)).toBe(false)
})

const chain = (from: Request): Request[] => {
  const seen: Request[] = []
  for (
    let at = replacedRequestOf(from);
    at !== undefined && seen.length < 10;
    at = replacedRequestOf(at)
  )
    seen.push(at)
  return seen
}

test("a hook returning the source of a capped copy does not close the chain on itself", () => {
  const source = post()
  const copy = capBodyBytes(source, 100)
  recordRequestReplacement(source, copy)
  expect(chain(copy)).toEqual([])

  const next = post()
  recordRequestReplacement(next, copy)
  recordRequestReplacement(copy, next)
  expect(chain(next)).toEqual([source])
  expect(chain(source)).toEqual([])
})

test("a second loaded copy of kit reads the same capped and replaced requests", async () => {
  const path = "../src/server/request-local.ts?second-copy"
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: the query only makes Bun evaluate the same module again.
  const other = (await import(path)) as typeof import("../src/server/request-local.ts")
  const arrived = post()
  const request = post()
  recordRequestReplacement(request, arrived)
  const copy = capBodyBytes(request, 100)
  expect(other.originalRequestOf(copy)).toBe(request)
  expect(other.replacedRequestOf(copy)).toBe(arrived)
})
