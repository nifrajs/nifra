import { jsonResponse } from "./json-response.ts"
import { withBody } from "./response-ownership.ts"
/** Whether the current runtime supports Bun's optimized response path. */
export const IS_BUN = typeof globalThis.Bun !== "undefined"
/** Whether to select Deno's response construction path. */
export const IS_DENO = typeof Reflect.get(globalThis, "Deno") !== "undefined"
let denoJsonContentType: string | undefined
/** Lazily read the runtime's native JSON media type. */
export function responseJsonContentType(): string {
  if (denoJsonContentType === undefined) {
    denoJsonContentType = Response.json(0).headers.get("content-type") ?? "application/json"
  }
  return denoJsonContentType
}
/** Apply headers after constructing the serialized JSON response on Deno. */
export function denoResponseWithJsonBody(
  body: string,
  status: number,
  headers: Record<string, string>,
  defaultContentType = responseJsonContentType(),
): Response {
  // lgtm [js/stack-trace-exposure] this body is serialized data; ordinary thrown errors are replaced
  // with the fixed internal-error envelope before reaching this response boundary.
  const response = new Response(body, { status })
  let hasContentType = false
  for (const [name, value] of Object.entries(headers)) {
    response.headers.set(name, value)
    if (name.toLowerCase() === "content-type") {
      hasContentType = true
    }
  }
  if (!hasContentType) response.headers.set("content-type", defaultContentType)
  return response
}
/** Construct a native JSON response before applying a small set of dynamic headers. */
export function jsonResponseWithOwnHeaders(
  result: unknown,
  status: number,
  headers: Record<string, string>,
  unstamped: boolean,
): Response {
  const response = jsonResponse(result, status === 200 ? undefined : { status })
  for (const name of Object.keys(headers)) response.headers.set(name, headers[name]!)
  return withBody(response, unstamped)
}
