/**
 * Dot segments in a request target, resolved the way a WHATWG URL parser resolves them, and the
 * characters it percent-encodes in a path, encoded.
 *
 * Bun and workerd hand an app a request whose URL is already parsed: a client that sends
 * `/users/../posts`, `/users/%2e%2e/posts` or `/users/..\posts` is asking for `/posts`, and that
 * is the URL the app sees. Node's `IncomingMessage.url` and Deno's `Request.url` carry the target
 * exactly as it was sent. Routing the raw text on those runtimes and the parsed text on the others
 * sends one request to two different handlers - with two different sets of guards - depending on
 * where the app runs. So a raw target is resolved before anything reads it, and every runtime routes
 * the same path. The same goes for a raw `/vault<tag>`: the parsed URL is `/vault%3Ctag%3E`, the
 * path a route registered for that text matches.
 *
 * No imports: `@nifrajs/node` carries a generated copy of this module, since it never depends on
 * core at runtime.
 */

// A path, up to any `?` or `#`, of only the characters the parser keeps as written there - so no
// control, space, `"`, `<`, `>`, `^`, `` ` ``, `{`, `}`, or anything past ASCII.
const KEPT_PATH = /^[!$%&'()*+,\-./0-9:;=@A-Z[\\\]_a-z|~]*(?:$|[?#])/
// A backslash, which a WHATWG parser reads as a `/` in an http(s) path, or a `.` or `..` segment
// (`%2e` counts as a dot, in either case).
const REWRITTEN = /\\|\/(?:\.|%2[eE]){1,2}(?:[/?#]|$)/

/**
 * Whether `target` - an absolute URL or an origin-form `/path?query` - may hold a `.` or `..`
 * segment, raw or percent-encoded, a backslash, or a character a WHATWG parser percent-encodes in a
 * path: what that parser would rewrite. Never false when the path has one. It can be true when only
 * the query looks like one (`?next=/../x`): resolving that target leaves its path and query as they
 * are, apart from the characters a parser always percent-encodes.
 */
export function needsResolving(target: string): boolean {
  // Two passes: one regex for both retried the character class at every offset, and one that repeats
  // a group per segment costs quadratic time on a deep path.
  return !KEPT_PATH.test(target) || REWRITTEN.test(target)
}

/**
 * `target` with its dot segments resolved and its backslashes read as `/`, by the platform's own
 * WHATWG parser. An origin-form target stays origin-form (the fragment, which no client sends,
 * dropped); an absolute URL comes back absolute. The parser also percent-encodes what it always
 * encodes, which is what Bun and workerd deliver for the same request. A target that is neither -
 * `*`, or text no URL parser accepts - comes back as it arrived: there is no path to resolve.
 */
export function resolveDotSegments(target: string): string {
  // Bun, Node and workerd's parsers percent-encode a `^` in a path; Deno's keeps it as written.
  if (target.charCodeAt(0) === 47 /* / */) {
    // Appended to an origin, not resolved against one: `//host/..` must stay a path on this origin.
    const url = new URL(`http://localhost${target}`)
    return url.pathname.replaceAll("^", "%5E") + url.search
  }
  if (!URL.canParse(target)) return target
  const url = new URL(target)
  url.pathname = url.pathname.replaceAll("^", "%5E")
  return url.href
}
