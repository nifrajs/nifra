/** The `bun` half of `@nifrajs/core/internal/interpreted`, kept apart so other builds never carry a `bun:` specifier. */
type Jsc = { readonly numberOfDFGCompiles?: (fn: () => void) => number }

/**
 * Whether code built from a string runs without a JIT: a `bun compile` executable. Bun documents no
 * flag for it; JSC reports 1,000,000 optimising compiles for any function when it cannot compile.
 * If that ever changes, callers stay correct and only lose the speed.
 */
export function probeInterpreted(
  standalone: unknown,
  builtin: (id: string) => unknown = (id) => globalThis.process.getBuiltinModule(id),
): boolean {
  if (standalone !== true) return false
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: every member is optional and probed.
  const jsc = builtin("bun:jsc") as Jsc | undefined
  return jsc?.numberOfDFGCompiles?.(() => {}) === 1_000_000
}

let interpreted: boolean | undefined

export function codeIsInterpreted(): boolean {
  interpreted ??= probeInterpreted(
    Reflect.get(Reflect.get(globalThis, "Bun") ?? {}, "isStandaloneExecutable"),
  )
  return interpreted
}
