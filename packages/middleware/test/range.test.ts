import { describe, expect, test } from "bun:test"
import { parseByteRange, rangeResponse } from "../src/index.ts"

describe("rangeResponse()", () => {
  test("serves a satisfiable byte range", async () => {
    const response = rangeResponse(
      new Request("http://x/file.txt", { headers: { range: "bytes=2-5" } }),
      new TextEncoder().encode("0123456789"),
      { contentType: "text/plain", etag: '"file-v1"' },
    )

    expect(response.status).toBe(206)
    expect(response.headers.get("accept-ranges")).toBe("bytes")
    expect(response.headers.get("content-range")).toBe("bytes 2-5/10")
    expect(response.headers.get("content-length")).toBe("4")
    expect(response.headers.get("etag")).toBe('"file-v1"')
    expect(await response.text()).toBe("2345")
  })

  test("parses open and suffix ranges", () => {
    expect(parseByteRange("bytes=4-", 10)).toEqual({
      kind: "satisfiable",
      ranges: [{ start: 4, end: 9 }],
    })
    expect(parseByteRange("bytes=-3", 10)).toEqual({
      kind: "satisfiable",
      ranges: [{ start: 7, end: 9 }],
    })
    expect(parseByteRange("bytes=not-a-range", 10)).toEqual({ kind: "none" })
  })

  test("ignores oversized range sets before sorting or materializing them", () => {
    const abusive = `bytes=${Array.from({ length: 17 }, (_, index) => `${index}-${index}`).join(",")}`
    expect(parseByteRange(abusive, 100)).toEqual({ kind: "none" })
  })

  test("returns 416 for an unsatisfiable range and 304 for a matching validator", async () => {
    const body = new TextEncoder().encode("0123456789")
    const unsatisfiable = rangeResponse(
      new Request("http://x/file.txt", { headers: { range: "bytes=99-" } }),
      body,
    )
    expect(unsatisfiable.status).toBe(416)
    expect(unsatisfiable.headers.get("content-range")).toBe("bytes */10")
    expect(await unsatisfiable.text()).toBe("")

    const notModified = rangeResponse(
      new Request("http://x/file.txt", { headers: { "if-none-match": '"file-v1"' } }),
      body,
      { etag: '"file-v1"' },
    )
    expect(notModified.status).toBe(304)
    expect(notModified.headers.get("etag")).toBe('"file-v1"')
    expect(await notModified.text()).toBe("")
  })

  test("gives If-None-Match precedence over Last-Modified and falls back to date validation", async () => {
    const modified = new Date("2026-01-01T00:00:00.000Z")
    const staleTag = rangeResponse(
      new Request("http://x/file.txt", {
        headers: { "if-none-match": '"stale"' },
      }),
      "0123",
      { etag: '"fresh"', lastModified: modified },
    )
    expect(staleTag.status).toBe(200)

    const dateMatch = rangeResponse(
      new Request("http://x/file.txt", {
        headers: { "if-modified-since": modified.toUTCString() },
      }),
      "0123",
      { etag: '"fresh"', lastModified: modified },
    )
    expect(dateMatch.status).toBe(304)
    expect(await dateMatch.text()).toBe("")
  })

  test("supports multiple ranges and ignores a stale If-Range", async () => {
    const body = new TextEncoder().encode("0123456789")
    const multiple = rangeResponse(
      new Request("http://x/file.txt", { headers: { range: "bytes=0-1,8-9" } }),
      body,
      { contentType: "text/plain", etag: '"new"' },
    )
    expect(multiple.status).toBe(206)
    expect(multiple.headers.get("content-type")).toMatch(/^multipart\/byteranges; boundary=/)
    const multipart = await multiple.text()
    expect(multipart).toContain("Content-Range: bytes 0-1/10")
    expect(multipart).toContain("Content-Range: bytes 8-9/10")
    expect(multipart).toContain("01")
    expect(multipart).toContain("89")

    const stale = rangeResponse(
      new Request("http://x/file.txt", {
        headers: { range: "bytes=2-5", "if-range": '"old"' },
      }),
      body,
      { etag: '"new"' },
    )
    expect(stale.status).toBe(200)
    expect(await stale.text()).toBe("0123456789")
  })

  test("a date If-Range keeps the range only on an exact Last-Modified match", async () => {
    const body = new TextEncoder().encode("0123456789")
    const lastModified = new Date("2020-01-01T00:00:00.000Z")
    const send = (ifRange: string) =>
      rangeResponse(
        new Request("http://x/file.txt", { headers: { range: "bytes=2-5", "if-range": ifRange } }),
        body,
        { lastModified },
      )

    const exact = send("Wed, 01 Jan 2020 00:00:00 GMT")
    expect(exact.status).toBe(206)
    expect(await exact.text()).toBe("2345")

    // RFC 9110 §13.1.5: a date If-Range must still match Last-Modified when ETag is also provided.
    const dateWithEtag = rangeResponse(
      new Request("http://x/file.txt", {
        headers: { range: "bytes=2-5", "if-range": "Wed, 01 Jan 2020 00:00:00 GMT" },
      }),
      body,
      { etag: '"v1"', lastModified },
    )
    expect(dateWithEtag.status).toBe(206)
    expect(await dateWithEtag.text()).toBe("2345")

    // Weak entity-tags are never valid for If-Range even when both validators are set.
    const weakEtag = rangeResponse(
      new Request("http://x/file.txt", {
        headers: { range: "bytes=2-5", "if-range": 'W/"v1"' },
      }),
      body,
      { etag: 'W/"v1"', lastModified },
    )
    expect(weakEtag.status).toBe(200)

    // A later date is a different validator, not a fresher one: the whole representation is sent.
    for (const other of ["Thu, 02 Jan 2020 00:00:00 GMT", "Tue, 31 Dec 2019 00:00:00 GMT"]) {
      const response = send(other)
      expect(response.status).toBe(200)
      expect(await response.text()).toBe("0123456789")
    }
  })

  // RFC 9110 section 14.2 defines Range for GET only, so HEAD describes the whole representation.
  test("ignores Range on HEAD and keeps it bodyless with the full length", async () => {
    for (const range of ["bytes=2-5", "bytes=99-"]) {
      const response = rangeResponse(
        new Request("http://x/file.txt", { method: "HEAD", headers: { range } }),
        "0123456789",
        { contentType: "text/plain" },
      )

      expect(response.status).toBe(200)
      expect(response.headers.get("content-range")).toBeNull()
      expect(response.headers.get("content-length")).toBe("10")
      expect(await response.text()).toBe("")
    }
  })
})
