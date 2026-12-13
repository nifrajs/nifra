import { canCheckCopies, recordKitCopy } from "./copies.ts"

export {
  type ErrorLogDetail,
  emitRequestErrorLog,
  resolveErrorLogDetail,
} from "./server/bare-error-lane.ts"
export { capBodyBytes } from "./server/body.ts"
export {
  type FramedBodyArgs,
  readBodyFramed,
} from "./server/body-lane.ts"
export { assertByteLimit, DEFAULT_MAX_BODY_BYTES } from "./server/bounded-body.ts"
export { crossSiteFormRefused, type FormOrigins } from "./server/form-origin.ts"
export { plainError } from "./server/http.ts"
export { boundedJsonText, JsonByteLimitError, jsonResponse } from "./server/json-response.ts"
export {
  answerNotFound,
  type NotFoundHandler,
  type NotFoundInput,
  notFoundInput,
} from "./server/not-found-answer.ts"
export type { ProtoPoisoning } from "./server/proto-guard.ts"
export { type QueryValue, queryObjectOf, searchOf } from "./server/query.ts"
export { renderResult, toResponse } from "./server/respond.ts"
export type { ResponseResult } from "./server/runtime-core.ts"
export { EMPTY_RESPONSE_CONTROLS } from "./server/runtime-core.ts"
export { plainValidationError } from "./server/validation.ts"
export type { CtxSet, MaybePromise, RequestSource } from "./types.ts"

if (canCheckCopies && process.env.NODE_ENV !== "production") recordKitCopy()
