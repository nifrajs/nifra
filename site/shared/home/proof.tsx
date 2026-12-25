import { href } from "@nifrajs/web-react/router"
import { MULTIPLIERS, PROOF } from "../data/benchmarks"

/** The measured SSR multipliers, largest first, then the framework facts. All from the dataset. */
export function Proof() {
  return (
    <section className="proof" aria-labelledby="proof-title">
      <div className="proof-head">
        <h2 id="proof-title">Dynamic SSR throughput on Node</h2>
        <a href={href({ to: "/benchmarks" })}>
          Benchmark method <span aria-hidden="true">↗</span>
        </a>
      </div>
      <ul className="proof-mults">
        {MULTIPLIERS.map((row) => (
          <li key={row.fw}>
            <strong>{row.mult}</strong>
            <span>
              <b>Nifra + {row.fw}</b> vs {row.rival}
            </span>
          </li>
        ))}
      </ul>
      <ul className="proof-facts">
        {PROOF.map((item) => (
          <li key={item.label}>
            <strong>{item.value}</strong>
            <span>{item.label}</span>
          </li>
        ))}
      </ul>
    </section>
  )
}
