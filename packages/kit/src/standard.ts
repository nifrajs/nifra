import type { StandardIssue } from "./types.ts"

export type { StandardIssue } from "./types.ts"

/** Standard Schema v1 validator contract (standardschema.dev, MIT). */
export interface StandardSchemaV1<Input = unknown, Output = Input> {
  readonly "~standard": StandardSchemaProps<Input, Output>
}

/** Expose vendor metadata and validation for a schema. */
export interface StandardSchemaProps<Input = unknown, Output = Input> {
  readonly version: 1
  readonly vendor: string
  readonly validate: (value: unknown) => StandardResult<Output> | Promise<StandardResult<Output>>
  readonly types?: StandardTypes<Input, Output> | undefined
}

/** Describe a validated value or a collection of issues. */
export type StandardResult<Output> = StandardSuccess<Output> | StandardFailure

/** Carry the validated output. */
export interface StandardSuccess<Output> {
  readonly value: Output
  readonly issues?: undefined
}

/** Carry the validation issues. */
export interface StandardFailure {
  readonly issues: ReadonlyArray<StandardIssue>
}

/** Identify a property on the validation path. */
export interface StandardPathSegment {
  readonly key: PropertyKey
}

/** Associate schema input and output types. */
export interface StandardTypes<Input = unknown, Output = Input> {
  readonly input: Input
  readonly output: Output
}

/** Extract the validated output type. */
export type InferOutput<Schema extends StandardSchemaV1> = NonNullable<
  Schema["~standard"]["types"]
>["output"]

/** Extract the accepted input type. */
export type InferInput<Schema extends StandardSchemaV1> = NonNullable<
  Schema["~standard"]["types"]
>["input"]

/** Discriminate validated values from issues. */
export type ValidationOutcome<Output> =
  | { readonly ok: true; readonly value: Output }
  | { readonly ok: false; readonly issues: ReadonlyArray<StandardIssue> }

/** Format Standard Schema issues consistently across server and client contract diagnostics. */
export function formatStandardIssues(issues: ReadonlyArray<StandardIssue>): string {
  return issues
    .map((issue) => {
      const path = Array.isArray(issue.path)
        ? issue.path
            .map((segment) =>
              String(typeof segment === "object" && segment !== null ? segment.key : segment),
            )
            .join(".")
        : ""
      return path === "" ? issue.message : `${path}: ${issue.message}`
    })
    .join("; ")
}

function normalizeStandardResult<Output>(
  result: StandardResult<Output>,
): ValidationOutcome<Output> {
  if (result.issues !== undefined) {
    return { ok: false, issues: result.issues }
  }
  return { ok: true, value: result.value }
}

function isPending<T>(value: T | Promise<T>): value is Promise<T> {
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: Only reads `then` off an object result, to see whether it is callable.
  return "then" in (value as object) && typeof (value as { then?: unknown }).then === "function"
}

/** Run a Standard Schema and normalize the result. Sync validators stay sync; async validators are awaited. */
export function validateStandard<Schema extends StandardSchemaV1>(
  schema: Schema,
  value: unknown,
): ValidationOutcome<InferOutput<Schema>> | Promise<ValidationOutcome<InferOutput<Schema>>> {
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: The validator and phantom output type come from the same Standard Schema.
  const result = schema["~standard"].validate(value) as
    | StandardResult<InferOutput<Schema>>
    | Promise<StandardResult<InferOutput<Schema>>>
  // A callable-`then` test, not `instanceof Promise`: a promise from another realm (a vm context, a sandbox)
  // would otherwise read as a result with no issues, and an invalid value would pass.
  // A same-realm promise keeps its own `then` (a subclass stays observable); a foreign one is adopted.
  return isPending(result)
    ? (result instanceof Promise ? result : Promise.resolve(result)).then(normalizeStandardResult)
    : normalizeStandardResult(result)
}
