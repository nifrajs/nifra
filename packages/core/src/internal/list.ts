/** Narrow readonly lists without losing their element type. */
export const isList: <T>(input: T | readonly T[]) => input is readonly T[] = Array.isArray
