import type { NifraWebSocket, TopicAdapter } from "./types.ts"

/**
 * In-process pub/sub for `ws.subscribe(topic)` + `app.publish(topic, data)`. **Single-instance only** -
 * topics live in this process's memory, so a multi-instance deploy (multiple servers behind a load
 * balancer) needs a {@link TopicAdapter} backed by a shared fan-out. The same registry instance is
 * shared by an app's connections and its `publish`.
 */
export class TopicRegistry implements TopicAdapter {
  private readonly topics = new Map<string, Set<NifraWebSocket>>()
  private readonly memberships = new WeakMap<NifraWebSocket, Set<string>>()

  subscribe(topic: string, ws: NifraWebSocket): void {
    // CLOSING or CLOSED: close has run, or is about to run, `unsubscribeAll`, so an async handler's
    // late subscribe would hold the dead socket for good.
    if (ws.readyState >= 2) return
    let subs = this.topics.get(topic)
    if (subs === undefined) {
      subs = new Set()
      this.topics.set(topic, subs)
    }
    subs.add(ws)
    let mine = this.memberships.get(ws)
    if (mine === undefined) {
      mine = new Set()
      this.memberships.set(ws, mine)
    }
    mine.add(topic)
  }

  unsubscribe(topic: string, ws: NifraWebSocket): void {
    const subs = this.topics.get(topic)
    if (subs !== undefined) {
      subs.delete(ws)
      if (subs.size === 0) this.topics.delete(topic) // reclaim empty topics - no unbounded growth
    }
    this.memberships.get(ws)?.delete(topic)
  }

  /** Drop every subscription for a connection - called on close so a registry never leaks dead sockets. */
  unsubscribeAll(ws: NifraWebSocket): void {
    const mine = this.memberships.get(ws)
    if (mine === undefined) return
    for (const topic of mine) {
      const subs = this.topics.get(topic)
      if (subs !== undefined) {
        subs.delete(ws)
        if (subs.size === 0) this.topics.delete(topic)
      }
    }
    this.memberships.delete(ws)
  }

  /** Send `data` to every connection subscribed to `topic`. Per-socket send errors are isolated. */
  publish(topic: string, data: string | ArrayBufferView | ArrayBuffer): void {
    const subs = this.topics.get(topic)
    if (subs === undefined) return
    for (const ws of subs) {
      try {
        ws.send(data)
      } catch {
        /* a single dead/closing socket must not abort the broadcast to the rest */
      }
    }
  }
}
