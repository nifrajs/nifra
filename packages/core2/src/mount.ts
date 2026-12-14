export {
  hasResidentBody,
  markResidentBody,
  NIFRA_BACKEND_BIND_PLATFORM,
  NIFRA_BACKEND_EVIDENCE,
  NIFRA_BACKEND_MOUNT,
  NIFRA_BACKEND_WS_MOUNT,
  NIFRA_BACKEND_WS_RUNTIME,
  NIFRA_PLATFORM_CLIENT_IP_DERIVED,
  preRouteMountPaths,
  recordResidentBodies,
  residentBodiesRecorded,
} from "@nifrajs/kit/mount"

import type {
  NIFRA_BACKEND_BIND_PLATFORM,
  NIFRA_BACKEND_EVIDENCE,
  NIFRA_BACKEND_MOUNT,
  NIFRA_BACKEND_WS_MOUNT,
  NIFRA_BACKEND_WS_RUNTIME,
} from "@nifrajs/kit/mount"
import type { ProjectEvidenceSnapshot } from "./evidence.ts"
import type { Platform } from "./server/context.ts"
import type { WebSocketUpgradeOutcome } from "./server/websocket.ts"
export type BackendMountHandler<Env = unknown> = (
  request: Request,
  platform?: Platform<Env>,
) => Response | Promise<Response>
export type BackendWebSocketMountHandler<Env = unknown> = (
  request: Request,
  platform?: Platform<Env>,
) => WebSocketUpgradeOutcome | Promise<WebSocketUpgradeOutcome>
export type BackendWebSocketRuntimeProvider = () => unknown
export type BackendPlatformBinder<Env = unknown> = (platform: Platform<Env>) => unknown
export type BackendEvidenceProvider = () =>
  | ProjectEvidenceSnapshot
  | Promise<ProjectEvidenceSnapshot>
export interface BackendMount<Env = unknown> {
  readonly [NIFRA_BACKEND_MOUNT]: BackendMountHandler<Env>
  readonly [NIFRA_BACKEND_WS_MOUNT]?: BackendWebSocketMountHandler<Env>
  readonly [NIFRA_BACKEND_WS_RUNTIME]?: BackendWebSocketRuntimeProvider
  readonly [NIFRA_BACKEND_EVIDENCE]?: BackendEvidenceProvider
  readonly [NIFRA_BACKEND_BIND_PLATFORM]?: BackendPlatformBinder<Env>
}
