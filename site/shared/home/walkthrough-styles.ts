// The walkthrough plays on demand. A CSS animation only restarts when its name
// changes, so the two autoplay radios get identical rules under different keyframe names. Frame 1
// starts opaque with its lines in place, so the figure never paints as an empty box.
const demoAutoplay = (id: string, k: string): string => `
  #${id}:checked ~ .demo-screen .demo-frame {
    animation: demo-frame-${k} var(--demo-step) linear calc(var(--n) * var(--demo-step)) forwards;
  }
  #${id}:checked ~ .demo-screen .demo-frame[data-step="1"] { animation-name: demo-lead-${k}; }
  #${id}:checked ~ .demo-screen .demo-frame[data-step="4"] { animation-name: demo-hold-${k}; }
  #${id}:checked ~ .demo-screen .demo-line {
    animation: demo-line-${k} 0.32s ease-out calc(var(--n) * var(--demo-step) + 0.3s + var(--i) * 0.11s) both;
  }
  #${id}:checked ~ .demo-screen .demo-frame[data-step="1"] .demo-line { animation: none; }
  #${id}:checked ~ .demo-steps .demo-step::after {
    animation: demo-fill-${k} var(--demo-step) linear calc(var(--n) * var(--demo-step)) forwards;
  }
  @keyframes demo-lead-${k} {
    0%, 95% { opacity: 1; visibility: visible; }
    100% { opacity: 0; visibility: hidden; }
  }
  @keyframes demo-frame-${k} {
    0% { opacity: 0; visibility: visible; }
    5%, 95% { opacity: 1; visibility: visible; }
    100% { opacity: 0; visibility: hidden; }
  }
  @keyframes demo-hold-${k} {
    0% { opacity: 0; visibility: visible; }
    5%, 100% { opacity: 1; visibility: visible; }
  }
  @keyframes demo-line-${k} { from { opacity: 0; transform: translateY(4px); } to { opacity: 1; transform: none; } }
  @keyframes demo-fill-${k} { from { opacity: 1; transform: scaleX(0); } to { opacity: 1; transform: scaleX(1); } }
`

// Choosing a step by hand shows that frame and stops the timed run.
const demoManual = [1, 2, 3, 4]
  .map(
    (n) => `
  #demo-${n}:checked ~ .demo-screen .demo-frame[data-step="${n}"] { opacity: 1; visibility: visible; }
  #demo-${n}:checked ~ .demo-screen .demo-frame[data-step="${n}"] .demo-line {
    animation: demo-line-m 0.28s ease-out calc(var(--i) * 0.04s) both;
  }
  #demo-${n}:checked ~ .demo-steps .demo-step[data-step="${n}"] { color: var(--color-graphite-ink); }
  #demo-${n}:checked ~ .demo-steps .demo-step[data-step="${n}"]::after { opacity: 1; }
  #demo-${n}:focus-visible ~ .demo-steps .demo-step[data-step="${n}"] {
    outline: 2px solid var(--color-graphite-accent); outline-offset: -2px;
  }`,
  )
  .join("")

// The home page's framework tabs: one checked radio shows one panel. Keys match FW_TABS in frameworks.tsx.
const homeFwRules = ["react", "solid", "vue", "preact", "svelte"]
  .map(
    (key) => `
  #home-fw-${key}:checked ~ .home-fw-panels .home-fw-panel[data-fw="${key}"] { display: block; }
  #home-fw-${key}:checked ~ .home-fw-tabs label[for="home-fw-${key}"] {
    color: var(--fg); border-bottom-color: var(--color-accent);
  }
  #home-fw-${key}:focus-visible ~ .home-fw-tabs label[for="home-fw-${key}"] {
    outline: 2px solid var(--color-focus); outline-offset: -2px;
  }`,
  )
  .join("")

export const walkthroughStyles = `
  /* ---- walkthrough ---- */
  .demo {
    --demo-step: 5s;
    position: relative; margin: 0; min-width: 0; overflow: hidden;
    color: var(--color-graphite-ink);
    /* A hairline that runs accent to accent: the fill sits on the padding box, the gradient on the border. */
    background:
      linear-gradient(var(--color-graphite), var(--color-graphite)) padding-box,
      linear-gradient(140deg,
        color-mix(in oklch, var(--color-graphite-accent) 75%, var(--color-graphite-rule)),
        var(--color-graphite-rule) 32%, var(--color-graphite-rule) 68%,
        color-mix(in oklch, var(--color-graphite-accent-2) 65%, var(--color-graphite-rule))) border-box;
    border: 1px solid transparent; border-radius: var(--radius-lg);
    box-shadow: var(--shadow-lg), var(--glow), inset 0 1px 0 var(--edge);
  }
  /* Kept in the figure's own box (not display:none) so the group stays keyboard-operable, and
     pinned to its top-left so choosing a step never scrolls the page. */
  .demo-radio {
    position: absolute; top: 0; left: 0; width: 1px; height: 1px; margin: 0;
    opacity: 0; pointer-events: none;
  }
  .demo-steps { display: flex; align-items: stretch; border-bottom: 1px solid var(--color-graphite-rule); }
  .demo-step, .demo-replay {
    position: relative; display: inline-flex; align-items: center; gap: 8px;
    min-height: 44px; padding: 0 clamp(6px, 1vw, 16px); cursor: pointer; white-space: nowrap; user-select: none;
    font-family: var(--font-mono); font-size: 11px; font-weight: 500;
    letter-spacing: 0.06em; text-transform: uppercase;
    color: var(--color-graphite-muted);
    transition: color 0.15s ease;
  }
  .demo-step b { font-weight: 500; opacity: 0.6; }
  .demo-step:hover, .demo-replay:hover { color: var(--color-graphite-ink); }
  .demo-step:active, .demo-replay:active { color: var(--color-graphite-accent); }
  .demo-step::after {
    content: ""; position: absolute; left: 0; right: 0; bottom: -1px; height: 2px;
    background: linear-gradient(90deg, var(--color-graphite-accent), var(--color-graphite-accent-2));
    opacity: 0; transform-origin: left center;
  }
  .demo-replay { margin-left: auto; }
  /* Replay always points at the autoplay radio that is NOT checked, so it restarts from any state. */
  .demo-replay-b { display: none; }
  #demo-auto:checked ~ .demo-steps .demo-replay-a { display: none; }
  #demo-auto:checked ~ .demo-steps .demo-replay-b { display: inline-flex; }
  #demo-auto:focus-visible ~ .demo-steps .demo-replay,
  #demo-auto-b:focus-visible ~ .demo-steps .demo-replay {
    outline: 2px solid var(--color-graphite-accent); outline-offset: -2px;
  }

  .demo-screen { position: relative; display: grid; padding: 20px; }
  .demo-frame {
    grid-area: 1 / 1; min-width: 0; display: flex; flex-direction: column;
    opacity: 0; visibility: hidden;
  }
  .demo-body { min-width: 0; padding-bottom: 20px; }
  .demo-file {
    margin: 0 0 8px; font-family: var(--font-mono); font-size: 11px; font-weight: 500;
    letter-spacing: 0.06em; text-transform: uppercase; color: var(--color-graphite-muted);
  }
  .demo-line {
    display: grid; grid-template-columns: 2ch minmax(0, 1fr);
    margin: 0 -20px; padding: 0 20px;
    font-family: var(--font-mono); font-size: 12.5px; line-height: 1.75;
    color: var(--color-graphite-ink);
  }
  .demo-line > i { font-style: normal; color: var(--color-graphite-muted); user-select: none; }
  .demo-line > span { min-width: 0; white-space: pre-wrap; overflow-wrap: anywhere; }
  .demo-gap { margin-top: 16px; }
  .demo-line[data-k="add"] {
    color: var(--color-graphite-ok);
    background: color-mix(in oklch, var(--color-graphite-ok) 10%, transparent);
  }
  .demo-line[data-k="del"] {
    color: var(--color-graphite-danger);
    background: color-mix(in oklch, var(--color-graphite-danger) 10%, transparent);
  }
  .demo-line[data-k="add"] > i, .demo-line[data-k="del"] > i { color: inherit; }
  .demo-line[data-k="cmd"] > i { color: var(--color-graphite-accent-2); }
  .demo-line[data-k="err"] { color: var(--color-graphite-danger); }
  .demo-line[data-k="ok"] { color: var(--color-graphite-ok); }
  .demo-line[data-k="dim"] { color: var(--color-graphite-muted); }
  /* What the agent was asked, in prose: the one line that is not code or CLI output. */
  .demo-line[data-k="ask"] {
    margin-bottom: 14px; padding-top: 8px; padding-bottom: 8px;
    font-family: var(--font-body); font-size: 13.5px; line-height: 1.5;
    background: color-mix(in oklch, var(--color-graphite-accent) 14%, transparent);
  }
  .demo-line[data-k="ask"] > i { font-family: var(--font-mono); color: var(--color-graphite-accent); }
  .demo-cap {
    margin: auto 0 0; padding-top: 16px; border-top: 1px solid var(--color-graphite-rule);
    font-family: var(--font-body); font-size: 13.5px; line-height: 1.5;
    color: var(--color-graphite-muted);
  }
  .demo-cap code { font-size: 0.92em; color: var(--color-graphite-ink); }
${demoAutoplay("demo-auto", "a")}${demoAutoplay("demo-auto-b", "b")}${demoManual}
  @keyframes demo-line-m { from { opacity: 0; transform: translateY(3px); } to { opacity: 1; transform: none; } }
  /* Reading a frame holds it. The autoplay rules carry an id, so this needs the flag to win. */
  .demo:has(.demo-screen:hover) .demo-frame,
  .demo:has(.demo-screen:hover) .demo-line,
  .demo:has(.demo-screen:hover) .demo-step::after { animation-play-state: paused !important; }
  @media (prefers-reduced-motion: reduce) {
    /* No timed playback: open on the failing check and leave the steps to be chosen by hand. */
    .demo .demo-frame, .demo .demo-line, .demo .demo-step::after { animation: none !important; }
    .demo .demo-replay, #demo-auto, #demo-auto-b { display: none !important; }
    #demo-auto:checked ~ .demo-screen .demo-frame[data-step="2"],
    #demo-auto-b:checked ~ .demo-screen .demo-frame[data-step="2"] { opacity: 1; visibility: visible; }
    #demo-auto:checked ~ .demo-steps .demo-step[data-step="2"]::after,
    #demo-auto-b:checked ~ .demo-steps .demo-step[data-step="2"]::after { opacity: 1; }
  }

  /* ---- runtimes + framework switcher ---- */
  .home-runtimes li {
    display: grid; grid-template-columns: 104px minmax(0, 1fr); column-gap: 16px;
    padding: 12px 0; border-bottom: 1px solid var(--line);
  }
  .home-runtimes strong { font-weight: 600; color: var(--fg); font-size: 15px; }
  .home-runtimes code { display: block; font-size: 12px; color: var(--soft); overflow-wrap: anywhere; }
  .home-fw { position: relative; min-width: 0; }
  .home-fw-radio {
    position: absolute; top: 0; left: 0; width: 1px; height: 1px; margin: 0;
    opacity: 0; pointer-events: none;
  }
  .home-fw-tabs { display: flex; flex-wrap: wrap; border-bottom: 1px solid var(--line); margin-bottom: 16px; }
  .home-fw-tabs label {
    display: inline-flex; align-items: center; min-height: 44px; padding: 0 16px; margin-bottom: -1px;
    border-bottom: 2px solid transparent; cursor: pointer; white-space: nowrap; user-select: none;
    font-size: 14px; font-weight: 500; color: var(--muted);
    transition: color 0.15s ease, border-color 0.15s ease;
  }
  .home-fw-tabs label:hover { color: var(--fg); }
  .home-fw-tabs label:active { color: var(--color-accent-ink); }
  .home-fw-panel { display: none; }
${homeFwRules}

@media (max-width: 620px) {
    .demo-screen { padding: 16px; }
    .demo-line { margin: 0 -16px; padding: 0 16px; font-size: 12px; }
    .demo-step, .demo-replay { padding: 0 clamp(6px, 2.3vw, 12px); }
    .demo-step b { display: none; }
    .home-fw-tabs { justify-content: space-between; }
    .home-fw-tabs label { padding: 0 4px; font-size: 13px; }
    .home-runtimes li { grid-template-columns: minmax(0, 1fr); gap: 4px; }
  }
  @media (max-width: 360px) {
    .demo-step, .demo-replay { padding: 0 8px; letter-spacing: 0.03em; }
  }

`
