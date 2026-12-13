/** Select a trusted forwarding header or the number of trusted proxy hops. */
export type ClientIpTrust = { readonly trustedHops: number } | { readonly header: string }

/** Mark a platform address that was derived from the request's forwarding chain. */
export const NIFRA_PLATFORM_CLIENT_IP_DERIVED = Symbol.for("@nifrajs/platform-client-ip-derived")

function firstHeaderValue(req: Request, header: string): string | undefined {
  const raw = req.headers.get(header)
  if (raw === null) return undefined
  const first = raw.split(",", 1)[0]?.trim()
  return first === undefined || first === "" ? undefined : first
}

/** Resolve the caller's address using only forwarding information trusted by the adapter. */
export function resolveClientIp(
  peer: string | undefined,
  req: Request,
  trust: ClientIpTrust | undefined,
): string | undefined {
  if (trust === undefined) return peer
  if ("header" in trust) return firstHeaderValue(req, trust.header)

  if (trust.trustedHops === 0) return peer
  // Hop 0 is the socket peer and hop k the k-th XFF entry from the right, so the caller is read from the
  // header alone: a peer-less request (Workers, a unix socket) must not shift an attacker's entry in.
  const xff = req.headers.get("x-forwarded-for")
  const forwarded =
    xff === null
      ? []
      : xff
          .split(",")
          .map((entry) => entry.trim())
          .filter((entry) => entry !== "")
  const index = forwarded.length - trust.trustedHops
  return index >= 0 ? forwarded[index] : undefined
}
