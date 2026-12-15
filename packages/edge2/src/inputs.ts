import { plainError, plainValidationError, renderResult } from "@nifrajs/kit/edge-kit"
import { declaredHeaderNames, declaredHeaders, headerObjectOf } from "@nifrajs/kit/server/headers"
import { parseCookies } from "@nifrajs/kit/server/request-cookies"
import type { InferInput, InferOutput, StandardSchemaV1 } from "@nifrajs/kit/standard"
import type { EdgeContext } from "./index.ts"

type Input = "query" | "params" | "headers" | "cookies"
type Schemas = Partial<Record<Input | "response", StandardSchemaV1>>
type Parsed<S> = {
  readonly [K in Extract<keyof S, Input>]: S[K] extends StandardSchemaV1 ? InferOutput<S[K]> : never
}
type Reply<S> = S extends { response: infer V extends StandardSchemaV1 } ? InferInput<V> : unknown

function reader(key: Input, schema: StandardSchemaV1): (c: EdgeContext) => unknown {
  switch (key) {
    case "params":
      return (c) => c.params
    case "cookies":
      return (c) => parseCookies(c.header("cookie"))
    case "query":
      return (c) => c.query()
    case "headers": {
      const names = declaredHeaderNames(schema)
      return names === undefined
        ? (c) => headerObjectOf(c.request.headers)
        : (c) => declaredHeaders(c.request.headers, names)
    }
  }
}

type CheckedHandler<S, Path extends string, Body, Env, Out> = (
  c: EdgeContext<Path, Body, Env> & { readonly input: Parsed<S> },
) => Out | Promise<Out>

/** Compile declared input readers once. Body validation stays on the route's bounded body lane. */
export function inputs<
  const S extends Schemas,
  Path extends string,
  Body,
  Env,
  Out extends Reply<S>,
>(
  schemas: S,
  handler: CheckedHandler<S, Path, Body, Env, Out>,
): (
  ctx: EdgeContext<Path, Body, Env>,
) => Promise<
  S extends { response: infer V extends StandardSchemaV1 } ? InferOutput<V> : Awaited<Out>
>
export function inputs<S extends Schemas, C extends EdgeContext>(
  schemas: S,
  handler: (ctx: C & { readonly input: Parsed<S> }) => unknown,
) {
  const checks: Array<{ key: Input; schema: StandardSchemaV1; read: ReturnType<typeof reader> }> =
    []
  for (const key of ["headers", "cookies", "params", "query"] as const) {
    const schema = schemas[key]
    if (schema) checks.push({ key, read: reader(key, schema), schema })
  }
  const response = schemas.response
  return async (ctx: C) => {
    const parsed: Partial<Record<Input, unknown>> = Object.create(null)
    for (const { key, schema, read } of checks) {
      const result = await schema["~standard"].validate(read(ctx))
      if (result.issues !== undefined) throw renderResult(plainValidationError(result.issues))
      parsed[key] = result.value
    }
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: Each declared reader stored its own successful schema output before dispatch.
    const value = await handler(Object.assign(ctx, { input: parsed as Parsed<S> }))
    if (!response) return value
    const result = await response["~standard"].validate(value)
    if (result.issues !== undefined) throw renderResult(plainError(500, "internal_error"))
    return result.value
  }
}
