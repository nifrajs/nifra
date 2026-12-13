/** Stable registry keys shared with the Node adapter's direct writer. */
export const NODE_BRIDGE_MARKER_KEYS = {
  /** A `Response` carrying its already-serialized bytes, so the Node writer emits them without a drain. */
  responseBody: "nifra.response.body",
  /** A plain-data response-result carrier the node lane renders without building a `Response`. */
  responseResult: "nifra.response.result",
  /** Proof that a header record's names are already the lowercase wire spelling. */
  lowercaseHeaderKeys: "nifra.headers.lowercase",
  /** A mounted handler's node-direct resolver entry point. */
  resolveNodeMount: "@nifrajs/core/resolve-node-mount",
} as const
