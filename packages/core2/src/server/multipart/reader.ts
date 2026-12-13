import type { StandardSchemaV1 } from "../../schema/standard.ts"
import { assertByteLimit, readBoundedBytes, UNLIMITED_BODY_BYTES } from "../body.ts"
import { SCHEMA_BODY_READER, type SchemaBodyReader } from "../body-lane.ts"
import { plainError } from "../http.ts"
import type { ResponseResult } from "../runtime-core.ts"
import { boundaryOf } from "./boundary.ts"
import { type DelimiterLimits, overLimits, scanDelimiters } from "./delimiters.ts"
import { fileOf, safeFileName } from "./files.ts"
import { partsOf, textOf } from "./parts.ts"
import { DASH } from "./syntax.ts"

/** Per-route bounds on a multipart body. The total size is the route's `bodyLimit`. */
export interface MultipartLimits {
  /** Most text parts a request may carry. Default `100`. */
  readonly maxFields?: number
  /** Most file parts a request may carry. Empty files are not counted. Default `10`. */
  readonly maxFiles?: number
  /** Largest text value, in UTF-8 bytes. Default `65536`. */
  readonly maxFieldBytes?: number
  /** Largest single file, in bytes. Defaults to no bound beyond the route's `bodyLimit`. */
  readonly maxFileBytes?: number
}

/** A value of the record handed to the schema: one part, or every part that shared the name. */
export type MultipartValue = string | File | Array<string | File>

const DEFAULT_MAX_FIELDS = 100

const DEFAULT_MAX_FILES = 10

const DEFAULT_MAX_FIELD_BYTES = 65_536

const INVALID = (): ResponseResult => plainError(400, "invalid_multipart")

function limitOf(value: number | undefined, fallback: number, name: string): number {
  if (value === undefined) return fallback
  assertByteLimit(value, `multipartBody: ${name}`)
  return value
}

function createReader(
  limits: MultipartLimits,
  inner: SchemaBodyReader | undefined,
): SchemaBodyReader {
  const maxFields = limitOf(limits.maxFields, DEFAULT_MAX_FIELDS, "maxFields")
  const maxFiles = limitOf(limits.maxFiles, DEFAULT_MAX_FILES, "maxFiles")
  const maxFieldBytes = limitOf(limits.maxFieldBytes, DEFAULT_MAX_FIELD_BYTES, "maxFieldBytes")
  const maxFileBytes = limitOf(limits.maxFileBytes, UNLIMITED_BODY_BYTES, "maxFileBytes")
  // Every part sits between two delimiters, and the last delimiter closes the body. A part with no
  // content - a file input left empty, which is dropped below - spends a budget of its own, so an
  // untouched optional input does not count against the parts that carry something.
  const delimiterLimits: DelimiterLimits = {
    filled: maxFields + maxFiles + 1,
    empty: maxFields + maxFiles,
  }

  const read: SchemaBodyReader = async (source, contentType, maxBodyBytes, protoPoisoning) => {
    const boundary = boundaryOf(contentType)
    if (boundary === undefined) {
      // Not a multipart body: a reader the schema already carried for another media type takes it.
      return inner === undefined
        ? plainError(415, "unsupported_media_type")
        : inner(source, contentType, maxBodyBytes, protoPoisoning)
    }
    if (boundary === null) return INVALID()

    const read = await readBoundedBytes(source, maxBodyBytes)
    if (!read.ok) return plainError(read.status, read.error)
    const bytes = read.bytes

    // Counted on the raw bytes: the parser allocates per part, so a body of many tiny parts must be
    // refused before it is parsed, not after.
    const delimiter = new Uint8Array(boundary.length + 2)
    delimiter[0] = DASH
    delimiter[1] = DASH
    for (let i = 0; i < boundary.length; i++) delimiter[i + 2] = boundary.charCodeAt(i)
    const found = scanDelimiters(bytes, delimiter, delimiterLimits)
    if (overLimits(found.at.length, found.empty, delimiterLimits)) {
      return plainError(413, "too_many_parts")
    }
    // A body that stops before `--boundary--` is refused with the rest, because a reader that
    // tolerated it would hand back the parts it saw as if they were the whole form.
    const parts = partsOf(bytes, found.at, delimiter.length)
    if (parts === undefined) return INVALID()

    const record: Record<string, MultipartValue> = Object.create(null)
    let fields = 0
    let files = 0
    for (const part of parts) {
      const name = part.name
      if (name === "__proto__" && protoPoisoning !== "ignore") {
        if (protoPoisoning === "reject") return INVALID()
        continue
      }
      const size = part.end - part.start
      let value: string | File
      if (part.filename === null) {
        if (++fields > maxFields) return plainError(413, "too_many_fields")
        if (size > maxFieldBytes) return plainError(413, "field_too_large")
        value = textOf(bytes, part.start, part.end)
      } else {
        // A file input left empty still submits a part with no bytes, so an empty file is that input.
        if (size === 0) continue
        if (++files > maxFiles) return plainError(413, "too_many_files")
        if (size > maxFileBytes) return plainError(413, "file_too_large")
        // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: readBoundedBytes allocates its own ArrayBuffer, never a shared one.
        const content = bytes.subarray(part.start, part.end) as Uint8Array<ArrayBuffer>
        value = fileOf(content, safeFileName(part.filename), part.type ?? "text/plain")
      }
      const existing = record[name]
      if (existing === undefined) record[name] = value
      else if (Array.isArray(existing)) existing.push(value)
      else record[name] = [existing, value]
    }
    return record
  }
  const mediaTypes = inner?.mediaTypes
  return mediaTypes === undefined
    ? read
    : Object.defineProperty(read, "mediaTypes", { value: mediaTypes })
}

/**
 * Opt a route's body schema into `multipart/form-data`. Returns a copy of `schema` that also reads
 * multipart bodies; the schema itself is not changed, and JSON and urlencoded bodies still reach it.
 * Opting in a schema that already was replaces its limits, and a schema that reads another media
 * type through a parser of its own keeps reading it.
 *
 * Throws a `RangeError` for a limit that is not a non-negative safe integer.
 */
export function multipartBody<Schema extends StandardSchemaV1>(
  schema: Schema,
  limits: MultipartLimits = {},
): Schema {
  const carrier: StandardSchemaV1 & { readonly [SCHEMA_BODY_READER]?: SchemaBodyReader } = schema
  const carried = carrier[SCHEMA_BODY_READER]
  const reader: PropertyDescriptor = {
    value: createReader(limits, typeof carried === "function" ? carried : undefined),
  }
  if (typeof schema === "function") {
    // A callable schema cannot be copied; an object that delegates to it reads the same.
    return Object.defineProperty(Object.create(schema), SCHEMA_BODY_READER, reader)
  }
  // The reader goes in with the copied properties rather than after them: a schema that was already
  // opted in carries a reader that cannot be redefined, and the limits given here replace its own.
  return Object.create(Object.getPrototypeOf(schema), {
    ...Object.getOwnPropertyDescriptors(schema),
    [SCHEMA_BODY_READER]: reader,
  })
}
