import { expect, test } from "bun:test"
import { createQueue, MemoryJobStore, type StoredJob } from "../src/index.ts"

// The write lands, the reply is still on its way: the next poll can lease the retried job first.
test("a job retried before its attempt settles is run, not absorbed into the old attempt", async () => {
  const reply = Promise.withResolvers<void>()
  const applied = Promise.withResolvers<void>()
  const releasedAgain = Promise.withResolvers<void>()
  let leases = 0
  class Lagging extends MemoryJobStore {
    override lease(now: number, limit: number, leaseMs: number): StoredJob[] {
      const jobs = super.lease(now, limit, leaseMs)
      if (jobs.length > 0 && ++leases === 2) releasedAgain.resolve()
      return jobs
    }
    override async retry(id: string, runAt: number, lease?: string): Promise<void> {
      super.retry(id, runAt, lease)
      applied.resolve()
      await reply.promise
    }
  }
  const attempts: number[] = []
  const queue = createQueue({ store: new Lagging(), now: () => 1, backoff: () => 0, onError() {} })
  const job = queue.define("j", {
    handler(_payload, context) {
      attempts.push(context.attempt)
      if (context.attempt === 1) throw new Error("once")
    },
  })
  await job.enqueue({})
  const worker = queue.start({ concurrency: 2, pollIntervalMs: 1_000_000 })
  try {
    const first = queue.process()
    await applied.promise
    // The handler threw inside the first poll's own lease round; let that round close.
    await Bun.sleep(0)
    const second = queue.process()
    await releasedAgain.promise
    await Bun.sleep(0)
    reply.resolve()
    await Promise.all([first, second])
    expect(attempts).toEqual([1, 2])
    expect(await queue.counts()).toEqual({ pending: 0, active: 0, dead: 0 })
  } finally {
    reply.resolve()
    await worker.stop()
  }
})
