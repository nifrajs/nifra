/** Styles for `/blog` and the release posts under it, on the tokens the root layout defines. */
export const BLOG_CSS = `
.blog { --font-display: var(--font-body); max-width: 800px; margin: 0 auto; padding: 24px 0 64px; }
.blog .prose { max-width: none; }
.blog-hero { padding: 40px 0 32px; border-bottom: 1px solid var(--line); }
.blog-hero h1 {
  margin: 0 0 12px; font-size: clamp(44px, 7vw, 76px); line-height: 1.04; font-weight: 640;
  letter-spacing: -0.052em; padding-bottom: 0.06em; background: var(--headline); -webkit-background-clip: text; background-clip: text; color: transparent;
}
.blog-hero p { margin: 0; max-width: 60ch; color: var(--muted); font-size: 18px; }
.blog-tabs { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 24px; }
.blog-tabs a {
  padding: 7px 14px; border: 1px solid var(--line-2); border-radius: 999px;
  color: var(--soft); font-size: 13px; font-weight: 600;
}
.blog-tabs a:hover { color: var(--fg); border-color: var(--color-accent); text-decoration: none; }
.blog-tabs a[aria-current="page"] { color: var(--link); background: var(--color-accent-soft); border-color: transparent; }
.blog-section { margin: 40px 0 16px; font-size: 13px; letter-spacing: 0.08em; text-transform: uppercase; color: var(--muted); }
.blog-list { display: grid; gap: 14px; margin: 0; padding: 0; list-style: none; }
.blog .blog-list li { margin: 0; }
.blog-card {
  display: block; padding: 22px 24px; border: 1px solid var(--line); border-radius: var(--radius-lg);
  background: color-mix(in oklch, var(--surface) 82%, transparent);
  box-shadow: var(--shadow), inset 0 1px 0 var(--edge); color: var(--soft);
  transition: border-color 0.18s ease, box-shadow 0.18s ease, transform 0.18s ease;
}
.blog-card:hover {
  color: var(--soft); text-decoration: none; transform: translateY(-2px);
  border-color: color-mix(in oklch, var(--color-accent) 55%, var(--line));
  box-shadow: var(--shadow-lg), var(--glow);
}
.blog-card strong {
  display: block; margin: 6px 0; color: var(--fg); font: 600 21px/1.3 var(--font-display); letter-spacing: -0.015em;
}
.blog-card p { margin: 0; font-size: 14.5px; line-height: 1.65; }
.blog-meta {
  display: flex; flex-wrap: wrap; align-items: center; gap: 8px 14px;
  font-family: var(--font-mono); font-size: 12px; color: var(--muted);
}
/* The newest release leads its list. */
.blog-list.releases li:first-child .blog-card {
  padding: 32px; border-color: color-mix(in oklch, var(--color-accent) 40%, var(--line));
  background: radial-gradient(ellipse 70% 130% at 0% 0%, color-mix(in oklch, var(--color-accent) 18%, transparent), transparent 66%), var(--surface);
  box-shadow: var(--shadow), var(--glow), inset 0 1px 0 var(--edge);
}
.blog-list.releases li:first-child .blog-card strong { font-size: 32px; letter-spacing: -0.035em; }
.blog-pill { padding: 2px 9px; border-radius: 999px; background: var(--color-accent-soft); color: var(--link); }
.release-change {
  margin: 0 0 14px; padding: 18px 22px; border: 1px solid var(--line); border-radius: var(--radius-lg);
  background: color-mix(in oklch, var(--surface) 82%, transparent); min-width: 0; overflow-wrap: anywhere;
}
.blog .release-change p, .blog .release-change li { font-size: 15px; line-height: 1.7; color: var(--soft); }
.release-change > :first-child > :first-child { margin-top: 0; }
.release-change > :first-child > :last-child { margin-bottom: 0; }
.release-change pre {
  padding: 14px 16px; overflow-x: auto; border-radius: var(--radius); background: var(--code-bg);
  color: var(--code-fg); font-size: 13px; line-height: 1.6;
}
.release-change table { display: block; overflow-x: auto; }
.release-packages { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 14px; }
.release-packages span {
  padding: 1px 8px; border: 1px solid var(--line-2); border-radius: 6px;
  font-family: var(--font-mono); font-size: 11.5px; color: var(--muted);
}
.blog-section span { margin-left: 8px; font-weight: 500; letter-spacing: 0; text-transform: none; opacity: .75; }
.blog .release-stats { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 12px; margin: 28px 0 0; padding: 0; list-style: none; }
.blog .release-stats li { margin: 0; }
.release-stats a, .release-stats li > span {
  display: block; height: 100%; padding: 16px 18px; border: 1px solid var(--line); border-radius: var(--radius-lg);
  background: color-mix(in oklch, var(--surface) 82%, transparent); box-shadow: inset 0 1px 0 var(--edge);
  color: var(--muted); font-size: 13px; transition: border-color .2s, transform .2s;
}
.release-stats a:hover { color: var(--soft); text-decoration: none; transform: translateY(-2px); border-color: var(--color-accent); }
.release-stats strong { display: block; color: var(--fg); font: 600 32px/1.15 var(--font-display); letter-spacing: -.04em; }
.release-kind { --kind: var(--color-accent); scroll-margin-top: 92px; }
.release-kind.major { --kind: var(--color-danger); }
.release-kind.patch { --kind: var(--color-ok); }
.blog .release-kind h2 { display: flex; align-items: center; gap: 12px; }
.release-kind h2::before { content: ""; width: 9px; height: 9px; border-radius: 50%; background: var(--kind); box-shadow: 0 0 14px var(--kind); }
.release-kind .release-change { transition: border-color .2s; }
.release-kind .release-change:hover { border-color: color-mix(in oklch, var(--kind) 55%, var(--line)); }
.release-nav { display: flex; justify-content: space-between; gap: 16px; margin-top: 40px; padding-top: 24px; border-top: 1px solid var(--line); }
.release-nav a:last-child { margin-left: auto; }
`.trim()
