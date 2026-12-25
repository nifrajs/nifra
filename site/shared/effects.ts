/**
 * Site-wide shimmer and reveal effects, CSS only. `#app` outranks the page styles, which are
 * injected after these. Everything moves only when the visitor has not asked for reduced motion.
 */
export const effectStyles = `
  /* White would wash the letters out on the light page. */
  :root { --shine: rgb(120 186 255 / .95); }
  :root[data-theme="dark"] { --shine: rgb(255 255 255 / .9); }
  @media (prefers-reduced-motion: no-preference) {
    /* A band of light crossing the display gradient, then a rest. */
    #app .home-hero h1 span, #app .blog-hero h1, #app .home-end h2, #app .proof-mults strong {
      background-image: linear-gradient(105deg, transparent 38%, var(--shine) 50%, transparent 62%), var(--headline);
      background-size: 250% 100%, 100% 100%;
      background-repeat: no-repeat;
      -webkit-background-clip: text; background-clip: text; color: transparent;
      animation: shimmer-text 6s ease-in-out infinite;
    }

    /* A glint over the calls to action and the release badge. */
    #app .hero-links .start, #app .button.primary, #app .release-link {
      position: relative; overflow: hidden;
    }
    #app .hero-links .start::after, #app .button.primary::after, #app .release-link::after,
    #app .blog-list.releases li:first-child .blog-card::after {
      content: ""; position: absolute; inset: 0; pointer-events: none;
      background: linear-gradient(105deg, transparent 38%, rgb(255 255 255 / .28) 50%, transparent 62%);
      transform: translateX(-110%); animation: glint 4.5s ease-in-out infinite;
    }

    /* Cards catch the light once when pointed at. */
    #app .blog-card, #app .guide-grid a, #app .mult-item { position: relative; overflow: hidden; }
    #app .blog-card::after, #app .guide-grid a::after, #app .mult-item::after {
      content: ""; position: absolute; inset: 0; pointer-events: none;
      background: linear-gradient(105deg, transparent 38%, color-mix(in srgb, var(--color-accent-2) 16%, transparent) 50%, transparent 62%);
      transform: translateX(-110%);
    }
    #app .blog-card:hover::after, #app .guide-grid a:hover::after, #app .mult-item:hover::after {
      transform: translateX(110%); transition: transform .8s ease;
    }

    /* Our own bar in each chart keeps a slow shine. */
    #app .home-bar[data-you] .home-bar-fill, #app .fw-bar-row.active .fw-bar-fill { position: relative; overflow: hidden; }
    #app .home-bar[data-you] .home-bar-fill::after, #app .fw-bar-row.active .fw-bar-fill::after {
      content: ""; position: absolute; inset: 0;
      background: linear-gradient(105deg, transparent 35%, rgb(255 255 255 / .65) 50%, transparent 65%);
      transform: translateX(-110%); animation: glint 3.6s ease-in-out infinite;
    }

    /* A hairline of light along each section break. */
    #app .home-section { position: relative; }
    #app .home-section::after {
      content: ""; position: absolute; left: 0; right: 0; bottom: -1px; height: 1px; pointer-events: none;
      background: linear-gradient(90deg, transparent, var(--color-accent), transparent) no-repeat;
      background-size: 30% 100%; animation: sweep-line 7s linear infinite;
    }

    @supports (animation-timeline: view()) {
      #app .home-section > *, #app .blog-list li, #app .release-change, #app .guide-grid a {
        animation: reveal linear both; animation-timeline: view(); animation-range: entry 0% entry 140px;
      }
    }
  }
  @keyframes shimmer-text { 0% { background-position: 100% 0, 0 0; } 45%, 100% { background-position: 0% 0, 0 0; } }
  @keyframes glint { 0% { transform: translateX(-110%); } 32%, 100% { transform: translateX(110%); } }
  @keyframes sweep-line { from { background-position: -50% 0; } to { background-position: 150% 0; } }
  @keyframes reveal { from { opacity: 0; translate: 0 22px; } }
`
