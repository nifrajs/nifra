import { bytesToBase64 } from "./base64.ts"
import { defineEnumerableOwn, TAG, TYPED_ARRAYS, type Wire, WireEncodeError } from "./format.ts"

/** Encode any supported value into a JSON-safe {@link Wire} form. */
export function encode(value: unknown): Wire {
  const nodes: unknown[] = []
  const interned = new Map<object, number>()

  /** Encode a value to its inline wire form, interning objects into `nodes` and returning a `ref`. */
  const inline = (v: unknown): unknown => {
    if (v === undefined) return { [TAG]: "undef" }
    if (v === null) return null

    switch (typeof v) {
      case "string":
      case "boolean":
        return v
      case "number":
        if (Object.is(v, -0)) return { [TAG]: "num", v: "-0" }
        if (Number.isNaN(v)) return { [TAG]: "num", v: "NaN" }
        if (v === Infinity) return { [TAG]: "num", v: "Infinity" }
        if (v === -Infinity) return { [TAG]: "num", v: "-Infinity" }
        return v // a finite, signed-zero-free number is already JSON-safe
      case "bigint":
        return { [TAG]: "bigint", v: v.toString() }
      case "function":
      case "symbol":
        throw new WireEncodeError(`cannot encode a ${typeof v}`)
    }

    const obj = v
    const existing = interned.get(obj)
    if (existing !== undefined) return { [TAG]: "ref", i: existing }

    // Reserve this object's index BEFORE encoding its body, so a self- or mutual-reference inside the
    // body resolves to a `ref` here instead of recursing forever.
    const index = nodes.length
    interned.set(obj, index)
    nodes.push(0) // placeholder, overwritten below
    nodes[index] = body(v, inline)
    return { [TAG]: "ref", i: index }
  }

  return { r: inline(value), n: nodes }
}

/** Encode the interned body of one object into its tagged node. */
function body(v: unknown, inline: (x: unknown) => unknown): unknown {
  if (v instanceof Date) {
    const time = v.getTime()
    return { [TAG]: "date", v: Number.isNaN(time) ? null : v.toISOString() }
  }
  if (v instanceof RegExp) return { [TAG]: "regexp", v: [v.source, v.flags] }
  if (v instanceof URL) return { [TAG]: "url", v: v.href }
  if (v instanceof ArrayBuffer) return { [TAG]: "buf", v: bytesToBase64(new Uint8Array(v)) }
  if (v instanceof DataView) {
    return { [TAG]: "dv", v: bytesToBase64(new Uint8Array(v.buffer, v.byteOffset, v.byteLength)) }
  }
  if (ArrayBuffer.isView(v)) {
    const view = v
    const kind = view.constructor.name
    if (!(kind in TYPED_ARRAYS)) throw new WireEncodeError(`cannot encode typed array ${kind}`)
    return {
      [TAG]: "ta",
      k: kind,
      v: bytesToBase64(new Uint8Array(view.buffer, view.byteOffset, view.byteLength)),
    }
  }
  if (v instanceof Map) {
    return { [TAG]: "map", v: Array.from(v, ([k, val]) => [inline(k), inline(val)]) }
  }
  if (v instanceof Set) return { [TAG]: "set", v: Array.from(v, (item) => inline(item)) }
  if (Array.isArray(v)) return { [TAG]: "arr", v: v.map((item) => inline(item)) }

  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: The encoder has ruled out primitives and reads only own enumerable keys.
  const record = v as Record<string, unknown>
  const out: Record<string, unknown> = {}
  for (const key of Object.keys(record)) defineEnumerableOwn(out, key, inline(record[key]))
  return { [TAG]: "obj", v: out }
}
