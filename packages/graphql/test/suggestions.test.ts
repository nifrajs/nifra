import { expect, test } from "bun:test"
import { buildSchema } from "graphql"
import { graphqlWebSocket, respondGraphql } from "../src/index.ts"

const schema = buildSchema("type Query { secretField: Int }")

const refusal = async (introspection: boolean | undefined) => {
  const options = introspection === undefined ? { schema } : { schema, introspection }
  const res = await respondGraphql(new Request("http://x/graphql?query=%7BsecretFiel%7D"), options)
  expect(res.status).toBe(400)
  return res.json()
}

test("with introspection off, a validation error names no schema field", async () => {
  expect(await refusal(false)).toEqual({
    errors: [
      {
        message: 'Cannot query field "secretFiel" on type "Query".',
        locations: [{ line: 1, column: 2 }],
      },
    ],
  })
  expect(JSON.stringify(await refusal(undefined))).toContain("Did you mean")
})

test("with introspection off, a subscription socket's error names none either", async () => {
  const handler = graphqlWebSocket({ schema, introspection: false })
  const acknowledged = Promise.withResolvers<void>()
  const refused = Promise.withResolvers<string>()
  const socket = {
    send: (data: string) => {
      if (data.includes("connection_ack")) acknowledged.resolve()
      else refused.resolve(data)
    },
    close: () => {},
    readyState: 1,
    subscribe: () => {},
    unsubscribe: () => {},
    raw: { protocol: "graphql-transport-ws" },
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: upgrade reads only `req`
    data: handler.upgrade!({ req: new Request("http://x/graphql") } as never),
  }
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: the members the bridge calls
  handler.open!(socket as never)
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: the same socket
  handler.message!(socket as never, JSON.stringify({ type: "connection_init" }))
  await acknowledged.promise
  await new Promise((resolve) => setImmediate(resolve))
  const subscribe = { id: "1", type: "subscribe", payload: { query: "{ secretFiel }" } }
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: the same socket
  handler.message!(socket as never, JSON.stringify(subscribe))
  expect(JSON.parse(await refused.promise).payload).toEqual([
    { message: 'Cannot query field "secretFiel" on type "Query".' },
  ])
})
