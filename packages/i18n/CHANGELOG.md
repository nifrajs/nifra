# @nifrajs/i18n

## 5.22.0

No changes in this release.

## 5.21.0

No changes in this release.

## 5.20.0

### Patch Changes

- 797851b: Clear non-test/non-benchmark anti-slop findings across 17 packages and eliminate within-package clones in agent and agent-protocol (no public API behavior changes).

## 5.19.0

### Patch Changes

- a6a912a: Speed up dynamic route lookup (`Router.matchNode` and direct cache state) and zero-parameter native GET/HEAD dispatch on Bun, extract `@nifrajs/web/internal/route-slot-host` so UI adapters do not pull `route-slot-runtime` into apps without `<RouteSlot>`, and remove duplicate `noHelperCopy` helpers.
  
  Query strings with `+` or percent escapes are decoded in place, and urlencoded form bodies use the same
  parser.

## 5.18.1

No changes in this release.

## 5.18.0

### Patch Changes

- c87a1db: Internal cleanup with no behavior change to routes: split the largest CLI modules, build project evidence without temporary spread objects, share the in-memory evidence store with the file store (a `FileEvidenceStore` is now also an `instanceof MemoryEvidenceStore`), and compare duplicate cookie names without slicing each one.

## 5.17.0

No changes in this release.

## 5.16.0

No changes in this release.

## 5.15.1

No changes in this release.

## 5.15.0

No changes in this release.

## 5.14.0

### Patch Changes

- b1ae79d: Copied record, hash, hex and regex-escape helpers and a few chained type assertions are replaced by the shared `@nifrajs/utils` helpers and single assertions. The runtime expressions are the same, so behavior does not change.
- ae57f24: Chained type assertions in the source are replaced by single assertions or typed declarations. The edits are type-only, so behavior does not change.

## 5.13.0

No changes in this release.

## 5.12.1

No changes in this release.

## 5.12.0

No changes in this release.

## 5.11.0

No changes in this release.

## 5.10.0

### Minor Changes

- d2066e0: Add opt-in local `?image` metadata imports and content-hashed build-time responsive variants using the existing injectable image backends. Emit images with client, SSR and static builds, and infer imported dimensions in all five UI adapters. String image URLs retain their existing dimension requirements.
  
  Add explicit static translated-path mappings to i18n routing, with reciprocal URL/SEO helpers, availability-aware redirects and static-path enumeration. These mappings do not implicitly create filesystem route aliases.
  
  Add `vercelRuntime: "node"` for ordinary SSR Vercel builds through both bundlers, using a shared streaming Node request bridge. Vercel Edge remains the default.

### Patch Changes

- 535c4e5: Bound nested percent-decoding when translated pathnames are looked up, and refuse segments nested deeper than three encodings. Publish each development image asset once per build instead of re-verifying earlier ones on every import. Mark ordinary Vercel Node functions as response-streaming.

## 5.9.0

### Patch Changes

- 0445564: Trailing trims, base64 padding strips and a few parsers run in time linear in their input. `parseByteRange` reads the range set after `bytes=` without its two quantifiers trading spaces, the srcset reader in server components, the keep-alive `:has(> ...)` check, the OpenAPI `$defs` reference reader and the build secret scan's credential-URL check no longer backtrack over a long run of one character, and a trailing run of slashes, dashes, commas, semicolons, underscores, newlines or `=` padding is stripped without retrying the run at every position.
- 5bc60b7: `@nifrajs/core` exports `varyOn(value, names)` from its root and `/server`: the `Vary` value that names each of `names` once, matched without regard to case, with `Vary: *` returned unchanged. The i18n `localeDetector()` and the middleware `language()` plugin set their `Vary` with it.
  
  `@nifrajs/agent` exports `parseAgentResume(raw)`, which reads a turn's `resume` (`{ continuation, approval? }`) from an untrusted value and returns `undefined` for anything else. The agent mount, A2A and AG-UI transports all parse a resume with it, so a continuation is accepted on the same terms whichever protocol carries it.
  
  `etag()` and `prettyJson()` release the upstream body's reader lock once a replayed body ends, fails, or is cancelled, as `cache()` already did.

## 5.8.0

No changes in this release.

## 5.7.0

No changes in this release.

## 5.6.0

No changes in this release.

## 5.5.1

No changes in this release.

## 5.5.0

No changes in this release.

## 5.4.0

No changes in this release.

## 5.3.0

### Patch Changes

- bbbb430: `resolveLocale` and `negotiateLocale` match `Accept-Language` in one pass with a map lookup per range, choosing the same locale as before. A 16 KB header of 1,333 ranges against 40 locales took 6.8 ms per request, because every range was sorted and compared with every locale. It now takes 0.27 ms. A normal header takes 6 us instead of 12 us.

## 5.2.1

No changes in this release.

## 5.2.0

### Minor Changes

- 281a48e: Copy tables: `defineCopy(locales)` from `@nifrajs/i18n/copy` keeps a page's text and its translations beside the code that shows it, as `copy({ en: "Bicycle", hi: "साइकिल" })` or `copy.id("shop.title", {...})`. The default locale's value is required, a locale the registry does not declare is a type error, and every other value has the default's shape (a list its length, a block its keys); values are data, never functions. `copy.pick(table, locale)` falls back along `locales.chain()` and fires `onMissing` once per table and locale; `copy.format(table, locale, vars)` runs the ICU engine `t()` uses. `@nifrajs/i18n/extract` reads tables out of source with the project's TypeScript (follows imports, re-exports and tsconfig `paths`; reads literals and same-module constants, and says why it cannot read anything else), and `tablesToCatalogs()` from `@nifrajs/i18n/check` turns tables into per-locale catalogs for `checkCatalogs`. `Locales` now carries the default locale's key as a second type parameter.
- 1d20d1f: `defineI18nRouting(locales, { pageLocales })` declares, once, the locales each page exists in: a pure function of the path without its locale prefix, returning locale keys, or `undefined` for every served locale. `matchSegment` then answers not-found for a page missing from the locale, `alternates` lists only the page's own locales (a page in one locale, or missing from its own, has no alternates), `localizePathname(path, locale, { fallback: "default" })` returns the default locale's page where the page is missing, and the new `localesOf(path)` names a page's locales, for a prerender's static paths too. A `pageLocales` that throws, or names a locale the registry does not declare, throws instead of serving every locale. `alternates` with an explicit `locales` of one locale now returns no links rather than a lone self-reference.
- 1d20d1f: `checkCatalogs()` catches partly translated text. In a locale that does not write in Latin, `latin-share` reports a message of at least `minWords` (6) words whose share of Latin-script words is above `maxLatinShare` (0.6), with words split by `Intl.Segmenter` so Japanese and Thai count too; `latinWords` lists the brands and units a translation keeps. Each such locale's coverage row carries its `latinShare`, with a warning above `maxLocaleLatinShare` (0.1). `volume` reports a default message of at least `minVolumeGraphemes` (80) graphemes translated to under `minVolumeRatio` (0.32) of its length, a summary rather than a translation; Han scripts are left out of it. `rules` adds an app's own checks, run on every message of every locale and reported as `custom:<code>`, which `ignore` takes. `nifra i18n check` reads these options from the entry's `check` export and shows each locale's Latin share.

### Patch Changes

- 9498cf8: The package ships its `CHANGELOG.md`, so the installed package has the notes for every version, as the GitHub release does. Before, the tarball held only the code, `README.md`, `LICENSE` and `package.json`.
- 5479750: `tablesToCatalogs()` builds every catalog and nested block with a null prototype, so a copy table id segment or a locale key named `__proto__` is an ordinary entry and never reaches `Object.prototype`. The copy scanner substitutes a tsconfig `paths` match into its target as written, so a `$&` in an import path stays literal. `nifra upgrade` prints a linked repository's path with forward slashes on every platform, in the blocker line and in the `cd` command it suggests.

## 5.1.0

No changes in this release.

## 5.0.0

### Patch Changes

- ecd738e: `localizePathname` and `unlocalizePathname` drop tabs and newlines from a path before splitting it, as URL parsing does, so a path such as `/<tab>/evil.example` can no longer come out as one a browser follows to another host.
- 55f4fdb: `localeDetector()` and `language()` add `Vary: Accept-Language` to every response, and `localeDetector()` adds `Cookie` too when it reads a locale cookie, so a shared cache no longer serves one visitor's language to another. An existing `Vary` is extended, never replaced, and `Vary: *` is left alone.
- Updated dependencies [a0a02f4]
- Updated dependencies [0aed425]
- Updated dependencies [eaf030b]
- Updated dependencies [7de0397]
- Updated dependencies [4199ff3]
- Updated dependencies [90d9ee6]
- Updated dependencies [364a234]
- Updated dependencies [c06cba5]
- Updated dependencies [f4d3852]
- Updated dependencies [4a82ae0]
- Updated dependencies [0ff867a]
- Updated dependencies [e7391bf]
- Updated dependencies [0b80a59]
- Updated dependencies [c64db12]
- Updated dependencies [3753104]
- Updated dependencies [4b3b1fa]
- Updated dependencies [3562557]
- Updated dependencies [53087f3]
- Updated dependencies [2def6c7]
- Updated dependencies [b5b5bc3]
- Updated dependencies [22e1777]
- Updated dependencies [3a483cd]
- Updated dependencies [35f52c7]
- Updated dependencies [343cb81]
- Updated dependencies [d91fd44]
- Updated dependencies [b13e071]
- Updated dependencies [077657f]
- Updated dependencies [a5963cb]
- Updated dependencies [05aac0e]
- Updated dependencies [1a6616f]
- Updated dependencies [7775c2b]
- Updated dependencies [846e2f6]
- Updated dependencies [aadd9fc]
- Updated dependencies [ea16748]
- Updated dependencies [fc0284a]
- Updated dependencies [5b22f4d]
- Updated dependencies [1b94593]
- Updated dependencies [9f58295]
- Updated dependencies [b9608ac]
- Updated dependencies [7a165de]
- Updated dependencies [4064f36]
- Updated dependencies [48aad8c]
- Updated dependencies [41050ed]
- Updated dependencies [fc837cb]
- Updated dependencies [b80ce77]
- Updated dependencies [9b1acc9]
- Updated dependencies [740109f]
- Updated dependencies [e0a25fe]
- Updated dependencies [3630b6e]
- Updated dependencies [1290c6d]
- Updated dependencies [d0a7d58]
  - @nifrajs/core@5.0.0

## 4.0.2

## 4.0.1

## 4.0.0

### Minor Changes

- 772249a: feat(i18n): catalog checks - `checkCatalogs()` and `nifra i18n check`

  `checkCatalogs({ locales, catalogs, ignore })` from the new `@nifrajs/i18n/check` entry checks every
  catalog in a locale registry the way `t()` reads it: coverage per locale (counting messages inherited
  through `chain()`), missing keys and keys the default catalog does not have, ICU syntax,
  placeholder and rich-tag parity with the default message, a missing `other` case, plural categories
  the locale's grammar uses that a message never states, script purity (letters outside
  `Intl.Locale(tag).maximize().script`, and, as a warning, words mixing Latin with it), and messages identical to the
  default in another language. It returns findings with a severity (`error`, `warning`, `info`) and a
  per-locale coverage table; `ignore` skips keys per check.

  `nifra i18n check [entry]` imports the module exporting `locales` and `catalogs` (the first
  `i18n.ts` in the project root, `lib/`, `src/`, `src/lib/` or `app/` by default; catalogs may be
  lazy loaders such as `() => import("./fr.json")`) and prints the report. It exits 1 on an error, and
  with `--strict` on a warning; `--json` prints the result.

- f70f99b: feat(i18n): selectordinal, fallback catalogs, typed nested catalogs and the locale cookie

  The formatter supports `selectordinal` (`{n, selectordinal, one {#st} two {#nd} few {#rd} other {#th}}`).
  Inside a `plural` or `selectordinal` case, `#` is now the number in the locale's own format
  (`1,000 items`, `1.000 Artikel`) instead of its plain digits - the output changes for counts of 1,000
  and more and for fractions.

  `createFormatter(locale, messages, options)` takes `fallback` catalogs, tried in order for a key the
  catalog lacks (`locales.chain()` gives the order); `onMissing(key, locale)`, called once per key when
  no catalog has it; and `timeZone` and `numberingSystem` defaults for `d()`, `n()` and `#`. An invalid
  locale, time zone or numbering system throws at creation. Formatters are cached per catalog and
  options, with bounded caches, so per-request values cannot grow memory.

  Catalogs may nest: values are messages, lists or blocks, read with dotted keys (`t("home.title")`); a
  flat key that contains a dot is found first, so flat catalogs work unchanged. `get(key)` returns a list
  or block whole. Lookups read own properties only, and an argument named like an `Object.prototype`
  member renders empty unless passed. Declaring `interface Register { messages: typeof en }` on
  `@nifrajs/i18n` types every `t()` and `get()` key, and other locales' catalogs (`Translation`,
  `PartialMessages`) against that shape.

  `localeCookie(name, locale, { maxAge })` returns the `document.cookie` string for a language switcher,
  byte-identical to the `Set-Cookie` `localeDetector({ persist: true })` writes.

  Every adapter's `<I18nProvider>` takes `fallback`, `onMissing`, `timeZone` and `numberingSystem`, and
  its `messages` prop is checked against the registered catalog type.

- 49f106f: feat(i18n): rich text from catalog messages without HTML

  `rich(formatter, key, tags, vars)` from the new `@nifrajs/i18n/rich` entry formats a message like
  `t()` and turns its `<name>…</name>` and `<name/>` tags into calls to `tags[name]`, returning the
  message as text and whatever the handlers returned. Tags are bare names (no attributes); a tag
  without an own handler keeps its content as text, an unclosed or stray marker stays literal, and
  interpolated values and `#` are never read for tags. `renderRich(renderer, ...)` is the same for a
  UI framework.

  React, Preact, Solid and Vue export `rich(t, key, tags, vars)` from `/i18n`, returning one node
  (each handler receives its tag's content as one node, and `<br/>` renders a `<br>` unless `br` is
  given). Svelte exports `<Rich key tags vars>`, which takes one snippet per tag, and `rich()` for the
  parts array. `t()` is unchanged.

- 4936309: feat(i18n): one locale registry and locale-prefixed routing; feat(web): PWA manifest builder

  `defineLocales()` declares each locale once - URL segment, BCP-47 tag for `Intl`, `hreflang` value,
  writing direction and native name, each defaulted from the segment - and marks unfinished
  translations `draft`. It validates tags, segments and `hreflang` uniqueness at definition and gives
  `served`, `get()`, a catalog fallback `chain()` (`fr-CA` → `fr` → default) and `documentMeta()` for a
  route's `<html lang>`/`<html dir>`. `localeDirection()` derives the direction from an explicit
  script, a right-to-left language, or the runtime's likely script.

  `@nifrajs/i18n/routing` adds `defineI18nRouting(locales)` - the URL half of i18n next to
  `negotiateLocale`'s detection half. Pure and dependency-free: prefix, strip and read locale prefixes
  (served locales only, case-insensitive, so `/frank` never reads as French and a draft's prefix is an
  ordinary segment); `alternates(path, { origin?, locales? })` returns the page's canonical URL and its
  `hreflang` links - absolute or root-relative, limited to the locales the page exists in, listed in
  registry order so every page of a cluster agrees, with `x-default` when the default is listed; and
  `matchSegment()` checks a `[lang]` route segment for a route `middleware` guard, answering not-found for
  an unknown or draft value and a redirect for the default's prefix or a wrong case. No path it builds
  can start with `//` or `/\`. No regex runs on request input.

  `@nifrajs/web/pwa-manifest` adds `pwaManifest()` - the declarative PWA half next to the
  service-worker generator. Pure builder for `manifest.json` bytes (names, scope defaulted
  from `start_url`, icons/screenshots/shortcuts, colors) with fail-loud validation of spec
  shapes, plus `serializeManifest()` and the `<link rel="manifest">` tag helper.

### Patch Changes

- Updated dependencies [dde125b]
- Updated dependencies [72b62fa]
- Updated dependencies [aa44e93]
- Updated dependencies [4a3ee60]
- Updated dependencies [aad6297]
- Updated dependencies [dad0d41]
- Updated dependencies [538adc2]
- Updated dependencies [f47edd1]
- Updated dependencies [df9530a]
- Updated dependencies [3e6973f]
- Updated dependencies [25e8edf]
- Updated dependencies [2b5e5fc]
- Updated dependencies [3b090de]
- Updated dependencies [da7d792]
- Updated dependencies [612a296]
- Updated dependencies [fb14dfa]
- Updated dependencies [8ae97f6]
- Updated dependencies [4af6f39]
- Updated dependencies [ca8b50d]
- Updated dependencies [b00a889]
- Updated dependencies [b53d64f]
- Updated dependencies [66fd712]
- Updated dependencies [9c3d524]
- Updated dependencies [738e7a1]
- Updated dependencies [4801cac]
- Updated dependencies [1b2d53a]
- Updated dependencies [25fe13d]
- Updated dependencies [0852290]
- Updated dependencies [0589dbe]
- Updated dependencies [2e2d8c0]
- Updated dependencies [856f5ce]
- Updated dependencies [18aa5aa]
- Updated dependencies [cfd86b3]
- Updated dependencies [8ff96c9]
- Updated dependencies [4c46199]
- Updated dependencies [eef4932]
- Updated dependencies [6de8686]
- Updated dependencies [d7892ea]
- Updated dependencies [4936309]
- Updated dependencies [ff5a779]
- Updated dependencies [bbdc5a1]
- Updated dependencies [10bc446]
- Updated dependencies [e8270d9]
- Updated dependencies [ff4a062]
- Updated dependencies [43ba944]
- Updated dependencies [46c741a]
- Updated dependencies [7bfa25e]
- Updated dependencies [4936309]
- Updated dependencies [6e257a6]
- Updated dependencies [4a03d30]
- Updated dependencies [8e30090]
- Updated dependencies [28f3aaf]
- Updated dependencies [6d20355]
- Updated dependencies [6907cbe]
- Updated dependencies [b64c3ee]
- Updated dependencies [bda9637]
- Updated dependencies [81c720e]
- Updated dependencies [ed60b23]
- Updated dependencies [a158b74]
- Updated dependencies [ff25d68]
  - @nifrajs/core@4.0.0

## 3.5.0

## 3.4.0

## 3.3.0

## 3.2.0

## 3.1.0

### Patch Changes

- 1400f6c: Portable response header, body, and raw-response observation is now enabled explicitly with `responseObserver()` from `@nifrajs/core/response-observer`. Official middleware that uses these tiers remains compatible and enables the runtime automatically.

## 3.0.0

### Patch Changes

- Updated dependencies [f3d2a35]
- Updated dependencies [6e43c15]
- Updated dependencies [f0fd370]
- Updated dependencies [86a555b]
- Updated dependencies [8c5f4cf]
- Updated dependencies [f0fd370]
- Updated dependencies [381bbf3]
- Updated dependencies [36801ae]
- Updated dependencies [9acadba]
- Updated dependencies [99fc683]
- Updated dependencies [73d894d]
  - @nifrajs/core@3.0.0

## 2.14.1

## 2.14.0

## 2.13.0

## 2.12.1

## 2.12.0

### Minor Changes

- ceda72d: Locale detection grows an explicit-ask tier and a server plugin.

  - `negotiateLocale()` accepts `queryParam`: a `?lang=fr` link now wins over the cookie and
    `Accept-Language`. The answer is still always drawn from the `locales` allow-list - request input
    is matched, never echoed - and parsing stays split-based and linear.
  - New `resolveLocale()` returns `{ locale, source, cookie }`, reporting which source won and what
    the locale cookie currently resolves to. Both accept a `Request` or a structural
    `{ url?, header, query? }` slice.
  - New `localeDetector()` plugin at `@nifrajs/i18n/detector` (needs the new optional
    `@nifrajs/core` peer; the package root stays dependency-free): derives `c.locale` /
    `c.localeSource`, emits `Content-Language`, and with `persist: true` writes the locale cookie
    only when an explicit `?lang=` choice differs from it - header-derived guesses are never pinned
    and plain responses never grow a `Set-Cookie`, so they stay cacheable.

### Patch Changes

- b5f47c0: `__Secure-` and `__Host-` cookie name prefixes (RFC 6265bis) are now enforced, matched
  case-insensitively the way browsers match them. `serializeCookie` throws on a `Set-Cookie` that
  violates its name's prefix contract - `__Secure-` requires `Secure`; `__Host-` requires `Secure`
  and `Path=/` and forbids `Domain` - instead of emitting a cookie the user agent silently discards.
  `c.set.cookie`'s secure defaults already satisfy both contracts, so prefixed names work with zero
  configuration, and `c.set.deleteCookie` applies `Secure` to the deletion write for a prefixed name
  so the browser accepts the deletion (the failure mode behind Hono's CVE-2026-39410 class: a
  non-conforming deletion leaves the cookie alive after logout). The new `cookieNamePrefix(name)`
  export classifies a name as `"secure"`, `"host"`, or unprefixed. `@nifrajs/i18n`'s `localeDetector`
  applies `Secure` automatically when its persist cookie name carries a prefix.

## 2.11.0

## 2.10.0

## 2.9.1

## 2.9.0

## 2.8.2

## 2.8.1

## 2.8.0

## 2.7.1

## 2.7.0

## 2.6.1

## 2.6.0

## 2.5.0

## 2.4.0

## 2.3.0

## 2.2.0

## 2.1.0

## 2.0.0

## 1.13.0

## 1.12.0

## 1.11.0

## 1.10.0

## 1.9.1

## 1.9.0

## 1.8.0

## 1.7.0

## 1.6.0

## 1.5.0

## 1.4.0

## 1.3.1

## 1.3.0

## 1.2.2

## 1.2.1

## 1.2.0

## 1.1.0

## 1.0.0

## 1.0.0-beta.4

## 1.0.0-beta.3

## 0.1.0-beta.2
