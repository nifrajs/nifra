import { expect, test } from "bun:test"
import {
  admitDeadline,
  assertBudgetRemaining,
  canAttempt,
  createRequestBudget,
  createUnboundedRequestBudget,
  DeadlineExceededError,
  NIFRA_DEADLINE_HEADER as name,
  parseDeadlineHeader,
  withDeadlineHeader,
} from "@nifrajs/kit/budget"
import { preRouteMountPaths } from "@nifrajs/kit/mount"
import { resolveClientIp } from "../src/server/client-ip.ts"
import { carryRequestLocals, carryToCopy, requestLocal } from "../src/server/request-local.ts"
import { getNeverAbortSignal, getUnboundedRequestBudget } from "../src/server/runtime-core.ts"

test("deadline admission accounts for elapsed monotonic time, reserve and local policy", () => {
  const signal = getNeverAbortSignal()
  expect(signal).toBe(getNeverAbortSignal())
  expect(getUnboundedRequestBudget()).toBe(getUnboundedRequestBudget())
  let now = 0
  const clock = { wall: () => 100, monotonic: () => now }
  const budget = createRequestBudget({ deadline: 200, signal, clock })
  const child = budget.child(10)
  expect(child.deadline).toBe(190)
  expect(child.signal).toBe(signal)
  now = 20
  expect(budget.remaining()).toBe(80)
  expect(child.remaining()).toBe(70)
  expect(canAttempt(budget, 60, 19)).toBe(true)
  expect(canAttempt(budget, 60, 20)).toBe(false)
  expect(() => assertBudgetRemaining(child, 70)).toThrow(DeadlineExceededError)
  expect(() => assertBudgetRemaining(child, 69)).not.toThrow()
  const h = withDeadlineHeader({}, budget, 10)
  expect(parseDeadlineHeader(h)).toEqual({ ok: true, deadline: 190 })
  expect(admitDeadline(h, { wallNow: clock.wall, localTimeoutMs: 40 })).toMatchObject({
    ok: true,
    timeoutMs: 40,
  })
  expect(admitDeadline(h, { wallNow: () => 200 })).toMatchObject({ ok: false, status: 408 })
  expect(admitDeadline(new Headers())).toMatchObject({ ok: true, inherited: false })
  expect(admitDeadline(new Headers({ [name]: "-" }))).toMatchObject({ ok: false, status: 400 })
  expect(() => admitDeadline(h, { localTimeoutMs: -1 })).toThrow()
  expect(() => canAttempt(child, -1)).toThrow()
  expect(() => child.child(-1)).toThrow()
  now = 250
  expect(child.remaining()).toBe(0)
  const infinite = createUnboundedRequestBudget(signal)
  expect(infinite.child(50).remaining()).toBe(Infinity)
  expect(withDeadlineHeader({}, infinite).has(name)).toBe(false)
})
test("only designated proxies contribute client addresses and only pre-route mounts hide paths", () => {
  const req = new Request("https://app/", {
    headers: { "x-forwarded-for": "a, b, c", "x-client": "first, second" },
  })
  expect(resolveClientIp("peer", req, undefined)).toBe("peer")
  expect(resolveClientIp("peer", req, { header: "x-client" })).toBe("first")
  expect(resolveClientIp("peer", req, { trustedHops: 2 })).toBe("b")
  expect(resolveClientIp("peer", req, { header: "missing" })).toBeUndefined()
  expect(preRouteMountPaths(undefined)).toEqual([])
  expect(
    preRouteMountPaths({
      fetchMounts: [null, {}, { path: "/fallback" }, { path: "/api", beforeRoutes: true }],
    }),
  ).toEqual(["/api"])
})
test("request locals propagate in a chain and remain isolated from unrelated requests", () => {
  const local = requestLocal<number>()
  const a = new Request("https://app/")
  const b = a.clone(),
    c = b.clone()
  carryToCopy(a, b)
  carryRequestLocals(b, c)
  expect(local.has(c)).toBe(false)
  local.set(c, 10)
  expect(local.get(a)).toBe(10)
  expect(local.has(b)).toBe(true)
  expect(local.has(a.clone())).toBe(false)
  expect(local.delete(a)).toBe(true)
  expect(local.get(c)).toBeUndefined()
})

import { isSameOriginRequest } from "../src/internal/same-origin.ts"

test("invalid deadlines and invalid origins fail closed", () => {
  expect(() => createRequestBudget({ deadline: 0, signal: getNeverAbortSignal() })).toThrow()
  expect(() => admitDeadline(new Headers(), { maxInboundDeadlineMs: 0 })).toThrow()
  expect(admitDeadline(new Headers(), { localTimeoutMs: 5, wallNow: () => 10 })).toMatchObject({
    deadline: 15,
  })
  for (const url of ["ftp://app", "bad", "http://app"])
    expect(isSameOriginRequest(url, { url: "https://app" })).toBe(false)
  expect(isSameOriginRequest("http://app", { url: "http://app" })).toBe(true)
})
test("a native-clock budget measures remaining time", () => {
  const b = createRequestBudget({ signal: getNeverAbortSignal(), deadline: Date.now() + 10000 })
  expect(b.remaining()).toBeGreaterThan(0)
})
