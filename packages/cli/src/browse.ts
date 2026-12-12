/**
 * The `nifra browse` step language and runner. It drives any engine with the `@nifrajs/e2e` shape, so
 * it needs no browser of its own; `mcp-browse.ts` builds the app and supplies the real one.
 */

import { isSameOriginPath } from "@nifrajs/core/server"

type SelectorStep =
  | { kind: "role"; role: string; name?: string; exact?: boolean }
  | { kind: "label" | "text"; text: string; exact?: boolean }
  | { kind: "testId"; id: string }
  | { kind: "nth"; index: number }

type ElementAction =
  | { kind: "tap" }
  | { kind: "fill"; value: string }
  | { kind: "press"; key: string }

/** The slice of an `@nifrajs/e2e` engine a browse run calls. */
export interface BrowseEngine {
  goto(url: string): Promise<void>
  url(): Promise<string>
  resolve(
    selector: SelectorStep[],
  ): Promise<readonly { readonly visible: boolean; readonly text: string }[]>
  snapshot(): Promise<string>
  act(selector: SelectorStep[], action: ElementAction, timeout: number): Promise<void>
  close(): Promise<void>
}

export type BrowseStep =
  | { readonly kind: "goto"; readonly path: string }
  | { readonly kind: "act"; readonly selector: SelectorStep[]; readonly action: ElementAction }
  | {
      readonly kind: "expect"
      readonly selector: SelectorStep[]
      readonly hidden: boolean
      readonly contains?: string
    }
  | { readonly kind: "expectUrl"; readonly path: string }

export interface BrowseInput {
  readonly path: string
  readonly steps: readonly BrowseStep[]
}

export interface BrowseStepResult {
  readonly step: string
  readonly ok: boolean
  readonly error?: string
}

export interface BrowseRun {
  readonly ok: boolean
  /** Path and query of the page the run ended on. */
  readonly url: string
  readonly steps: readonly BrowseStepResult[]
  /** Accessibility-tree outline of the final page. */
  readonly outline: string
}

export interface BrowseRunOptions {
  /** ms an action or expectation may take. */
  readonly timeout?: number
  readonly sleep?: (ms: number) => Promise<void>
  readonly now?: () => number
}

const MAX_STEPS = 50
const MAX_TEXT = 4_000
const MAX_OUTLINE = 12_000
const STEP_TIMEOUT_MS = 5_000
const POLL_MS = 100

const STEP_KEYS = ["goto", "tap", "fill", "press", "expect", "expectUrl"] as const
const STEP_EXTRAS: Record<(typeof STEP_KEYS)[number], readonly string[]> = {
  goto: [],
  tap: [],
  fill: ["value"],
  press: ["key"],
  expect: ["hidden", "contains"],
  expectUrl: [],
}
// A field's line, with its role bare or inside a quoted YAML key.
const INPUT_LINE = /^\s*- '?(?:textbox|searchbox|combobox|spinbutton)\b/
const HIDE_ANYWHERE_FROM = 4
const HIDDEN = "[typed value]"
const FINDERS = ["role", "label", "text", "testId"] as const

class InputError extends Error {}

const record = (value: unknown, at: string): Record<string, unknown> => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new InputError(`${at} must be an object`)
  }
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: a non-null, non-array object is checked just above.
  return value as Record<string, unknown>
}

const only = (source: Record<string, unknown>, keys: readonly string[], at: string): void => {
  const unknown = Object.keys(source).find((key) => !keys.includes(key))
  if (unknown !== undefined) throw new InputError(`${at} has an unknown key "${unknown}"`)
}

const string = (value: unknown, at: string): string => {
  if (typeof value !== "string" || value.length > MAX_TEXT) {
    throw new InputError(`${at} must be a string of at most ${MAX_TEXT} characters`)
  }
  return value
}

const flag = (value: unknown, at: string): boolean => {
  if (typeof value !== "boolean") throw new InputError(`${at} must be true or false`)
  return value
}

const appPath = (value: unknown, at: string): string => {
  const path = string(value, at)
  if (!isSameOriginPath(path)) {
    throw new InputError(`${at} must be a path on the app, such as "/login"`)
  }
  return path
}

function target(value: unknown, at: string): SelectorStep[] {
  const source = record(value, at)
  only(source, [...FINDERS, "name", "exact", "nth"], at)
  const [finder, second] = FINDERS.filter((key) => source[key] !== undefined)
  if (finder === undefined || second !== undefined) {
    throw new InputError(`${at} needs exactly one of ${FINDERS.join(", ")}`)
  }
  if (source.name !== undefined && finder !== "role") {
    throw new InputError(`${at}.name only applies to role`)
  }
  const found = string(source[finder], `${at}.${finder}`)
  const exact = source.exact === undefined ? {} : { exact: flag(source.exact, `${at}.exact`) }
  const selector: SelectorStep[] = [
    finder === "role"
      ? {
          kind: "role",
          role: found,
          // biome-ignore lint/plugin/noConditionalEmptyObjectSpread: an absent name must stay absent, not become undefined.
          ...(source.name === undefined ? {} : { name: string(source.name, `${at}.name`) }),
          ...exact,
        }
      : finder === "testId"
        ? { kind: "testId", id: found }
        : { kind: finder, text: found, ...exact },
  ]
  if (source.nth !== undefined) {
    const index = source.nth
    if (typeof index !== "number" || !Number.isInteger(index) || index < 0) {
      throw new InputError(`${at}.nth must be a whole number from 0`)
    }
    selector.push({ kind: "nth", index })
  }
  return selector
}

function step(value: unknown, at: string): BrowseStep {
  const source = record(value, at)
  const [key, second] = STEP_KEYS.filter((name) => source[name] !== undefined)
  if (key === undefined || second !== undefined) {
    throw new InputError(`${at} needs exactly one of ${STEP_KEYS.join(", ")}`)
  }
  only(source, [key, ...STEP_EXTRAS[key]], at)
  if (key === "goto" || key === "expectUrl") {
    return { kind: key, path: appPath(source[key], `${at}.${key}`) }
  }
  const selector = target(source[key], `${at}.${key}`)
  if (key === "expect") {
    const hidden = source.hidden === undefined ? false : flag(source.hidden, `${at}.hidden`)
    if (source.contains === undefined) return { kind: "expect", selector, hidden }
    if (hidden) throw new InputError(`${at} cannot combine hidden with contains`)
    return {
      kind: "expect",
      selector,
      hidden,
      contains: string(source.contains, `${at}.contains`),
    }
  }
  const action: ElementAction =
    key === "tap"
      ? { kind: "tap" }
      : key === "fill"
        ? { kind: "fill", value: string(source.value, `${at}.value`) }
        : { kind: "press", key: string(source.key, `${at}.key`) }
  return { kind: "act", selector, action }
}

export function parseBrowseInput(value: unknown): { input: BrowseInput } | { error: string } {
  try {
    const source = record(value, "input")
    only(source, ["path", "steps"], "input")
    const steps = source.steps ?? []
    if (!Array.isArray(steps) || steps.length > MAX_STEPS) {
      throw new InputError(`steps must be an array of at most ${MAX_STEPS}`)
    }
    return {
      input: {
        path: appPath(source.path ?? "/", "path"),
        steps: steps.map((entry, index) => step(entry, `steps[${index}]`)),
      },
    }
  } catch (error) {
    if (error instanceof InputError) return { error: error.message }
    throw error
  }
}

const describeSelector = (selector: SelectorStep[]): string =>
  selector
    .map((part) => {
      if (part.kind === "role") {
        return part.name === undefined ? `role=${part.role}` : `role=${part.role} "${part.name}"`
      }
      if (part.kind === "testId") return `testId="${part.id}"`
      if (part.kind === "nth") return `nth=${part.index}`
      return `${part.kind}="${part.text}"`
    })
    .join(" ")

// A typed value is left out: it is often a password.
function describe(entry: BrowseStep): string {
  if (entry.kind === "goto" || entry.kind === "expectUrl") return `${entry.kind} ${entry.path}`
  const at = describeSelector(entry.selector)
  if (entry.kind === "act") {
    return entry.action.kind === "press"
      ? `press ${entry.action.key} on ${at}`
      : `${entry.action.kind} ${at}`
  }
  if (entry.hidden) return `expect ${at} to be hidden`
  return entry.contains === undefined
    ? `expect ${at}`
    : `expect ${at} to contain "${entry.contains}"`
}

const message = (error: unknown): string => (error instanceof Error ? error.message : String(error))

const bounded = (outline: string): string => {
  if (outline.length <= MAX_OUTLINE) return outline
  const line = outline.lastIndexOf("\n", MAX_OUTLINE)
  return `${outline.slice(0, line > 0 ? line : MAX_OUTLINE)}\n[outline truncated]`
}

/** Run `input` against a served app. Stops at the first step that fails. */
export async function runBrowse(
  engine: BrowseEngine,
  baseUrl: string,
  input: BrowseInput,
  options: BrowseRunOptions = {},
): Promise<BrowseRun> {
  const timeout = options.timeout ?? STEP_TIMEOUT_MS
  const sleep = options.sleep ?? ((ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)))
  const now = options.now ?? Date.now
  const origin = new URL(baseUrl).origin

  const location = async (): Promise<URL> => new URL(await engine.url())
  // A tap can follow a link off the app; nothing further is typed or read there.
  const assertOnApp = async (): Promise<void> => {
    const at = await location()
    if (at.origin !== origin) throw new Error(`the page left the app for ${at.origin}`)
  }

  const until = async (check: () => Promise<boolean>, failure: () => Promise<string>) => {
    const deadline = now() + timeout
    while (!(await check())) {
      if (now() >= deadline) throw new Error(await failure())
      await sleep(POLL_MS)
    }
  }

  const perform = async (entry: BrowseStep, first: boolean): Promise<void> => {
    // Only the opening navigation may start from a page that is not the app's.
    if (!first) await assertOnApp()
    if (entry.kind === "goto") return engine.goto(new URL(entry.path, origin).href)
    if (entry.kind === "act") return engine.act(entry.selector, entry.action, timeout)
    if (entry.kind === "expectUrl") {
      const wanted = new URL(entry.path, origin)
      return until(
        async () => {
          const at = await location()
          return (
            at.origin === origin &&
            at.pathname === wanted.pathname &&
            (wanted.search === "" || at.search === wanted.search)
          )
        },
        async () => `the page is at ${(await location()).pathname}`,
      )
    }
    return until(
      async () => {
        // The page can leave the app between two polls; the next read must not be of that page.
        await assertOnApp()
        const shown = (await engine.resolve(entry.selector)).filter((found) => found.visible)
        if (entry.hidden) return shown.length === 0
        const { contains } = entry
        return contains === undefined
          ? shown.length > 0
          : shown.some((found) => found.text.includes(contains))
      },
      async () => (entry.hidden ? "it is still visible" : "no visible element matched"),
    )
  }

  // What a typed value may leave behind. Playwright's timeout text repeats a fill that never took, and
  // the outline prints a field's value after its name. A value of HIDE_ANYWHERE_FROM characters or more
  // is hidden wherever it appears; a shorter one is likely page text too, so only the field's own lines.
  const typed: string[] = []
  const hide = (text: string, value: string, inField: boolean): string => {
    const spellings = [JSON.stringify(value), `'${value.replaceAll("'", "''")}'`, value]
    let out = text
    for (const shown of spellings) {
      if (value.length >= HIDE_ANYWHERE_FROM) out = out.replaceAll(shown, HIDDEN)
      else if (inField && out.endsWith(`: ${shown}`)) {
        out = `${out.slice(0, out.length - shown.length)}${HIDDEN}`
      }
    }
    return out
  }
  const scrub = (text: string): string =>
    typed.reduce((out, value) => {
      const quoted = out.replaceAll(JSON.stringify(value), `"${HIDDEN}"`)
      return value.length >= HIDE_ANYWHERE_FROM ? hide(quoted, value, true) : quoted
    }, text)
  const scrubOutline = (outline: string): string => {
    let fieldIndent = -1
    return outline
      .split("\n")
      .map((line) => {
        const indent = line.length - line.trimStart().length
        if (INPUT_LINE.test(line)) fieldIndent = indent
        else if (line.trim() !== "" && indent <= fieldIndent) fieldIndent = -1
        return typed.reduce((out, value) => hide(out, value, fieldIndent >= 0), line)
      })
      .join("\n")
  }

  const results: BrowseStepResult[] = []
  const steps = [{ kind: "goto", path: input.path } as const, ...input.steps]
  for (const [index, entry] of steps.entries()) {
    if (entry.kind === "act" && entry.action.kind === "fill" && entry.action.value !== "") {
      typed.push(entry.action.value)
    }
    try {
      await perform(entry, index === 0)
      results.push({ step: describe(entry), ok: true })
    } catch (error) {
      results.push({ step: describe(entry), ok: false, error: scrub(message(error)) })
      break
    }
  }

  const ended = await location()
  let outline = ""
  if (ended.origin === origin) {
    try {
      outline = bounded(scrubOutline(await engine.snapshot()))
    } catch (error) {
      outline = `[no outline: ${message(error)}]`
    }
  }
  return {
    ok: results.every((result) => result.ok),
    url: ended.origin === origin ? `${ended.pathname}${ended.search}` : ended.origin,
    steps: results,
    outline,
  }
}
