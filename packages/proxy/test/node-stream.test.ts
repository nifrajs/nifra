import { describe, expect, test } from "bun:test"
import { Readable } from "node:stream"
import { claimableWebStream, claimNodeStream, NODE_STREAM_CLAIM } from "../src/node-stream.ts"

async function readAll(stream: ReadableStream<Uint8Array>): Promise<Uint8Array> {
  const reader = stream.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  for (;;) {
    const step = await reader.read()
    if (step.done) break
    chunks.push(step.value)
    total += step.value.byteLength
  }
  const out = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    out.set(chunk, offset)
    offset += chunk.byteLength
  }
  return out
}

describe("claimableWebStream and claimNodeStream", () => {
  test("reads binary chunks through the Web view and completes cleanly", async () => {
    const source = Readable.from([Buffer.from("hello "), Buffer.from("world")])
    const web = claimableWebStream(source)
    const bytes = await readAll(web)
    expect(new TextDecoder().decode(bytes)).toBe("hello world")
  })

  test("rejects object-mode non-binary chunks and forwards source errors", async () => {
    const objSource = Readable.from([{ bad: true }], { objectMode: true })
    await expect(readAll(claimableWebStream(objSource))).rejects.toThrow("non-binary chunk")

    const errSource = new Readable({
      read() {
        this.destroy(new Error("boom-read"))
      },
    })
    await expect(readAll(claimableWebStream(errSource))).rejects.toThrow("boom-read")
  })

  test("cancel with destroy tears down the Node stream with the reason error", async () => {
    const source = new Readable({ read() {} })
    const web = claimableWebStream(source, "destroy")
    let captured: Error | undefined
    source.on("error", (err) => {
      captured = err
    })
    await web.cancel(new Error("client-left"))
    expect(source.destroyed).toBe(true)
    expect(captured?.message).toBe("client-left")
  })

  test("cancel with drain finishes an unread source and enforces the 8 MiB drain cap", async () => {
    const small = Readable.from([Buffer.from("abc"), Buffer.from("def")])
    const webSmall = claimableWebStream(small, "drain")
    await webSmall.cancel()
    await new Promise((resolve) => small.once("close", resolve))
    expect(small.destroyed).toBe(true)

    const big = new Readable({
      read() {
        this.push(Buffer.alloc(1024 * 1024, 1))
      },
    })
    const webBig = claimableWebStream(big, "drain")
    await webBig.cancel()
    await new Promise((resolve) => big.once("close", resolve))
    expect(big.destroyed).toBe(true)
  })

  test("cancel with drain pumps an already-started iterator and enforces the 8 MiB cap", async () => {
    const small = Readable.from([Buffer.from("one"), Buffer.from("two")])
    const webSmall = claimableWebStream(small, "drain")
    const readerSmall = webSmall.getReader()
    expect(new TextDecoder().decode((await readerSmall.read()).value)).toBe("one")
    await readerSmall.cancel()
    await new Promise((resolve) => small.once("close", resolve))
    expect(small.destroyed).toBe(true)

    const big = new Readable({
      read() {
        this.push(Buffer.alloc(1024 * 1024, 2))
      },
    })
    const webBig = claimableWebStream(big, "drain")
    const readerBig = webBig.getReader()
    await readerBig.read()
    await readerBig.cancel()
    await new Promise((resolve) => big.once("close", resolve))
    expect(big.destroyed).toBe(true)
  })

  test("claimNodeStream is one-shot and refuses read, locked, destroyed, or foreign streams", async () => {
    expect(claimNodeStream(null)).toBeNull()
    const foreign = new ReadableStream<Uint8Array>({
      start(c) {
        c.close()
      },
    })
    expect(claimNodeStream(foreign)).toBeNull()

    const badClaim = new ReadableStream<Uint8Array>()
    Object.defineProperty(badClaim, NODE_STREAM_CLAIM, {
      value: { claim: () => ({ notReadable: true }) },
    })
    expect(claimNodeStream(badClaim)).toBeNull()

    const untouched = Readable.from([Buffer.from("payload")])
    const web = claimableWebStream(untouched)
    const claimed = claimNodeStream(web)
    expect(claimed).toBe(untouched)
    expect(claimNodeStream(web)).toBeNull()
    await expect(web.getReader().read()).rejects.toThrow("Node-native consumer")

    const lockedSource = Readable.from([Buffer.from("x")])
    const lockedWeb = claimableWebStream(lockedSource)
    const reader = lockedWeb.getReader()
    expect(claimNodeStream(lockedWeb)).toBeNull()
    await reader.read()
    reader.releaseLock()
    expect(claimNodeStream(lockedWeb)).toBeNull()

    const destroyed = new Readable({ read() {} })
    destroyed.destroy()
    expect(claimNodeStream(claimableWebStream(destroyed))).toBeNull()
  })
})
