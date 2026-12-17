/** Policy for prototype-sensitive keys in parsed data. */
export type ProtoPoisoning = "reject" | "strip" | "ignore"

/** Thrown (as a reused singleton - never surfaced, always mapped to a flat 400) on `"reject"`. */
const POISONED = new Error("json_proto_poisoning")

/** Parse JSON and apply the requested prototype policy. */
export function parseJsonGuarded(text: string, policy: ProtoPoisoning): unknown {
  return guardParsedValue(JSON.parse(text), policy)
}

/** Apply the prototype policy iteratively to a parsed JSON tree. */
export function guardParsedValue(value: unknown, policy: ProtoPoisoning): unknown {
  if (policy === "ignore") return value
  return sweep(value, policy)
}

/** Reused walk stack - `sweep` is synchronous and single-threaded, and a thrown rejection can
 * leave residue, so each entry clears it. Saves one array allocation per swept request. */
const STORAGE: unknown[] = []
// Reuse at most 1,024 logical slots between requests; larger walks use the existing full reset.
const MAX_REUSED_STACK = 1024
// JSC keeps native Array.pop on this hot path; a JS cursor lets it inline the stack operations.
// Select once so V8 keeps its faster native array stack, with one shared security walk below.
const INDEXED_STACK = typeof Bun !== "undefined"
const STACK = !INDEXED_STACK
  ? STORAGE
  : {
      length: 0,
      push(value: unknown): void {
        STORAGE[this.length++] = value
      },
      pop(): unknown {
        const index = --this.length
        const value = STORAGE[index]
        STORAGE[index] = undefined
        return value
      },
    }

function sweep(root: unknown, policy: "reject" | "strip"): unknown {
  if (root === null || typeof root !== "object") return root
  const stack = STACK
  // Only a custom getter throwing mid-walk can leave work for the next request.
  if (stack.length > 0) {
    stack.length = 0
    STORAGE.length = 0
  }
  stack.push(root)
  while (stack.length > 0) {
    const node = stack.pop()!
    if (Array.isArray(node)) {
      for (let i = 0; i < node.length; i++) {
        const item = node[i]
        if (item !== null && typeof item === "object") stack.push(item)
      }
      continue
    }
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: Only non-null objects reach this loop and each indexed value is still unknown.
    const record = node as Record<string, unknown>
    for (const key in record) {
      const value = record[key]
      const nested = value !== null && typeof value === "object"
      if (key.length === 9 && key.charCodeAt(0) === 95 /* _ */ && key === "__proto__") {
        if (policy === "reject") {
          stack.length = 0
          STORAGE.length = 0
          throw POISONED
        }
        // biome-ignore lint/complexity/useLiteralKeys: bracket access keeps the guarded key an explicit string, never a prototype walk
        // biome-ignore lint/suspicious/noProto: this deletes an own "__proto__" key from a parsed record, it never reads the accessor
        delete record["__proto__"]
        continue
      }
      if (
        key.length === 11 &&
        key.charCodeAt(0) === 99 /* c */ &&
        key === "constructor" &&
        nested &&
        Object.hasOwn(value, "prototype")
      ) {
        if (policy === "reject") {
          stack.length = 0
          STORAGE.length = 0
          throw POISONED
        }
        // biome-ignore lint/complexity/useLiteralKeys: bracket access keeps the guarded key an explicit string, never a prototype walk
        delete record["constructor"]
        continue
      }
      if (nested) stack.push(value)
    }
  }
  // Bun pops clear their references immediately, so ordinary requests can reuse the empty buffer.
  if (INDEXED_STACK && STORAGE.length > MAX_REUSED_STACK) STORAGE.length = 0
  return root
}

/** How many nodes shared references may add to a decoded value, counted as a tree walk visits it. */
const MAX_SHARED_EXPANSION = 100_000

/** Thrown (reused singleton, mapped like {@link POISONED}) for a decoded value no tree walk can finish,
 * or one holding a pattern the caller did not allow. */
const NOT_A_TREE = /* @__PURE__ */ new Error("decoded_value_not_a_tree")

/** Marks a node whose subtree is still being walked: meeting it again then is a cycle. */
const ON_PATH = -1

interface DecodedFrame {
  readonly node: object
  readonly children: readonly object[]
  next: number
  size: number
}

/** Validate a codec's object graph, rejecting cycles and excessive expansion of shared references. */
export function guardDecodedValue(
  value: unknown,
  policy: ProtoPoisoning,
  patterns = false,
): unknown {
  if (value === null || typeof value !== "object") return value
  const sizes = new Map<object, number>()
  const frames: DecodedFrame[] = [openDecoded(value, policy, patterns, sizes)]
  let expanded = 0
  for (let frame = frames.at(-1); frame !== undefined; frame = frames.at(-1)) {
    const child = frame.children[frame.next]
    if (child !== undefined) {
      frame.next++
      const known = sizes.get(child)
      if (known === undefined) frames.push(openDecoded(child, policy, patterns, sizes))
      else if (known === ON_PATH) throw NOT_A_TREE
      else frame.size += known
      continue
    }
    frames.pop()
    sizes.set(frame.node, frame.size)
    const parent = frames.at(-1)
    if (parent === undefined) expanded = frame.size
    else parent.size += frame.size
  }
  if (expanded - sizes.size > MAX_SHARED_EXPANSION) throw NOT_A_TREE
  return value
}

function openDecoded(
  node: object,
  policy: ProtoPoisoning,
  patterns: boolean,
  sizes: Map<object, number>,
): DecodedFrame {
  if (!patterns && node instanceof RegExp) throw NOT_A_TREE
  sizes.set(node, ON_PATH)
  return { node, children: decodedChildren(node, policy), next: 0, size: 1 }
}

function decodedChildren(node: object, policy: ProtoPoisoning): object[] {
  const children: object[] = []
  const add = (value: unknown): void => {
    if (value !== null && typeof value === "object") children.push(value)
  }
  if (Array.isArray(node)) {
    // Indices only: an enumerable non-index property on an array is not walked, so a back-reference
    // stored there is not seen as a cycle. A codec must build it; JSON and form input cannot.
    for (let i = 0; i < node.length; i++) add(node[i])
    return children
  }
  if (node instanceof Map) {
    for (const [key, value] of node) {
      add(key)
      add(value)
    }
    return children
  }
  if (node instanceof Set) {
    for (const item of node) add(item)
    return children
  }
  // Binary and scalar wrappers carry no keys to poison; `for-in` over a typed array would enumerate
  // every index.
  if (
    ArrayBuffer.isView(node) ||
    node instanceof ArrayBuffer ||
    node instanceof Date ||
    node instanceof RegExp ||
    node instanceof URL
  ) {
    return children
  }
  for (const key in node) {
    const value: unknown = Reflect.get(node, key)
    if (
      policy !== "ignore" &&
      (key === "__proto__" ||
        (key === "constructor" &&
          value !== null &&
          typeof value === "object" &&
          Object.hasOwn(value, "prototype")))
    ) {
      if (policy === "reject" || !Reflect.deleteProperty(node, key)) throw POISONED
      continue
    }
    add(value)
  }
  return children
}
