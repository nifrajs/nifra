/**
 * Track 2A: Runtime boundary enforcement wrapper (`guardBoundary`).
 *
 * Enforces the output assumptions of an `AssumedBoundaryRecord` at runtime using a declarative
 * Standard Schema validator or predicate—so if an external API, DB, or third-party SDK violates
 * an axiom relied upon by a formal proof, production fails loudly instead of silently breaking
 * the proved invariant.
 */

export interface StandardSchemaValidatorLike<T = unknown> {
  readonly "~standard": {
    readonly version: 1
    readonly validate: (
      value: unknown,
    ) =>
      | { readonly value?: T; readonly issues?: readonly { readonly message: string }[] }
      | Promise<{ readonly value?: T; readonly issues?: readonly { readonly message: string }[] }>
  }
}

export type BoundaryValidator<T> = StandardSchemaValidatorLike<T> | ((value: unknown) => value is T)

export class BoundaryAssumptionError extends Error {
  readonly boundaryId: string
  readonly issues: readonly string[]

  constructor(boundaryId: string, issues: readonly string[]) {
    super(`Boundary assumption violated for "${boundaryId}": ${issues.join("; ")}`)
    this.name = "BoundaryAssumptionError"
    this.boundaryId = boundaryId
    this.issues = Object.freeze([...issues])
  }
}

function isStandardSchema<T>(
  validator: BoundaryValidator<T>,
): validator is StandardSchemaValidatorLike<T> {
  return (
    typeof validator === "object" &&
    validator !== null &&
    "~standard" in validator &&
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: shape verified by preceding runtime/AST guard or local contract.
    typeof (validator as StandardSchemaValidatorLike<T>)["~standard"]?.validate === "function"
  )
}

/**
 * Execute an external I/O call and validate its returned value against the boundary's assumed
 * schema before handing it to verified code. Throws `BoundaryAssumptionError` on violation.
 */
export async function guardBoundary<T>(
  boundaryId: string,
  validator: BoundaryValidator<T>,
  call: () => Promise<unknown> | unknown,
  onViolation?: (error: BoundaryAssumptionError) => void,
): Promise<T> {
  const raw = await call()
  if (isStandardSchema(validator)) {
    const result = await validator["~standard"].validate(raw)
    if (result.issues !== undefined) {
      const err = new BoundaryAssumptionError(
        boundaryId,
        result.issues.map((i) => i.message),
      )
      onViolation?.(err)
      throw err
    }
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: shape verified by preceding runtime/AST guard or local contract.
    return result.value as T
  }
  if (!validator(raw)) {
    const err = new BoundaryAssumptionError(boundaryId, ["runtime predicate returned false"])
    onViolation?.(err)
    throw err
  }
  return raw
}
