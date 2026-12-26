# @nifrajs/image

## 5.22.0

No changes in this release.

## 5.21.0

No changes in this release.

## 5.20.0

### Patch Changes

- 797851b: Clear non-test/non-benchmark anti-slop findings across 17 packages and eliminate within-package clones in agent and agent-protocol (no public API behavior changes).
- c4eab72: Generate WebSocket contracts, response helpers, and static file handling from the shared sources. The wire format and public API stay unchanged.

## 5.19.0

### Patch Changes

- a6a912a: Speed up dynamic route lookup (`Router.matchNode` and direct cache state) and zero-parameter native GET/HEAD dispatch on Bun, extract `@nifrajs/web/internal/route-slot-host` so UI adapters do not pull `route-slot-runtime` into apps without `<RouteSlot>`, and remove duplicate `noHelperCopy` helpers.
  
  Query strings with `+` or percent escapes are decoded in place, and urlencoded form bodies use the same
  parser.

## 5.18.1

No changes in this release.

## 5.18.0

No changes in this release.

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

### Patch Changes

- d75437b: Harden native query URL parsing and remote image body handling, and reduce repeated query-cache hashing, invalidation, and eviction work.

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
- 0aa10d0: Publish cached and emitted image files atomically, and name the file to delete when one does not match its content hash. Keep animated images as the original instead of failing a build that resizes others. Reuse processed variants across the client and server builds. Keep image files out of the size report and write each emitted file once per build. Open source images through a pinned descriptor. Accept an absolute http(s) `publicPath` and refuse a plugin built for a different one. Answer dev requests outside the image prefix without parsing them.
- e465ed5: Prevent check/use races in build-time and development image output. Create assets with exclusive, no-follow opens; validate and read existing content through the held descriptor; refuse swapped files/directories and bound verification reads. Add deterministic symlink-swap regressions. Fix new-file lint violations and restore imported-image resolver coverage without changing lint or coverage baselines.

## 5.9.0

### Patch Changes

- bc42fd2: The modules a package carries as its own copy of another package's file (the static-file open helper, the agent-file generators, the Node-stream hand-off, and core's helpers inside the Node and Deno adapters) are generated from one source each, under a header naming it. No API or behavior change.
- 0445564: Trailing trims, base64 padding strips and a few parsers run in time linear in their input. `parseByteRange` reads the range set after `bytes=` without its two quantifiers trading spaces, the srcset reader in server components, the keep-alive `:has(> ...)` check, the OpenAPI `$defs` reference reader and the build secret scan's credential-URL check no longer backtrack over a long run of one character, and a trailing run of slashes, dashes, commas, semicolons, underscores, newlines or `=` padding is stripped without retrying the run at every position.
- d6e6617: More helpers that several modules of a package each defined (SHA-256 to hex, the control-character check, code-unit string order, the child-process environment allowlist, realpath with a fallback, the MCP worker's console redirect and reply line) now have one definition per package. No API change. The `git diff` that `@nifrajs/coding-agent` runs now inherits `CI` like its other child processes.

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

- 5b6d3ec: A local source with a hidden name (a segment starting with `.` other than `.well-known`) is 404 `source_not_found`, whether requested directly or through a link to it, as `@nifrajs/web` does for public files. With `root: "./public"`, `src=.env` answered 415 while a missing file answered 404, which told a caller the file existed, and a hidden image such as `.git/x.png` was transformed and served.

## 5.2.1

No changes in this release.

## 5.2.0

### Patch Changes

- 9498cf8: The package ships its `CHANGELOG.md`, so the installed package has the notes for every version, as the GitHub release does. Before, the tarball held only the code, `README.md`, `LICENSE` and `package.json`.

## 5.1.0

No changes in this release.

## 5.0.0

### Minor Changes

- c75818d: `wasmImageBackend` now turns a square JPEG upright by its EXIF orientation. It took any quarter-turn image that decoded to its displayed size as already turned by the codec, which a square always does, so square photos were served sideways. `WasmImageCodecs` takes an `orientsJpeg` flag for a decoder that applies the orientation itself; the backend then leaves its pixels alone.

### Patch Changes

- 05587e0: A remote image source refused before its body is read (an upstream error status or a declared size over `maxSourceBytes`) now has its body cancelled and its fetch aborted, so the upstream exchange ends with the request instead of staying open.
- bf6eeb0: Static files, `public/` files and local image sources refuse a resolved path when any directory along it became a symlink between the containment check and the open. On macOS the open itself refuses such a path; on Linux the opened descriptor's path is checked; elsewhere the opened file must still be the one at the checked path. Before, only a symlink in the last component was refused. A refused `public/` file falls through like a missing one.
- 5a3c27a: On platforms other than macOS and Linux, Windows included, the check that a static, `public/` or local image file is still the file at its resolved path now runs its steps one after another and compares file identities exactly, so a single directory swap during the open cannot pass it. A race-free check does not exist there, because no file API can open a path without following a link in a middle directory; the `@nifrajs/node` README states that a tree a concurrent local writer can change is outside the guarantee on those platforms.

## 4.0.2

## 4.0.1

## 4.0.0

### Minor Changes

- def0172: Images are sized and served the way a viewer displays them, with a JPEG's EXIF orientation applied:

  - `imageDimensions()` and `readImageDimensions()` report a JPEG's displayed size. An `<Image>` of a phone photo stored landscape with orientation 6 now gets portrait `width`/`height`.
  - `sharpImageBackend()` turns the pixels upright before resizing (sharp's `rotate()`), and its probe reports the displayed size. Before, every resized or metadata-stripped photo with an orientation tag came out turned. `SharpLike` now includes `rotate()`.
  - `wasmImageBackend()` turns the decoded pixels upright before resizing and encoding. A codec that already turned a quarter-turn image is left as it is.

### Patch Changes

- fc2f019: `imageDimensions()` sizes a GIF the way browsers draw it: each side is the larger of the logical screen and the first frame. A GIF whose header declares a 1x1 (or 0x0) screen around a 10x20 frame now reports 10x20. When the first frame lies past the bytes read, the logical screen size is returned as before.
- a734fba: `renderOgImage()` and `ogImageResponse()` take CMS-shaped text. Line breaks and tabs are drawn as spaces, an empty optional `description` or `eyebrow` is treated as absent, and text past its limit ends with an ellipsis. Before, each of these threw. A missing title and a control character an SVG cannot hold are still errors.

  A revalidation of an unchanged card is answered `304` from the tag this process last sent for the same SVG and rasterizer, without rasterizing again, as documented.

- 031c33d: fix(runtime): preserve typed-array compatibility across Fetch runtimes and reject invalid request bodies at the runner boundary.

## 3.5.0

### Patch Changes

- d5b7c22: Harden request boundaries, error handling, resource limits, signing, and cross-runtime adapters for safer production releases.

## 3.4.0

## 3.3.0

## 3.2.0

### Patch Changes

- 7551709: Harden runtime boundaries and defaults: clean up subprocess abort listeners, support short Cloudflare
  KV sessions, bound and incrementally sweep the default memory cache, make image reads and cancellation
  safe, emit content-derived image validators, require trusted forwarded hosts, avoid caching dynamic SSR
  metadata, and reject invalid upload or image limits.

## 3.1.0

## 3.0.0

## 2.14.1

## 2.14.0

## 2.13.0

## 2.12.1

## 2.12.0

### Minor Changes

- 2c004ca: The image handler now admits requests before it reads a source, and the queue is bounded. Previously
  the source was fetched and buffered first and only the codec work was limited, so every queued request
  held a full source buffer while it waited - unbounded, since nothing capped the queue. Two lanes
  replace the single semaphore: `sourceConcurrency` (default `concurrency * 2`) admits a request for its
  whole lifetime and bounds live source buffers, and the codec lane is taken only around probe and
  transform, so a slow remote origin can no longer occupy a CPU slot for the length of a network wait.
  Beyond `maxQueue` (default `concurrency * 16`) waiting requests, the handler answers
  `503 image_queue_full` rather than queueing without limit. The memory ceiling is now explicit:
  `sourceConcurrency * maxSourceBytes`, 160 MiB at the defaults.

## 2.11.0

## 2.10.0

### Minor Changes

- 15bffdd: Add request-bound data capability evidence, resumable bounded channel subscriptions, ISR tag
  invalidation for memory and KV stores, and dependency-free Open Graph image responses with an
  optional rasterizer seam.

## 2.9.1

## 2.9.0

## 2.8.2

### Patch Changes

- f7d68e8: Numeric limit options (body/payload byte caps, TTLs, cache sizes, concurrency, ISR revalidate windows) are now validated at construction and throw a `RangeError` on non-finite or out-of-range values instead of silently disabling the bound - a `NaN` cap previously made `size > max` comparisons fail open. JWT `requiredClaims` now checks own properties only, so inherited names like `toString` no longer satisfy a required claim. `@nifrajs/mcp-db` gates multi-statement input with a real tokenizer, bounds `run_query` materialization to `maxRows + 1` via a wrapping subquery, and skips SQLite planner pseudo-nodes when verifying the table allowlist. `nifra scaffold` refuses to write through symlinked route directories.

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
