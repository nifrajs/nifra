import { isSameOriginRequest } from "../internal/same-origin.ts"
import type { ResponseResult } from "./runtime-core.ts"
export const BODY_RESPONSE = (response: Response | ResponseResult): Response | ResponseResult =>
  response
export const BODY_ERROR = (error: unknown): Promise<never> => Promise.reject(error)
export const DEFAULT_DRAIN_MS = 10_000
export const DRAIN_POLL_MS = 10
export const STOP_HOOK_TIMEOUT_MS = 5_000
export const BUN_IDLE_TIMEOUT_SEC = 10
export const wsSameOrigin = isSameOriginRequest
