import { readBoundedBytes } from "../body.ts"
import { readBoundedJsonSource } from "../body-lane.ts"
import { plainError } from "../http.ts"
import type { ProtoPoisoning } from "../proto-guard.ts"
import type { RequestSource } from "../request-types.ts"
import { isResponseResult } from "../runtime-core.ts"

/** Backs `c.boundedBody`: bounded byte read that throws a flat 413/400 plain render (caught by
 * `runLifecycle` as control flow, like `throw redirect(...)`), so a handler can't ignore the cap.
 * The byte-cap itself lives in `./body.ts` (shared with the schema path and `verifyWebhook`). */
export async function readBoundedBodyOrThrow(
  req: RequestSource,
  maxBodyBytes: number,
  maxBytes?: number,
): Promise<Uint8Array> {
  const r = await readBoundedBytes(req, maxBytes ?? maxBodyBytes)
  if (r.ok) return r.bytes
  throw plainError(r.status, r.error)
}

/** Backs `c.boundedJson`: `readBoundedJsonSource`, throwing its flat 400/413 on failure. */
export async function readBoundedJsonBodyOrThrow<T>(
  req: RequestSource,
  maxBodyBytes: number,
  protoPoisoning: ProtoPoisoning,
  maxBytes?: number,
): Promise<T> {
  const parsed = await readBoundedJsonSource(req, maxBytes ?? maxBodyBytes, protoPoisoning)
  // The lane's own failures are the only branded values it can produce: a parsed JSON body is
  // `JSON.parse` output, which carries string keys only and so can never answer to a symbol brand.
  if (isResponseResult(parsed)) throw parsed
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: The caller supplies the JSON shape and the branded error has already been thrown.
  return parsed as T
}
