import { href, NavLink, rawHref } from "@nifrajs/web-react/router"
import type { ReactNode } from "react"
import fonts from "../shared/data/fonts.json"
import { effectStyles } from "../shared/effects"

const css = `
  :root {
    color-scheme: light;
    /* surfaces */
    --color-paper: oklch(98.4% 0.003 248);
    --color-paper-2: oklch(96.8% 0.007 248);
    --color-paper-3: oklch(92.9% 0.013 255);
    --color-surface: oklch(100% 0 0);
    /* ink */
    --color-ink: oklch(20.8% 0.042 266);
    --color-ink-2: oklch(37.2% 0.044 257);
    --color-ink-3: oklch(50% 0.045 257);
    /* rules */
    --color-rule: oklch(92.9% 0.013 255);
    --color-rule-2: oklch(86.9% 0.022 253);
    /* accent: the logo's blue (hue 243-258 in logo-mark.png), with its ice highlight as the second */
    --color-accent: oklch(57% 0.165 253);
    --color-accent-ink: oklch(50% 0.17 256);
    --color-accent-hover: oklch(44% 0.16 258);
    --color-accent-soft: oklch(96.5% 0.02 245);
    --color-accent-2: oklch(76% 0.11 230);
    --color-accent-2-ink: oklch(54% 0.11 236);
    --color-on-accent: oklch(100% 0 0);
    --color-focus: oklch(57% 0.165 253);
    /* the primary button: one blue in both themes, lit from the top. White text stays above 4.5:1. */
    --color-button: oklch(51% 0.165 257);
    --color-button-top: oklch(58% 0.155 251);
    --color-button-hover: oklch(46% 0.16 258);
    --color-button-top-hover: oklch(53% 0.16 254);
    --color-button-edge: oklch(42% 0.15 259);
    --color-on-button: oklch(100% 0 0);
    --color-ok: oklch(52% 0.13 155);
    --color-warn: oklch(55% 0.13 70);
    --color-danger: oklch(53% 0.19 25);
    --color-shadow: oklch(20.8% 0.042 266);
    /* graphite: code windows and the one dark band. A code window is deep navy in both themes. */
    --color-graphite: oklch(14.5% 0.025 265);
    --color-graphite-2: oklch(18.5% 0.03 265);
    --color-graphite-rule: oklch(25% 0.033 262);
    --color-graphite-ink: oklch(92.8% 0.006 265);
    --color-graphite-muted: oklch(70.7% 0.022 261);
    --color-graphite-accent: oklch(72% 0.13 247);
    --color-graphite-accent-2: oklch(82% 0.09 226);
    --color-graphite-ok: oklch(76.5% 0.177 163);
    --color-graphite-danger: oklch(71.2% 0.194 13);
    --color-graphite-warn: oklch(82.8% 0.189 84);
    --color-band: oklch(13% 0.028 262);
    --color-code-keyword: oklch(71.8% 0.202 350);
    --color-code-string: oklch(76.5% 0.177 163);
    --color-code-comment: oklch(61% 0.027 264);
    --color-code-literal: oklch(70.7% 0.165 255);
    /* type */
    --font-display: "Space Grotesk", "Inter", ui-sans-serif, system-ui, sans-serif;
    --font-body: "Inter", ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif;
    --font-mono: "JetBrains Mono", ui-monospace, "SF Mono", Menlo, monospace;
    /* shape and depth */
    --radius: 10px;
    --radius-lg: 14px;
    --shadow:
      0 1px 2px color-mix(in oklch, var(--color-shadow) 5%, transparent),
      0 14px 34px -10px color-mix(in oklch, var(--color-shadow) 12%, transparent);
    --shadow-lg:
      0 2px 4px color-mix(in oklch, var(--color-shadow) 6%, transparent),
      0 36px 72px -24px color-mix(in oklch, var(--color-shadow) 34%, transparent);
    --glow: 0 0 110px -28px color-mix(in oklch, var(--color-accent) 42%, transparent);
    --edge: color-mix(in oklch, var(--color-graphite-ink) 8%, transparent);
    --gradient-accent: linear-gradient(135deg, var(--color-accent-ink), var(--color-accent-2-ink));
    --gradient-text: linear-gradient(120deg, var(--color-accent-ink) 5%, var(--color-accent-2-ink) 95%);
    --atmo-glow: 16%;
    --headline: linear-gradient(103deg, #174abf, #0079bb 90%);

    /* Short names the docs, playground, benchmark and framework pages are written against. Each one
       resolves through a --color-* token, so the dark block below only has to restate those. */
    --bg: var(--color-paper);
    --fg: var(--color-ink);
    --muted: var(--color-ink-3);
    --soft: var(--color-ink-2);
    --line: var(--color-rule);
    --line-2: var(--color-rule-2);
    --panel: var(--color-paper-2);
    --panel-2: var(--color-paper-3);
    --surface: var(--color-surface);
    --header-bg: var(--color-paper);
    --hover: color-mix(in oklch, var(--color-ink) 6%, transparent);
    --bar-fill: var(--color-rule-2);
    --green: var(--color-accent);
    --green-2: var(--color-accent-ink);
    --green-soft: var(--color-accent-soft);
    --amber: var(--color-warn);
    --link: var(--color-accent-ink);
    --ink: var(--color-graphite);
    --code-bg: var(--color-graphite);
    --code-fg: var(--color-graphite-ink);
    --code-border: var(--color-graphite-rule);
    --code-keyword: var(--color-code-keyword);
    --code-string: var(--color-code-string);
    --code-comment: var(--color-code-comment);
    --code-literal: var(--color-code-literal);
  }
  :root[data-theme="dark"] {
    color-scheme: dark;
    --color-paper: #03060d;
    --color-paper-2: #0a0f1a;
    --color-paper-3: #121a29;
    --color-surface: #0b101b;
    --color-ink: #f7faff;
    --color-ink-2: #c3cbda;
    --color-ink-3: #99a6bc;
    --color-rule: #1b2331;
    --color-rule-2: #303949;
    --color-graphite: #080d17;
    --color-graphite-2: #0d1420;
    --headline: linear-gradient(107deg, #ade8ff, #69baff 46%, #3786ff 96%);
    --color-accent: oklch(70% 0.13 248);
    --color-accent-ink: oklch(76% 0.11 243);
    --color-accent-hover: oklch(84% 0.08 238);
    --color-accent-soft: oklch(25% 0.06 255);
    --color-accent-2: oklch(83% 0.09 228);
    --color-accent-2-ink: oklch(83% 0.09 228);
    --color-on-accent: oklch(13% 0.028 262);
    --color-focus: oklch(72% 0.13 247);
    --color-button-edge: oklch(60% 0.15 251);
    --color-ok: oklch(76.5% 0.177 163);
    --color-warn: oklch(82.8% 0.189 84);
    --color-danger: oklch(71.2% 0.194 13);
    --color-shadow: oklch(0% 0 0);
    --color-graphite-rule: #202b3c;
    --color-band: oklch(16.5% 0.025 264);
    --shadow: 0 20px 40px -12px color-mix(in oklch, var(--color-shadow) 55%, transparent);
    --shadow-lg: 0 40px 80px -24px color-mix(in oklch, var(--color-shadow) 75%, transparent);
    --glow: 0 0 130px -24px color-mix(in oklch, var(--color-accent) 50%, transparent);
    --atmo-glow: 20%;
  }

  /* Theme toggle (top-right): sun in light, moon in dark. The phone-width menu button shares its box. */
  .theme-toggle, .nav-menu {
    display: inline-grid; place-items: center; width: 36px; height: 36px; margin-left: 4px;
    border: 1px solid var(--line-2); border-radius: var(--radius); background: var(--surface);
    color: var(--muted); cursor: pointer;
    flex: 0 0 auto;
    transition: color 0.15s ease, border-color 0.15s ease, background-color 0.15s ease;
  }
  .theme-toggle:hover, .nav-menu:hover { color: var(--fg); border-color: var(--color-ink-3); background: var(--panel); }
  .theme-toggle:active, .nav-menu:active { background: var(--panel-2); }
  .theme-toggle svg, .nav-menu svg { width: 18px; height: 18px; }
  .theme-toggle .moon { display: none; }
  :root[data-theme="dark"] .theme-toggle .sun { display: none; }
  :root[data-theme="dark"] .theme-toggle .moon { display: block; }

  * { box-sizing: border-box; }
  html { background: var(--bg); scroll-behavior: smooth; overflow-x: clip; }
  #app { position: relative; isolation: isolate; }
  .site-atmosphere {
    position: absolute; inset: 0 0 auto 0; z-index: -1; height: 420px; pointer-events: none;
    background: radial-gradient(ellipse 62% 70% at 50% -12%,
      color-mix(in oklch, var(--color-accent) var(--atmo-glow), transparent) 0%,
      color-mix(in oklch, var(--color-accent-2) 6%, transparent) 55%, transparent 100%);
  }
  body {
    margin: 0;
    background: var(--bg);
    color: var(--color-ink-2);
    font: 400 16px/1.6 var(--font-body);
    overflow-x: clip;
    -webkit-font-smoothing: antialiased;
    text-rendering: optimizeLegibility;
  }
  h1, h2, h3, h4, .logo {
    font-family: var(--font-display);
    font-style: normal;
    color: var(--color-ink);
  }
  code, pre, kbd, samp {
    font-family: var(--font-mono);
  }
  a { color: var(--link); text-decoration: none; }
  a:hover { color: var(--color-accent-hover); text-decoration: underline; }
  button, input, textarea, select { font: inherit; }
  a:focus-visible, button:focus-visible, summary:focus-visible, input:focus-visible,
  textarea:focus-visible, select:focus-visible, [tabindex]:focus-visible {
    outline: 2px solid var(--color-focus); outline-offset: 2px; border-radius: 4px;
  }

  .wrap { width: min(calc(100% - 48px), 1140px); margin: 0 auto; }

  /* ---- header / footer ---- */
  header.site {
    position: sticky; top: 0; z-index: 30;
    border-bottom: 1px solid color-mix(in oklch, var(--line) 70%, transparent);
    background: color-mix(in oklch, var(--header-bg) 76%, transparent);
    -webkit-backdrop-filter: saturate(1.5) blur(14px);
    backdrop-filter: saturate(1.5) blur(14px);
  }

  header.site .wrap {
    display: flex; align-items: center; justify-content: space-between;
    height: 76px; gap: 24px;
  }
  .logo {
    font-family: var(--font-body);
    display: inline-flex; align-items: center; gap: 9px; color: var(--fg);
    font-weight: 700; font-size: 26px; letter-spacing: -0.055em; white-space: nowrap;
  }
  .logo:hover { color: var(--fg); text-decoration: none; }
  .logo-mark { width: 42px; height: 42px; }
  nav.top {
    display: flex; flex: 1; align-items: center; gap: clamp(0px, .6vw, 10px);
  }
  nav.top a {
    color: var(--soft); font-size: 14px; font-weight: 500; padding: 8px clamp(7px, .9vw, 16px);
    border-radius: var(--radius); white-space: nowrap;
    transition: color 0.15s ease, background-color 0.15s ease;
  }
  nav.top a:first-child, nav.top a.icon-link { margin-left: auto; }
  nav.top a.icon-link {
    display: inline-flex; align-items: center; gap: 9px; color: var(--fg);
    border: 1px solid var(--line-2); border-radius: 8px; padding: 7px 14px;
  }
  nav.top a.icon-link svg { width: 18px; height: 18px; }
  .theme-toggle { border-color: transparent; background: transparent; color: var(--soft); }
  nav.top a:hover { color: var(--fg); background: var(--hover); text-decoration: none; }
  nav.top a[aria-current] { background: var(--color-accent-soft); color: var(--link); }
  nav.top a:active { background: var(--panel-2); }
  /* A popover only so phone widths can fold it behind .nav-menu; elsewhere its links sit in the bar.
     Declaring display here also lifts the UA's display:none from a closed popover. */
  .nav-links { display: contents; }
  .nav-menu { display: none; }
  .nav-menu .menu-close { display: none; }
  nav.top:has(.nav-links:popover-open) .nav-menu .menu-open { display: none; }
  nav.top:has(.nav-links:popover-open) .nav-menu .menu-close { display: block; }
  .nowrap { white-space: nowrap; }
  .sr-only { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; border: 0; }

  footer.site { border-top: 1px solid var(--line); color: var(--muted); font-size: 14px; }
  footer.site .wrap {
    display: grid; grid-template-columns: 2fr repeat(3, minmax(0, 1fr)); gap: 36px;
    padding: 56px 0 32px;
  }
  .foot-brand p { margin: 12px 0 0; max-width: 30ch; text-wrap: balance; }
  .foot-links { display: flex; flex-direction: column; align-items: flex-start; gap: 10px; }
  .foot-links h2 { margin: 6px 0; font: 600 14px var(--font-body); color: var(--fg); }
  .foot-links a, .foot-legal a { color: var(--muted); white-space: nowrap; }
  .foot-links a:hover, .foot-legal a:hover { color: var(--link); }
  .foot-legal {
    grid-column: 1 / -1; border-top: 1px solid var(--line); padding: 24px 60px 0 0;
    display: flex; flex-wrap: wrap; gap: 12px 24px; font-size: 13px;
  }
  .foot-legal span { margin-right: auto; }

  /* ---- buttons / install ---- */
  .button {
    display: inline-flex; align-items: center; justify-content: center; gap: 8px;
    min-height: 44px; padding: 0 20px; border-radius: var(--radius);
    border: 1px solid transparent; font-family: var(--font-body); font-size: 15px; font-weight: 600;
    line-height: 1; white-space: nowrap; cursor: pointer;
    transition: color 0.15s ease, background-color 0.15s ease, border-color 0.15s ease,
      transform 0.18s ease, box-shadow 0.18s ease, filter 0.18s ease;
  }
  .button:hover { text-decoration: none; transform: translateY(-1px); }
  .button:active { transform: translateY(0); }
  .button:disabled, .button[aria-disabled="true"] { opacity: 0.5; cursor: not-allowed; transform: none; }
  .button.primary {
    color: var(--color-on-button);
    background: linear-gradient(180deg, var(--color-button-top), var(--color-button));
    border-color: var(--color-button-edge);
    box-shadow:
      inset 0 1px 0 color-mix(in oklch, var(--color-on-button) 24%, transparent),
      0 1px 2px color-mix(in oklch, var(--color-shadow) 24%, transparent),
      0 10px 24px -12px color-mix(in oklch, var(--color-button) 70%, transparent);
  }
  .button.primary:hover {
    color: var(--color-on-button);
    background: linear-gradient(180deg, var(--color-button-top-hover), var(--color-button-hover));
    box-shadow:
      inset 0 1px 0 color-mix(in oklch, var(--color-on-button) 24%, transparent),
      0 1px 2px color-mix(in oklch, var(--color-shadow) 24%, transparent),
      0 14px 28px -12px color-mix(in oklch, var(--color-button) 80%, transparent);
  }
  .button.primary:active {
    background: var(--color-button-hover);
    box-shadow: inset 0 1px 2px color-mix(in oklch, var(--color-shadow) 40%, transparent);
  }
  .button.ghost {
    color: var(--fg); border-color: var(--line-2);
    background: color-mix(in oklch, var(--surface) 80%, transparent);
    -webkit-backdrop-filter: blur(8px); backdrop-filter: blur(8px);
    box-shadow: var(--shadow);
  }
  .button.ghost:hover {
    color: var(--fg); background: var(--surface);
    border-color: color-mix(in oklch, var(--color-accent) 55%, var(--line-2));
  }

  .install-widget {
    display: inline-flex; align-items: center; justify-content: space-between;
    min-height: 44px; min-width: min(264px, 100%); padding: 0 16px;
    border: 1px solid var(--line-2); border-radius: var(--radius);
    background: var(--surface); color: var(--fg);
    font-family: var(--font-mono); font-size: 13.5px; cursor: pointer; text-align: left;
    white-space: nowrap; max-width: 100%; box-shadow: var(--shadow);
    transition: border-color 0.15s ease, background-color 0.15s ease, box-shadow 0.18s ease,
      transform 0.18s ease;
  }
  .install-widget:hover {
    border-color: color-mix(in oklch, var(--color-accent) 60%, var(--line-2));
    box-shadow: var(--shadow), 0 0 0 4px color-mix(in oklch, var(--color-accent) 14%, transparent);
    transform: translateY(-1px);
  }
  .install-widget:active { background: var(--panel); transform: translateY(0); }
  .install-widget .prompt { color: var(--color-accent-2-ink); font-weight: 600; margin-right: 8px; user-select: none; }
  .install-widget .command { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; }
  .install-widget .copy-btn { display: inline-flex; align-items: center; margin-left: 16px; color: var(--muted); transition: color 0.15s ease; }
  .install-widget:hover .copy-btn { color: var(--fg); }
  .install-widget .copy-icon { width: 15px; height: 15px; }
  .install-widget .copied-toast { display: none; color: var(--color-ok); font-size: 12px; font-weight: 500; }
  .install-widget[data-copied="true"] .copied-toast { display: inline; }
  .install-widget[data-copied="true"] .copy-icon { display: none; }

  @keyframes grow { from { transform: scaleX(0); } to { transform: scaleX(1); } }
  code.inline, .bench-foot code {
    font-family: var(--font-mono); color: var(--green-2); background: var(--green-soft);
    border: 1px solid color-mix(in oklch, var(--color-accent) 18%, transparent); border-radius: 5px; padding: 1px 8px; font-size: 0.85em;
  }

  /* ---- multiplier grid (frontend perf headline numbers) ---- */
  .mult-grid {
    display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); overflow: hidden;
    border: 1px solid var(--line); border-radius: var(--radius-lg);
    background: color-mix(in oklch, var(--surface) 82%, transparent);
    box-shadow: var(--shadow), inset 0 1px 0 var(--edge);
  }
  .mult-item { padding: 24px; border-left: 1px solid var(--line); min-width: 0; }
  .mult-item:first-child { border-left: 0; }
  .mult-item strong { display: block; font-family: var(--font-display); font-size: clamp(30px, 3.6vw, 44px); line-height: 1; letter-spacing: -0.03em; font-weight: 600; color: var(--fg); font-variant-numeric: tabular-nums; }
  .mult-item span { display: block; margin-top: 12px; color: var(--muted); font-size: 13.5px; }

  /* ---- small shared labels ---- */
  .kicker {
    display: inline-block; margin: 0 0 12px; color: var(--color-accent-ink);
    font-family: var(--font-mono); font-size: 11.5px; font-weight: 600;
    letter-spacing: 0.08em; text-transform: uppercase;
  }
  .kicker:has(+ h1.page) { margin-top: 56px; }
  .kicker + h1.page { margin-top: 0; }
  .note { margin: 24px 0 0; color: var(--muted); font-size: 14px; }

  /* ---- code blocks ---- */
  pre.code {
    position: relative;
    background: var(--code-bg); border: 1px solid var(--code-border); border-radius: var(--radius-lg);
    padding: 16px 20px; overflow-x: auto; font-size: 13px; line-height: 1.7; margin: 0;
    color: var(--code-fg); box-shadow: var(--shadow); max-width: 100%; min-width: 0;
  }
  pre.code code { display: block; min-width: 100%; width: max-content; font-family: var(--font-mono); }
  pre.code .k { color: var(--code-keyword); }
  pre.code .s { color: var(--code-string); }
  pre.code .c { color: var(--code-comment); font-style: italic; }
  pre.code .l { color: var(--code-literal); }

  /* ---- shared: /benchmarks tables + /docs prose (do not remove) ---- */
  main.wrap { padding-bottom: 48px; }
  h1.page { font-size: clamp(38px, 6vw, 60px); line-height: 1.02; letter-spacing: -0.02em; margin: 60px 0 16px; }
  p.lead { color: var(--muted); font-size: 18px; margin: 0 0 12px; max-width: 780px; }
  .bench h2 { font-size: 22px; margin: 44px 0 16px; }
  table { width: 100%; border-collapse: collapse; font-size: 14px; background: var(--surface); border: 1px solid var(--line); border-radius: var(--radius); overflow: hidden; }
  th, td { padding: 12px 16px; text-align: left; border-bottom: 1px solid var(--line); }
  th { color: var(--muted); font-weight: 700; font-size: 12px; text-transform: uppercase; letter-spacing: 0.06em; background: var(--panel); }
  th.num, td.num { text-align: right; font-variant-numeric: tabular-nums; }
  .bench-grid { display: grid; grid-template-columns: minmax(0, 1fr); gap: 28px; margin-top: 20px; }
  /* A three-number row is wider than a phone: the block scrolls, the page does not. */
  .bench-block { min-width: 0; overflow-x: auto; }
  .bench div:has(> table) { overflow-x: auto; }
  .bench-block h2 { font-size: 18px; margin: 0 0 12px; }
  .bench-block table { font-size: 13px; }
  tr:last-child td { border-bottom: none; }
  tr.hl td { background: var(--green-soft); color: var(--fg); font-weight: 700; }
  .bench td.memory-best {
    background: color-mix(in oklch, var(--color-ok) 11%, var(--surface));
    color: var(--color-ink); font-weight: 700; white-space: nowrap;
  }
  .bench .memory-best-label {
    display: inline-block; margin-left: 7px; padding: 2px 5px;
    border-radius: 999px; background: color-mix(in oklch, var(--color-ok) 13%, transparent);
    color: var(--color-ok); font-size: 9px; font-weight: 700; letter-spacing: 0.04em;
    line-height: 1.2; text-transform: uppercase; vertical-align: 1px;
  }
  .bench-version { display: block; margin-top: 2px; font-family: var(--font-mono); font-size: 11.5px; font-weight: 500; color: var(--muted); }
  .caveat {
    background: var(--panel); border: 1px solid var(--line); border-left: 3px solid var(--green);
    border-radius: var(--radius); padding: 16px 20px; margin: 24px 0; color: var(--muted); font-size: 14px;
  }
  .caveat b { color: var(--fg); }
  /* /benchmarks prose: the full column, in the body face, set like the docs pages. */
  .bench p.lead { max-width: none; margin: 0 0 16px; color: var(--soft); font-size: 16px; line-height: 1.7; overflow-wrap: break-word; }
  .bench > p.note { margin: 0 0 12px; }
  .bench .note, .bench .caveat { line-height: 1.7; overflow-wrap: break-word; }
  .bench .caveat { color: var(--soft); font-size: 15px; }
  .bench :not(pre) > code {
    background: var(--green-soft); border: 1px solid color-mix(in oklch, var(--color-accent) 18%, transparent);
    border-radius: 6px; padding: 1px 6px; font-size: 0.875em; color: var(--green-2); overflow-wrap: anywhere;
    -webkit-box-decoration-break: clone; box-decoration-break: clone;
  }
  .prose { width: 100%; max-width: 760px; }
  .prose > h1:not(.page) {
    font-size: clamp(30px, 5vw, 44px); line-height: 1.1; letter-spacing: -0.02em;
    margin: 56px 0 16px; overflow-wrap: anywhere;
  }
  .prose h2 { font-size: 25px; margin: 48px 0 12px; letter-spacing: -0.01em; scroll-margin-top: 88px; }
  .prose h3 { scroll-margin-top: 88px; }
  .fix-prompts { margin: 12px 0 28px; }
  .fix-prompts > summary {
    display: inline-flex; align-items: center; min-height: 32px; cursor: pointer;
    font-size: 14px; font-weight: 600; color: var(--color-accent-ink);
  }
  .fix-prompts > summary:focus-visible { outline: 2px solid var(--color-focus); outline-offset: 2px; border-radius: 4px; }
  .fix-prompts pre.code code { width: auto; white-space: pre-wrap; overflow-wrap: anywhere; }
  .prose p, .prose ul { color: var(--soft); font-size: 15px; line-height: 1.72; }
  .prose ul { padding-left: 20px; }
  .prose li { margin: 8px 0; }
  .prose :not(pre) > code { background: var(--green-soft); border: 1px solid color-mix(in oklch, var(--color-accent) 18%, transparent); border-radius: 6px; padding: 1px 8px; font-size: 13px; color: var(--green-2); }
  .docs-shell {
    display: grid;
    grid-template-columns: 240px minmax(0, 1fr) 200px;
    gap: 40px;
    align-items: flex-start;
    padding-top: 40px;
  }
  .docs-side {
    position: sticky;
    top: 96px;
    height: calc(100vh - 120px);
    overflow-y: auto;
    padding-bottom: 24px;
    padding-right: 8px;
  }
  .docs-side::-webkit-scrollbar,
  .docs-toc::-webkit-scrollbar {
    width: 4px;
  }
  .docs-side::-webkit-scrollbar-thumb,
  .docs-toc::-webkit-scrollbar-thumb {
    background: var(--line-2);
    border-radius: 99px;
  }
  .docs-side::-webkit-scrollbar-track,
  .docs-toc::-webkit-scrollbar-track {
    background: transparent;
  }
  .docs-menu { display: none; }
  .docs-side nav {
    position: static; inset: auto; width: auto; height: auto; margin: 0;
    padding: 0; border: none; background: transparent; color: inherit;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .docs-side .nav-group {
    display: flex;
    flex-direction: column;
    margin-bottom: 20px;
  }
  .docs-side .nav-group-title {
    padding: 0 12px 8px;
    font-family: var(--font-mono);
    font-size: 10px;
    font-weight: 700;
    letter-spacing: 0.08em;
    text-transform: uppercase;
    color: var(--muted);
    opacity: 0.8;
  }
  .docs-side a {
    display: block;
    color: var(--muted);
    font-size: 13.5px;
    font-weight: 500;
    padding: 8px 12px;
    border-radius: 8px;
    border: 1px solid transparent;
    transition: color 0.15s ease, background-color 0.15s ease, border-color 0.15s ease;
    margin-left: 0;
  }
  .docs-side a:hover {
    color: var(--fg);
    background: var(--hover);
    text-decoration: none;
  }
  .docs-side a.active {
    color: var(--green-2);
    background: var(--green-soft);
    border-color: color-mix(in oklch, var(--color-accent) 15%, transparent);
    font-weight: 700;
    box-shadow: inset 0 1px 0 color-mix(in oklch, var(--color-surface) 10%, transparent);
  }
  :root[data-theme="dark"] .docs-side a.active {
    background: color-mix(in oklch, var(--color-accent) 12%, transparent);
  }
  .docs-main {
    min-width: 0;
  }
  .docs-main .page {
    margin-top: 24px;
  }

  /* Right TOC Sidebar */
  .docs-toc {
    position: sticky;
    top: 96px;
    height: calc(100vh - 120px);
    overflow-y: auto;
    padding-bottom: 24px;
    border-left: 1px solid var(--line);
    padding-left: 20px;
  }
  .docs-toc .toc-title {
    font-family: var(--font-display);
    font-size: 11px;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.08em;
    color: var(--muted);
    margin-bottom: 12px;
  }
  .docs-toc nav {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .docs-toc a {
    font-size: 13px;
    line-height: 1.4;
    color: var(--muted);
    transition: color 0.15s ease, background-color 0.15s ease, border-color 0.15s ease;
    border-left: 2px solid transparent;
    padding-left: 8px;
    margin-left: -12px;
    display: block;
  }
  .docs-toc a:hover {
    color: var(--fg);
    text-decoration: none;
  }
  .docs-toc a.active {
    color: var(--green-2);
    font-weight: 600;
    border-left-color: var(--green-2);
  }

  /* Search input container */
  .docs-search-container {
    margin-bottom: 16px;
    padding: 0 12px;
  }
  .docs-search-container input {
    width: 100%;
    padding: 8px 12px 8px 32px;
    font-size: 13px;
    border-radius: 8px;
    border: 1px solid var(--line-2);
    background: var(--surface) url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' fill='none' viewBox='0 0 24 24' stroke='%2364748b' stroke-width='2'%3E%3Cpath stroke-linecap='round' stroke-linejoin='round' d='M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z'/%3E%3C/svg%3E") no-repeat 10px center;
    background-size: 14px 14px;
    color: var(--fg);
    outline: none;
    transition: color 0.15s ease, background-color 0.15s ease, border-color 0.15s ease;
  }
  .docs-search-container input:focus {
    border-color: var(--green);
    box-shadow: 0 0 0 3px var(--green-soft);
  }

  .code-window {
    background: var(--code-bg); border: 1px solid var(--code-border); border-radius: var(--radius-lg);
    overflow: hidden; margin: 24px 0; min-width: 0; max-width: 100%;
    box-shadow: var(--shadow-lg), inset 0 1px 0 var(--edge);
  }
  .code-window-header {
    display: flex; align-items: center; justify-content: space-between; gap: 12px;
    padding: 6px 12px 6px 18px; min-height: 46px; background: var(--color-graphite-2);
    border-bottom: 1px solid var(--code-border);
  }
  .code-window-lang {
    font-family: var(--font-mono); font-size: 11px; font-weight: 600; min-width: 0;
    overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
    color: var(--color-graphite-ink); letter-spacing: 0.03em;
  }
  .code-window pre.code {
    border: none; border-radius: 0; box-shadow: none; padding: 16px 20px; margin: 0;
  }

  @media (prefers-reduced-motion: reduce) {
    html { scroll-behavior: auto; }
    *, *::before, *::after { animation-duration: 0.01ms !important; animation-iteration-count: 1 !important; transition-duration: 0.01ms !important; }
  }

  /* ---- responsive ---- */
  @media (max-width: 960px) {
    .mult-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
    .prose > table:not(.cmd-table) { display: block; overflow-x: auto; }
    footer.site .wrap { grid-template-columns: repeat(3, minmax(0, 1fr)); }
    .foot-brand { grid-column: 1 / -1; }
    .foot-brand p { max-width: none; }
  }
  @media (max-width: 900px) {
    header.site { position: static; }
    header.site .wrap { height: 64px; gap: 8px; }
    nav.top { flex: none; gap: 8px; }
    nav.top a:first-child, nav.top a.icon-link { margin: 0; }
    .theme-toggle, .nav-menu { position: static; margin: 0; }
    .nav-menu { display: inline-grid; }
    .nav-links:not(:popover-open) { display: none; }
    .nav-links:popover-open {
      position: fixed; inset: 64px 16px auto; width: auto; height: auto; margin: 0;
      max-height: calc(100dvh - 80px); overflow-y: auto;
      display: flex; flex-wrap: wrap; gap: 4px; padding: 8px;
      color: inherit; background: var(--surface);
      border: 1px solid var(--line-2); border-radius: var(--radius-lg); box-shadow: var(--shadow);
    }
    nav.top .nav-links a { flex: 1 0 100%; padding: 12px; font-size: 15px; }
    nav.top .nav-links a:hover { background: var(--hover); }
    nav.top .nav-links a.icon-link { flex: 0 0 auto; padding: 12px; }
  }
  @media (max-width: 620px) {
    .wrap { width: min(calc(100% - 32px), 1140px); }
    table { font-size: 12px; }
    th, td { padding: 12px; }
    /* A command beside its description leaves the command a third of a phone: stack them. */
    .cmd-table thead { display: none; }
    .cmd-table tr, .cmd-table td { display: block; }
    .cmd-table td:first-child { padding-bottom: 6px; border-bottom: none; }
    footer.site .wrap { grid-template-columns: repeat(2, minmax(0, 1fr)); padding-top: 32px; gap: 28px 12px; }
    .foot-brand { grid-column: auto; }
    .foot-brand p { font-size: 13px; }
    .foot-legal { gap: 8px 16px; }
    .foot-legal span { width: 100%; }
    .code-window pre.code { padding: 14px; font-size: 12px; }
    .mult-grid { grid-template-columns: minmax(0, 1fr); }
  }

  /* ---- /play playground - the steps, one dark workbench, then the reference ---- */
  .play-head { max-width: 760px; margin-bottom: 32px; }
  .play-head h1.page { margin-top: 56px; }

  /* The three steps double as the legend for the numbered panes in the workbench. */
  .play-steps {
    list-style: none; margin: 0 0 32px; padding: 0;
    display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 24px;
  }
  .play-steps li {
    display: grid; grid-template-columns: auto minmax(0, 1fr); gap: 12px; align-items: start;
    padding-top: 16px; border-top: 1px solid var(--line-2);
  }
  .play-steps strong { display: block; margin-bottom: 4px; font-family: var(--font-display); font-size: 16px; color: var(--fg); }
  .play-steps p { margin: 0; font-size: 14px; line-height: 1.55; color: var(--soft); }
  .play-steps code { font-size: 0.92em; color: var(--fg); }
  .play-step-n {
    display: inline-grid; place-items: center; flex: 0 0 auto; width: 20px; height: 20px; border-radius: 99px;
    font-family: var(--font-mono); font-size: 11px; font-weight: 700; line-height: 1;
    color: var(--color-on-accent); background: var(--color-accent-ink);
  }

  /* The workbench: one dark surface, divided by hairlines. Nothing inside it draws a box of its own. */
  .play-bench {
    display: flex; flex-direction: column; min-width: 0; overflow: hidden;
    color: var(--color-graphite-ink); background: var(--color-graphite);
    border: 1px solid var(--code-border); border-radius: var(--radius-lg); box-shadow: var(--shadow-lg);
  }
  .play-bench .play-step-n { color: var(--color-graphite); background: var(--color-graphite-muted); }
  .play-toolbar {
    display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap;
    padding: 0 12px 0 8px; background: var(--color-graphite-2); border-bottom: 1px solid var(--code-border);
  }
  .play-examples {
    display: flex; min-width: 0; margin: 0; padding: 0; border: 0; min-inline-size: 0;
    overflow-x: auto; scrollbar-width: none;
  }
  .play-examples::-webkit-scrollbar { display: none; }
  .play-example {
    flex: 0 0 auto; padding: 16px 12px 14px; border: 0; border-bottom: 2px solid transparent;
    background: none; color: var(--color-graphite-muted); cursor: pointer; white-space: nowrap;
    font-size: 14px; font-weight: 600; transition: color 0.15s ease, border-color 0.15s ease;
  }
  .play-example:hover { color: var(--color-graphite-ink); }
  .play-example[aria-pressed="true"] { color: var(--color-graphite-ink); border-bottom-color: var(--color-graphite-accent); }
  .play-bench button:focus-visible, .play-bench textarea:focus-visible {
    outline: 2px solid var(--color-graphite-accent); outline-offset: -2px; border-radius: 6px;
  }
  .play-actions { display: flex; align-items: center; gap: 8px; padding: 8px 0; margin-left: auto; }
  .play-run { min-height: 36px; padding: 0 14px; font-size: 14px; }
  .play-run:hover { transform: none; }
  .play-kbd { font-family: var(--font-mono); font-size: 12px; font-weight: 600; opacity: 0.72; }
  .play-quiet {
    min-height: 36px; padding: 0 12px; border: 1px solid var(--code-border); border-radius: var(--radius);
    background: transparent; color: var(--color-graphite-ink); cursor: pointer; white-space: nowrap;
    font-size: 14px; font-weight: 600; transition: border-color 0.15s ease, background-color 0.15s ease;
  }
  .play-quiet:hover { border-color: var(--color-graphite-muted); background: color-mix(in oklch, var(--color-graphite-ink) 6%, transparent); }
  .play-quiet:active { background: color-mix(in oklch, var(--color-graphite-ink) 10%, transparent); }

  /* What the selected example shows, and one edit to try. */
  .play-explain {
    display: flex; flex-wrap: wrap; align-items: center; gap: 4px 24px;
    padding: 12px 16px; border-bottom: 1px solid var(--code-border);
    font-size: 14px; line-height: 1.55;
  }
  .play-explain p { margin: 0; }
  .play-explain #play-shows { flex: 1 1 380px; min-width: 0; }
  .play-explain code { font-size: 0.92em; color: var(--color-graphite-accent-2); }
  .play-try { display: flex; gap: 8px; align-items: baseline; flex: 1 1 260px; min-width: 0; color: var(--color-graphite-muted); }
  .play-try-label {
    flex: 0 0 auto; font-family: var(--font-mono); font-size: 11px; font-weight: 700; letter-spacing: 0.04em;
    text-transform: uppercase; color: var(--color-graphite-warn);
  }
  .play-reset { min-height: 30px; font-size: 13px; }

  .play-split {
    display: grid; grid-template-columns: minmax(0, 1.12fr) minmax(0, 1fr);
    height: clamp(380px, 60vh, 600px);
  }
  .play-src { display: flex; flex-direction: column; min-width: 0; min-height: 0; border-right: 1px solid var(--code-border); }
  .play-files, .play-out-head {
    display: flex; align-items: center; gap: 4px; flex: 0 0 auto; min-height: 42px;
    padding: 0 8px; border-bottom: 1px solid var(--code-border);
  }
  .play-file {
    display: inline-flex; align-items: center; gap: 8px; align-self: stretch;
    padding: 0 10px; border: 0; border-bottom: 2px solid transparent; background: none; cursor: pointer;
    font-family: var(--font-mono); font-size: 12.5px; font-weight: 600; color: var(--color-graphite-muted);
    transition: color 0.15s ease, border-color 0.15s ease;
  }
  .play-file:hover { color: var(--color-graphite-ink); }
  .play-file[aria-selected="true"] { color: var(--color-graphite-ink); border-bottom-color: var(--color-graphite-accent); }
  .play-file[aria-selected="true"] .play-step-n, .play-out-head .play-step-n { background: var(--color-graphite-accent); }
  .play-count {
    min-width: 18px; padding: 1px 6px; border-radius: 99px; text-align: center; font-size: 11px;
    color: var(--color-graphite-ink); background: var(--color-graphite-rule);
  }

  /* The editor: a transparent-glyph textarea over a highlighted layer with identical metrics. */
  .play-editor { position: relative; flex: 1 1 auto; min-height: 0; }
  .play-editor[hidden] { display: none; }
  .play-hl, .play-input {
    position: absolute; inset: 0; box-sizing: border-box; width: 100%; height: 100%; margin: 0; padding: 16px;
    border: 0; border-radius: 0; font-family: var(--font-mono); font-size: 13.5px; line-height: 1.6;
    font-weight: 400; letter-spacing: normal; tab-size: 2; white-space: pre; overflow-wrap: normal;
  }
  .play-hl { overflow: hidden; pointer-events: none; color: var(--code-fg); background: transparent; }
  .play-hl .k, .play-response .k { color: var(--code-keyword); }
  .play-hl .s, .play-response .s { color: var(--code-string); }
  .play-hl .c { color: var(--code-comment); }
  .play-hl .l, .play-response .l { color: var(--code-literal); }
  .play-input {
    overflow: auto; resize: none; outline: none; background: transparent;
    color: transparent; caret-color: var(--color-graphite-ink);
  }
  .play-input::selection { color: transparent; background: color-mix(in oklch, var(--color-graphite-accent) 35%, transparent); }
  .play-bench .play-input:focus-visible { outline: 0; box-shadow: inset 2px 0 0 var(--color-graphite-accent); border-radius: 0; }

  .play-out { display: flex; flex-direction: column; min-width: 0; min-height: 0; }
  .play-out-head { gap: 8px; padding: 0 16px; }
  .play-out-title { font-family: var(--font-mono); font-size: 12.5px; font-weight: 600; }
  .play-out-meta { margin-left: auto; font-family: var(--font-mono); font-size: 11.5px; color: var(--color-graphite-muted); }
  .play-results { flex: 1 1 auto; min-height: 0; overflow: auto; }
  .play-result, .play-problem { padding: 14px 16px; border-bottom: 1px solid var(--code-border); }
  .play-result { animation: play-in 0.18s ease-out; }
  .play-result-line { display: flex; align-items: baseline; gap: 10px; min-width: 0; font-family: var(--font-mono); font-size: 12.5px; }
  .play-method { flex: 0 0 auto; font-weight: 700; color: var(--color-graphite-accent-2); }
  .play-path { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--color-graphite-ink); }
  .play-status { flex: 0 0 auto; font-weight: 700; white-space: nowrap; }
  .play-status--ok { color: var(--color-graphite-ok); }
  .play-status--warn { color: var(--color-graphite-warn); }
  .play-status--err { color: var(--color-graphite-danger); }
  .play-note { margin: 6px 0 0; font-size: 13px; line-height: 1.5; color: var(--color-graphite-muted); }
  .play-response {
    margin: 10px 0 0; padding: 0; background: none; border: 0; box-shadow: none;
    font-family: var(--font-mono); font-size: 12.5px; line-height: 1.55; color: var(--code-fg);
    white-space: pre-wrap; overflow-wrap: anywhere;
  }
  .play-response--err { color: var(--color-graphite-danger); }
  .play-problem-title { margin: 0; font-weight: 700; color: var(--color-graphite-danger); }
  .play-idle { margin: 0; padding: 16px; font-size: 14px; color: var(--color-graphite-muted); }
  @keyframes play-in { from { opacity: 0.35; } }

  /* Below the workbench: what each name in scope does, then the way out. */
  .play-ref { margin-top: 64px; }
  .play-ref h2 { margin: 0 0 8px; font-size: clamp(22px, 3vw, 28px); }
  .play-ref dl { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); column-gap: 48px; margin: 0; }
  .play-ref dl > div {
    display: grid; grid-template-columns: 10.5rem minmax(0, 1fr); gap: 16px;
    padding: 14px 0; border-bottom: 1px solid var(--line);
  }
  .play-ref dt code { font-size: 13px; font-weight: 600; color: var(--fg); overflow-wrap: anywhere; }
  .play-ref dd { margin: 0; font-size: 14px; line-height: 1.55; color: var(--soft); }
  .play-ref dd code { font-size: 0.92em; color: var(--fg); }
  .play-next {
    display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 16px;
    margin: 48px 0 32px; padding-top: 24px; border-top: 1px solid var(--line-2);
  }
  .play-next p { margin: 0; color: var(--soft); }
  .play-noscript { color: var(--muted); margin-top: 16px; }

  /* Embed mode (/play?embed=1): only the workbench, so it drops cleanly into the home page's <iframe>.
     No viewport units in here: the host sizes the frame from this page's own height. */
  .play-embed header.site, .play-embed footer.site, .play-embed .site-atmosphere,
  .play-embed .nifra-bot-container, .play-embed .play-head, .play-embed .play-steps,
  .play-embed .play-ref, .play-embed .play-next, .play-embed #play-share { display: none; }
  .play-embed body { background: transparent; }
  .play-embed main.wrap { width: 100%; padding: 0; }
  .play-embed .play-bench { box-shadow: none; }
  .play-embed .play-split { height: 440px; }

  @media (prefers-reduced-motion: reduce) {
    .play-result { animation: none; }
  }
  @media (max-width: 900px) {
    .play-steps { grid-template-columns: minmax(0, 1fr); gap: 0; }
    .play-steps li { padding: 12px 0; }
    .play-split { grid-template-columns: minmax(0, 1fr); height: auto; }
    .play-src { height: 340px; border-right: 0; border-bottom: 1px solid var(--code-border); }
    .play-results { overflow: visible; }
    .play-embed .play-split { height: auto; }
    .play-ref dl { grid-template-columns: minmax(0, 1fr); }
    /* Nira floats over the stacked responses at this width; the page explains itself below. */
    body:has(.play-bench) .nifra-bot-container { display: none; }
  }
  @media (max-width: 620px) {
    .play-head h1.page { margin-top: 32px; }
    .play-kbd { display: none; }
    .play-example { padding: 14px 8px 12px; }
    .play-actions { width: 100%; padding-top: 0; }
    .play-actions .play-run { flex: 1 1 auto; }
    .play-src { height: 300px; }
    .play-hl, .play-input { font-size: 13px; padding: 12px; }
    .play-ref dl > div { grid-template-columns: minmax(0, 1fr); gap: 4px; }
  }

  /* ---- /frameworks live demo - one app, five renderers, real measured bundle sizes ---- */
  .fw-head { display: flex; flex-direction: column; gap: 12px; margin-bottom: 28px; }
  /* A <fieldset> for grouping semantics - reset its default chrome; it lays out as a pill row. */
  .fw-toggle { display: flex; flex-wrap: wrap; gap: 8px; margin: 4px 0 24px; padding: 0; border: 0; min-inline-size: 0; }
  .fw-toggle-btn {
    display: inline-flex; align-items: center; gap: 8px; padding: 8px 16px; border-radius: 10px;
    border: 1px solid var(--line); background: var(--panel); color: var(--muted);
    font-family: var(--font-mono); font-size: 13px; font-weight: 700; cursor: pointer;
    transition: border-color 0.15s ease, color 0.15s ease, background 0.15s ease;
  }
  .fw-toggle-btn:hover { color: var(--fg); border-color: var(--line-2); }
  .fw-toggle-btn.active { color: var(--fg); border-color: var(--green); background: var(--green-soft); }
  .fw-toggle-size { font-weight: 600; color: var(--soft); font-size: 12px; }
  .fw-toggle-btn.active .fw-toggle-size { color: var(--green-2); }

  .fw-panels { display: grid; grid-template-columns: minmax(0, 1fr) minmax(300px, 0.78fr); gap: 24px; align-items: start; }
  .fw-stage-wrap {
    border: 1px solid var(--line); border-radius: var(--radius-lg); background: var(--panel);
    overflow: hidden; min-height: 280px;
  }
  .fw-stage-head {
    display: flex; align-items: center; gap: 12px; padding: 12px 16px;
    border-bottom: 1px solid var(--line); background: var(--panel-2);
  }
  .fw-stage-title { font-family: var(--font-mono); font-size: 12.5px; font-weight: 700; color: var(--fg); }
  .fw-stage-live {
    display: inline-flex; align-items: center; gap: 8px; margin-left: auto;
    font-family: var(--font-mono); font-size: 11px; font-weight: 700; color: var(--green-2);
  }
  .fw-stage-live::before {
    content: ""; width: 7px; height: 7px; border-radius: 99px; background: var(--green);
  }
  .fw-stage-body { padding: 16px 20px; max-height: 360px; overflow: auto; }
  /* The shared catalog markup - same DOM whichever framework rendered it. */
  .fw-stage-body main h1 { font-size: 16px; margin: 0 0 12px; color: var(--fg); }
  .fw-stage-body main ul { display: grid; grid-template-columns: repeat(auto-fill, minmax(86px, 1fr)); gap: 8px; margin: 0; padding: 0; list-style: none; }
  .fw-stage-body main li {
    font-family: var(--font-mono); font-size: 12px; color: var(--soft); padding: 4px 8px;
    border: 1px solid var(--line); border-radius: 6px; background: var(--panel-2);
  }

  .fw-sizes { border: 1px solid var(--line); border-radius: var(--radius-lg); background: var(--panel); padding: 20px 20px 20px; }
  .fw-sizes h3 { margin: 0 0 4px; font-size: 14px; color: var(--fg); }
  .fw-sizes-sub { margin: 0 0 16px; color: var(--muted); font-size: 12px; line-height: 1.45; }
  .fw-bar-row { display: grid; grid-template-columns: 96px 1fr 70px; align-items: center; gap: 12px; padding: 8px 8px; border-radius: 8px; transition: background 0.15s ease; }
  .fw-bar-row.active { background: var(--green-soft); }
  .fw-bar-name { display: flex; flex-direction: column; gap: 1px; font-size: 12.5px; font-weight: 600; color: var(--muted); }
  .fw-bar-row.active .fw-bar-name { color: var(--fg); font-weight: 700; }
  .fw-bar-idiom { font-size: 10.5px; font-weight: 500; color: var(--soft); }
  .fw-bar-track { height: 18px; border-radius: 5px; background: var(--panel-2); overflow: hidden; }
  .fw-bar-fill { display: block; height: 100%; border-radius: 5px; background: var(--bar-fill); transform-origin: left; animation: grow 0.9s cubic-bezier(0.2, 0.8, 0.2, 1) both; }
  .fw-bar-row.active .fw-bar-fill { background: var(--color-accent-ink); }
  .fw-bar-value { font-family: var(--font-mono); font-size: 12px; font-variant-numeric: tabular-nums; color: var(--soft); text-align: right; }
  .fw-bar-row.active .fw-bar-value { color: var(--green-2); font-weight: 700; }
  .fw-foot { margin: 28px 0 0; color: var(--muted); font-size: 13px; line-height: 1.55; }
  .fw-noscript { color: var(--muted); margin-top: 16px; }

  @media (max-width: 880px) {
    .fw-panels { grid-template-columns: 1fr; }
  }

  /* ---- Nifra bot island ---- */
  .nifra-bot-container {
    position: fixed;
    z-index: 10000;
    display: flex;
    flex-direction: column;
    align-items: flex-end;
    gap: 16px;
    pointer-events: none;
    user-select: none;
    touch-action: none;
    max-width: min(360px, calc(100vw - 28px));
  }
  .nifra-bot-container:not(.dragging) {
    transition: opacity 0.25s ease, visibility 0.25s ease, transform 0.25s ease;
  }
  .nifra-bot-container.nifra-bot-home-deferred {
    opacity: 0;
    visibility: hidden;
    transform: translateY(12px);
  }
  .nifra-bot-panel {
    pointer-events: auto;
    width: min(350px, calc(100vw - 28px));
    max-height: min(520px, calc(100vh - 128px));
    display: flex;
    flex-direction: column;
    overflow: hidden;
    border: 1px solid var(--line-2);
    border-radius: var(--radius);
    background: color-mix(in oklch, var(--surface) 94%, var(--panel) 6%);
    color: var(--fg);
    box-shadow: 0 18px 46px color-mix(in oklch, var(--color-shadow) 18%, transparent), var(--shadow);


  }
  :root[data-theme="dark"] .nifra-bot-panel {
    background: color-mix(in oklch, var(--surface) 88%, var(--ink) 12%);
    box-shadow: 0 24px 58px color-mix(in oklch, var(--color-shadow) 46%, transparent);
  }
  .nifra-bot-container[data-open="false"] .nifra-bot-panel {
    display: none;
  }
  .nifra-bot-panel-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 12px 12px 12px 16px;
    border-bottom: 1px solid var(--line);
    background: var(--panel);
  }
  .nifra-bot-panel-head strong {
    display: block;
    margin: 0;
    font-family: var(--font-display);
    font-size: 15px;
    line-height: 1.15;
  }
  .nifra-bot-panel-head span {
    display: block;
    margin-top: 4px;
    color: var(--green-2);
    font-family: var(--font-mono);
    font-size: 11px;
    font-weight: 700;
    letter-spacing: 0.04em;
    text-transform: uppercase;
  }
  .nifra-bot-close {
    width: 30px;
    height: 30px;
    display: inline-grid;
    place-items: center;
    flex: 0 0 auto;
    border: 1px solid var(--line-2);
    border-radius: 8px;
    background: var(--surface);
    color: var(--muted);
    cursor: pointer;
    font-size: 20px;
    line-height: 1;
  }
  .nifra-bot-close:hover,
  .nifra-bot-close:focus-visible {
    color: var(--fg);
    border-color: var(--green);
    outline: none;
  }
  .nifra-bot-messages {
    display: flex;
    flex-direction: column;
    gap: 8px;
    min-height: 116px;
    max-height: 260px;
    overflow-y: auto;
    padding: 12px;
    overscroll-behavior: contain;
  }
  .nifra-bot-message {
    max-width: 92%;
    margin: 0;
    padding: 8px 12px;
    border-radius: 8px;
    font-size: 13px;
    line-height: 1.45;
    overflow-wrap: anywhere;
  }
  .nifra-bot-message.bot {
    align-self: flex-start;
    color: var(--fg);
    background: var(--panel);
    border: 1px solid var(--line);
  }
  .nifra-bot-message.user {
    align-self: flex-end;
    color: var(--color-on-accent);
    background: var(--color-accent-ink);
  }
  .nifra-bot-message.bot.thinking {
    font-family: var(--font-mono);
    font-size: 11px;
    color: var(--green);
    background: color-mix(in oklch, var(--color-accent) 5%, transparent);
    border-color: color-mix(in oklch, var(--color-accent) 30%, transparent);
    white-space: pre-wrap;
  }
  :root[data-theme="light"] .nifra-bot-message.bot.thinking {
    color: var(--green-2);
    background: color-mix(in oklch, var(--color-accent) 4%, transparent);
    border-color: color-mix(in oklch, var(--color-accent) 25%, transparent);
    text-shadow: none;
    box-shadow: none;
  }
  .nifra-bot-message pre.code {
    background: var(--code-bg);
    border: 1px solid var(--code-border);
    border-left: 3px solid var(--green-2);
    border-radius: 6px;
    padding: 8px 12px;
    overflow-x: auto;
    font-size: 11.5px;
    line-height: 1.45;
    margin: 8px 0 0;
    color: var(--code-fg);
  }
  .nifra-bot-message code.inline {
    font-family: var(--font-mono);
    color: var(--green-2);
    background: var(--green-soft);
    border: 1px solid color-mix(in oklch, var(--color-accent) 15%, transparent);
    border-radius: 4px;
    padding: 1px 4px;
    font-size: 0.9em;
  }
  .nifra-bot-quick {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    min-inline-size: 0;
    margin: 0;
    padding: 0 12px 12px;
    border: 0;
  }
  .nifra-bot-quick button {
    min-height: 30px;
    border: 1px solid var(--line-2);
    border-radius: 8px;
    background: var(--surface);
    color: var(--soft);
    cursor: pointer;
    font-family: var(--font-mono);
    font-size: 11px;
    font-weight: 700;
    padding: 0 8px;
  }
  .nifra-bot-quick button:hover,
  .nifra-bot-quick button:focus-visible {
    border-color: var(--green);
    color: var(--fg);
    outline: none;
  }
  .nifra-bot-form {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    gap: 8px;
    padding: 12px;
    border-top: 1px solid var(--line);
    background: var(--panel);
  }
  .nifra-bot-form input {
    min-width: 0;
    height: 38px;
    border: 1px solid var(--line-2);
    border-radius: 8px;
    background: var(--surface);
    color: var(--fg);
    padding: 0 12px;
    font-size: 13px;
  }
  .nifra-bot-form input:focus {
    border-color: var(--green);
    box-shadow: 0 0 0 3px var(--green-soft);
    outline: none;
  }
  .nifra-bot-form button {
    height: 38px;
    border: 1px solid transparent;
    border-radius: 8px;
    background: var(--fg);
    color: var(--bg);
    cursor: pointer;
    font-size: 12px;
    font-weight: 800;
    padding: 0 12px;
  }
  .nifra-bot-form button:hover,
  .nifra-bot-form button:focus-visible {
    background: var(--green-2);
    color: var(--color-on-accent);
    outline: none;
  }
  .nifra-bot-sr {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip: rect(0, 0, 0, 0);
    white-space: nowrap;
  }
  .nifra-bubble-container {
    display: none;
    position: relative;
  }
  .nifra-bubble-container.visible {
    display: block;
  }
  .nifra-bubble {
    pointer-events: auto;
    /* Opaque on purpose: a live blur re-samples the scrolling backdrop every frame. */
    background: var(--surface);
    color: var(--fg);
    border: 1px solid var(--line-2);
    padding: 12px 16px;
    border-radius: var(--radius-lg);
    font-size: 13.5px;
    line-height: 1.45;
    max-width: 250px;
    text-align: left;
    overflow-wrap: anywhere;
    cursor: pointer;
    box-shadow: 0 8px 24px color-mix(in oklch, var(--color-shadow) 14%, transparent);
  }

  .nifra-bot {
    position: relative;
    display: block;
    pointer-events: auto;
    width: 52px;
    height: 52px;
    flex: 0 0 auto;
    border: 0;
    border-radius: var(--radius-lg);
    cursor: grab;
    background: transparent;
    box-shadow: none;
    transition: opacity 0.15s ease;
    opacity: 0.92;
    appearance: none;
    padding: 0;
  }
  .nifra-bot-avatar {
    display: block;
    width: 100%;
    height: 100%;
    object-fit: contain;
    pointer-events: none;
    user-select: none;
  }
  .nifra-bot-container.dragging .nifra-bot { cursor: grabbing; }
  .nifra-bot:hover { opacity: 1; }
  .nifra-bot:active { opacity: 0.8; }
  .nifra-bot:focus-visible { opacity: 1; outline: 2px solid var(--color-focus); outline-offset: 2px; }

  @media (max-width: 620px) {
    .nifra-bot-container {
      bottom: 16px;
      right: 16px;
      max-width: calc(100vw - 24px);
    }
    .nifra-bot-panel {
      width: calc(100vw - 24px);
      max-height: calc(100vh - 112px);
    }
  }

  /* ---- Modern Docs Overhaul & Agentic styling ---- */
  .docs-topbar {
    display: flex;
    justify-content: space-between;
    align-items: center;
    padding: 12px 0 20px;
    margin-bottom: 24px;
    border-bottom: 1px solid var(--line);
    flex-wrap: wrap;
    gap: 12px;
  }
  .docs-breadcrumbs {
    font-family: var(--font-mono);
    font-size: 13px;
    color: var(--muted);
  }
  .docs-breadcrumbs .crumb-sec {
    color: var(--muted);
  }
  .docs-breadcrumbs .crumb-sep {
    color: var(--line-2);
    margin: 0 8px;
  }
  .docs-breadcrumbs .crumb-active {
    color: var(--fg);
    font-weight: 700;
  }
  .feed-agent-btn {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    background: var(--green-soft);
    border: 1px solid color-mix(in oklch, var(--color-accent) 22%, transparent);
    color: var(--green-2);
    padding: 8px 12px;
    border-radius: 8px;
    font-size: 12.5px;
    font-weight: 700;
    cursor: pointer;
    transition: color 0.15s cubic-bezier(0.4, 0, 0.2, 1), background-color 0.15s cubic-bezier(0.4, 0, 0.2, 1), border-color 0.15s cubic-bezier(0.4, 0, 0.2, 1);
  }
  .feed-agent-btn:hover {
    background: var(--green-2);
    color: var(--color-on-accent);
    border-color: var(--green-2);
    transform: translateY(-1px);
    box-shadow: 0 4px 12px color-mix(in oklch, var(--color-accent) 15%, transparent);
  }
  .feed-agent-btn.copied {
    background: var(--green);
    color: var(--color-on-accent);
    border-color: var(--green);
  }
  .feed-agent-btn svg {
    flex-shrink: 0;
  }

  /* Code block copy button */
  .code-copy-btn {
    display: inline-flex; align-items: center; gap: 6px;
    min-height: 32px; padding: 0 8px; border-radius: 6px; border: none;
    background: transparent; color: var(--color-graphite-muted); font-size: 12px; cursor: pointer;
  }
  .code-copy-btn:hover { color: var(--color-graphite-ink); background: var(--color-graphite-rule); }
  .code-copy-btn:active { transform: translateY(1px); }
  .code-copy-btn[data-copied] { color: var(--color-graphite-ok); }

  /* GitHub Alert callouts */
  .alert-callout {
    padding: 16px;
    margin: 24px 0;
    border-radius: 8px;
    border-left: 4px solid var(--line);
    font-size: 14.5px;
    line-height: 1.6;
  }
  .alert-callout.note {
    background: color-mix(in oklch, var(--color-accent) 5%, transparent);
    border-left-color: var(--green-2);
  }
  .alert-callout.tip {
    background: color-mix(in oklch, var(--color-accent) 5%, transparent);
    border-left-color: var(--green);
  }
  .alert-callout.warning {
    background: color-mix(in oklch, var(--color-warn) 5%, transparent);
    border-left-color: var(--amber);
  }
  .alert-callout.caution {
    background: color-mix(in oklch, var(--color-danger) 5%, transparent);
    border-left-color: var(--color-danger);
  }
  .alert-head {
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 14px;
    margin-bottom: 8px;
  }
  .alert-head svg.alert-icon {
    width: 16px;
    height: 16px;
  }
  .alert-callout.note .alert-head { color: var(--green-2); }
  .alert-callout.tip .alert-head { color: var(--green); }
  .alert-callout.warning .alert-head { color: var(--amber); }
  .alert-callout.caution .alert-head { color: var(--color-danger); }
  .alert-body p:last-child {
    margin-bottom: 0;
  }

  /* Responsive styles for docs layout */
  @media (max-width: 1200px) {
    .docs-shell {
      grid-template-columns: 240px minmax(0, 1fr);
      gap: 32px;
    }
    .docs-toc {
      display: none;
    }
  }

  @media (max-width: 960px) {
    .docs-shell, .docs-shell.no-toc { grid-template-columns: minmax(0, 1fr); gap: 16px; padding-top: 16px; }
    .docs-side {
      display: flex; align-items: center; gap: 10px; width: 100%; position: static;
      height: auto; padding: 0; overflow: visible;
    }
    .docs-search-container { flex: 1; min-width: 0; margin: 0; padding: 0; }
    .docs-search-container input { min-height: 44px; }
    .docs-menu {
      display: inline-flex; justify-content: center; align-items: center; gap: 8px; min-height: 44px;
      background: var(--surface); color: var(--fg); padding: 0 14px; font-size: 14px;
      border: 1px solid var(--line-2); border-radius: 8px; cursor: pointer;
    }
    .docs-menu:hover, .docs-side:has(:popover-open) > .docs-menu { color: var(--link); border-color: var(--link); }
    .docs-side nav:not(:popover-open) { display: none; }
    .docs-side nav:popover-open {
      position: fixed; inset: 0; margin: auto; width: min(440px, 92vw); max-height: 82dvh;
      background: var(--surface); border: 1px solid var(--line-2); border-radius: var(--radius-lg);
      padding: 0 12px 12px; box-shadow: var(--shadow-lg); overflow: auto; overscroll-behavior: contain;
    }
    .docs-side nav::backdrop { background: color-mix(in srgb, var(--color-graphite) 65%, transparent); }
    .docs-side nav .docs-menu { position: sticky; top: 0; margin: 10px 0; flex-shrink: 0; z-index: 1; }
    .docs-side nav { scroll-padding-top: 64px; }
    .docs-side a { min-height: 44px; padding: 10px 12px; font-size: 14px; }
    .docs-side .nav-group { flex-shrink: 0; }
    .docs-breadcrumbs { font-size: 12px; }
    .docs-breadcrumbs .crumb-sep { margin: 0 2px; }
    .docs-topbar { padding: 0 0 16px; gap: 10px; }
    .docs-main { overflow-wrap: anywhere; }
  }

  /* A changed tip fades in, so it is noticeable without moving. */
  .nifra-bubble.pulse { animation: tip-fade 0.25s ease-out; }
  @keyframes tip-fade { from { opacity: 0; } to { opacity: 1; } }

  /* Docs: collapse the right "On this page" column when a page has no headings */
  @media (min-width: 961px) { .docs-shell.no-toc { grid-template-columns: 240px minmax(0, 1fr); } }
  .docs-shell.no-toc .docs-toc { display: none; }

  /* ---- 404 ---- */
  .notfound { padding: 96px 0; }
  .notfound h1 {
    margin: 0; font-size: clamp(56px, 9vw, 96px); font-weight: 600; line-height: 1;
    letter-spacing: -0.03em; font-variant-numeric: tabular-nums;
  }
  .notfound p { margin: 16px 0 32px; color: var(--muted); max-width: 52ch; }

`.trim()

const THEME_SCRIPT = `(function(){
  var theme = 'dark';
  try { if (localStorage.getItem('nifra-theme') === 'light') theme = 'light'; } catch {}
  document.documentElement.setAttribute('data-theme', theme);
})();
document.addEventListener('click',function(e){var b=e.target.closest&&e.target.closest('#theme-toggle');if(!b)return;var n=document.documentElement.getAttribute('data-theme')==='dark'?'light':'dark';document.documentElement.setAttribute('data-theme',n);try{localStorage.setItem('nifra-theme',n);}catch(e){}});`

// The playground embed (/play?embed=1 inside the home page's <iframe>), same origin both ways.
// In the frame: mark the document before it paints (no chrome flash) and report its height. In the
// host: size the frame to that height. Both: follow a theme change made in the other document.
const EMBED_SCRIPT = `(function(){var d=document.documentElement;
if(location.pathname.indexOf('/play')===0&&location.search.indexOf('embed')>0){d.classList.add('play-embed');
if(parent!==window&&'ResizeObserver' in window)document.addEventListener('DOMContentLoaded',function(){var m=document.querySelector('main');if(!m)return;new ResizeObserver(function(){parent.postMessage({nifraPlayHeight:m.offsetHeight},location.origin);}).observe(m);});}
addEventListener('message',function(e){var f=document.querySelector('.home-play iframe');if(!f||e.origin!==location.origin||e.source!==f.contentWindow||!e.data||typeof e.data.nifraPlayHeight!=='number')return;f.style.height=Math.ceil(e.data.nifraPlayHeight)+'px';});
addEventListener('storage',function(e){if(e.key==='nifra-theme'&&e.newValue)d.setAttribute('data-theme',e.newValue);});})();`

const COPY_SCRIPT = `document.addEventListener('DOMContentLoaded', function(){
  document.querySelectorAll('.code-window-header').forEach(function(header){
    var code = header.parentElement.querySelector('pre code');
    if (!code) return;
    var button = document.createElement('button');
    button.className = 'code-copy-btn';
    button.type = 'button';
    button.setAttribute('aria-live', 'polite');
    button.textContent = 'Copy code';
    var timer;
    button.addEventListener('click', async function(){
      try {
        await navigator.clipboard.writeText(code.textContent);
        button.textContent = 'Copied';
        button.dataset.copied = 'true';
      } catch {
        delete button.dataset.copied;
        button.textContent = 'Copy unavailable';
      }
      clearTimeout(timer);
      timer = setTimeout(function(){
        delete button.dataset.copied;
        button.textContent = 'Copy code';
      }, 2000);
    });
    header.appendChild(button);
  });
});`

export default function Layout(props: { children?: ReactNode }) {
  return (
    <div id="app">
      {/* biome-ignore lint/security/noDangerouslySetInnerHtml: trusted, static, build-time theme bootstrap. */}
      <script dangerouslySetInnerHTML={{ __html: `${THEME_SCRIPT}\n${EMBED_SCRIPT}` }} />
      <style>{`${fonts.css}\n${css}\n${effectStyles}`}</style>
      <div className="site-atmosphere" aria-hidden="true" />
      <header className="site">
        <div className="wrap">
          <a href={href({ to: "/" })} className="logo" aria-label="Nifra home" rel="external">
            <img className="logo-mark" src="/assets/logo-mark.png" alt="" width={42} height={42} />
            Nifra
          </a>
          <nav className="top" aria-label="Primary navigation">
            <div className="nav-links" id="nav-links" popover="auto">
              <NavLink end to={href({ to: "/docs" })}>
                Docs
              </NavLink>
              <NavLink to={href({ to: "/play" })}>Playground</NavLink>
              <NavLink to={href({ to: "/frameworks" })}>Frameworks</NavLink>
              <NavLink to={href({ to: "/benchmarks" })}>Benchmarks</NavLink>
              <NavLink to={href({ to: "/blog" })}>Blog</NavLink>
              <NavLink to={href({ to: "/docs/security" })}>Security</NavLink>
              <a
                className="icon-link"
                href="https://github.com/nifrajs/nifra"
                target="_blank"
                rel="noopener noreferrer"
                aria-label="Nifra on GitHub"
              >
                <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                  <path d="M12 .5A11.5 11.5 0 0 0 .5 12a11.5 11.5 0 0 0 7.86 10.92c.58.1.79-.25.79-.56v-2c-3.2.7-3.88-1.37-3.88-1.37-.53-1.34-1.3-1.7-1.3-1.7-1.06-.72.08-.71.08-.71 1.17.08 1.79 1.2 1.79 1.2 1.04 1.79 2.73 1.27 3.4.97.1-.76.41-1.27.74-1.56-2.56-.29-5.26-1.28-5.26-5.7 0-1.26.45-2.29 1.19-3.1-.12-.29-.52-1.46.11-3.05 0 0 .97-.31 3.18 1.18a11 11 0 0 1 5.8 0c2.2-1.49 3.17-1.18 3.17-1.18.63 1.59.23 2.76.11 3.05.74.81 1.19 1.84 1.19 3.1 0 4.43-2.7 5.41-5.27 5.69.42.36.8 1.08.8 2.18v3.23c0 .31.21.67.8.56A11.5 11.5 0 0 0 23.5 12 11.5 11.5 0 0 0 12 .5z" />
                </svg>
                GitHub
              </a>
            </div>
            <button
              id="theme-toggle"
              className="theme-toggle"
              type="button"
              aria-label="Toggle dark mode"
            >
              <svg
                className="sun"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                aria-hidden="true"
              >
                <circle cx="12" cy="12" r="4" />
                <path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
              </svg>
              <svg
                className="moon"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z" />
              </svg>
            </button>
            <button
              className="nav-menu"
              type="button"
              popoverTarget="nav-links"
              aria-controls="nav-links"
              aria-label="Menu"
            >
              <svg
                className="menu-open"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                aria-hidden="true"
              >
                <path d="M4 7h16M4 12h16M4 17h16" />
              </svg>
              <svg
                className="menu-close"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                aria-hidden="true"
              >
                <path d="M6 6l12 12M18 6L6 18" />
              </svg>
            </button>
          </nav>
        </div>
      </header>
      <main className="wrap">{props.children}</main>
      <footer className="site">
        <div className="wrap">
          <div className="foot-brand">
            <a className="logo" href={href({ to: "/" })} aria-label="Nifra home" rel="external">
              <img
                className="logo-mark"
                src="/assets/logo-mark.png"
                alt=""
                width={42}
                height={42}
              />
              Nifra
            </a>
            <p>Built with Nifra and served on Cloudflare Pages.</p>
          </div>
          <nav className="foot-links" aria-label="Framework">
            <h2>Framework</h2>
            <a href={href({ to: "/docs" })}>Documentation</a>
            <a href={href({ to: "/play" })}>Playground</a>
            <a href={href({ to: "/frameworks" })}>Frameworks</a>
            <a href={href({ to: "/benchmarks" })}>Benchmarks</a>
          </nav>
          <nav className="foot-links" aria-label="Resources">
            <h2>Resources</h2>
            <a href={href({ to: "/blog" })}>Blog</a>
            <a href={href({ to: "/compare" })}>Compare</a>
            <a href={href({ to: "/docs/security" })}>Security</a>
            <a href={rawHref("/agents.md")}>Agents</a>
          </nav>
          <nav className="foot-links" aria-label="Project">
            <h2>Project</h2>
            <a href={href({ to: "/about" })}>About</a>
            <a href={href({ to: "/contact" })}>Contact</a>
            <a href="https://github.com/nifrajs/nifra" target="_blank" rel="noopener noreferrer">
              GitHub
            </a>
            <a href="https://www.npmjs.com/package/nifra" target="_blank" rel="noopener noreferrer">
              npm
            </a>
          </nav>
          <div className="foot-legal">
            <span>Released under the MIT license</span>
            <a href={href({ to: "/privacy" })}>Privacy</a>
            <a href={href({ to: "/terms" })}>Terms</a>
          </div>
        </div>
      </footer>

      {/* biome-ignore lint/security/noDangerouslySetInnerHtml: registers after the docs layout decorates MDX code blocks. */}
      <script dangerouslySetInnerHTML={{ __html: COPY_SCRIPT }} />
      <script type="module" src="/assets/nifra-bot.client.js?v=7" />
    </div>
  )
}
