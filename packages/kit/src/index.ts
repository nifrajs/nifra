import { canCheckCopies, recordKitCopy } from "./copies.ts"

export type { CtxSet, MaybePromise, Platform, RawContext, RequestSource } from "./types.ts"

if (canCheckCopies && process.env.NODE_ENV !== "production") recordKitCopy()
