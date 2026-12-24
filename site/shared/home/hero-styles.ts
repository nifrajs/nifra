export const heroStyles = `
  :root:has(.home-hero) {
    --font-display: var(--font-body);
    --polar-blue: #3786ff;
    --hero-light: #70baff40;
    --hero-muted: var(--soft);
  }
  :root[data-theme="dark"]:has(.home-hero) {
    --hero-light: #0052d638;
    --hero-muted: #abb6ca;
  }
  #app:has(.home-hero) { background: var(--bg); }
  #app:has(.home-hero) header.site { background: color-mix(in srgb, var(--bg) 91%, transparent); }
  #app:has(.home-hero) .site-atmosphere { display: none; }
  #app:has(.home-hero) .wrap { width: min(86%, 1200px); }
  .home-hero {
    position: relative; display: grid; align-items: center; grid-template-columns: 50% 50%;
    margin-inline: calc(50% - 50vw); overflow: clip;
    padding: clamp(54px, 5.3vw, 84px) calc(50vw - 50%); min-height: min(46vw, 660px);
  }
  .home-hero-copy { position: relative; z-index: 1; }
  .release-link {
    display: inline-flex; align-items: center; padding: 5px 10px 5px 13px;
    font-size: 13px; line-height: 1.5; font-weight: 500; letter-spacing: -.01em;
    color: var(--link); border-radius: 99px; border: 1px solid color-mix(in srgb, var(--polar-blue) 32%, transparent);
    background: color-mix(in srgb, var(--polar-blue) 8%, transparent);
    transition: background .2s;
  }
  .release-link:hover { text-decoration: none; background: color-mix(in srgb, var(--polar-blue) 17%, transparent); }
  .release-note { color: var(--soft); margin: 0 5px 0 12px; padding-left: 12px; border-left: 1px solid var(--line-2); line-height: 1; }
  .release-dot { width: 6px; height: 6px; margin-right: 9px; border-radius: 50%; background: var(--color-accent); box-shadow: 0 0 9px var(--polar-blue); }
  .home-hero h1 {
    margin: 24px 0 0; font-size: clamp(58px, 7.5vw, 104px); letter-spacing: -.056em; word-spacing: .035em;
    line-height: 1.035; font-weight: 640; color: var(--fg);
  }
  .home-hero h1 span { background: var(--headline); background-clip: text; color: transparent; padding: 0 .06em .12em 0; }
  .home-lede {
    margin: 22px 0 0; max-width: 25em; text-wrap: pretty; color: var(--hero-muted);
    font-size: clamp(17px, 1.43vw, 20px); line-height: 1.58; letter-spacing: -.018em;
  }
  .hero-links { display: flex; gap: 14px; margin: 32px 0 11px; }
  .hero-links a {
    display: inline-flex; align-items: center; justify-content: center; gap: 10px;
    color: var(--fg); background: var(--surface); border: 1px solid var(--line-2);
    padding: 0 24px; height: 50px; font-size: 15px; font-weight: 550;
    letter-spacing: -.015em; border-radius: 9px; box-shadow: inset 0 1px 0 var(--edge);
    transition: transform .2s, border-color .2s, filter .2s;
  }
  .hero-links .start {
    background: linear-gradient(165deg, #2475f2, #1259df); color: white;
    border-color: #498ffc; box-shadow: 0 4px 28px #006aff38, inset 0 1px 0 #ffffff45;
  }
  .hero-links a:hover { text-decoration: none; border-color: var(--color-accent); transform: translateY(-2px); filter: brightness(1.12); }
  .hero-links a:active { transform: translateY(1px); }
  .home-hero .install-widget {
    border: none; padding: 0 4px 0 0; background: transparent; color: var(--muted);
    min-width: 0; font-size: 14px; box-shadow: none;
  }
  .home-hero .install-widget:hover { color: var(--fg); }
  .home-hero .prompt { color: var(--link); }
  .home-hero .copy-btn { margin-left: 12px; }
  .crystal {
    position: relative; pointer-events: none; width: 100%; aspect-ratio: 1;
    height: auto; grid-column: 2; grid-row: 1; margin-block: -12%;
  }
  .crystal::before {
    content: ""; position: absolute; inset: -14% -55% -10% -42%;
    background: radial-gradient(ellipse closest-side, var(--hero-light), transparent);
  }
  .field {
    position: absolute; width: 184%; left: -44%; top: -6%; color: var(--polar-blue);
    mask-image: radial-gradient(ellipse, black 32%, transparent 72%);
  }
  .streams { opacity: .3; stroke-width: .7; }
  .signal { stroke-dasharray: 3 560; stroke-width: 2; stroke-linecap: round; filter: drop-shadow(0 0 4px currentColor); }
  .wolf { position: absolute; inset: 4% -2% 0 6%; }
  .wolf img { width: 100%; height: auto; display: block; }
  :root[data-theme="dark"] .wolf { mix-blend-mode: screen; }
  :root:not([data-theme="dark"]) .wolf img {
    filter: url(#crystal-alpha);
  }
  .spark {
    position: absolute; width: 8%; aspect-ratio: 1; border-radius: 50%;
    background: radial-gradient(closest-side, white, #4bbfff88 20%, transparent);
    mix-blend-mode: screen; opacity: .65; transform: translate(-50%,-50%);
    left: 37.8%; top: 27.2%;
  }
  .spark:nth-child(3) { left: 52.7%; top: 43%; animation-delay: -2s; }
  .spark:nth-child(4) { left: 71.5%; top: 29.7%; animation-delay: -4s; }
  .platforms {
    display: flex; gap: 7%; align-items: center; padding: 36px 4%;
    border-block: 1px solid var(--line); position: relative;
  }
  .platforms > span { font: 500 12px var(--font-mono); letter-spacing: .13em; text-transform: uppercase; color: var(--muted); }
  .platforms ul { margin: 0; padding: 0; display: flex; flex: 1; justify-content: space-between; }
  .platforms li {
    display: flex; gap: 10px; align-items: center; font-size: clamp(17px, 1.55vw, 22px);
    font-weight: 600; letter-spacing: -.04em; color: var(--soft);
  }
  .platforms img { width: 1.42em; height: 1.42em; opacity: .84; }
  :root:not([data-theme="dark"]) .platforms img { filter: invert(1); }
  @media (prefers-reduced-motion: no-preference) {
    .home-hero-copy { animation: arrive .65s ease-out; }
    .spark { animation: gleam 6s ease-in-out infinite; }
    .signal { animation: transmit 6s linear infinite; }
    .wolf { animation: float-crystal 8s ease-in-out infinite; }
    .field { transition: transform .8s ease-out; transform: translate(var(--dx, 0),var(--dy, 0)); }
  }
  @keyframes arrive { from { opacity: 0; transform: translateY(12px); } }
  @keyframes gleam { 0%, 40%, 100% { opacity: .05; } 20% { opacity: 1; } }
  @keyframes transmit { to { stroke-dashoffset: -1126; } }
  @keyframes float-crystal { 50% { transform: translateY(-1.6%); } }
  @media (max-width: 1100px) {
    #app:has(.home-hero) .wrap { width: 92%; }
    .platforms { padding: 30px 1%; }
    .home-hero h1 { font-size: 8vw; }
  }
  @media (max-width: 900px) {
    .hero-links a { padding: 0 17px; }
    .platforms { gap: 4%; }
  }
  @media (max-width: 740px) {
    .home-hero { display: flex; flex-direction: column; text-align: center; padding-block: 42px 0; }
    .home-hero-copy { width: 100%; }
    .home-hero h1 { font-size: min(15vw, 84px); margin-top: 22px; }
    .home-lede { margin: 20px auto 0; padding: 0 4px; font-size: 16px; }
    .hero-links { justify-content: center; gap: 10px; margin: 24px 0 6px; }
    .hero-links a { height: 46px; font-size: 14px; gap: 7px; padding: 0 clamp(10px, 4vw, 20px); }
    .home-hero .install-widget { font-size: 13px; }
    .crystal { margin: 4px 0 0; width: min(95%, 410px); }
    .wolf { inset: 3% 0 1% 4%; }
    .platforms { flex-direction: column; gap: 20px; padding: 28px 0; }
    .platforms ul { flex-wrap: wrap; gap: 20px 28px; justify-content: center; }
    .platforms li { gap: 6px; font-size: 16px; }
  }
`
