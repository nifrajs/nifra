/** Writable during construction before the object is frozen. */
export type Draft<T> = { -readonly [K in keyof T]: T[K] }
