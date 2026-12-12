import { describe, expect, test } from "bun:test"
import {
  applyInvariantSetup,
  assure,
  defineAssuranceConfig,
  defineAssurancePolicy,
  evaluateRouteAssurance,
  NIFRA_ASSURANCE,
  withRouteAssurance,
} from "../src/assurance.ts"
import { defineIdentityPlugin, type Middleware, server } from "../src/index.ts"
import type { StandardSchemaV1, StandardTypes } from "../src/schema/standard.ts"
import { responseContract } from "../src/server/response-contract-lane.ts"

const responseSchema: StandardSchemaV1<unknown, { id: string }> = {
  "~standard": {
    version: 1,
    vendor: "assurance-test",
    validate: (value: unknown) => ({ value: value as { id: string } }),
    types: undefined as unknown as StandardTypes<unknown, { id: string }>,
  },
}

const evidence = (app: { routes(): readonly unknown[] }, path: string): readonly string[] => {
  const route = app
    .routes()
    .find((candidate) =>
      typeof candidate === "object" && candidate !== null && "path" in candidate
        ? candidate.path === path
        : false,
    ) as { assurance?: readonly { id: string }[] } | undefined
  return route?.assurance?.map((item) => item.id) ?? []
}

describe("route assurance evidence", () => {
  test("handler evidence is route-local and invalid scopes fail before registration", () => {
    const local = withRouteAssurance(() => ({ ok: true }), {
      id: "test.command",
      source: "command",
      scope: "plugin",
    })
    const app = server().post("/command", local)
    expect(evidence(app, "/command")).toEqual(["test.command"])

    const invalid = withRouteAssurance(() => ({ ok: true }), {
      id: "test.invalid",
      source: "invalid",
      scope: "global",
    })
    expect(() => app.post("/invalid", invalid)).toThrow("handler assurance")
    expect(app.routes().some((route) => route.path === "/invalid")).toBe(false)
  })

  test("global evidence covers routes registered before and after use, filtered by method", () => {
    const mutationGuard = withRouteAssurance<Middleware>(
      { name: "mutation-guard", onRequest: () => undefined },
      {
        id: "test.mutation-guard",
        source: "mutation-guard",
        scope: "global",
        methods: ["POST"],
      },
    )
    const app = server()
      .post("/before", () => ({ ok: true }))
      .get("/read", () => ({ ok: true }))
      .use(mutationGuard)
      .post("/after", () => ({ ok: true }))

    expect(evidence(app, "/before")).toEqual(["test.mutation-guard"])
    expect(evidence(app, "/after")).toEqual(["test.mutation-guard"])
    expect(evidence(app, "/read")).toEqual([])
  })

  test("subsequent evidence follows Nifra's order-scoped hook semantics", () => {
    const auth = withRouteAssurance(
      defineIdentityPlugin("test-auth", (app) => app.beforeHandle(() => undefined)),
      { id: "test.authenticated", source: "test-auth", scope: "subsequent" },
    )
    const app = server()
      .get("/public", () => ({ ok: true }))
      .use(auth)
      .get("/private", () => ({ ok: true }))

    expect(evidence(app, "/public")).toEqual([])
    expect(evidence(app, "/private")).toEqual(["test.authenticated"])
  })

  test("plugin evidence covers only routes registered by that plugin", () => {
    const adminRoutes = withRouteAssurance(
      defineIdentityPlugin("admin-routes", (app) => {
        app.get("/admin/health", () => ({ ok: true }))
        app.post("/admin/retry", () => ({ ok: true }))
        return app
      }),
      [
        { id: "test.admin", source: "admin-routes", scope: "plugin" },
        {
          id: "test.csrf",
          source: "admin-routes",
          scope: "plugin",
          methods: ["POST"],
        },
      ],
    )
    const app = server()
      .get("/before", () => ({ ok: true }))
      .use(adminRoutes)
      .get("/after", () => ({ ok: true }))

    expect(evidence(app, "/before")).toEqual([])
    expect(evidence(app, "/admin/health")).toEqual(["test.admin"])
    expect(evidence(app, "/admin/retry")).toEqual(["test.admin", "test.csrf"])
    expect(evidence(app, "/after")).toEqual([])
  })

  test("a schema-validated body publishes the core read-time body bound", () => {
    const body = {
      "~standard": {
        version: 1,
        vendor: "test",
        validate: (value: unknown) => ({ value }),
      },
    } as never
    const app = server().post("/schema", { body }, (context) => context.body)
    expect(evidence(app, "/schema")).toEqual(["nifra.body-bounded"])
    expect(app.routes()[0]?.assurance?.[0]?.source).toBe("route-schema")
  })

  test("an explicit route bodyLimit publishes the core read-time body bound", () => {
    // The raw-body case: no schema to validate through, so the transport cap is the only thing
    // bounding `c.req.body` - and it binds a stream, which a Content-Length gate cannot.
    const app = server()
      .post("/upload", { bodyLimit: 2_000_000 }, () => ({ ok: true }))
      .post("/plain", () => ({ ok: true }))
      .post(
        "/unlimited",
        { bodyLimit: "unlimited", bodyLimitReason: "proxied to storage" },
        () => ({
          ok: true,
        }),
      )

    expect(evidence(app, "/upload")).toEqual([NIFRA_ASSURANCE.BODY_BOUNDED])
    expect(app.routes().find((route) => route.path === "/upload")?.assurance?.[0]?.source).toBe(
      "route-schema",
    )
    // The server-wide maxBodyBytes default covers this route but is nobody's decision, so it is not
    // published as evidence; an opted-out route publishes nothing at all.
    expect(evidence(app, "/plain")).toEqual([])
    expect(evidence(app, "/unlimited")).toEqual([])
  })

  test("merged global evidence follows merged global hook semantics", () => {
    const global = withRouteAssurance<Middleware>(
      { name: "global", onRequest: () => undefined },
      { id: "test.global", source: "global", scope: "global" },
    )
    const group = server()
      .use(global)
      .get("/group", () => ({ ok: true }))
    const app = server()
      .get("/own", () => ({ ok: true }))
      .merge(group)

    // Merged hooks are scoped to the group's routes, and the evidence follows the enforcement:
    // the group's routes carry it, the parent's own routes never gain a claim nothing covers.
    expect(evidence(app, "/own")).toEqual([])
    expect(evidence(app, "/group")).toEqual(["test.global"])
  })
})

describe("route assurance policy", () => {
  const policy = defineAssurancePolicy({
    rules: [
      { name: "health", match: { paths: ["/health"] }, require: [] },
      {
        name: "webhooks",
        match: { methods: ["POST"], paths: ["/webhooks/**"] },
        require: ["test.signature", "test.rate-limit"],
        forbid: ["test.browser-session"],
      },
      {
        name: "mutations",
        match: { methods: ["POST", "PUT", "PATCH", "DELETE"] },
        require: ["test.authenticated", "test.rate-limit"],
      },
      { name: "reads", match: { methods: ["GET", "HEAD"] }, require: ["test.authenticated"] },
    ],
  })

  test("first matching rule classifies a route and reports missing/forbidden evidence", () => {
    const guard = withRouteAssurance<Middleware>({ name: "guards", onRequest: () => undefined }, [
      { id: "test.rate-limit", source: "guards", scope: "global" },
      { id: "test.browser-session", source: "guards", scope: "global" },
    ])
    const signature = withRouteAssurance<Middleware>(
      { name: "signature", onRequest: () => undefined },
      {
        id: "test.signature",
        source: "signature",
        scope: "global",
        paths: ["/webhooks/**"],
      },
    )
    const app = server()
      .use(guard)
      .use(signature)
      .post("/webhooks/stripe", () => ({ ok: true }))
      .post("/orders", () => ({ ok: true }))
      .get("/health", () => ({ ok: true }))
      .get("/orders/:id", () => ({ ok: true }))

    const report = evaluateRouteAssurance(app, policy)
    expect(report.ok).toBe(false)
    expect(report.routes.find((route) => route.path === "/webhooks/stripe")?.rule).toBe("webhooks")
    expect(report.findings).toEqual([
      expect.objectContaining({
        code: "forbidden-evidence",
        method: "POST",
        path: "/webhooks/stripe",
        evidence: "test.browser-session",
      }),
      expect.objectContaining({
        code: "missing-evidence",
        method: "POST",
        path: "/orders",
        evidence: "test.authenticated",
      }),
      expect.objectContaining({
        code: "missing-evidence",
        method: "GET",
        path: "/orders/:id",
        evidence: "test.authenticated",
      }),
    ])
  })

  test("unmatched routes fail closed by default and may be ignored explicitly", () => {
    const app = server().get("/probe", () => ({ ok: true }))
    const narrow = defineAssurancePolicy({
      rules: [{ name: "health only", match: { paths: ["/health"] }, require: [] }],
    })
    expect(evaluateRouteAssurance(app, narrow).findings[0]).toMatchObject({
      code: "unclassified-route",
      method: "GET",
      path: "/probe",
    })

    const permissive = defineAssurancePolicy({ rules: [], unmatched: "ignore" })
    expect(evaluateRouteAssurance(app, permissive)).toMatchObject({ ok: true, findings: [] })
  })

  test("an empty reflection source fails closed unless explicitly allowed", () => {
    expect(evaluateRouteAssurance({}, { rules: [] }).findings[0]).toMatchObject({
      code: "no-routes",
    })
    expect(evaluateRouteAssurance({}, { rules: [], allowEmpty: true }).ok).toBe(true)
  })

  test("policy construction validates names, evidence ids, methods, and globs", () => {
    expect(() => defineAssurancePolicy({ rules: [{ name: "", match: {} }] })).toThrow()
    expect(() =>
      defineAssurancePolicy({
        rules: [{ name: "bad", match: { methods: ["NOPE" as never] }, require: [] }],
      }),
    ).toThrow()
    expect(() =>
      defineAssurancePolicy({
        rules: [{ name: "bad", match: { paths: ["relative/**"] }, require: [] }],
      }),
    ).toThrow()
    expect(() =>
      defineAssurancePolicy({
        rules: [{ name: "bad", match: {}, require: ["has spaces"] }],
      }),
    ).toThrow()
    expect(() =>
      defineAssurancePolicy({
        rules: [{ name: "same", match: {}, require: ["test.guard"], forbid: ["test.guard"] }],
      }),
    ).toThrow("both requires and forbids")
    expect(() =>
      defineAssurancePolicy({
        rules: [
          { name: "trimmed", match: {} },
          { name: " trimmed ", match: {} },
        ],
      }),
    ).toThrow("duplicate rule")
    expect(() =>
      withRouteAssurance({}, { id: "has spaces", source: "guard", scope: "global" }),
    ).toThrow("invalid evidence id")
    expect(() =>
      withRouteAssurance({}, { id: "test.guard", source: " ", scope: "global" }),
    ).toThrow("source")
    expect(() =>
      withRouteAssurance({}, { id: "test.guard", source: "guard", scope: "invalid" as never }),
    ).toThrow("invalid scope")
    expect(() =>
      withRouteAssurance(
        {},
        {
          id: "test.guard",
          source: "guard",
          scope: "global",
          methods: ["TRACE"],
        },
      ),
    ).toThrow("unsupported HTTP method")
    expect(() =>
      withRouteAssurance(
        {},
        { id: "test.guard", source: "guard", scope: "global", exceptMethods: ["NO PE"] },
      ),
    ).toThrow("unsupported HTTP method")
    expect(() =>
      withRouteAssurance(
        {},
        {
          id: "test.guard",
          source: "guard",
          scope: "global",
          paths: ["/bad/**/tail"],
        },
      ),
    ).toThrow("final path segment")
    expect(() =>
      withRouteAssurance(
        {},
        {
          id: "test.guard",
          source: "guard",
          scope: "global",
          paths: ["/bad*"],
        },
      ),
    ).toThrow("whole path segment")
  })
})

describe("inline route assurance (schema.assurance) - in-handler-guarded routes emit evidence", () => {
  test("a declared evidence id reflects as route-scoped `declared` evidence, satisfying a require rule", () => {
    // The route guards auth INSIDE the handler (invisible to reflection) but declares the evidence inline -
    // no `withRouteAssurance` middleware rewrite needed.
    const app = server().get("/admin", { assurance: [NIFRA_ASSURANCE.AUTHENTICATED] }, () => ({
      ok: true,
    }))
    expect(evidence(app, "/admin")).toEqual([NIFRA_ASSURANCE.AUTHENTICATED])
    const declared = (
      app.routes().find((r) => (r as { path?: string }).path === "/admin") as {
        assurance?: readonly { id: string; source: string }[]
      }
    ).assurance
    expect(declared?.[0]).toEqual({ id: NIFRA_ASSURANCE.AUTHENTICATED, source: "declared" })

    const policy = defineAssurancePolicy({
      rules: [
        { name: "admin", match: { paths: ["/admin"] }, require: [NIFRA_ASSURANCE.AUTHENTICATED] },
      ],
    })
    expect(evaluateRouteAssurance(app, policy)).toMatchObject({ ok: true, findings: [] })
  })

  test("an invalid inline evidence id fails closed at registration", () => {
    expect(() => server().get("/x", { assurance: ["NOT VALID"] }, () => null)).toThrow(
      "invalid evidence id",
    )
  })

  test("strict runtime provenance rejects an inline declared assertion", () => {
    const app = server().get(
      "/strict-admin",
      { assurance: [NIFRA_ASSURANCE.AUTHENTICATED] },
      () => ({ ok: true }),
    )
    const policy = defineAssurancePolicy({
      rules: [
        {
          name: "admin",
          match: { paths: ["/strict-admin"] },
          require: [NIFRA_ASSURANCE.AUTHENTICATED],
          requireProvenance: "runtime",
        },
      ],
    })
    const report = evaluateRouteAssurance(app, policy)
    expect(report.ok).toBe(false)
    expect(report.findings[0]?.message).toContain("runtime evidence")
  })
})

describe("assure() - evidence published from outside the plugin chain", () => {
  const policy = defineAssurancePolicy({
    rules: [
      { name: "admin", match: { paths: ["/admin"] }, require: [NIFRA_ASSURANCE.AUTHENTICATED] },
    ],
  })

  test("a deployment shell can attach evidence after the app is built", () => {
    // The gateway in front of this app authenticates; no nifra plugin can prove it, and the shell
    // wrapping the app is nowhere near the `.use()` chain.
    const app = server().get("/admin", () => ({ ok: true }))
    expect(evaluateRouteAssurance(app, policy).ok).toBe(false)

    assure(app, { id: NIFRA_ASSURANCE.AUTHENTICATED, source: "edge-gateway" })
    expect(evaluateRouteAssurance(app, policy)).toMatchObject({ ok: true, findings: [] })
    expect(evidence(app, "/admin")).toEqual([NIFRA_ASSURANCE.AUTHENTICATED])
  })

  test("attached evidence is `declared`, so a runtime-provenance rule still rejects it", () => {
    const app = server().get("/admin", () => ({ ok: true }))
    assure(app, { id: NIFRA_ASSURANCE.AUTHENTICATED, source: "edge-gateway" })
    const strict = defineAssurancePolicy({
      rules: [
        {
          name: "admin",
          match: { paths: ["/admin"] },
          require: [NIFRA_ASSURANCE.AUTHENTICATED],
          requireProvenance: "runtime",
        },
      ],
    })
    const report = evaluateRouteAssurance(app, strict)
    expect(report.ok).toBe(false)
    expect(report.findings[0]?.message).toContain("runtime evidence")
  })

  test("method and path narrowing applies, and `subsequent` covers only later routes", () => {
    const app = server().get("/admin", () => ({ ok: true }))
    assure(app, [
      { id: NIFRA_ASSURANCE.CSRF, source: "gateway", methods: ["POST"], paths: ["/admin/**"] },
      { id: NIFRA_ASSURANCE.RATE_LIMITED, source: "gateway", scope: "subsequent" },
    ])
    app.get("/later", () => ({ ok: true }))
    expect(evidence(app, "/admin")).toEqual([])
    expect(evidence(app, "/later")).toEqual([NIFRA_ASSURANCE.RATE_LIMITED])
  })

  test("an invalid id or a plugin scope fails closed", () => {
    const app = server()
    expect(() => assure(app, { id: "NOT VALID", source: "gateway" })).toThrow("invalid evidence id")
    expect(() =>
      assure(app, { id: NIFRA_ASSURANCE.AUTHENTICATED, source: "gateway", scope: "plugin" }),
    ).toThrow('scope "plugin"')
  })

  test("a target that is not a server, and an invalid provenance, fail closed", () => {
    expect(() => assure({}, { id: NIFRA_ASSURANCE.AUTHENTICATED, source: "gateway" })).toThrow(
      "expected a nifra server",
    )
    expect(() =>
      withRouteAssurance(
        {},
        {
          id: NIFRA_ASSURANCE.AUTHENTICATED,
          source: "gateway",
          scope: "global",
          provenance: "asserted" as never,
        },
      ),
    ).toThrow("invalid provenance")
  })
})

describe("assurance relationships", () => {
  test("cookie-authenticated mutation rules can require runtime CSRF evidence", () => {
    const auth = withRouteAssurance<Middleware>(
      { name: "session-auth", beforeHandle: () => undefined },
      { id: NIFRA_ASSURANCE.AUTHENTICATED, source: "session-auth", scope: "subsequent" },
    )
    const csrf = withRouteAssurance<Middleware>(
      { name: "csrf", onRequest: () => undefined },
      {
        id: NIFRA_ASSURANCE.CSRF,
        source: "csrf",
        scope: "global",
        methods: ["POST"],
      },
    )
    const policy = defineAssurancePolicy({
      rules: [
        {
          name: "browser-mutation",
          match: { methods: ["POST"] },
          require: [NIFRA_ASSURANCE.AUTHENTICATED],
          requireProvenance: "runtime",
          requireCsrfWithAuthenticated: true,
        },
      ],
    })

    const protectedApp = server()
      .use(auth)
      .use(csrf)
      .post("/account", () => ({ ok: true }))
    expect(evaluateRouteAssurance(protectedApp, policy)).toMatchObject({ ok: true, findings: [] })

    const missingCsrf = server()
      .use(auth)
      .post("/account", () => ({ ok: true }))
    const report = evaluateRouteAssurance(missingCsrf, policy)
    expect(report.ok).toBe(false)
    expect(report.findings).toEqual([
      expect.objectContaining({
        code: "missing-evidence",
        evidence: NIFRA_ASSURANCE.CSRF,
      }),
    ])
  })

  test("a sensitive classified route can require runtime response-contract enforcement", () => {
    const policy = defineAssurancePolicy({
      rules: [
        {
          name: "sensitive-output",
          match: { classificationAtLeast: "pii" },
          require: [NIFRA_ASSURANCE.RESPONSE_CONTRACT],
          requireProvenance: "runtime",
        },
      ],
    })
    const enforced = server()
      .use(responseContract("enforce"))
      .get("/profile", { response: responseSchema, classification: "pii" }, () => ({
        id: "user-1",
      }))
    expect(evaluateRouteAssurance(enforced, policy)).toMatchObject({ ok: true, findings: [] })

    const unenforced = server().get(
      "/profile",
      { response: responseSchema, classification: "pii" },
      () => ({ id: "user-1" }),
    )
    const report = evaluateRouteAssurance(unenforced, policy)
    expect(report.ok).toBe(false)
    expect(report.findings).toEqual([
      expect.objectContaining({
        code: "missing-evidence",
        evidence: NIFRA_ASSURANCE.RESPONSE_CONTRACT,
      }),
    ])
  })
})

describe("classified-no-evidence (opt-in visibility of the 'label without proof' gap)", () => {
  // A pure-classification rule (no require/forbid) - the shape a classification-only policy degrades to.
  const classifyOnly = { name: "reads", match: { paths: ["/data/**"] } }

  test("opt-in flag surfaces a classified route that carries no evidence", () => {
    const app = server().get("/data/x", () => ({ ok: true }))
    const report = evaluateRouteAssurance(app, {
      rules: [classifyOnly],
      flagClassifiedWithoutEvidence: true,
    })
    expect(report.ok).toBe(false)
    expect(report.findings).toEqual([
      expect.objectContaining({ code: "classified-no-evidence", path: "/data/x", rule: "reads" }),
    ])
  })

  test("without the flag (default), the same route passes silently - back-compatible", () => {
    const app = server().get("/data/x", () => ({ ok: true }))
    expect(evaluateRouteAssurance(app, { rules: [classifyOnly] })).toMatchObject({
      ok: true,
      findings: [],
    })
  })

  test("a route that DECLARES evidence is not flagged", () => {
    const app = server().get("/data/x", { assurance: [NIFRA_ASSURANCE.AUTHENTICATED] }, () => ({
      ok: true,
    }))
    expect(
      evaluateRouteAssurance(app, { rules: [classifyOnly], flagClassifiedWithoutEvidence: true }),
    ).toMatchObject({ ok: true, findings: [] })
  })

  test("a forbid-bearing rule (public route, no evidence expected) is not flagged", () => {
    const app = server().get("/data/x", () => ({ ok: true }))
    const report = evaluateRouteAssurance(app, {
      rules: [
        { name: "public", match: { paths: ["/data/**"] }, forbid: [NIFRA_ASSURANCE.AUTHENTICATED] },
      ],
      flagClassifiedWithoutEvidence: true,
    })
    expect(report).toMatchObject({ ok: true, findings: [] })
  })
})

/**
 * Matching a rule on what a route DOES, not where it lives.
 *
 * A path glob is the wrong tool for "anything that writes to the database must be authenticated": it
 * breaks the moment a route moves, and it cannot see a route that acquired the capability later. The
 * declared tokens already reach reflection, so a policy can be written against them directly.
 */
describe("capability selector", () => {
  const app = server()
    .post("/orders", { capabilities: ["db.write"] }, () => ({ ok: true }))
    .get("/orders", { capabilities: ["db.read"] }, () => ({ items: [] }))
    .get("/health", () => ({ ok: true }))

  const report = evaluateRouteAssurance(app, {
    rules: [
      {
        name: "writes",
        match: { capabilities: ["db.write"] },
        require: [NIFRA_ASSURANCE.AUTHENTICATED],
      },
      { name: "rest", match: {}, require: [] },
    ],
  })

  test("classifies only the routes declaring the capability", () => {
    const ruleOf = (path: string, method: string): string | undefined =>
      report.routes.find((r) => r.path === path && r.method === method)?.rule
    expect(ruleOf("/orders", "POST")).toBe("writes")
    expect(ruleOf("/orders", "GET")).toBe("rest")
    expect(ruleOf("/health", "GET")).toBe("rest")
  })

  test("an unauthenticated write is a finding; a read is not", () => {
    const flagged = report.findings.map((f) => `${f.method} ${f.path}`)
    expect(flagged).toContain("POST /orders")
    expect(flagged).not.toContain("GET /orders")
  })

  test("matches when the route declares ANY of the listed tokens", () => {
    const many = evaluateRouteAssurance(app, {
      rules: [
        { name: "touches-db", match: { capabilities: ["db.read", "db.write"] }, require: [] },
        { name: "rest", match: {}, require: [] },
      ],
    })
    const rules = many.routes.map((r) => r.rule)
    expect(rules.filter((r) => r === "touches-db")).toHaveLength(2)
  })

  test("an empty capabilities selector is refused rather than matching nothing silently", () => {
    expect(() =>
      defineAssurancePolicy({ rules: [{ name: "x", match: { capabilities: [] }, require: [] }] }),
    ).toThrow(/non-empty/)
  })
})

/**
 * Naming exact tokens is precise but closed: a rule listing `db.write` does not cover `storage.write`,
 * so every policy has to enumerate every write token and a capability added later escapes the rule in
 * silence - the same fail-open shape as a misspelled selector key, arrived at by a different road.
 *
 * `access`/`zone` are keyed on what the capability IS. The test that matters here is the negative
 * control: a token the rule has never heard of is still caught.
 */
describe("access-class selector", () => {
  const definitions = [
    { id: "db.read", zone: "domain", access: "read" },
    { id: "db.write", zone: "domain", access: "write" },
    { id: "audit.write", zone: "operational", access: "write" },
  ] as const

  const evaluate = (
    source: unknown,
    rules: Parameters<typeof defineAssurancePolicy>[0]["rules"],
  ): ReturnType<typeof evaluateRouteAssurance> =>
    evaluateRouteAssurance(source, { rules }, { definitions })

  const ruleOf = (
    report: ReturnType<typeof evaluateRouteAssurance>,
    method: string,
    path: string,
  ): string | undefined => report.routes.find((r) => r.method === method && r.path === path)?.rule

  const WRITES = [
    {
      name: "authenticated-write",
      match: { access: "write", zone: "domain" },
      require: [NIFRA_ASSURANCE.AUTHENTICATED],
    },
    { name: "rest", match: {}, require: [] },
  ] as const

  test("matches a domain write and leaves a read alone", () => {
    const app = server()
      .post("/orders", { capabilities: ["db.write"] }, () => ({ ok: true }))
      .get("/orders", { capabilities: ["db.read"] }, () => ({ items: [] }))
      .get("/health", () => ({ ok: true }))
    const report = evaluate(app, [...WRITES])
    expect(ruleOf(report, "POST", "/orders")).toBe("authenticated-write")
    expect(ruleOf(report, "GET", "/orders")).toBe("rest")
    expect(ruleOf(report, "GET", "/health")).toBe("rest")
    expect(report.findings.map((f) => `${f.method} ${f.path}`)).toEqual(["POST /orders"])
  })

  test("catches a write token the rule never names", () => {
    // The whole point. `payments.charge` did not exist when the rule was written, and the rule is not
    // edited here - only the definitions the app already has to maintain for `nifra check`.
    const app = server().post("/charge", { capabilities: ["payments.charge"] }, () => ({
      ok: true,
    }))
    const report = evaluateRouteAssurance(
      app,
      { rules: [...WRITES] },
      { definitions: [...definitions, { id: "payments.charge", zone: "domain", access: "write" }] },
    )
    expect(ruleOf(report, "POST", "/charge")).toBe("authenticated-write")
    expect(report.ok).toBe(false)

    // Contrast: the exact-token selector this replaces does not see it at all.
    const byToken = evaluateRouteAssurance(app, {
      rules: [
        {
          name: "writes",
          match: { capabilities: ["db.write"] },
          require: [NIFRA_ASSURANCE.AUTHENTICATED],
        },
        { name: "rest", match: {}, require: [] },
      ],
    })
    expect(ruleOf(byToken, "POST", "/charge")).toBe("rest")
    expect(byToken.ok).toBe(true)
  })

  test("zone separates a business write from an operational one", () => {
    const app = server().post("/log", { capabilities: ["audit.write"] }, () => ({ ok: true }))
    expect(ruleOf(evaluate(app, [...WRITES]), "POST", "/log")).toBe("rest")
    expect(
      ruleOf(
        evaluate(app, [{ name: "any-write", match: { access: "write" }, require: [] }]),
        "POST",
        "/log",
      ),
    ).toBe("any-write")
  })

  test("access and zone must hold for the SAME capability", () => {
    // A route that reads business state and writes an audit log satisfies "domain" and "write"
    // separately. Combining halves of two different tokens would make the rule claim a business write
    // that never happens - and, worse, would match routes the policy author did not intend.
    const app = server().post("/report", { capabilities: ["db.read", "audit.write"] }, () => ({
      ok: true,
    }))
    expect(ruleOf(evaluate(app, [...WRITES]), "POST", "/report")).toBe("rest")
  })

  test("a declared token with no definition does not silently satisfy the rule", () => {
    // It cannot match, so the route falls through - which is why `unknown-capability` from capability
    // assurance is the other half of this gate and both run in `nifra check`.
    const app = server().post("/typo", { capabilities: ["db.writ"] }, () => ({ ok: true }))
    expect(ruleOf(evaluate(app, [...WRITES]), "POST", "/typo")).toBe("rest")
  })
})

/**
 * A class selector resolves through the capability definitions. With none supplied it can only match
 * nothing - and a rule that matches nothing does not fail, it lets the route fall past to whatever
 * laxer rule comes next. So the config is refused instead of shipping with its strictest rule inert.
 */
describe("class selector without definitions", () => {
  const rules = [
    {
      name: "writes",
      match: { access: "write" as const },
      require: [NIFRA_ASSURANCE.AUTHENTICATED],
    },
  ]

  test("the policy alone still validates - it is the evaluation that needs definitions", () => {
    expect(() => defineAssurancePolicy({ rules })).not.toThrow()
  })

  test("evaluating without definitions throws rather than matching nothing", () => {
    const app = server().post("/orders", { capabilities: ["db.write"] }, () => ({ ok: true }))
    expect(() => evaluateRouteAssurance(app, { rules })).toThrow(/no capability definitions/)
  })

  test("a config using the selector without a capabilities policy is refused", () => {
    const app = server().post("/orders", { capabilities: ["db.write"] }, () => ({ ok: true }))
    expect(() => defineAssuranceConfig({ source: app, policy: { rules } })).toThrow(
      /needs capability definitions/,
    )
  })

  test("the same config is accepted once the definitions exist", () => {
    const app = server().post("/orders", { capabilities: ["db.write"] }, () => ({ ok: true }))
    expect(() =>
      defineAssuranceConfig({
        source: app,
        policy: { rules: [...rules, { name: "rest", match: {}, require: [] }] },
        capabilities: {
          definitions: [{ id: "db.write", zone: "domain", access: "write" }],
          provenance: { imports: [], forbiddenImports: [] },
        },
      }),
    ).not.toThrow()
  })

  test("a policy with no class selector is unaffected by absent definitions", () => {
    const app = server().post("/orders", { capabilities: ["db.write"] }, () => ({ ok: true }))
    expect(
      evaluateRouteAssurance(app, {
        rules: [{ name: "writes", match: { capabilities: ["db.write"] }, require: [] }],
      }).ok,
    ).toBe(true)
  })

  test("an invalid access or zone value is refused", () => {
    expect(() =>
      defineAssurancePolicy({
        rules: [{ name: "x", match: { access: "delete" } as never, require: [] }],
      }),
    ).toThrow(/access selector/)
    expect(() =>
      defineAssurancePolicy({
        rules: [{ name: "x", match: { zone: "infra" } as never, require: [] }],
      }),
    ).toThrow(/zone selector/)
  })
})

/**
 * The selector is rebuilt from an allowlist of known keys, so anything unrecognised used to be dropped
 * in silence - and a selector that loses its only constraint matches EVERY route, so the rule swallows
 * everything after it. In a policy whose first rule is the lenient one, a single typo disables the rest
 * of the file. That is a fail-open in a security policy, so it is refused.
 */
describe("unknown selector keys", () => {
  test("a misspelled selector key is an error, not a rule that matches everything", () => {
    expect(() =>
      defineAssurancePolicy({
        rules: [{ name: "typo", match: { capabilites: ["db.write"] } as never, require: [] }],
      }),
    ).toThrow(/unknown selector key/)
  })

  test("a selector that can match nothing is an error, not an inert rule", () => {
    const policy = (match: Record<string, unknown>) =>
      defineAssurancePolicy({
        rules: [{ name: "strict", match, require: ["nifra.authenticated"] }],
      })
    expect(() => policy({ methods: [] })).toThrow(/methods selector must be a non-empty array/)
    expect(() => policy({ paths: [] })).toThrow(/paths selector must be a non-empty array/)
    expect(() => policy({ capabilities: ["Not A Token"] })).toThrow(/invalid capability/)
    const config = (token: string) =>
      defineAssuranceConfig({
        source: server(),
        policy: {
          rules: [{ name: "writes", match: { capabilities: [token] }, require: [] }],
        },
        capabilities: {
          definitions: [{ id: "db.write", zone: "domain", access: "write" }],
          provenance: { imports: [], forbiddenImports: [] },
        },
      })
    expect(() => config("db.wirte")).toThrow(/does not define/)
    expect(() => config("db.write")).not.toThrow()
  })

  test("the known keys are all still accepted", () => {
    expect(() =>
      defineAssurancePolicy({
        rules: [
          {
            name: "ok",
            match: {
              methods: ["POST"],
              paths: ["/a/**"],
              tools: false,
              capabilities: ["db.write"],
            },
            require: [],
          },
        ],
      }),
    ).not.toThrow()
  })
})

/**
 * "Every route that declares a response enforces it" used to need a path exemption for each route
 * without a response schema (no `hasResponse`), and a copy in every first-match rule (no additive
 * rules). Both are expressible now.
 */
describe("hasResponse selector and baseline rules", () => {
  const CONTRACT = "nifra.response-contract"
  const app = () =>
    server()
      .use(responseContract("enforce"))
      .get("/typed", { response: responseSchema }, () => ({ id: "1" }))
      .get("/plain", () => "ok")
  const unenforced = () =>
    server()
      .get("/typed", { response: responseSchema }, () => ({ id: "1" }))
      .get("/admin/typed", { response: responseSchema }, () => ({ id: "1" }))
      .get("/plain", () => "ok")

  test("hasResponse selects exactly the routes that declare a response", () => {
    const report = evaluateRouteAssurance(app(), {
      rules: [
        { name: "json", match: { hasResponse: true }, require: [CONTRACT] },
        { name: "rest", match: { hasResponse: false } },
      ],
    })
    expect(report.ok).toBe(true)
    expect(report.routes.map((route) => [route.path, route.rule])).toEqual([
      ["/typed", "json"],
      ["/plain", "rest"],
    ])
  })

  test("a baseline rule holds on every route it matches, whichever rule owns the route", () => {
    const report = evaluateRouteAssurance(unenforced(), {
      rules: [
        { name: "admin", match: { paths: ["/admin/**"] } },
        { name: "public", match: { paths: ["/**"] } },
      ],
      baseline: [{ name: "contracts", match: { hasResponse: true }, require: [CONTRACT] }],
    })
    expect(report.ok).toBe(false)
    expect(
      report.findings.map((finding) => [finding.path, finding.rule, finding.evidence]),
    ).toEqual([
      ["/typed", "contracts", CONTRACT],
      ["/admin/typed", "contracts", CONTRACT],
    ])
    const admin = report.routes.find((route) => route.path === "/admin/typed")
    expect(admin?.rule).toBe("admin")
    expect(admin?.missing).toEqual([CONTRACT])
    expect(
      evaluateRouteAssurance(app(), {
        rules: [{ name: "all", match: {} }],
        baseline: [{ name: "contracts", match: { hasResponse: true }, require: [CONTRACT] }],
      }).ok,
    ).toBe(true)
  })

  test("a baseline rule does not classify a route", () => {
    const report = evaluateRouteAssurance(app(), {
      rules: [{ name: "typed", match: { hasResponse: true } }],
      baseline: [{ name: "contracts", match: {}, forbid: ["nifra.authenticated"] }],
    })
    expect(report.findings.map((finding) => finding.code)).toEqual(["unclassified-route"])
  })

  test("baseline rules are validated like rules and share their names", () => {
    expect(() =>
      defineAssurancePolicy({
        rules: [],
        baseline: [{ name: "x", match: JSON.parse('{"hasResponse":"yes"}') }],
      }),
    ).toThrow(/hasResponse selector must be boolean/)
    expect(() =>
      defineAssurancePolicy({
        rules: [{ name: "same", match: {} }],
        baseline: [{ name: "same", match: {} }],
      }),
    ).toThrow(/duplicate rule name/)
    expect(() => defineAssurancePolicy({ rules: [], baseline: JSON.parse("{}") })).toThrow(
      /baseline must be an array/,
    )
  })
})

describe("defineAssuranceConfig invariants", () => {
  const base = { source: server(), policy: { rules: [{ name: "all", match: {}, require: [] }] } }
  const executor = (request: Request) => new Response(request.url)

  test("an executor, a setup, or both is accepted, and the fixture options are kept", () => {
    const setup = async () => ({ executor })
    const prepareRequest = (request: Request) => request
    const config = defineAssuranceConfig({
      ...base,
      invariants: {
        setup,
        witnesses: { "POST /pay": { body: { amount: 3 } } },
        prepareRequest,
        maxMutationsPerInput: 4,
      },
    })
    expect(config.invariants?.setup).toBe(setup)
    expect(config.invariants?.prepareRequest).toBe(prepareRequest)
    expect(config.invariants?.witnesses).toEqual({ "POST /pay": { body: { amount: 3 } } })
    expect(config.invariants?.maxMutationsPerInput).toBe(4)
    expect(Object.isFrozen(config.invariants)).toBe(true)
    expect(() => defineAssuranceConfig({ ...base, invariants: { executor } })).not.toThrow()
  })

  test("defining the config never calls setup", () => {
    let calls = 0
    defineAssuranceConfig({
      ...base,
      invariants: {
        setup: async () => {
          calls++
        },
      },
    })
    expect(calls).toBe(0)
  })

  test("malformed invariant options are refused at definition", () => {
    const refuse = (invariants: unknown, message: RegExp) =>
      expect(() =>
        // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: deliberately malformed input, to prove the runtime check refuses what the type already would.
        defineAssuranceConfig({ ...base, invariants } as never),
      ).toThrow(message)
    refuse({}, /needs an executor or a setup/)
    refuse({ executor: "http://target" }, /executor must be a function/)
    refuse({ setup: {} }, /invariants.setup must be a function/)
    refuse({ executor, prepareRequest: true }, /invariants.prepareRequest must be a function/)
    refuse({ executor, include: 1 }, /invariants.include must be a function/)
    refuse({ executor, isRejected: "422" }, /invariants.isRejected must be a function/)
    refuse({ executor, witnesses: [] }, /witnesses must map/)
    refuse({ executor, witnesses: { "GET /": null } }, /witnesses\["GET \/"\] must be an object/)
    refuse({ executor, maxMutationsPerInput: 0 }, /maxMutationsPerInput must be a positive integer/)
    refuse(
      { executor, maxMutationsPerInput: 1.5 },
      /maxMutationsPerInput must be a positive integer/,
    )
  })
})

describe("assurance validation and config edges", () => {
  test("assure() accepts an array and rejects invalid scope or non-server target", () => {
    const app = server().get("/ok", () => ({ ok: true }))
    assure(app, [
      { id: "test.one", source: "gateway" },
      { id: "test.two", source: "gateway", scope: "subsequent" },
    ])
    app.get("/later", () => ({ ok: true }))
    expect(evidence(app, "/ok")).toEqual(["test.one"])
    expect(evidence(app, "/later")).toEqual(["test.two", "test.one"])
    expect(() => assure(app, { id: "test.bad", source: "gw", scope: "plugin" })).toThrow(
      /scope "plugin" may only annotate/,
    )
    expect(() => assure({}, { id: "test.bad", source: "gw" })).toThrow(/expected a nifra server/)
  })

  test("defineAssurancePolicy rejects invalid selectors and overlapping require/forbid", () => {
    const bad = (rule: Record<string, unknown>, pattern: RegExp) =>
      // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: testing runtime validation on malformed policy rules.
      expect(() => defineAssurancePolicy({ rules: [rule as never] })).toThrow(pattern)

    bad({ name: "x", match: { bodyLimit: "huge" } }, /bodyLimit selector/)
    bad({ name: "x", match: { methods: [] } }, /methods selector must be a non-empty/)
    bad({ name: "x", match: { exceptMethods: [] } }, /exceptMethods selector must be a non-empty/)
    bad({ name: "x", match: { paths: [] } }, /paths selector must be a non-empty/)
    bad({ name: "x", match: { capabilities: [] } }, /capabilities selector must be a non-empty/)
    bad({ name: "x", match: { capabilities: ["BAD SPACE"] } }, /selects invalid capability/)
    bad({ name: "x", match: { access: "delete" } }, /access selector/)
    bad({ name: "x", match: { zone: "public" } }, /zone selector/)
    bad({ name: "x", match: { classificationAtLeast: "top" } }, /classificationAtLeast/)
    bad({ name: "x", match: {}, requireProvenance: "guess" }, /requireProvenance/)
    bad(
      { name: "x", match: {}, requireCsrfWithAuthenticated: "yes" },
      /requireCsrfWithAuthenticated must be boolean/,
    )
    bad(
      { name: "x", match: {}, require: ["test.a"], forbid: ["test.a"] },
      /both requires and forbids/,
    )
  })

  test("applyInvariantSetup merges setup results and rejects malformed outputs", () => {
    const staticExec = () => new Response("static")
    const setupExec = () => new Response("setup")
    const prep = (req: Request) => req
    const baseInv = {
      executor: staticExec,
      witnesses: { "GET /a": { auth: "unauthenticated" as const } },
    }
    expect(applyInvariantSetup(baseInv, undefined)).toEqual({
      invariants: baseInv,
      setupWitnesses: [],
    })
    const applied = applyInvariantSetup(baseInv, {
      executor: setupExec,
      prepareRequest: prep,
      witnesses: { "POST /b": { body: { ok: true } } },
    })
    expect(applied.setupWitnesses).toEqual(["POST /b"])
    expect(applied.invariants.executor).toBe(setupExec)
    expect(applied.invariants.prepareRequest).toBe(prep)
    expect(applied.invariants.witnesses).toEqual({
      "GET /a": { auth: "unauthenticated" },
      "POST /b": { body: { ok: true } },
    })

    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: testing runtime validation on malformed setup return values.
    expect(() => applyInvariantSetup(baseInv, null as never)).toThrow(/must resolve to an object/)
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: testing runtime validation on malformed setup fields.
    expect(() => applyInvariantSetup(baseInv, { teardown: "no" } as never)).toThrow(
      /invariants.setup\(\).teardown must be a function/,
    )
  })

  test("defineAssuranceConfig validates manifest, rulePacks, assureSink, idempotency, size, and definitions", () => {
    const base = { source: server(), policy: { rules: [{ name: "all", match: {} }] } }
    expect(() => defineAssuranceConfig({ ...base, manifest: { path: "  " } })).toThrow(
      /manifest path must be non-empty/,
    )
    expect(() =>
      // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: testing invalid signer validation.
      defineAssuranceConfig({ ...base, manifest: { signer: "nope" as never } }),
    ).toThrow(/manifest signer must be a function/)
    expect(() =>
      // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: testing invalid rulePacks validation.
      defineAssuranceConfig({ ...base, rulePacks: "nope" as never }),
    ).toThrow(/rulePacks must be an array/)
    expect(() =>
      // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: testing invalid rule pack name.
      defineAssuranceConfig({ ...base, rulePacks: [{ name: "", rules: [] }] as never }),
    ).toThrow(/rule pack name must be non-empty/)
    expect(() =>
      defineAssuranceConfig({
        ...base,
        // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: testing duplicate rule pack detection.
        rulePacks: [
          { name: "p", rules: [] },
          { name: "p", rules: [] },
        ] as never,
      }),
    ).toThrow(/duplicate rule pack/)
    expect(() =>
      // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: testing invalid assureSink.
      defineAssuranceConfig({ ...base, assureSink: [] as never }),
    ).toThrow(/assureSink must be an object/)
    expect(() =>
      // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: testing assureSink missing record fn.
      defineAssuranceConfig({ ...base, assureSink: {} as never }),
    ).toThrow(/assureSink.record must be a function/)
    expect(() =>
      // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: testing invalid idempotency workloads.
      defineAssuranceConfig({ ...base, idempotency: "bad" as never }),
    ).toThrow(/idempotency must be an array/)
    expect(() =>
      // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: testing invalid idempotency workload item.
      defineAssuranceConfig({ ...base, idempotency: [{ name: "", run: () => {} }] as never }),
    ).toThrow(/idempotency workloads require name and run/)
    expect(() =>
      // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: testing invalid size config.
      defineAssuranceConfig({ ...base, size: [] as never }),
    ).toThrow(/size must be an object/)
    expect(() =>
      // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: testing unknown size key.
      defineAssuranceConfig({ ...base, size: { extra: 1 } as never }),
    ).toThrow(/unknown size key/)
    expect(() =>
      // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: testing non-string size.outDir.
      defineAssuranceConfig({ ...base, size: { outDir: 123 } as never }),
    ).toThrow(/size.outDir must be a string/)
    expect(() => defineAssuranceConfig({ ...base, size: { maxBytes: -1 } })).toThrow(
      /size.maxBytes must be a non-negative number/,
    )

    const okConfig = defineAssuranceConfig({
      ...base,
      manifest: {
        path: "dist/manifest.json",
        signer: () => ({
          algorithm: "Ed25519",
          keyId: "k1",
          sign: () => new Uint8Array(64),
        }),
      },
      rulePacks: [{ name: "pack", rules: [] }],
      assureSink: { record: () => {} },
      idempotency: [
        { name: "w", run: async () => ({ method: "POST", path: "/w", entries: [], declared: [] }) },
      ],
      size: { outDir: "dist", maxBytes: 100, maxGzipBytes: 50 },
    })
    expect(okConfig.size?.maxBytes).toBe(100)
    expect(okConfig.rulePacks).toHaveLength(1)

    expect(() =>
      evaluateRouteAssurance(
        server().get("/x", () => ({ ok: true })),
        {
          rules: [{ name: "need-def", match: { access: "write" } }],
        },
      ),
    ).toThrow(/no capability definitions were supplied/)
    const flagged = evaluateRouteAssurance(
      server().get("/x", () => ({ ok: true })),
      {
        rules: [{ name: "label-only", match: {} }],
        flagClassifiedWithoutEvidence: true,
      },
    )
    expect(flagged.findings[0]?.code).toBe("classified-no-evidence")
  })
})
