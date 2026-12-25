import type { CSSProperties } from "react"

// ---- The hero walkthrough: one change, followed through every gate. ----
// Every output line is the CLI's own format (`nifra check` / `nifra assure`), so the demo cannot
// promise a message the tool does not print.
type DemoKind = "ask" | "ctx" | "add" | "del" | "cmd" | "err" | "ok" | "dim" | "out"

interface DemoLine {
  readonly kind: DemoKind
  readonly text: string
  /** Leading columns, kept as padding so a wrapped line keeps its indent. */
  readonly indent?: number
  /** Starts a new block: a little air above. */
  readonly gap?: boolean
  /** A file label printed above this line. */
  readonly file?: string
}

interface DemoFrame {
  readonly label: string
  readonly caption: string
  readonly lines: readonly DemoLine[]
}

const DEMO_FRAMES: readonly DemoFrame[] = [
  {
    label: "Prompt",
    caption: "A coding agent gets a plain request, and edits two routes.",
    lines: [
      {
        kind: "ask",
        text: "Rename title to heading on the note route, and add a route that creates notes.",
      },
      { kind: "ctx", text: '.get("/notes/:id", async (c) => {', file: "backend/app.ts" },
      { kind: "ctx", text: "const note = await notes.find(c.params.id)", indent: 2 },
      { kind: "del", text: "return { id: note.id, title: note.title }", indent: 2 },
      { kind: "add", text: "return { id: note.id, heading: note.title }", indent: 2 },
      { kind: "ctx", text: "})" },
      { kind: "add", text: '.post("/notes", {' },
      { kind: "add", text: "body: NoteInput,", indent: 2 },
      { kind: "add", text: "}, (c) => notes.insert(c.body))" },
    ],
  },
  {
    label: "Check",
    caption:
      "The page that still reads the old field stops compiling, and the write nobody declared is flagged.",
    lines: [
      { kind: "cmd", text: "nifra check" },
      { kind: "err", text: "✗ typecheck failed - the frontend/backend contract is broken" },
      {
        kind: "out",
        text: "routes/notes/[id].tsx:14  Property 'title' does not exist on type '{ id: string; heading: string; }'.",
        indent: 4,
      },
      { kind: "dim", text: "..." },
      { kind: "err", text: "✗ effect/capability assurance: 1" },
      { kind: "out", text: "POST /notes evidence exceeds its declaration: db.write", indent: 4 },
      { kind: "err", text: "✗ check failed: 2 errors", gap: true },
    ],
  },
  {
    label: "Assure",
    caption:
      "Client fixed, write declared. Now policy objects: a domain write with no authentication.",
    lines: [
      { kind: "ctx", text: '.post("/notes", {', file: "backend/app.ts" },
      { kind: "ctx", text: "body: NoteInput,", indent: 2 },
      { kind: "add", text: 'capabilities: ["db.write"],', indent: 2 },
      { kind: "ctx", text: "}, (c) => notes.insert(c.body))" },
      { kind: "cmd", text: "nifra assure", gap: true },
      { kind: "err", text: "✖ POST /notes (authenticated-write) is missing nifra.authenticated" },
      { kind: "out", text: "1 assurance failure across 2 routes.", gap: true },
    ],
  },
  {
    label: "Ship",
    caption: "One middleware supplies the evidence. Every gate agrees, and the change ships.",
    lines: [
      { kind: "add", text: ".use(jwt({", file: "backend/app.ts" },
      { kind: "add", text: "key: env.JWT_SECRET,", indent: 2 },
      { kind: "add", text: 'algorithms: ["HS256"],', indent: 2 },
      { kind: "add", text: "}))" },
      { kind: "cmd", text: "nifra check", gap: true },
      { kind: "ok", text: "✓ typecheck passed" },
      { kind: "dim", text: "..." },
      { kind: "ok", text: "✓ effect/capability assurance: none" },
      { kind: "ok", text: "✓ check passed" },
      { kind: "cmd", text: "nifra assure", gap: true },
      {
        kind: "ok",
        text: "✓ route assurance: 2 routes classified; all required evidence is present. Capability assurance covered 2 routes. No declared response/error schemas were found.",
      },
    ],
  },
]

const DEMO_GUTTER: Partial<Record<DemoKind, string>> = { ask: ">", add: "+", del: "-", cmd: "$" }

/** CSS custom properties are not in React's `CSSProperties`; spread the numeric variables into a style object. */
function cssVars(vars: Record<`--${string}`, number>): CSSProperties {
  return { ...vars }
}

// Four frames in one grid cell. Two hidden "autoplay" radios run the timed pass (the second exists
// so Play can restart it: a CSS animation only restarts when the rule that names it changes), and
// one radio per step holds a frame still. No script.
export function Walkthrough() {
  return (
    <figure className="demo">
      <input
        type="radio"
        name="demo-step"
        id="demo-auto"
        className="demo-radio"
        aria-label="Play the walkthrough"
      />
      <input
        type="radio"
        name="demo-step"
        id="demo-auto-b"
        className="demo-radio"
        aria-label="Play the walkthrough"
      />
      {DEMO_FRAMES.map((frame, index) => (
        <input
          key={frame.label}
          type="radio"
          name="demo-step"
          id={`demo-${index + 1}`}
          className="demo-radio"
          defaultChecked={index === 0}
          aria-label={`Step ${index + 1}: ${frame.label}`}
        />
      ))}
      <div className="demo-steps">
        {DEMO_FRAMES.map((frame, index) => (
          <label
            key={frame.label}
            className="demo-step"
            htmlFor={`demo-${index + 1}`}
            data-step={index + 1}
            style={cssVars({ "--n": index })}
          >
            <b>{index + 1}</b>
            {frame.label}
          </label>
        ))}
        <label className="demo-replay demo-replay-a" htmlFor="demo-auto">
          Play
        </label>
        <label className="demo-replay demo-replay-b" htmlFor="demo-auto-b">
          Play
        </label>
      </div>
      <div className="demo-screen">
        {DEMO_FRAMES.map((frame, index) => (
          <div
            key={frame.label}
            className="demo-frame"
            data-step={index + 1}
            style={cssVars({ "--n": index })}
          >
            <div className="demo-body">
              {frame.lines.map((line, i) => (
                <div key={`${line.kind}:${line.text}`}>
                  {line.file !== undefined ? <p className="demo-file">{line.file}</p> : null}
                  <div
                    className={line.gap === true ? "demo-line demo-gap" : "demo-line"}
                    data-k={line.kind}
                    style={cssVars({ "--i": i })}
                  >
                    <i aria-hidden="true">{DEMO_GUTTER[line.kind] ?? ""}</i>
                    <span
                      style={
                        line.indent !== undefined ? { paddingLeft: `${line.indent}ch` } : undefined
                      }
                    >
                      {line.text}
                    </span>
                  </div>
                </div>
              ))}
            </div>
            <p className="demo-cap">{frame.caption}</p>
          </div>
        ))}
      </div>
      <figcaption className="sr-only">
        One request followed through every gate: a coding agent is asked to rename a field and add a
        route, nifra check fails on the stale client and the undeclared write, nifra assure names
        the unauthenticated write, and one auth middleware turns every gate green.
      </figcaption>
    </figure>
  )
}
