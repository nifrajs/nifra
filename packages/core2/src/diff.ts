export { diffRouteSnapshots } from "./diff/routes.ts"
export { snapshotRoutes, snapshotRoutesFromEvidence } from "./diff/snapshot.ts"

export type {
  DiffSeverity,
  RouteChange,
  RouteSnapshot,
  RouteSnapshotSchema,
  RoutesDiff,
  SchemaSnapshot,
} from "./diff/types.ts"
