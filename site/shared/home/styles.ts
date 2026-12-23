import { heroStyles } from "./hero-styles"
import { walkthroughStyles } from "./walkthrough-styles"

export const homeStyles = `
${heroStyles}
${walkthroughStyles}
  .home-section .kicker { font: 500 12px var(--font-mono); text-transform: uppercase; letter-spacing: .12em; color: var(--link); margin: 0 0 18px; }

  .home-section summary { cursor: pointer; color: var(--link); padding: 14px 0; }
  .home-section details { min-width: 0; }
  .home-section .install-widget { margin-top: 24px; padding-block: 10px; white-space: normal; overflow-wrap: anywhere; }
  .home-runtimes { list-style: none; margin: 32px 0 0; padding: 0; }
  .home-section .home-fw { align-self: center; }

  .home-actions { display: flex; gap: 12px; flex-wrap: wrap; margin-top: 24px; }
  #sec-ecosystem { border: none; }
  .home-section .home-copy > p:not(.kicker), .home-section .home-head > p:not(.kicker) { color: var(--hero-muted); font-size: 17px; }
  @supports (animation-timeline: view()) {
    @media (prefers-reduced-motion: no-preference) {
      .home-bar-fill { transform-origin: left; animation: bar-in linear both; animation-timeline: view(); animation-range: entry 0% cover 25%; }
      @keyframes bar-in { from { transform: scaleX(0); } }
    }
  }

  /* ---- sections ---- */
  .home-section { padding: clamp(60px, 7vw, 104px) 0; border-bottom: 1px solid var(--line); }
  .home-head { max-width: 68ch; margin: 0 auto 40px; text-align: center; }
  .home-section h2, .home-end h2 {
    margin: 0; font-size: clamp(32px, 3.7vw, 52px); font-weight: 600; line-height: 1.12;
    letter-spacing: -0.05em; text-wrap: balance; overflow-wrap: anywhere; min-width: 0;
  }
  .home-copy { min-width: 0; }
  .home-copy > p { margin: 16px 0 0; max-width: 60ch; }
  .home-head p { margin: 16px auto 0; max-width: 60ch; }
  .home-link { display: inline-block; margin-top: 24px; font-weight: 500; white-space: nowrap; }
  .home-section .code-window { margin: 0; }
  .home-section pre.code code { width: auto; white-space: pre-wrap; overflow-wrap: anywhere; }
  .home-duo { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 24px; align-items: start; }
  .home-split {
    display: grid; grid-template-columns: minmax(0, 0.8fr) minmax(0, 1.2fr);
    gap: 56px; align-items: start;
  }
  .home-list {
    list-style: none; margin: 0; padding: 4px 20px;
    border: 1px solid var(--line); border-radius: var(--radius-lg);
    background: var(--surface); box-shadow: var(--shadow);
  }
  .home-list li { padding: 16px 0; border-bottom: 1px solid var(--line); }
  .home-list li:last-child, .home-runtimes li:last-child { border-bottom: 0; }
  .home-list code { display: block; font-size: 13px; font-weight: 600; color: var(--color-accent-ink); }
  .home-list span { display: block; margin-top: 4px; color: var(--muted); font-size: 14px; line-height: 1.55; }

  .home-band-links { display: flex; flex-wrap: wrap; gap: 8px 24px; margin-top: 24px; }
  .home-band-links a { font-weight: 500; white-space: nowrap; }
  .home-film { margin: 0; min-width: 0; }
  .home-film video {
    display: block; width: 100%; height: auto; aspect-ratio: 32 / 21;
    border: 1px solid var(--color-graphite-rule); border-radius: var(--radius-lg);
    background: var(--color-graphite); box-shadow: var(--shadow-lg);
  }
  .home-film video:focus-visible { outline: 2px solid var(--color-graphite-accent); outline-offset: 3px; }
  .home-film figcaption {
    margin-top: 12px; max-width: 76ch; font-size: 13.5px; line-height: 1.55;
    color: var(--muted);
  }

  #sec-assure .home-list { margin-bottom: 24px; }
  #sec-video .home-film { max-width: 960px; margin: 0 auto; }
  #sec-video .home-film figcaption { margin-inline: auto; text-align: center; }

  /* ---- measured multipliers, the headline numbers ---- */
  .proof { padding: clamp(40px, 5vw, 72px) 0; border-bottom: 1px solid var(--line); }
  .proof-head { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: 8px 24px; margin-bottom: 24px; }
  .proof-head h2 { margin: 0; font-size: clamp(22px, 2.4vw, 32px); font-weight: 600; letter-spacing: -.035em; }
  .proof ul { list-style: none; margin: 0; padding: 0; display: grid; }
  .proof-mults {
    grid-template-columns: repeat(4, minmax(0, 1fr)); overflow: hidden;
    border: 1px solid color-mix(in oklch, var(--color-accent) 34%, var(--line)); border-radius: calc(var(--radius-lg) + 4px);
    background: radial-gradient(ellipse 80% 140% at 0% 0%, color-mix(in oklch, var(--color-accent) 17%, transparent), transparent 65%), var(--surface);
    box-shadow: var(--shadow), var(--glow), inset 0 1px 0 var(--edge);
  }
  .proof-mults li { min-width: 0; padding: 32px 28px; border-left: 1px solid var(--line); }
  .proof-mults li:first-child { border-left: 0; }
  .proof-mults strong {
    display: block; font-size: clamp(52px, 6.6vw, 96px); font-weight: 650; line-height: 1;
    letter-spacing: -.06em; font-variant-numeric: tabular-nums; padding: 0 .08em .08em 0;
    background: var(--headline); -webkit-background-clip: text; background-clip: text; color: transparent;
  }
  .proof-mults span { display: block; margin-top: 8px; color: var(--muted); font-size: 14px; }
  .proof-mults b { display: block; color: var(--fg); font-weight: 600; }
  .proof-facts { grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 24px; padding-top: 24px !important; }
  .proof-facts strong { display: block; color: var(--fg); font-size: 26px; font-weight: 650; letter-spacing: -.035em; }
  .proof-facts span { display: block; color: var(--muted); font-size: 13.5px; }
  @media (max-width: 900px) {
    .proof-mults { grid-template-columns: repeat(2, minmax(0, 1fr)); }
    .proof-mults li { padding: 22px 18px; }
    .proof-mults li:nth-child(odd) { border-left: 0; }
    .proof-mults li:nth-child(n + 3) { border-top: 1px solid var(--line); }
  }

  /* ---- the embedded playground ---- */
  .home-play { overflow: hidden; border-radius: var(--radius-lg); box-shadow: var(--shadow-lg); }
  /* The height is a first guess; the frame reports its real height once it has loaded. */
  .home-play iframe { display: block; width: 100%; height: 600px; border: 0; }

  /* ---- measured bars + the compare row ---- */
  .home-bars-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 24px; }
  .home-bars {
    min-width: 0; margin: 0; padding: 24px;
    border: 1px solid var(--line); border-radius: var(--radius-lg);
    background: var(--surface); box-shadow: var(--shadow);
  }
  .home-bars h3 { margin: 0; font-size: 16px; font-weight: 600; letter-spacing: -0.01em; color: var(--fg); }
  .home-bars-unit { margin: 4px 0 20px; font-size: 13px; color: var(--muted); }
  .home-bars ol { list-style: none; margin: 0; padding: 0; display: grid; gap: 16px; }
  .home-bar { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 8px 12px; align-items: baseline; }
  .home-bar-name { min-width: 0; font-size: 13.5px; font-weight: 500; color: var(--muted); overflow-wrap: anywhere; }
  .home-bar-version { font-family: var(--font-mono); font-size: 12px; opacity: 0.75; }
  .home-bar-value {
    font-family: var(--font-mono); font-size: 13px; font-variant-numeric: tabular-nums; color: var(--soft);
  }
  .home-bar-track {
    grid-column: 1 / -1; height: 10px; border-radius: 99px; background: var(--panel-2); overflow: hidden;
  }
  .home-bar-fill {
    display: block; height: 100%; min-width: 4px;
    border-radius: inherit; background: var(--bar-fill);
  }
  .home-bar[data-you] .home-bar-name { color: var(--fg); font-weight: 600; }
  .home-bar[data-you] .home-bar-value { color: var(--color-accent-ink); font-weight: 600; }
  .home-bar[data-you] .home-bar-fill { background: var(--gradient-accent); }
  .home-bars-note { margin: 16px 0 0; max-width: 76ch; font-size: 13.5px; color: var(--muted); }
  .home-vs {
    list-style: none; margin: 40px 0 0; padding: 0;
    display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 16px;
  }
  .home-vs li { min-width: 0; }
  .home-vs a {
    display: flex; flex-direction: column; height: 100%; padding: 20px;
    border: 1px solid var(--line); border-radius: var(--radius-lg);
    background: var(--surface); box-shadow: var(--shadow); color: inherit;
    transition: border-color .2s, transform .2s, box-shadow .2s;
  }
  .home-vs a:hover { text-decoration: none; border-color: var(--color-accent); transform: translateY(-3px); box-shadow: var(--shadow-lg); }
  .home-vs strong { font-size: 16px; font-weight: 600; color: var(--fg); }
  .home-vs p { margin: 8px 0 16px; font-size: 13.5px; line-height: 1.55; color: var(--muted); }
  .home-vs-go { margin-top: auto; font-size: 13.5px; font-weight: 500; color: var(--link); white-space: nowrap; }

  /* ---- what it replaces: old stack on the left, the package on the right ---- */
  .replace-groups { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 16px; }
  .replace-cat {
    min-width: 0; padding: 20px 20px 8px; border: 1px solid var(--line); border-radius: var(--radius-lg);
    background: linear-gradient(140deg, var(--surface), var(--bg)); box-shadow: inset 0 1px 0 var(--edge);
    transition: border-color .25s;
  }
  .replace-cat:hover { border-color: color-mix(in oklch, var(--color-accent) 55%, var(--line)); }
  .replace-cat-head {
    margin: 0; padding: 0 0 12px; border-bottom: 1px solid var(--line);
    font: 600 11.5px var(--font-mono); color: var(--link); letter-spacing: .08em; text-transform: uppercase;
  }
  .replace-row {
    display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 10px;
    padding: 12px 0; border-bottom: 1px solid var(--line); min-width: 0;
  }
  .replace-row:last-child { border-bottom: 0; }
  .replace-old { color: var(--muted); font-size: 13.5px; min-width: 0; overflow-wrap: anywhere; }
  .replace-arrow { color: var(--link); margin-left: auto; }
  .replace-pkg { font-size: 12.5px; font-weight: 600; color: var(--fg); overflow-wrap: anywhere; }

  .guide-grid { display: grid; grid-template-columns: repeat(3, minmax(0,1fr)); gap: 16px; }
  .guide-grid a {
    padding: 28px; color: var(--link); border: 1px solid var(--line); border-radius: var(--radius-lg);
    background: linear-gradient(140deg, var(--surface), var(--bg)); transition: border-color .25s, transform .25s;
  }
  .guide-grid h3 { font-size: 20px; margin: 18px 0 8px; letter-spacing: -.03em; }
  .guide-grid span { float: right; font-weight: 400; color: var(--muted); }
  .guide-grid p { font-size: 15px; color: var(--hero-muted); margin: 0; }
  .guide-grid a:hover { text-decoration: none; border-color: var(--color-accent); transform: translateY(-3px); }
  .guide-grid a:hover span { color: var(--link); }

  /* ---- closing ---- */
  .home-end {
    display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 56px; align-items: center;
    margin: 0 0 48px; padding: 56px;
    border: 1px solid var(--line); border-radius: calc(var(--radius-lg) + 6px);
    background:
      radial-gradient(ellipse 60% 120% at 0% 0%, color-mix(in oklch, var(--color-accent) 13%, transparent), transparent 62%),
      radial-gradient(ellipse 50% 110% at 100% 100%, color-mix(in oklch, var(--color-accent-2) 10%, transparent), transparent 62%),
      var(--surface);
    box-shadow: var(--shadow);
  }
  .home-more { list-style: none; margin: 0; padding: 0; border-top: 1px solid var(--line); }
  .home-more a {
    display: flex; align-items: center; justify-content: space-between; gap: 16px;
    min-height: 52px; border-bottom: 1px solid var(--line);
    color: var(--fg); font-weight: 500; white-space: nowrap;
    transition: color 0.15s ease;
  }
  .home-more a:hover { color: var(--color-accent-ink); text-decoration: none; }
  .home-more a:active { color: var(--color-accent-hover); }
  .home-more a span { color: var(--muted); }

  @media (max-width: 1020px) {
    .home-vs, .replace-groups { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  }
  @media (max-width: 680px) {
    .home-vs, .replace-groups { grid-template-columns: minmax(0, 1fr); }
  }
  @media (max-width: 960px) {
    .home-duo, .home-split, .home-end { grid-template-columns: minmax(0, 1fr); gap: 32px; }
    .home-end { padding: 40px; }
    .guide-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
    .home-bars-grid { grid-template-columns: minmax(0, 1fr); }
    .home-play iframe { height: 880px; }
  }
  @media (max-width: 620px) {
    .guide-grid { grid-template-columns: minmax(0, 1fr); }
    .home-bars { padding: 20px 16px; }
    .home-end { padding: 28px 20px; margin-bottom: 32px; }
    .home-actions .install-widget, .home-actions .button { width: 100%; }

}
`
