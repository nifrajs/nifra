/**
 * Server handlers written in Blood and compiled to WebAssembly. The host copies the input into the
 * guest and the reply out of it; the guest gets no imports, so it has no I/O, clock or randomness.
 *
 * Guest export: `(input: [u8], mut out: [u8]) -> i32`. `n >= 0` is the reply length, written only
 * when it fits `out`; `-400..-599` rejects the request with that status.
 */

export interface BloodHandlersOptions {
  /** A longer input is refused with 413. Default 1 MiB. */
  readonly maxInputBytes?: number
  /** Default 1 MiB. */
  readonly maxOutputBytes?: number
  /**
   * A guest whose memory has grown past this is replaced after the call, since WASM memory never
   * shrinks. Default 64 MiB.
   */
  readonly maxMemoryBytes?: number
}

export type BloodBytesHandler = (input: Uint8Array) => Uint8Array
export type BloodJsonHandler<I, O> = (input: I) => O

export interface BloodHandlers {
  bytes(name: string): BloodBytesHandler
  /** The type arguments are not checked at run time: keep them in step with the guest's structs. */
  json<I, O>(name: string): BloodJsonHandler<I, O>
}

type GuestFunction = (...args: number[]) => number

interface Guest {
  readonly memory: WebAssembly.Memory
  readonly exports: WebAssembly.Exports
  readonly alloc: GuestFunction
  readonly free: GuestFunction
}

const INITIAL_REPLY_BYTES = 4096

function byteLimit(value: number | undefined, fallback: number, name: string): number {
  if (value === undefined) return fallback
  if (!Number.isSafeInteger(value) || value <= 0 || value > 0x7fff_ffff) {
    throw new RangeError(
      `@nifrajs/web-blood/handlers: ${name} must be a positive integer below 2 GiB`,
    )
  }
  return value
}

function instantiate(module: WebAssembly.Module): Guest {
  const { exports } = new WebAssembly.Instance(module, {})
  const { memory, blood_alloc: alloc, blood_free: free, __wasm_call_ctors: ctors } = exports
  if (
    !(memory instanceof WebAssembly.Memory) ||
    typeof alloc !== "function" ||
    typeof free !== "function"
  ) {
    throw new Error(
      `@nifrajs/web-blood/handlers: the module must export \`memory\`, \`blood_alloc\` and \`blood_free\`; build it with \`--emit cdylib\``,
    )
  }
  if (typeof ctors === "function") ctors()
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: WASM exports take and return numbers, checked to be functions above
  return { memory, exports, alloc: alloc as GuestFunction, free: free as GuestFunction }
}

function allocate(guest: Guest, length: number): number {
  if (length === 0) return 0
  const pointer = guest.alloc(length, 1) >>> 0
  if (pointer === 0) throw new RangeError(`the guest could not allocate ${length} bytes`)
  return pointer
}

/** Compiles a Blood module once and runs its exported handlers. */
export async function loadBloodHandlers(
  source: WebAssembly.Module | BufferSource,
  options: BloodHandlersOptions = {},
): Promise<BloodHandlers> {
  const maxInput = byteLimit(options.maxInputBytes, 1_048_576, "maxInputBytes")
  const maxOutput = byteLimit(options.maxOutputBytes, 1_048_576, "maxOutputBytes")
  const maxMemory = byteLimit(options.maxMemoryBytes, 67_108_864, "maxMemoryBytes")
  // Workers forbid compiling bytes at run time, so an imported module is taken as it is.
  const module = source instanceof WebAssembly.Module ? source : await WebAssembly.compile(source)

  const imports = WebAssembly.Module.imports(module)
  if (imports.length > 0) {
    const names = imports.map((entry) => `${entry.module}.${entry.name}`).join(", ")
    throw new Error(
      `@nifrajs/web-blood/handlers: a server handler module may not import from the host (${names})`,
    )
  }

  let live: Guest | undefined = instantiate(module)

  // `reply` is absent when it did not fit `capacity`, and for a rejection.
  function invoke(name: string, input: Uint8Array, capacity: number) {
    live ??= instantiate(module)
    const guest = live
    try {
      const inPointer = allocate(guest, input.length)
      const outPointer = allocate(guest, capacity)
      new Uint8Array(guest.memory.buffer, inPointer, input.length).set(input)
      // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: `bytes` checked this export of the same module
      const run = guest.exports[name] as GuestFunction
      const length = run(inPointer, input.length, outPointer, capacity) | 0
      const reply =
        length >= 0 && length <= capacity
          ? new Uint8Array(guest.memory.buffer, outPointer, length).slice()
          : undefined
      if (input.length > 0) guest.free(inPointer, input.length)
      guest.free(outPointer, capacity)
      if (guest.memory.buffer.byteLength > maxMemory) live = undefined
      return { length, reply }
    } catch (cause) {
      // A trap unwinds nothing inside the guest, so its stack and heap cannot be trusted again.
      live = undefined
      throw new Error(`@nifrajs/web-blood/handlers: "${name}" trapped`, { cause })
    }
  }

  function bytes(name: string): BloodBytesHandler {
    const found = live?.exports[name] ?? instantiate(module).exports[name]
    if (typeof found !== "function" || found.length !== 4) {
      throw new Error(
        `@nifrajs/web-blood/handlers: no handler "${name}"; export it as \`(input: [u8], mut out: [u8]) -> i32\``,
      )
    }
    let capacity = Math.min(INITIAL_REPLY_BYTES, maxOutput)

    return (input) => {
      if (input.length > maxInput)
        throw Response.json({ ok: false, error: "too_large" }, { status: 413 })
      let result = invoke(name, input, capacity)
      // A handler is pure, so running it again with room for the reply gives the same reply.
      if (result.length > capacity && result.length <= maxOutput) {
        capacity = result.length
        result = invoke(name, input, capacity)
      }
      if (result.reply !== undefined) return result.reply
      const status = -result.length
      if (status >= 400 && status <= 599)
        throw Response.json({ ok: false, error: "rejected" }, { status })
      throw new Error(
        result.length > maxOutput
          ? `@nifrajs/web-blood/handlers: "${name}" replied with ${result.length} bytes, over maxOutputBytes (${maxOutput})`
          : `@nifrajs/web-blood/handlers: "${name}" returned ${result.length}`,
      )
    }
  }

  const encoder = new TextEncoder()
  const decoder = new TextDecoder("utf-8", { fatal: true })

  return {
    bytes,
    json<I, O>(name: string): BloodJsonHandler<I, O> {
      const run = bytes(name)
      return (input) => {
        const text = JSON.stringify(input)
        if (text === undefined)
          throw new TypeError(`@nifrajs/web-blood/handlers: "${name}" needs a JSON input`)
        const reply = run(encoder.encode(text))
        try {
          // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: the caller declares the reply type; `json` documents that it is unchecked
          return JSON.parse(decoder.decode(reply)) as O
        } catch (cause) {
          throw new Error(`@nifrajs/web-blood/handlers: "${name}" replied with invalid JSON`, {
            cause,
          })
        }
      }
    },
  }
}
