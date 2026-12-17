export { declaredHeaderNames } from "@nifrajs/kit/server/headers"
export type { HookKind } from "./internal/hook-origins.ts"
export { reflectHooks } from "./reflection/hooks.ts"
export {
  type ReflectedMount,
  type ReflectedMountRoute,
  reflectMounts,
} from "./reflection/mounts.ts"
export {
  type ReflectedHook,
  type ReflectedHookReport,
  type ReflectedMergeAuthGap,
  type ReflectedRouteHooks,
  type ReflectedUnmatchedHooks,
  reflectMergeAuthGaps,
  reflectRouteSites,
} from "./reflection/origins.ts"
export { reflectRoutes } from "./reflection/routes.ts"
export { reflectSchema } from "./reflection/schema.ts"
export type {
  JsonSchema,
  ReflectedRoute,
  ReflectedRouteSchema,
  ReflectedSchemaField,
  SchemaReflection,
  SchemaSide,
} from "./reflection/types.ts"
