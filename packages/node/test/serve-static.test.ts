import { afterAll, afterEach, beforeAll, describe, expect, setSystemTime, test } from "bun:test"
import { createHash } from "node:crypto"
import {
  mkdir,
  mkdtemp,
  open,
  rename,
  rm,
  stat,
  symlink,
  utimes,
  writeFile,
} from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { brotliCompressSync, gzipSync } from "node:zlib"
import { server } from "@nifrajs/core"
import {
  HASHED_FILES_EXPECTED,
  HASHED_FILES_REFUSAL,
  hashedFilesAnswers,
  hashedFilesRefusals,
  STATIC_MOUNT_CASES,
  STATIC_MOUNTS_APP,
  staticMountAnswer,
  staticMounts,
} from "../../core/test/static-mounts.ts"
import { type NodeServer, type ServeStaticOptions, serve, serveStatic } from "../src/index.ts"

let dir = ""
let running: NodeServer | undefined

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "nifra-static-"))
  await writeFile(join(dir, "app.js"), "console.log('hi')")
  await writeFile(join(dir, "style.css"), "body{}")
  await writeFile(join(dir, "large.txt"), "x".repeat(256 * 1024))
  await writeFile(join(dir, "logo..png"), "dotdot")
  await writeFile(join(dir, ".env"), "SECRET=hunter2")
  await mkdir(join(dir, ".git"))
  await writeFile(join(dir, ".git", "config"), "[core]")
  await mkdir(join(dir, ".hidden"))
  await writeFile(join(dir, ".hidden", "app.js"), "hidden")
})
afterEach(async () => {
  await running?.stop({ drainMs: 0 })
  running = undefined
})
afterAll(async () => {
  await rm(dir, { recursive: true, force: true })
})

const app = server().get("/", () => ({ page: true }))

const tagOf = (text: string) =>
  `"${createHash("sha256").update(text).digest("base64url").slice(0, 22)}"`

async function startWithStatic(
  prefix?: string,
  extra?: Partial<ServeStaticOptions>,
): Promise<string> {
  running = await serve(app, {
    hostname: "127.0.0.1",
    port: 0,
    static: serveStatic({ dir, ...(prefix ? { prefix } : {}), ...extra }),
  })
  return `http://127.0.0.1:${running.port}`
}

test("serves a static file with content-type + immutable cache", async () => {
  const base = await startWithStatic()
  const res = await fetch(`${base}/assets/app.js`)
  expect(res.status).toBe(200)
  expect(res.headers.get("content-type")).toBe("text/javascript; charset=utf-8")
  expect(res.headers.get("cache-control")).toBe("public, max-age=31536000, immutable")
  expect(await res.text()).toBe("console.log('hi')")
})

test("hashedFiles narrows immutable caching to the listed files", async () => {
  const base = await startWithStatic(undefined, { hashedFiles: ["/assets/app.js"] })
  const hashed = await fetch(`${base}/assets/app.js`)
  expect(hashed.headers.get("cache-control")).toBe("public, max-age=31536000, immutable")
  await hashed.text()
  const unhashed = await fetch(`${base}/assets/style.css`)
  expect(unhashed.status).toBe(200)
  expect(unhashed.headers.get("cache-control")).toBeNull()
  expect(unhashed.headers.get("etag")).not.toBeNull()
  await unhashed.text()
})

test("negotiates generated static variants and uses the original for byte ranges", async () => {
  const path = "/assets/prepacked.js"
  const script = "console.log('static asset')"
  await writeFile(join(dir, "prepacked.js"), script)
  await writeFile(join(dir, "prepacked.js.nifra-br"), brotliCompressSync(script))
  await writeFile(join(dir, "prepacked.js.nifra-gzip"), gzipSync(script))
  const base = await startWithStatic(undefined, {
    hashedFiles: [path],
    precompressed: { br: [path], gzip: [path] },
  })
  const brotli = await fetch(base + path, { headers: { "accept-encoding": "*;q=1, gzip;q=0" } })
  expect(brotli.headers.get("content-encoding")).toBe("br")
  expect(brotli.headers.get("vary")).toBe("Accept-Encoding")
  expect(await brotli.text()).toBe(script)

  const gzip = await fetch(base + path, { headers: { "accept-encoding": "br;q=bogus, gzip;q=1" } })
  expect(gzip.headers.get("content-encoding")).toBe("gzip")
  expect(gzip.headers.get("etag")).not.toBe(brotli.headers.get("etag"))
  expect(await gzip.text()).toBe(script)

  const range = await fetch(base + path, {
    headers: { "accept-encoding": "br", range: "bytes=0-6" },
  })
  expect(range.status).toBe(206)
  expect(range.headers.get("content-encoding")).toBeNull()
  expect(await range.text()).toBe("console")

  expect((await fetch(base + path + "%2Enifra-br")).status).toBe(404)

  await running?.stop({ drainMs: 0 })
  const varied = await startWithStatic(undefined, {
    hashedFiles: [path],
    precompressed: { br: [path], gzip: [path] },
    headers: { Vary: "Origin" },
  })
  const representation = await fetch(varied + path, { headers: { "accept-encoding": "br" } })
  expect(representation.headers.get("vary")).toBe("Origin, Accept-Encoding")
  expect(await representation.text()).toBe(script)
})

test("hashedFiles matches the served URL path, including a custom prefix", async () => {
  const base = await startWithStatic("/static/", { hashedFiles: new Set(["/static/app.js"]) })
  const listed = await fetch(`${base}/static/app.js?v=1`)
  expect(listed.headers.get("cache-control")).toBe("public, max-age=31536000, immutable")
  await listed.text()
  const other = await fetch(`${base}/static/style.css`)
  expect(other.headers.get("cache-control")).toBeNull()
  await other.text()
})

test("revalidation answers 304 from If-None-Match or If-Modified-Since", async () => {
  const base = await startWithStatic()
  const first = await fetch(`${base}/assets/app.js`)
  const etag = first.headers.get("etag")
  const lastModified = first.headers.get("last-modified")
  expect(etag).toBe(tagOf("console.log('hi')"))
  expect(lastModified).not.toBeNull()
  expect(first.headers.get("accept-ranges")).toBe("bytes")
  await first.arrayBuffer()

  const byEtag = await fetch(`${base}/assets/app.js`, {
    headers: { "if-none-match": `"stale", W/${etag}` },
  })
  expect(byEtag.status).toBe(304)
  expect(byEtag.headers.get("etag")).toBe(etag)
  expect(await byEtag.text()).toBe("")

  const byDate = await fetch(`${base}/assets/app.js`, {
    headers: { "if-modified-since": lastModified ?? "" },
  })
  expect(byDate.status).toBe(304)

  // If-None-Match wins: a mismatched tag sends the file even with a current If-Modified-Since.
  const changed = await fetch(`${base}/assets/app.js`, {
    headers: { "if-none-match": '"other"', "if-modified-since": lastModified ?? "" },
  })
  expect(changed.status).toBe(200)
  expect(await changed.text()).toBe("console.log('hi')")

  const older = await fetch(`${base}/assets/app.js`, {
    headers: { "if-modified-since": new Date(0).toUTCString() },
  })
  expect(older.status).toBe(200)
  await older.arrayBuffer()
})

test("custom validator headers drive revalidation and ranges", async () => {
  const lastModified = "Wed, 01 Jan 2020 00:00:00 GMT"
  const base = await startWithStatic(undefined, {
    // Header names are case-insensitive; these common canonical spellings must override defaults.
    headers: { ETag: '"custom"', "Last-Modified": lastModified },
  })
  const first = await fetch(`${base}/assets/app.js`)
  expect(first.headers.get("etag")).toBe('"custom"')
  expect(first.headers.get("last-modified")).toBe(lastModified)
  await first.arrayBuffer()

  const byTag = await fetch(`${base}/assets/app.js`, {
    headers: { "if-none-match": 'W/"custom"' },
  })
  expect(byTag.status).toBe(304)

  const byDate = await fetch(`${base}/assets/app.js`, {
    headers: { "if-modified-since": lastModified },
  })
  expect(byDate.status).toBe(304)

  const range = await fetch(`${base}/assets/app.js`, {
    headers: { range: "bytes=0-6", "if-range": '"custom"' },
  })
  expect(range.status).toBe(206)
  expect(await range.text()).toBe("console")

  // With a strong tag to resume by, a date does not stand in for it.
  const byDateRange = await fetch(`${base}/assets/app.js`, {
    headers: { range: "bytes=0-6", "if-range": lastModified },
  })
  expect(byDateRange.status).toBe(200)
  expect(await byDateRange.text()).toBe("console.log('hi')")
})

test("a custom date with a weak custom tag resumes by that exact date", async () => {
  const lastModified = "Wed, 01 Jan 2020 00:00:00 GMT"
  const base = await startWithStatic(undefined, {
    headers: { ETag: 'W/"custom"', "Last-Modified": lastModified },
  })
  const range = await fetch(`${base}/assets/app.js`, {
    headers: { range: "bytes=0-6", "if-range": lastModified },
  })
  expect(range.status).toBe(206)
  expect(await range.text()).toBe("console")

  // A date If-Range is an exact match, not a freshness check: a later date is a different validator.
  const later = await fetch(`${base}/assets/app.js`, {
    headers: { range: "bytes=0-6", "if-range": "Thu, 02 Jan 2020 00:00:00 GMT" },
  })
  expect(later.status).toBe(200)
  expect(await later.text()).toBe("console.log('hi')")
})

test("a weak custom ETag revalidates but never satisfies If-Range", async () => {
  const base = await startWithStatic(undefined, { headers: { ETag: 'W/"custom"' } })
  const revalidated = await fetch(`${base}/assets/app.js`, {
    headers: { "if-none-match": '"custom"' },
  })
  expect(revalidated.status).toBe(304)

  const ranged = await fetch(`${base}/assets/app.js`, {
    headers: { range: "bytes=0-6", "if-range": 'W/"custom"' },
  })
  expect(ranged.status).toBe(200)
  expect(await ranged.text()).toBe("console.log('hi')")
})

test("custom validators still apply to a file with no usable modification time", async () => {
  const path = join(dir, "undated.txt")
  await writeFile(path, "first")
  await utimes(path, 0, 0)
  const lastModified = "Wed, 01 Jan 2020 00:00:00 GMT"
  const base = await startWithStatic(undefined, {
    headers: { ETag: '"custom"', "Last-Modified": lastModified },
  })
  const conditions: Record<string, string>[] = [
    { "if-none-match": 'W/"custom"' },
    { "if-modified-since": lastModified },
  ]
  for (const headers of conditions) {
    const response = await fetch(`${base}/assets/undated.txt`, { headers })
    expect(response.status).toBe(304)
    expect(response.headers.get("etag")).toBe('"custom"')
    expect(response.headers.get("last-modified")).toBe(lastModified)
    expect(await response.text()).toBe("")
  }
  const response = await fetch(`${base}/assets/undated.txt`, {
    headers: { range: "bytes=1-3", "if-range": '"custom"' },
  })
  expect(response.status).toBe(206)
  expect(await response.text()).toBe("irs")
})

test("byte ranges answer 206, 416, or the whole file", async () => {
  const base = await startWithStatic()
  const get = (range: string, extra: Record<string, string> = {}) =>
    fetch(`${base}/assets/app.js`, { headers: { range, ...extra } }) // body: console.log('hi')

  const head = await get("bytes=0-6")
  expect(head.status).toBe(206)
  expect(head.headers.get("content-range")).toBe("bytes 0-6/17")
  expect(head.headers.get("content-length")).toBe("7")
  expect(await head.text()).toBe("console")

  const open = await get("bytes=12-")
  expect(open.status).toBe(206)
  expect(await open.text()).toBe("'hi')")

  const suffix = await get("bytes=-4")
  expect(suffix.headers.get("content-range")).toBe("bytes 13-16/17")
  expect(await suffix.text()).toBe("hi')")

  const clamped = await get("bytes=12-999")
  expect(clamped.headers.get("content-range")).toBe("bytes 12-16/17")
  await clamped.arrayBuffer()

  const unsatisfiable = await get("bytes=17-")
  expect(unsatisfiable.status).toBe(416)
  expect(unsatisfiable.headers.get("content-range")).toBe("bytes */17")
  await unsatisfiable.arrayBuffer()

  // Parsed by core's parser: an inverted spec selects nothing, and overlapping specs coalesce.
  const inverted = await get("bytes=5-2")
  expect(inverted.status).toBe(416)
  await inverted.arrayBuffer()
  const overlapping = await get("bytes=0-3, 2-6")
  expect(overlapping.headers.get("content-range")).toBe("bytes 0-6/17")
  expect(await overlapping.text()).toBe("console")

  // Disjoint ranges, another unit, and a zero suffix are ignored: the whole file, 200.
  for (const range of ["bytes=0-1,4-5", "items=0-1", "bytes=-0"]) {
    const whole = await get(range)
    expect(whole.status).toBe(200)
    expect(await whole.text()).toBe("console.log('hi')")
  }

  // If-Range: the current validator keeps the range, a stale one gets the whole file.
  const etag = (await fetch(`${base}/assets/app.js`, { method: "HEAD" })).headers.get("etag") ?? ""
  expect((await get("bytes=0-6", { "if-range": etag })).status).toBe(206)
  const stale = await get("bytes=0-6", { "if-range": '"stale"' })
  expect(stale.status).toBe(200)
  expect(await stale.text()).toBe("console.log('hi')")

  // HEAD ignores Range and reports the whole representation.
  const headReq = await fetch(`${base}/assets/app.js`, {
    method: "HEAD",
    headers: { range: "bytes=0-6" },
  })
  expect(headReq.status).toBe(200)
  expect(headReq.headers.get("content-length")).toBe("17")
})

test("infers content-type per extension (css)", async () => {
  const base = await startWithStatic()
  const res = await fetch(`${base}/assets/style.css`)
  expect(res.headers.get("content-type")).toBe("text/css; charset=utf-8")
})

test("a missing file under the prefix is a 404 (not the app's 404 page)", async () => {
  const base = await startWithStatic()
  const res = await fetch(`${base}/assets/missing.js`)
  expect(res.status).toBe(404)
})

test("non-prefix paths fall through to the app (fast path intact)", async () => {
  const base = await startWithStatic()
  const res = await fetch(`${base}/`)
  expect(res.status).toBe(200)
  expect(await res.json()).toEqual({ page: true })
})

test("path traversal out of the served dir is rejected (403)", async () => {
  const base = await startWithStatic()
  // `%2e%2e%2f` = `../` - survives URL normalization, decoded only after the prefix is stripped.
  const res = await fetch(`${base}/assets/%2e%2e%2fsecret.txt`)
  expect(res.status).toBe(403)
})

test("a `..` PATH SEGMENT is rejected, but a filename containing `..` is served", async () => {
  const base = await startWithStatic()
  // Segment forms of traversal that survive client-side URL normalization (an encoded slash keeps
  // the `..` out of the URL parser's dot-segment collapsing) - all rejected before any filesystem
  // access.
  expect((await fetch(`${base}/assets/x%2f..%2fapp.js`)).status).toBe(403)
  expect((await fetch(`${base}/assets/%5c..%5cx`)).status).toBe(403) // backslash separator
  // A legal filename that merely CONTAINS consecutive dots must still serve - the guard is
  // segment-precise, not a substring match.
  const ok = await fetch(`${base}/assets/logo..png`)
  expect(ok.status).toBe(200)
  expect(await ok.text()).toBe("dotdot")
})

test("dotfiles are denied by default with a 404 indistinguishable from a missing file", async () => {
  const base = await startWithStatic()
  const env = await fetch(`${base}/assets/.env`)
  expect(env.status).toBe(404)
  const missing = await fetch(`${base}/assets/nope.env`)
  // Same status AND body as an absent file - probing can't tell "hidden" from "not there".
  expect(await env.text()).toBe(await missing.text())
  expect((await fetch(`${base}/assets/.git/config`)).status).toBe(404)
})

test("a dot-leading segment MID-path is denied too", async () => {
  const base = await startWithStatic()
  expect((await fetch(`${base}/assets/.hidden/app.js`)).status).toBe(404)
})

test("an encoded dot (%2E) is caught after decoding", async () => {
  const base = await startWithStatic()
  expect((await fetch(`${base}/assets/%2Eenv`)).status).toBe(404)
  expect((await fetch(`${base}/assets/%2egit/config`)).status).toBe(404)
})

test("a filename merely CONTAINING a dot still serves (only the leading dot denies)", async () => {
  const base = await startWithStatic()
  expect((await fetch(`${base}/assets/app.js`)).status).toBe(200)
  expect((await fetch(`${base}/assets/logo..png`)).status).toBe(200)
})

test('dotfiles: "allow" opts out', async () => {
  const base = await startWithStatic(undefined, { dotfiles: "allow" })
  const env = await fetch(`${base}/assets/.env`)
  expect(env.status).toBe(200)
  expect(await env.text()).toBe("SECRET=hunter2")
  expect((await fetch(`${base}/assets/.hidden/app.js`)).status).toBe(200)
})

test("HEAD returns headers + content-length, no body", async () => {
  const base = await startWithStatic()
  const res = await fetch(`${base}/assets/app.js`, { method: "HEAD" })
  expect(res.status).toBe(200)
  expect(res.headers.get("content-type")).toBe("text/javascript; charset=utf-8")
  expect(res.headers.get("content-length")).toBe(String("console.log('hi')".length))
  expect(await res.text()).toBe("")
})

test("query strings are ignored when resolving the file", async () => {
  const base = await startWithStatic()
  const res = await fetch(`${base}/assets/app.js?v=abc123`)
  expect(res.status).toBe(200)
})

test("serves large static files with content-length", async () => {
  const base = await startWithStatic()
  const res = await fetch(`${base}/assets/large.txt`)
  expect(res.status).toBe(200)
  expect(res.headers.get("content-length")).toBe(String(256 * 1024))
  expect((await res.text()).length).toBe(256 * 1024)
})

test("content types come from core's shared table", async () => {
  await writeFile(join(dir, "guide.pdf"), "%PDF")
  await writeFile(join(dir, "clip.mp4"), "mp4")
  await writeFile(join(dir, "feed.xml"), "<rss/>")
  const base = await startWithStatic()
  for (const [file, type] of [
    ["guide.pdf", "application/pdf"],
    ["clip.mp4", "video/mp4"],
    ["feed.xml", "application/xml"],
  ] as const) {
    const res = await fetch(`${base}/assets/${file}`)
    expect(res.headers.get("content-type")).toBe(type)
    await res.text()
  }
})

test("files serves only the listed paths; any other path under the prefix runs the app", async () => {
  const base = await startWithStatic("/", { files: ["/app.js"] })
  const listed = await fetch(`${base}/app.js`)
  expect(listed.status).toBe(200)
  expect(await listed.text()).toBe("console.log('hi')")
  // On disk but unlisted: the app answers, so a mount over a folder holding server code exposes none of it.
  const unlisted = await fetch(`${base}/style.css`)
  expect(unlisted.status).toBe(404)
  expect(await unlisted.text()).not.toBe("body{}")
  const page = await fetch(`${base}/`)
  expect(await page.json()).toEqual({ page: true })
})

test("allow passes a refused path to the app without serving it, given the Host and the bare path", async () => {
  const asked: string[] = []
  const base = await startWithStatic(undefined, {
    allow: (host, pathname) => {
      asked.push(`${host} ${pathname}`)
      return host.startsWith("own.test")
    },
  })
  const own = await fetch(`${base}/assets/app.js?v=1`, { headers: { host: "own.test" } })
  expect(own.status).toBe(200)
  expect(await own.text()).toBe("console.log('hi')")
  const other = await fetch(`${base}/assets/app.js`, { headers: { host: "other.test" } })
  expect(other.status).toBe(404)
  expect(await other.text()).not.toBe("console.log('hi')")
  expect(asked).toEqual(["own.test /assets/app.js", "other.test /assets/app.js"])
  // Never consulted outside the mount's prefix.
  expect(await (await fetch(`${base}/`, { headers: { host: "other.test" } })).json()).toEqual({
    page: true,
  })
  expect(asked.length).toBe(2)
})

test("an array of mounts answers from the first one that takes the path", async () => {
  const other = await mkdtemp(join(tmpdir(), "nifra-static-other-"))
  try {
    await writeFile(join(other, "robots.txt"), "User-agent: *")
    running = await serve(app, {
      hostname: "127.0.0.1",
      port: 0,
      static: serveStatic([
        { dir, prefix: "/assets" },
        { dir: other, prefix: "/", files: ["/robots.txt"], immutable: false },
      ]),
    })
    const base = `http://127.0.0.1:${running.port}`
    const asset = await fetch(`${base}/assets/app.js`)
    expect(await asset.text()).toBe("console.log('hi')")
    const robots = await fetch(`${base}/robots.txt`)
    expect(await robots.text()).toBe("User-agent: *")
    expect(robots.headers.get("cache-control")).toBeNull()
    const page = await fetch(`${base}/`)
    expect(await page.json()).toEqual({ page: true })
  } finally {
    await rm(other, { recursive: true, force: true })
  }
})

test("a path a mount's files leaves out passes to the next mount", async () => {
  const other = await mkdtemp(join(tmpdir(), "nifra-static-other-"))
  try {
    await writeFile(join(other, "robots.txt"), "User-agent: *")
    await writeFile(join(other, "app.js"), "unlisted")
    running = await serve(app, {
      hostname: "127.0.0.1",
      port: 0,
      static: serveStatic([
        { dir: other, prefix: "/", files: ["/robots.txt"] },
        { dir, prefix: "/" },
      ]),
    })
    const base = `http://127.0.0.1:${running.port}`
    expect(await (await fetch(`${base}/robots.txt`)).text()).toBe("User-agent: *")
    expect(await (await fetch(`${base}/app.js`)).text()).toBe("console.log('hi')")
  } finally {
    await rm(other, { recursive: true, force: true })
  }
})

test("cacheControl applies to files not served immutable", async () => {
  const base = await startWithStatic(undefined, {
    hashedFiles: ["/assets/app.js"],
    cacheControl: "public, max-age=86400",
  })
  const hashed = await fetch(`${base}/assets/app.js`)
  expect(hashed.headers.get("cache-control")).toBe("public, max-age=31536000, immutable")
  await hashed.text()
  const other = await fetch(`${base}/assets/style.css`)
  expect(other.headers.get("cache-control")).toBe("public, max-age=86400")
  await other.text()
})

test("/.well-known is served by default", async () => {
  await mkdir(join(dir, ".well-known"), { recursive: true })
  await writeFile(join(dir, ".well-known", "security.txt"), "Contact: x")
  const base = await startWithStatic()
  const res = await fetch(`${base}/assets/.well-known/security.txt`)
  expect(res.status).toBe(200)
  expect(await res.text()).toBe("Contact: x")
})

test("a visible name linking to a dotfile inside the root is denied", async () => {
  await symlink(join(dir, ".env"), join(dir, "config.txt"))
  try {
    const denied = await startWithStatic()
    const res = await fetch(`${denied}/assets/config.txt`)
    expect(res.status).toBe(404)
    expect(await res.text()).not.toContain("hunter2")
    await running?.stop({ drainMs: 0 })
    const allowed = await startWithStatic(undefined, { dotfiles: "allow" })
    expect(await (await fetch(`${allowed}/assets/config.txt`)).text()).toBe("SECRET=hunter2")
  } finally {
    await rm(join(dir, "config.txt"), { force: true })
  }
})

test("a link is typed by the file it resolves to, not by its own name", async () => {
  await symlink(join(dir, "style.css"), join(dir, "alias.js"))
  try {
    const base = await startWithStatic()
    const res = await fetch(`${base}/assets/alias.js`)
    expect(res.headers.get("content-type")).toBe("text/css; charset=utf-8")
    expect(await res.text()).toBe("body{}")
  } finally {
    await rm(join(dir, "alias.js"), { force: true })
  }
})

test("a link inside the root that points outside it is a 404, like a missing file", async () => {
  const outside = await mkdtemp(join(tmpdir(), "nifra-static-outside-"))
  await writeFile(join(outside, "secret.txt"), "outside")
  await symlink(join(outside, "secret.txt"), join(dir, "escape.txt"))
  try {
    const base = await startWithStatic()
    const res = await fetch(`${base}/assets/escape.txt`)
    expect(res.status).toBe(404)
    expect(await res.text()).not.toContain("outside")
  } finally {
    await rm(join(dir, "escape.txt"), { force: true })
    await rm(outside, { recursive: true, force: true })
  }
})

test("a file above the buffered size streams with its length, whole and as a range", async () => {
  const size = 256 * 1024 + 1
  await writeFile(join(dir, "stream.bin"), Buffer.alloc(size, 7))
  const base = await startWithStatic()
  const whole = await fetch(`${base}/assets/stream.bin`)
  expect(whole.headers.get("content-length")).toBe(String(size))
  expect(whole.headers.get("etag")).toBeNull()
  expect(whole.headers.get("last-modified")).toBeNull()
  expect((await whole.arrayBuffer()).byteLength).toBe(size)
  const tail = await fetch(`${base}/assets/stream.bin`, { headers: { range: "bytes=1-" } })
  expect(tail.status).toBe(206)
  expect(tail.headers.get("content-length")).toBe(String(size - 1))
  expect((await tail.arrayBuffer()).byteLength).toBe(size - 1)
  const guarded = await fetch(`${base}/assets/stream.bin`, {
    headers: { range: "bytes=1-4", "if-range": tagOf("\u0007".repeat(size)) },
  })
  expect(guarded.status).toBe(200)
  expect((await guarded.arrayBuffer()).byteLength).toBe(size)
})

test("a settled streamed file is dated for revalidation, never for resuming a range", async () => {
  const size = 256 * 1024 + 1
  const path = join(dir, "settled.bin")
  await writeFile(path, Buffer.alloc(size, 9))
  const base = await startWithStatic()
  const fresh = await fetch(`${base}/assets/settled.bin`)
  expect(fresh.headers.get("last-modified")).toBeNull()
  await fresh.arrayBuffer()
  setSystemTime(new Date(Date.now() + 10_000))
  try {
    const settled = await fetch(`${base}/assets/settled.bin`)
    const dated = settled.headers.get("last-modified") ?? ""
    expect([settled.headers.get("etag"), dated]).toEqual([
      null,
      new Date((await stat(path)).mtimeMs).toUTCString(),
    ])
    await settled.arrayBuffer()
    const current = await fetch(`${base}/assets/settled.bin`, {
      headers: { "if-modified-since": dated },
    })
    expect(current.status).toBe(304)
    const resumed = await fetch(`${base}/assets/settled.bin`, {
      headers: { range: "bytes=1-3", "if-range": dated },
    })
    expect([resumed.status, (await resumed.arrayBuffer()).byteLength]).toEqual([200, size])
  } finally {
    setSystemTime()
  }
})

test("only whole snapshots keep a content tag across same-size replacements", async () => {
  // Ten seconds on, the files written here look settled, so their tags are remembered.
  setSystemTime(new Date(Date.now() + 10_000))
  try {
    const base = await startWithStatic()
    for (const [name, body] of [
      ["kept.txt", "first"],
      ["kept.bin", "f".repeat(256 * 1024 + 1)],
    ] as const) {
      const path = join(dir, name)
      await writeFile(path, body)
      await utimes(path, 1, 1)
      const first = await fetch(`${base}/assets/${name}`)
      const etag = first.headers.get("etag") ?? ""
      const tagged = body.length <= 256 * 1024
      expect([etag, await first.text()]).toEqual([tagged ? tagOf(body) : "", body])
      const remembered = await fetch(`${base}/assets/${name}`, {
        headers: { "if-none-match": etag },
      })
      expect(remembered.status).toBe(tagged ? 304 : 200)
      await remembered.arrayBuffer()
      for (const replace of ["in place", "renamed over"]) {
        const next = (replace === "in place" ? "o" : "r").repeat(body.length)
        const target = replace === "in place" ? path : join(dir, `.${name}`)
        await writeFile(target, next)
        await utimes(target, 1, 1)
        if (target !== path) await rename(target, path)
        const replaced = await fetch(`${base}/assets/${name}`, {
          headers: { "if-none-match": etag },
        })
        expect([replace, replaced.status, replaced.headers.get("etag")]).toEqual([
          replace,
          200,
          tagged ? tagOf(next) : null,
        ])
        await replaced.arrayBuffer()
      }
    }
  } finally {
    setSystemTime()
  }
})

/** Counts reads through every `FileHandle` until `restore()`. */
async function countFileReads(): Promise<{ readonly count: () => number; restore(): void }> {
  const probe = await open(import.meta.path)
  const proto = Object.getPrototypeOf(probe)
  await probe.close()
  const read = proto.read
  let reads = 0
  proto.read = function (this: unknown, ...args: unknown[]) {
    reads++
    return read.apply(this, args)
  }
  return {
    count: () => reads,
    restore: () => {
      proto.read = read
    },
  }
}

test("a HEAD or a 304 of a remembered version reads none of the file", async () => {
  // Ten seconds on, the file written here looks settled, so its tag and date are both kept.
  setSystemTime(new Date(Date.now() + 10_000))
  const reads = await countFileReads()
  try {
    const base = await startWithStatic()
    const body = "k".repeat(8 * 1024)
    const path = join(dir, "remembered.txt")
    await writeFile(path, body)
    const url = `${base}/assets/remembered.txt`
    const first = await fetch(url)
    const etag = first.headers.get("etag") ?? ""
    const dated = first.headers.get("last-modified") ?? ""
    expect([etag, await first.text()]).toEqual([tagOf(body), body])
    const before = reads.count()
    const head = await fetch(url, { method: "HEAD" })
    const matched = await fetch(url, { headers: { "if-none-match": etag } })
    const unmodified = await fetch(url, { headers: { "if-modified-since": dated } })
    expect([
      head.status,
      head.headers.get("etag"),
      head.headers.get("content-length"),
      matched.status,
      matched.headers.get("etag"),
      unmodified.status,
      reads.count() - before,
    ]).toEqual([200, etag, String(body.length), 304, etag, 304, 0])
    // Any other request still sends, and so reads, the snapshot it tags.
    const stale = await fetch(url, { headers: { "if-none-match": '"other"' } })
    expect([stale.status, await stale.text()]).toEqual([200, body])
    expect(reads.count()).toBeGreaterThan(before)
  } finally {
    reads.restore()
    setSystemTime()
  }
})

test("serve runs serveStatic's mounts itself and never calls its function", async () => {
  let calls = 0
  const counted = new Proxy(serveStatic({ dir }), {
    apply(target, self, args: [Request]) {
      calls += 1
      return Reflect.apply(target, self, args)
    },
  })
  running = await serve(app, { hostname: "127.0.0.1", port: 0, static: counted })
  const base = `http://127.0.0.1:${running.port}`
  expect(await (await fetch(`${base}/assets/app.js`)).text()).toBe("console.log('hi')")
  expect(await (await fetch(`${base}/`)).json()).toEqual({ page: true })
  expect(calls).toBe(0)
})

test("allow sees the host the app sees, on Node's request and as a Web handler", async () => {
  const seen: string[] = []
  const files = serveStatic({
    dir,
    allow: (host) => {
      seen.push(host)
      return true
    },
  })
  running = await serve(app, {
    hostname: "127.0.0.1",
    port: 0,
    canonicalHost: "canonical.test",
    static: files,
  })
  expect((await fetch(`http://127.0.0.1:${running.port}/assets/app.js`)).status).toBe(200)
  expect((await files(new Request("http://canonical.test/assets/app.js")))?.status).toBe(200)
  expect(seen).toEqual(["canonical.test", "canonical.test"])
})

test("a file that grows after its stat is sent at the stat's length", async () => {
  const size = 2 * 1024 * 1024
  const name = join(dir, "growing.bin")
  await writeFile(name, new Uint8Array(size))
  try {
    const response = await serveStatic({ dir, prefix: "/" })(new Request("http://x/growing.bin"))
    await writeFile(name, new Uint8Array(1024), { flag: "a" })
    expect(response?.headers.get("content-length")).toBe(String(size))
    expect((await response?.arrayBuffer())?.byteLength).toBe(size)
  } finally {
    await rm(name, { force: true })
  }
})

test("hashedFiles marks the files it names immutable, in each form it takes", async () => {
  for (const [form, answers] of Object.entries(await hashedFilesAnswers(serveStatic))) {
    expect([form, answers]).toEqual([form, HASHED_FILES_EXPECTED])
  }
  for (const message of hashedFilesRefusals((options) =>
    Reflect.apply(serveStatic, undefined, [options]),
  )) {
    expect(message).toContain(HASHED_FILES_REFUSAL)
  }
})

test("`static` refuses a mount object and names serveStatic", () => {
  // The shape this adapter took before `static` became a function, which the types now refuse.
  const options = { hostname: "127.0.0.1", port: 0, static: { dir } }
  expect(() => Reflect.apply(serve, undefined, [app, options])).toThrow("serveStatic")
})

test("a `static` function answers before the app, and undefined hands the request on", async () => {
  const seen: string[] = []
  running = await serve(
    server()
      .get("/", () => ({ page: true }))
      .post("/form", () => "posted"),
    {
      hostname: "127.0.0.1",
      port: 0,
      static: (request) => {
        const { pathname } = new URL(request.url)
        seen.push(`${request.method} ${pathname}`)
        if (pathname === "/hello") return new Response("from static")
        if (pathname === "/later") return Promise.resolve(new Response("resolved"))
        return pathname === "/pass" ? Promise.resolve(undefined) : undefined
      },
    },
  )
  const base = `http://127.0.0.1:${running.port}`
  expect(await (await fetch(`${base}/hello`)).text()).toBe("from static")
  expect(await (await fetch(`${base}/later`)).text()).toBe("resolved")
  expect(await (await fetch(`${base}/`)).json()).toEqual({ page: true })
  expect((await fetch(`${base}/pass`)).status).toBe(404)
  const posted = await fetch(`${base}/form`, { method: "POST", body: "a=1" })
  expect(await posted.json()).toBe("posted")
  expect(seen).toEqual(["GET /hello", "GET /later", "GET /", "GET /pass", "POST /form"])
})

test("a `static` function that throws or rejects answers 500 without reaching the app", async () => {
  let reached = 0
  running = await serve(
    server().get("/*", () => {
      reached += 1
      return "app"
    }),
    {
      hostname: "127.0.0.1",
      port: 0,
      static: (request) => {
        if (new URL(request.url).pathname === "/throw") throw new Error("static failed")
        return Promise.reject(new Error("static rejected"))
      },
    },
  )
  const base = `http://127.0.0.1:${running.port}`
  expect((await fetch(`${base}/throw`)).status).toBe(500)
  expect((await fetch(`${base}/reject`)).status).toBe(500)
  expect(reached).toBe(0)
})

test("serveStatic's handler answers a Web request as its mounts do on Node's", async () => {
  const handler = serveStatic({
    dir,
    allow: (host) => host === "files.test",
    headers: { "x-served-by": "mount" },
  })
  const asset = await handler(new Request("http://files.test/assets/app.js"))
  expect(asset?.status).toBe(200)
  expect(await asset?.text()).toBe("console.log('hi')")
  expect(asset?.headers.get("x-served-by")).toBe("mount")
  const head = await handler(new Request("http://files.test/assets/app.js", { method: "HEAD" }))
  expect(head?.status).toBe(200)
  expect(await head?.text()).toBe("")
  const etag = asset?.headers.get("etag") ?? ""
  const cached = await handler(
    new Request("http://files.test/assets/app.js", { headers: { "if-none-match": etag } }),
  )
  expect(cached?.status).toBe(304)
  expect((await handler(new Request("http://files.test/assets/missing.js")))?.status).toBe(404)
  expect(handler(new Request("http://files.test/other"))).toBeUndefined()
  expect(handler(new Request("http://elsewhere.test/assets/app.js"))).toBeUndefined()
  expect(
    handler(new Request("http://files.test/assets/app.js", { method: "POST" })),
  ).toBeUndefined()
})

// Cleanup the temp dir last (afterEach handles servers; this removes the fixture).
test("cleanup", async () => {
  await rm(dir, { recursive: true, force: true })
  expect(true).toBe(true)
})

// Native: serve() runs the mounts on Node's own request. Web: a plain function around the same
// handler, so the mounts answer a Web Request and the app gets one too.
for (const lane of ["native", "web"] as const) {
  describe(`the shared mount matrix, ${lane} lane`, () => {
    let matrix: NodeServer | undefined
    let base = ""
    beforeAll(async () => {
      const handler = serveStatic(staticMounts())
      matrix = await serve(
        server()
          .get("/*", (c) => c.text(STATIC_MOUNTS_APP))
          .post("/*", (c) => c.text(STATIC_MOUNTS_APP)),
        {
          hostname: "127.0.0.1",
          port: 0,
          static: lane === "native" ? handler : (request) => handler(request),
        },
      )
      base = `http://127.0.0.1:${matrix.port}`
    })
    afterAll(async () => {
      await matrix?.stop({ drainMs: 0 })
    })
    for (const [name, path, method, expected] of STATIC_MOUNT_CASES) {
      test(name, async () => {
        expect(await staticMountAnswer(base, path, method, expected)).toEqual(expected)
      })
    }
  })
}
