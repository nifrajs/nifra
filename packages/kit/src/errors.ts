import { FRAMEWORK_NAME } from "./internal/brand.ts"

/** A framework failure with a stable code for programmatic handling. */
export class FrameworkError extends Error {
  readonly code: string

  constructor(code: string, message: string) {
    super(`[${FRAMEWORK_NAME}] ${message}`)
    this.name = "FrameworkError"
    this.code = code
  }
}

/** Stable codes for boot-time (L2) route configuration failures. */
export type RouteConfigErrorCode =
  | "DUPLICATE_ROUTE"
  | "DUPLICATE_PARAM"
  | "PARAM_NAME_CONFLICT"
  | "INVALID_PATH"
  | "INVALID_PARAM_NAME"
  | "WILDCARD_NOT_LAST"
  | "INVALID_METHOD"
  | "INVALID_ASSURANCE"
  | "INVALID_IDEMPOTENCY"
  | "INVALID_WS_SEND_VALIDATION"
  | "INVALID_WIRE"
  | "INVALID_VALIDATION_ORDER"
  | "INVALID_BODY_LIMIT"
  | "RESPONSE_ONLY_SCHEMA"
  | "PLUGIN_RECONFIGURED"
  | "MOUNT_CYCLE"

/** A route that cannot be registered because its declaration conflicts with the route grammar or table. */
export class RouteConfigError extends FrameworkError {
  // Narrows the inherited `code` to the closed union without re-initializing it.
  declare readonly code: RouteConfigErrorCode

  constructor(code: RouteConfigErrorCode, message: string) {
    super(code, message)
    this.name = "RouteConfigError"
  }
}
