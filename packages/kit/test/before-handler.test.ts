import { expect, test } from "bun:test"
import { beforeHandler, insertBeforeHandle } from "../src/server/before-handler.ts"

test("a second loaded copy of kit keeps a marked hook after a later guard", async () => {
  const path = "../src/server/before-handler.ts?second-copy"
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: the query only makes Bun evaluate the same module again.
  const other = (await import(path)) as typeof import("../src/server/before-handler.ts")
  expect(other.insertBeforeHandle).not.toBe(insertBeforeHandle)
  const replay = beforeHandler(() => "stored")
  const guard = () => undefined
  const hooks: object[] = []
  other.insertBeforeHandle(hooks, replay)
  other.insertBeforeHandle(hooks, guard)
  expect(hooks).toEqual([guard, replay])
})
