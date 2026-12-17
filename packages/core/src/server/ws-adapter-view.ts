import type { NifraWsHandler, WsPubSub, WsUpgradeOutcome } from "./websocket/adapter.ts"
import type { TopicAdapter, WebSocketHandler, WebSocketUpgradeOutcome } from "./websocket.ts"

export type {
  NifraWs,
  NifraWsData,
  NifraWsHandler,
  WsPubSub,
  WsUpgradeOutcome,
} from "./websocket/adapter.ts"

type Fits<View, Actual extends View> = Actual

// Core's own types must stay assignable to the view, so a change the adapters cannot read fails here.
export type CoreFitsAdapterView = [
  Fits<WsUpgradeOutcome, WebSocketUpgradeOutcome>,
  Fits<NifraWsHandler, WebSocketHandler>,
  Fits<WsPubSub, TopicAdapter>,
]
