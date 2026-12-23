/**
 * A predicate as both a closure and the source text the SMT compiler reads, so no code is built
 * from strings. `source` is what gets proved: the two must say the same thing.
 */
export function sourcePredicate(
  params: readonly string[],
  source: string,
  run: (args: readonly unknown[]) => boolean,
): (...args: unknown[]) => boolean {
  const predicate = (...args: unknown[]): boolean => run(args)
  Object.defineProperty(predicate, "length", { value: params.length })
  Object.defineProperty(predicate, "toString", {
    value: () => `(${params.join(", ")}) => ${source}`,
  })
  return predicate
}
