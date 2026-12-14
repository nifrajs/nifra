import { basename } from "node:path"
import { toOpenAPI } from "@nifrajs/schema/openapi"
import type { LoadedApp } from "./load.ts"
import { type InferredOpenAPIResponses, inferOpenAPIResponses } from "./openapi-types.ts"

export type OpenApiFormat = "json" | "yaml"

function hasRoutesMethod(value: unknown): value is Parameters<typeof toOpenAPI>[0] {
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: runtime value conforms to asserted type per upstream guard/contract
  return typeof (value as { routes?: unknown } | undefined)?.routes === "function"
}

function indent(text: string, spaces: number): string {
  const pad = " ".repeat(spaces)
  return text
    .split("\n")
    .map((line) => (line.length === 0 ? line : `${pad}${line}`))
    .join("\n")
}

function toYaml(value: unknown, depth = 0): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value)
  if (Array.isArray(value)) {
    if (value.length === 0) return "[]"
    return value
      .map((item) => {
        if (item !== null && typeof item === "object")
          return `-\n${indent(toYaml(item, depth + 1), 2)}`
        return `- ${toYaml(item, depth + 1)}`
      })
      .join("\n")
  }
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: Object.entries widens key/value types; entries come from the typed source object
  const entries = Object.entries(value as Record<string, unknown>)
  if (entries.length === 0) return "{}"
  return entries
    .map(([key, item]) => {
      const rendered = toYaml(item, depth + 1)
      if (item !== null && typeof item === "object" && rendered !== "{}" && rendered !== "[]") {
        return `${JSON.stringify(key)}:\n${indent(rendered, 2)}`
      }
      return `${JSON.stringify(key)}: ${rendered}`
    })
    .join("\n")
}

/**
 * Render a project's backend as OpenAPI 3.1. Frontend-only apps get a valid empty document, which is
 * easier for agents and API tooling to handle than a tool error.
 *
 * `pathPrefix` narrows the document to operations whose (OpenAPI-templated) path starts with the prefix -
 * mirroring `nifra_routes`'s `path` filter so a large backend needn't return the whole document. The keys
 * are templated (`/users/{id}`), so a prefix up to the first param (`/api/orders`) matches `/api/orders`
 * and `/api/orders/{id}` alike. `components.schemas` is left intact: it's keyed by schema name (not path),
 * the trimmed document still references those names, and recomputing the exact reachable subset isn't
 * worth the risk of emitting a `$ref` with no target.
 */
function renderOpenApiWithResponses(
  app: Pick<LoadedApp, "cwd" | "backend">,
  format: OpenApiFormat,
  pathPrefix: string | undefined,
  inferredResponses: InferredOpenAPIResponses | undefined,
): string {
  const title = `${basename(app.cwd)} API`
  const input = hasRoutesMethod(app.backend) ? app.backend : {}
  const generated = toOpenAPI(
    input,
    (() => {
      const obj: {
        inferredResponses?: Readonly<
          Record<
            string,
            Readonly<Record<string, import("./openapi-types.ts").InferredOpenAPIResponse>>
          >
        >
        title: string
        version: string
      } = {
        title,
        version: "1.0.0",
      }
      if (!(inferredResponses === undefined)) obj.inferredResponses = inferredResponses
      return obj
    })(),
  )
  // Narrow to operations under the prefix, rebuilding the doc (its `paths` is readonly). `components`
  // stays - see the doc comment for why the schema set isn't recomputed.
  const document =
    pathPrefix !== undefined && pathPrefix !== ""
      ? {
          ...generated,
          paths: Object.fromEntries(
            Object.entries(generated.paths).filter(([path]) => path.startsWith(pathPrefix)),
          ),
        }
      : generated
  return format === "yaml" ? toYaml(document) : JSON.stringify(document, null, 2)
}

/** Render the current runtime route table without loading the TypeScript compiler. */
export function renderOpenApi(
  app: Pick<LoadedApp, "cwd" | "backend">,
  format: OpenApiFormat,
  pathPrefix?: string,
): string {
  return renderOpenApiWithResponses(app, format, pathPrefix, undefined)
}

/**
 * Render OpenAPI with optional build-time response-type inference. The TypeScript compiler is loaded
 * only in this explicit CLI path; the server and schema runtime packages remain compiler-free.
 */
export async function renderOpenApiWithTypes(
  app: Pick<LoadedApp, "cwd" | "backend">,
  format: OpenApiFormat,
  pathPrefix?: string,
): Promise<string> {
  const inferred = await inferOpenAPIResponses(app.cwd)
  for (const warning of inferred.warnings)
    console.warn(`[nifra] OpenAPI type inference: ${warning}`)
  return renderOpenApiWithResponses(app, format, pathPrefix, inferred.responses)
}
