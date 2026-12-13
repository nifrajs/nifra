import type { AssurancePolicy, AssuranceRule } from "../assurance/types.ts"
import { NIFRA_ASSURANCE_IDS } from "../internal/route-assurance.ts"
import type { Method } from "../router/router.ts"

/** Select the minimum evidence required for classified routes. */
export type SecurityBaselineLevel = "essential" | "standard" | "strict"

/** Tuning for {@link securityBaseline}. Every knob only ever tightens the policy. */
export interface SecurityBaselineOptions {
  /** How much the baseline demands. Default `"standard"`. See {@link SecurityBaselineLevel}. */
  readonly level?: SecurityBaselineLevel
  /** Report unmatched routes when the policy must cover every route. */
  readonly unmatched?: "error" | "ignore"
  /** Require runtime evidence by default. */
  readonly requireRuntimeProvenance?: boolean
}

/** A mutation is every method these leave out: POST, PUT, PATCH, DELETE and any custom method. QUERY
 * reads, with a body that the generic body rule still bounds. */
const NOT_MUTATING: readonly (Method | "WS")[] = ["GET", "HEAD", "OPTIONS", "QUERY", "WS"]
const READING = ["GET", "HEAD", "QUERY"] as const
/** The classification threshold above which the baseline demands authentication. */
const SENSITIVE = "pii" as const

/** Build ordered assurance rules for the selected level. */
export function securityBaseline(options: SecurityBaselineOptions = {}): AssurancePolicy {
  const level = options.level ?? "standard"
  const strict = level === "strict"
  const authSensitive = level !== "essential"
  const provenance = options.requireRuntimeProvenance === false ? "any" : "runtime"

  const A = NIFRA_ASSURANCE_IDS
  // Evidence the app must install middleware for, gated to the levels that assume that cost.
  const contract = strict ? [A.RESPONSE_CONTRACT] : []
  const headers = strict ? [A.SECURITY_HEADERS] : []
  const rateLimit = strict ? [A.RATE_LIMITED] : []
  const authed = authSensitive ? [A.AUTHENTICATED] : []

  const rules: AssuranceRule[] = [
    // Reject unlimited schema bodies before any more general rule can match.
    {
      name: "banned-unlimited-body",
      match: { hasBody: true, bodyLimit: "unlimited" },
      require: [A.BODY_BOUNDED],
    },
    // Agent tool ingress buffers attacker-influenced arguments; it must be bounded. Not CSRF-guarded:
    // tool calls are token-authenticated machine traffic, not ambient-cookie browser posts.
    {
      name: "tool-ingress-bounded",
      match: { tools: true, hasBody: true },
      require: [A.BODY_BOUNDED, ...contract],
      requireProvenance: provenance,
    },
  ]

  if (authSensitive || strict) {
    rules.push(
      {
        name: "sensitive-mutation-body",
        match: { exceptMethods: NOT_MUTATING, hasBody: true, classificationAtLeast: SENSITIVE },
        require: [A.BODY_BOUNDED, ...authed, ...contract, ...rateLimit],
        requireCsrfWithAuthenticated: true,
        requireProvenance: provenance,
      },
      {
        name: "sensitive-mutation",
        match: { exceptMethods: NOT_MUTATING, classificationAtLeast: SENSITIVE },
        require: [...authed, ...contract, ...rateLimit],
        requireCsrfWithAuthenticated: true,
        requireProvenance: provenance,
      },
    )
  }

  rules.push(
    {
      name: "mutation-body",
      match: { exceptMethods: NOT_MUTATING, hasBody: true },
      require: [A.BODY_BOUNDED, ...contract, ...rateLimit],
      requireCsrfWithAuthenticated: true,
      requireProvenance: provenance,
    },
    {
      name: "mutation",
      match: { exceptMethods: NOT_MUTATING },
      require: [...contract, ...rateLimit],
      requireCsrfWithAuthenticated: true,
      requireProvenance: provenance,
    },
  )

  if (authSensitive || strict) {
    rules.push({
      name: "sensitive-read",
      match: { methods: [...READING], classificationAtLeast: SENSITIVE },
      require: [...authed, ...contract, ...headers],
      requireProvenance: provenance,
    })
  }

  // Keep reads classified even at levels that impose no requirements on them.
  rules.push({
    name: "read",
    match: { methods: [...READING] },
    require: [...contract, ...headers],
    ...(strict ? { requireProvenance: provenance } : undefined),
  })

  return {
    rules,
    unmatched: options.unmatched ?? "ignore",
    // A wrong import reflecting zero routes must fail, not silently pass a security gate.
    allowEmpty: false,
  }
}
