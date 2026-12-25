// Counts which per-request objects V8 holds in dictionary mode. Needs --allow-natives-syntax.
import http from "node:http"

const fast = new Function("o", "return %HasFastProperties(o)")
const slow = {}
let requests = 0
let previous
const check = (objects) => {
  for (const [name, object] of Object.entries(objects)) {
    if (object !== null && typeof object === "object" && !fast(object))
      slow[name] = (slow[name] ?? 0) + 1
  }
}
const emit = http.Server.prototype.emit
http.Server.prototype.emit = function (event, req, res) {
  if (event === "request") {
    requests++
    check({ req, res, state: req._readableState, events: req._events, socket: req.socket })
    // The one before has been answered by now, so this sees what the handler left behind.
    if (previous) check(previous)
    previous = { reqAfter: req, resAfter: res, stateAfter: req._readableState }
  }
  return emit.apply(this, arguments)
}
process.on("exit", () => console.log(`DETECT requests=${requests} ${JSON.stringify(slow)}`))
