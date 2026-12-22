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
