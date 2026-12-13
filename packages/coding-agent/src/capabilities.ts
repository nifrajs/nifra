/**
 * Small, backend-neutral capability manifest.
 *
 * The manifest is deliberately descriptive: an operator still decides which capabilities are
 * trusted, and implementations remain free to enforce them with a sandbox, OS policy, or approval
 * broker. Keeping this seam in the optional agent package avoids putting process/filesystem policy
 * into Nifra's framework runtime.
 */
export const AGENT_CAPABILITY_MANIFEST_VERSION = 1 as const

export type AgentCapability =
  | "filesystem.read"
  | "filesystem.write"
  | "process.exec"
  | "network.request"
  | "credentials.read"

export interface AgentCapabilityManifest {
  readonly version: typeof AGENT_CAPABILITY_MANIFEST_VERSION
  readonly requested: readonly AgentCapability[]
  readonly trusted: readonly AgentCapability[]
  readonly reason?: string
}

export function createCapabilityManifest(
  requested: readonly AgentCapability[],
  trusted: readonly AgentCapability[] = [],
  reason?: string,
): AgentCapabilityManifest {
  const unique = (values: readonly AgentCapability[]): readonly AgentCapability[] =>
    Object.freeze([...new Set(values)])
  const manifest: {
    version: typeof AGENT_CAPABILITY_MANIFEST_VERSION
    requested: readonly AgentCapability[]
    trusted: readonly AgentCapability[]
    reason?: string
  } = {
    version: AGENT_CAPABILITY_MANIFEST_VERSION,
    requested: unique(requested),
    trusted: unique(trusted),
  }
  if (reason !== undefined) manifest.reason = reason.slice(0, 512)
  return Object.freeze(manifest)
}

export function deniedCapabilities(manifest: AgentCapabilityManifest): readonly AgentCapability[] {
  const trusted = new Set(manifest.trusted)
  return Object.freeze(manifest.requested.filter((capability) => !trusted.has(capability)))
}

export function parseCapabilityManifest(value: unknown): AgentCapabilityManifest {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new TypeError("capability manifest must be an object")
  if (Reflect.get(value, "version") !== AGENT_CAPABILITY_MANIFEST_VERSION)
    throw new TypeError("unsupported capability manifest version")
  const requested = parseCapabilities(Reflect.get(value, "requested"), "requested")
  const trusted = parseCapabilities(Reflect.get(value, "trusted"), "trusted")
  const reason: unknown = Reflect.get(value, "reason")
  if (reason !== undefined && typeof reason !== "string")
    throw new TypeError("capability manifest reason must be a string")
  return createCapabilityManifest(
    requested,
    trusted,
    typeof reason === "string" ? reason : undefined,
  )
}

function isAgentCapability(value: unknown): value is AgentCapability {
  switch (value) {
    case "filesystem.read":
    case "filesystem.write":
    case "process.exec":
    case "network.request":
    case "credentials.read":
      return true
    default:
      return false
  }
}

function parseCapabilities(value: unknown, name: string): readonly AgentCapability[] {
  if (!Array.isArray(value)) throw new TypeError(`capability manifest ${name} must be an array`)
  const out: AgentCapability[] = []
  for (const item of value) {
    if (!isAgentCapability(item))
      throw new TypeError(`capability manifest ${name} contains an unknown capability`)
    out.push(item)
  }
  return out
}
