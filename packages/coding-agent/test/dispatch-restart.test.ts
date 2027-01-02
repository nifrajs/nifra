import { expect, test } from "bun:test"
import { MemoryJobStore } from "@nifrajs/jobs"
import type { RunDispatch } from "../src/orchestration/dispatch.ts"
import { createDurableJobsStore } from "../src/orchestration/durable-jobs.ts"

const dispatch = (id: string): RunDispatch => ({
  version: 1,
  dispatchId: id,
  runId: `run-${id}`,
  nodeId: "node-1",
  planDigest: "a".repeat(64),
  notBefore: 0,
  maxAttempts: 3,
})

test("a restarted adapter takes over the jobs its store kept", async () => {
  const jobs = new MemoryJobStore()
  let clock = 10
  const before = createDurableJobsStore({ store: jobs, now: () => clock })
  await before.enqueue(dispatch("leased"))
  const [held] = await before.lease(clock, 1, 1_000)
  await before.enqueue(dispatch("queued"))
  if (held === undefined) throw new Error("expected a lease")

  clock = 5_000
  const after = createDurableJobsStore({ store: jobs, now: () => clock })
  await after.enqueue(dispatch("new"))
  const leases = await after.lease(clock, 10, 1_000)
  expect(leases.map((lease) => lease.dispatch.dispatchId).sort()).toEqual([
    "leased",
    "new",
    "queued",
  ])
  const again = leases.find((lease) => lease.dispatch.dispatchId === "leased")
  if (again === undefined) throw new Error("expected the redelivery")
  // The same logical attempt, so the same effect key, under a lease the old holder cannot pass for.
  expect(again.attempt).toBe(held.attempt)
  expect(again.idempotencyKey).toBe(held.idempotencyKey)
  expect(again.generation).toBeGreaterThan(held.generation)
  expect(await after.complete(held)).toEqual({ ok: false, code: "stale_lease" })
  expect(await after.complete(again)).toEqual({ ok: true, code: "accepted" })
})
