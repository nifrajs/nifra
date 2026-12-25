import { href } from "@nifrajs/web-react/router"
import { SSR_CAPTURED } from "../data/benchmarks"
import { InstallWidget } from "./install"

const platforms = [
  ["bun", "Bun"],
  ["nodedotjs", "Node.js"],
  ["deno", "Deno"],
  ["cloudflare", "Cloudflare"],
  ["vercel", "Vercel"],
]

function Crystal() {
  return (
    <div className="crystal" aria-hidden="true">
      <svg aria-hidden="true" className="field" viewBox="0 0 1000 600" fill="none">
        <defs>
          <filter id="crystal-alpha" colorInterpolationFilters="sRGB">
            <feColorMatrix values="1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 4 0 -0.13" />
          </filter>
          <pattern id="stars" width="193" height="157" patternUnits="userSpaceOnUse">
            <path
              stroke="currentColor"
              strokeLinecap="round"
              strokeWidth="1.8"
              d="M12 32h.1M84 125h.1M165 53h.1"
            />
            <path
              stroke="currentColor"
              strokeLinecap="round"
              opacity=".6"
              d="M82 15h.1M43 87h.1M124 95h.1M170 143h.1M106 44h.1"
            />
          </pattern>
          <path id="stream" d="M-10 580 C230 550 250 324 542 405 S856 235 1040 190" />
        </defs>
        <rect width="100%" height="100%" fill="url(#stars)" />
        <g className="streams" stroke="currentColor">
          {Array.from({ length: 14 }, (_, i) => i * 1.15 - 7).map((angle) => (
            <use key={angle} href="#stream" transform={`rotate(${angle} 495 410)`} />
          ))}
        </g>
        <use href="#stream" stroke="currentColor" className="signal" />
      </svg>
      <div className="wolf">
        <img
          src="/assets/media/nifra-crystal.webp"
          alt=""
          fetchPriority="high"
          width="1280"
          height="1280"
        />
        <span className="spark" />
        <span className="spark" />
        <span className="spark" />
      </div>
    </div>
  )
}

export function Hero() {
  return (
    <>
      <section id="hero" className="home-hero">
        <div className="home-hero-copy">
          <a className="release-link" href={href({ to: "/blog/releases" })}>
            <span className="release-dot" aria-hidden="true" />
            Nifra v{SSR_CAPTURED.nifraVersion} <span className="release-note">What's new</span>
            <svg
              width="14"
              height="14"
              viewBox="0 0 16 16"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
              aria-hidden="true"
            >
              <path d="m6 4 4 4-4 4" />
            </svg>
          </a>
          <h1>
            Full-stack,
            <br />
            <span>fully typed.</span>
          </h1>
          <p className="home-lede">
            Nifra is a full-stack TypeScript framework. Build server-rendered apps with a typed API
            client and tools for AI agents.
          </p>
          <div className="hero-links">
            <a className="start" href={href({ to: "/docs" })}>
              Get started
              <svg
                width="19"
                height="19"
                viewBox="0 0 20 20"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.7"
                aria-hidden="true"
              >
                <path d="M2 10h15m-6-6 6 6-6 6" />
              </svg>
            </a>
            <a href={href({ to: "/play" })}>
              <svg
                width="17"
                height="17"
                viewBox="0 0 18 18"
                fill="none"
                stroke="currentColor"
                strokeLinejoin="round"
                strokeWidth="1.6"
                aria-hidden="true"
              >
                <path d="M4 2.8v12.4L15 9z" />
              </svg>
              Playground
            </a>
          </div>
          <InstallWidget command="bun create nifra my-app" label="Copy the install command" />
        </div>
        <Crystal />
      </section>
      <div className="platforms">
        <span>Runs on</span>
        <ul>
          {platforms.map(([id, name]) => (
            <li key={id}>
              <img alt="" width={30} height={30} src={`/assets/media/${id}.svg`} />
              {name}
            </li>
          ))}
        </ul>
      </div>
    </>
  )
}
