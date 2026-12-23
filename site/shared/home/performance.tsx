import { href, rawHref } from "@nifrajs/web-react/router"

import {
  BUNDLE,
  type CaptureMachine,
  formatRps,
  HERO_SSR,
  HTTP_WORKLOADS_CAPTURED,
  httpWorkloadRow,
  httpWorkloadRps,
  MULTIPLIERS,
  SSR_CAPTURED,
} from "../data/benchmarks"

interface Bar {
  readonly name: string
  readonly version: string
  readonly value: number
  readonly you: boolean
}

interface RankedBar extends Bar {
  /** Width as a percentage of the fastest row. */
  readonly pct: number
}

/** Fastest first, each bar sized against the fastest. */
function rankBars(rows: readonly Bar[]): readonly RankedBar[] {
  const sorted = [...rows].sort((a, b) => b.value - a.value)
  const max = sorted[0]?.value ?? 1
  return sorted.map((row) => ({ ...row, pct: Math.round((row.value / max) * 1000) / 10 }))
}

const SSR_BARS = rankBars(
  HERO_SSR.map((row) => ({
    name: row.name,
    version: row.version,
    value: row.reqs,
    you: row.you === true,
  })),
)
const HOME_SSR_MACHINE = SSR_CAPTURED.machines?.node ?? SSR_CAPTURED.machine
const HOME_HTTP_MACHINE = HTTP_WORKLOADS_CAPTURED.machines?.node ?? HTTP_WORKLOADS_CAPTURED.machine

function machineLabel(machine: CaptureMachine | undefined): string {
  return machine === undefined
    ? "machine not recorded"
    : `${machine.runner}, ${machine.cpu} (${machine.vcpus} vCPUs)`
}

const NODE_API_FRAMEWORKS = ["Nifra", "Fastify", "Elysia", "Express", "Hono"] as const
const NODE_API_BARS = rankBars(
  NODE_API_FRAMEWORKS.flatMap((name) => {
    const row = httpWorkloadRow("Node", name)
    const value = httpWorkloadRps("Node", name, "getUsers")
    return row === undefined || value === undefined
      ? []
      : [{ name, version: row.version, value, you: name === "Nifra" }]
  }),
)

const getRps = (runtime: string, framework: string): string =>
  formatRps(httpWorkloadRps(runtime, framework, "getUsers"))
const bundleKb = (name: string): string => {
  const kb = BUNDLE.find((row) => row.name === name)?.kb
  return kb === undefined ? "n/a" : `${kb} KB`
}
const REACT_MULTIPLIER = MULTIPLIERS.find((row) => row.fw === "React")

// One card per comparison page. Each states the measured number and the case for the other tool.
const VERSUS = [
  {
    slug: "nextjs",
    name: "Next.js",
    body: `${REACT_MULTIPLIER?.mult ?? ""} the dynamic SSR throughput on the same machine, and five UI frameworks instead of one. Need App Router's default RSC or React "use server" actions? Next.js is the direct fit; Nifra supports native RSC/Flight for React as an opt-in.`,
  },
  {
    slug: "fastify",
    name: "Fastify",
    body: `On Node, ${getRps("Node", "Nifra")} vs ${getRps("Node", "Fastify")} requests per second on the same route. Nifra adds the typed client, the UI layer, and three more runtimes.`,
  },
  {
    slug: "elysia",
    name: "Elysia",
    body: `On Bun, ${getRps("Bun", "Nifra")} vs ${getRps("Bun", "Elysia")} requests per second on the same route. Elysia is a backend; Nifra adds the UI layer and the gates.`,
  },
  {
    slug: "hono",
    name: "Hono",
    body: `Hono is the smaller server bundle: ${bundleKb("Hono")} vs ${bundleKb("Nifra")} gzipped. Pick it for a minimal router, and Nifra for the full stack.`,
  },
] as const

function BarChart(props: { title: string; unit: string; bars: readonly RankedBar[] }) {
  return (
    <figure className="home-bars">
      <h3>{props.title}</h3>
      <p className="home-bars-unit">{props.unit}</p>
      <ol>
        {props.bars.map((bar) => (
          <li key={bar.name} className="home-bar" data-you={bar.you ? "" : undefined}>
            <span className="home-bar-name">
              {bar.name} <span className="home-bar-version">v{bar.version}</span>
            </span>
            <span className="home-bar-value">{formatRps(bar.value)}</span>
            <span className="home-bar-track" aria-hidden="true">
              <span className="home-bar-fill" style={{ width: `${bar.pct}%` }} />
            </span>
          </li>
        ))}
      </ol>
    </figure>
  )
}

export function Performance() {
  return (
    <section id="sec-perf" className="home-section">
      <div className="home-head">
        <p className="kicker">Performance</p>

        <h2>Throughput on Node.js</h2>
        <p>
          Compare server-rendered React pages and JSON responses. Each chart uses the same workload
          and machine for every framework.
        </p>
      </div>
      <div className="home-bars-grid">
        <BarChart
          title="Dynamic SSR, React"
          unit="Requests per second, higher is better"
          bars={SSR_BARS}
        />
        <BarChart
          title="JSON API on Node"
          unit="Requests per second on GET /users/:id, higher is better"
          bars={NODE_API_BARS}
        />
      </div>
      <details>
        <summary>Test environment and sources</summary>
        <p className="home-bars-note">
          React SSR on {machineLabel(HOME_SSR_MACHINE)}. Source{" "}
          {SSR_CAPTURED.sourceUrl === undefined ? (
            (SSR_CAPTURED.source ?? "SSR benchmark capture")
          ) : (
            <a href={SSR_CAPTURED.sourceUrl}>{SSR_CAPTURED.source ?? "SSR accuracy CI run"}</a>
          )}
          . JSON API on {machineLabel(HOME_HTTP_MACHINE)}. Source{" "}
          {HTTP_WORKLOADS_CAPTURED.sourceUrl === undefined ? (
            (HTTP_WORKLOADS_CAPTURED.source ?? "HTTP benchmark capture")
          ) : (
            <a href={HTTP_WORKLOADS_CAPTURED.sourceUrl}>
              {HTTP_WORKLOADS_CAPTURED.source ?? "HTTP accuracy CI run"}
            </a>
          )}
          . See all results for Bun, Deno, and Node on the{" "}
          <a href={href({ to: "/benchmarks" })}>benchmarks page</a>.
        </p>
      </details>
      <ul className="home-vs" aria-label="Nifra compared with other frameworks">
        {VERSUS.map((item) => (
          <li key={item.slug}>
            <a href={rawHref(`/compare/${item.slug}`)}>
              <strong>Nifra vs {item.name}</strong>
              <p>{item.body}</p>
              <span className="home-vs-go">
                Read the comparison <span aria-hidden="true">→</span>
              </span>
            </a>
          </li>
        ))}
      </ul>
    </section>
  )
}
