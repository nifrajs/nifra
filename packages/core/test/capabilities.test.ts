import { describe, expect, test } from "bun:test"
import { NIFRA_ASSURANCE, withRouteAssurance } from "../src/assurance.ts"
import {
  attachCapabilityJournal,
  CapabilityAdmissionAbortedError,
  CapabilityDeniedError,
  type CapabilityExecutionJournal,
  CapabilityInterceptorProtocolError,
  CapabilityInterceptorTimeoutError,
  CapabilityJournalTransitionError,
  capabilityJournalOf,
  declaredCapabilities,
  defineCapabilityPolicy,
  evaluateCapabilityAssurance,
  executeCapability,
  narrowCapabilityContext,
  recordCapabilityOutcome,
  snapshotCapabilities,
  useCapability,
} from "../src/capabilities.ts"
import { server } from "../src/index.ts"
import {
  CAPABILITY_GUARD,
  createCapabilityGuard,
  normalizeRouteCapabilities,
} from "../src/internal/capability-runtime.ts"
import { defineContract, implement } from "../src/server/contract.ts"
import { method } from "../src/server/methods.ts"

const policy = defineCapabilityPolicy({
  definitions: [
    { id: "db.read", zone: "domain", access: "read" },
    { id: "db.write", zone: "domain", access: "write", idempotency: "request" },
    {
      id: "payments.charge",
      zone: "domain",
      access: "write",
      idempotency: "durable",
    },
    { id: "telemetry.write", zone: "operational", access: "write" },
  ],
  provenance: { imports: [], forbiddenImports: [] },
})

describe("route capabilities", () => {
  test("attaches a capability journal to request context", () => {
    const journal: CapabilityExecutionJournal = {
      intent() {},
      executing() {},
      committed() {},
      failed() {},
    }
    const context = {}
    attachCapabilityJournal(context, journal)
    expect(capabilityJournalOf(context)).toBe(journal)
  })

  test("caps interceptor timeouts that JavaScript timers would wrap", async () => {
    const app = server()
      .aroundCapability(
        async (_event, next) => {
          await new Promise((resolve) => setTimeout(resolve, 5))
          await next()
        },
        { timeoutMs: 2_147_483_648 },
      )
      .get("/", { capabilities: ["db.read"] }, async (c) =>
        executeCapability(c, "db.read", {}, async () => ({ ok: true })),
      )
    expect((await app.fetch(new Request("http://nifra.test/"))).status).toBe(200)
  })

  test("aroundCapability asynchronously admits each executeCapability call before the effect", async () => {
    const order: string[] = []
    const events: unknown[] = []
    const app = server()
      .aroundCapability(async (event, next) => {
        order.push("policy:before")
        events.push(event)
        await Promise.resolve()
        await next()
        order.push("policy:after")
      })
      .post("/orders", { capabilities: ["db.write"] }, async (c) => {
        await executeCapability(c, "db.write", { target: "repo:orders" }, async () => {
          order.push("effect")
        })
        return { ok: true }
      })

    expect(
      (await app.fetch(new Request("http://nifra.test/orders", { method: "POST" }))).status,
    ).toBe(200)
    expect(order).toEqual(["policy:before", "policy:after", "effect"])
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({
      capability: "db.write",
      method: "POST",
      path: "/orders",
      target: "repo:orders",
    })
    expect(events[0]).not.toHaveProperty("context")
    expect(events[0]).not.toHaveProperty("request")
  })

  test("request cancellation aborts pending capability admission before the effect runs", async () => {
    let admissionAborted = false
    let executed = false
    const app = server({
      requestTimeoutMs: 5,
      logger: { debug() {}, info() {}, warn() {}, error() {} },
    })
      .aroundCapability(
        async ({ signal }) => {
          await new Promise<void>((resolve) => {
            signal.addEventListener(
              "abort",
              () => {
                admissionAborted = true
                resolve()
              },
              { once: true },
            )
          })
        },
        { timeoutMs: 1_000 },
      )
      .post("/orders", { capabilities: ["db.write"] }, async (c) => {
        await executeCapability(c, "db.write", {}, async () => {
          executed = true
        })
      })

    const response = await app.fetch(new Request("http://nifra.test/orders", { method: "POST" }))
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(response.status).toBe(503)
    expect(admissionAborted).toBe(true)
    expect(executed).toBe(false)
  })

  test("interceptor metadata is validated even when the effect ledger is not installed", async () => {
    let intercepted = false
    let executed = false
    const app = server({ logger: { debug() {}, info() {}, warn() {}, error() {} } })
      .aroundCapability(async (_event, next) => {
        intercepted = true
        await next()
      })
      .post("/orders", { capabilities: ["db.write"] }, async (c) => {
        await executeCapability(c, "db.write", { target: "bad\nmetadata" }, async () => {
          executed = true
        })
      })

    expect(
      (await app.fetch(new Request("http://nifra.test/orders", { method: "POST" }))).status,
    ).toBe(500)
    expect(intercepted).toBe(false)
    expect(executed).toBe(false)
  })

  test("a next() called after its interceptor returned runs nothing past it", async () => {
    let late: (() => Promise<void>) | undefined
    let deeper = 0
    let executed = false
    const app = server({ logger: { debug() {}, info() {}, warn() {}, error() {} } })
      .aroundCapability(async (_event, next) => {
        late = next
      })
      .aroundCapability(async (_event, next) => {
        deeper += 1
        await next()
      })
      .post("/orders", { capabilities: ["db.write"] }, async (c) => {
        await executeCapability(c, "db.write", {}, async () => {
          executed = true
        })
      })

    expect(
      (await app.fetch(new Request("http://nifra.test/orders", { method: "POST" }))).status,
    ).toBe(500)
    await expect(late?.()).rejects.toThrow("after it returned")
    expect(deeper).toBe(0)
    expect(executed).toBe(false)
  })

  test("reflects normalized declarations and denies an undeclared runtime effect", async () => {
    const observed: unknown[] = []
    const app = server({ onCapabilityUse: (event) => observed.push(event) }).post(
      "/orders",
      { capabilities: ["db.write", "db.write"] },
      (c) => {
        expect(declaredCapabilities(c)).toEqual(["db.write"])
        useCapability(c, "db.write")
        expect(() => useCapability(c, "payments.charge")).toThrow("not declared")
        return { ok: true }
      },
    )

    expect(app.routes()[0]?.capabilities).toEqual(["db.write"])
    expect(
      (await app.fetch(new Request("http://nifra.test/orders", { method: "POST" }))).status,
    ).toBe(200)
    expect(observed).toEqual([{ capability: "db.write", method: "POST", path: "/orders" }])
  })

  test("a beacon on an unclassified route fails closed", async () => {
    const app = server().post("/unsafe", (c) => {
      useCapability(c, "db.write")
      return { ok: true }
    })
    expect(
      (await app.fetch(new Request("http://nifra.test/unsafe", { method: "POST" }))).status,
    ).toBe(500)
  })

  test("contract implementation preserves capability declarations", () => {
    const contract = defineContract({
      list: { method: "GET", path: "/orders", capabilities: ["db.read"] },
    } as const)
    const app = implement(contract, { list: () => [] })
    expect(app.routes()[0]?.capabilities).toEqual(["db.read"])
  })
})

describe("capability assurance", () => {
  test("policy construction rejects ambiguous or malformed security policy", () => {
    expect(() => defineCapabilityPolicy({ definitions: [] } as never)).toThrow("provenance")
    const make = (definition: unknown) =>
      defineCapabilityPolicy({
        definitions: [definition] as never,
        provenance: { imports: [], forbiddenImports: [] },
      })
    expect(() => make({ id: "Not Valid", zone: "domain", access: "read" })).toThrow("invalid")
    expect(() =>
      defineCapabilityPolicy({
        definitions: [
          { id: "db.read", zone: "domain", access: "read" },
          { id: "db.read", zone: "domain", access: "read" },
        ],
        provenance: { imports: [], forbiddenImports: [] },
      }),
    ).toThrow("duplicate")
    expect(() => make({ id: "x.read", zone: "invalid", access: "read" })).toThrow("zone")
    expect(() => make({ id: "x.read", zone: "domain", access: "invalid" })).toThrow("access")
    expect(() =>
      make({ id: "x.read", zone: "domain", access: "read", idempotency: "request" }),
    ).toThrow("cannot require")
    expect(() =>
      defineCapabilityPolicy({
        definitions: [{ id: "db.read", zone: "domain", access: "read" }],
        provenance: {
          imports: [{ specifier: "bad\nmodule", capabilities: ["db.read"] }],
          forbiddenImports: [],
        },
      }),
    ).toThrow("specifier")
    expect(() =>
      defineCapabilityPolicy({
        definitions: [{ id: "db.read", zone: "domain", access: "read" }],
        provenance: {
          imports: [{ specifier: "@app/db", capabilities: ["db.write"] }],
          forbiddenImports: [],
        },
      }),
    ).toThrow("unknown")
    expect(() =>
      defineCapabilityPolicy({
        definitions: [],
        provenance: {
          imports: [],
          forbiddenImports: [{ specifier: "pg", reason: " " }],
        },
      }),
    ).toThrow("reason")
    expect(() =>
      defineCapabilityPolicy({
        definitions: [],
        provenance: {
          imports: [],
          forbiddenImports: [],
          routeModules: [{ match: {}, modules: [] }],
        },
      }),
    ).toThrow("module")
  })

  test("finds evidence beyond declarations and safe-method domain writes", () => {
    const app = server()
      .get("/bad", { capabilities: ["db.write", "telemetry.write"] }, () => ({ ok: true }))
      .get("/read", { capabilities: ["db.read"] }, () => ({ ok: true }))
    const report = evaluateCapabilityAssurance(app, policy, {
      routes: [
        {
          method: "GET",
          path: "/read",
          covered: true,
          evidence: [{ id: "db.write", kind: "static", source: "app-db" }],
        },
        { method: "GET", path: "/bad", covered: true, evidence: [] },
      ],
    })

    expect(report.findings.map((finding) => finding.code)).toEqual([
      // `/bad` DECLARES a domain write on a GET. That is an HTTP semantics error the developer wrote
      // on purpose, and "cannot carry" is the right thing to say about it.
      "safe-method-domain-write",
      "missing-request-idempotency",
      // `/read` only REACHES one. Different cause, different fix, one finding.
      "unconfined-write-reach",
      "missing-request-idempotency",
    ])
    expect(report.routes.find((route) => route.path === "/read")?.unproven).toEqual(["db.read"])
  })

  test("an OPTIONS route is held to the same rule as a GET, declared or reached", () => {
    const app = server()
      .use(method("OPTIONS", "/declares", { capabilities: ["db.write"] }, () => ({ ok: true })))
      .use(method("OPTIONS", "/reaches", () => ({ ok: true })))
    const report = evaluateCapabilityAssurance(app, policy, {
      routes: [
        { method: "OPTIONS", path: "/declares", covered: true, evidence: [] },
        {
          method: "OPTIONS",
          path: "/reaches",
          covered: true,
          evidence: [{ id: "db.write", kind: "static", source: "app-db" }],
        },
      ],
    })
    const codes = (path: string) =>
      report.findings.filter((finding) => finding.path === path).map((finding) => finding.code)
    expect(codes("/declares")).toContain("safe-method-domain-write")
    expect(codes("/reaches")).toContain("unconfined-write-reach")
    expect(report.ok).toBe(false)
  })

  /**
   * Reach is computed from the module that registers a route, so a read endpoint sitting beside a write
   * seam has write powers in scope. Reporting that as "evidence exceeds its declaration" AND "a safe
   * method cannot carry a domain write" is a dead end: both are true, they ask for opposite things, and
   * neither names the fix, which is to confine the reach rather than to argue about the declaration.
   */
  describe("unconfined write reach", () => {
    const reaching = (method: "GET" | "POST", declared: readonly string[]) => {
      const app =
        method === "GET"
          ? server().get("/x", { capabilities: [...declared] }, () => ({ ok: true }))
          : server().post("/x", { capabilities: [...declared] }, () => ({ ok: true }))
      return evaluateCapabilityAssurance(app, policy, {
        routes: [
          {
            method,
            path: "/x",
            covered: true,
            evidence: [{ id: "db.write", kind: "static", source: "app-db" }],
          },
        ],
      })
    }

    test("replaces the contradictory pair with one finding that names the fix", () => {
      const codes = reaching("GET", []).findings.map((f) => f.code)
      expect(codes).toContain("unconfined-write-reach")
      expect(codes).not.toContain("undeclared-capability-evidence")
      expect(codes).not.toContain("safe-method-domain-write")

      const finding = reaching("GET", []).findings.find((f) => f.code === "unconfined-write-reach")
      expect(finding?.capability).toBe("db.write")
      expect(finding?.message).toMatch(/move the route or the effect/)
    })

    test("still fails the report - this is a rename, not an exemption", () => {
      expect(reaching("GET", []).ok).toBe(false)
    })

    test("an unsafe method reaching an undeclared write is unchanged", () => {
      // A POST can legitimately declare a domain write, so there is no dead end and nothing to reword:
      // the route really does just need to declare what it reaches.
      const codes = reaching("POST", []).findings.map((f) => f.code)
      expect(codes).toContain("undeclared-capability-evidence")
      expect(codes).not.toContain("unconfined-write-reach")
    })

    test("a GET that DECLARES the write is still told it cannot carry one", () => {
      const codes = reaching("GET", ["db.write"]).findings.map((f) => f.code)
      expect(codes).toContain("safe-method-domain-write")
      expect(codes).not.toContain("unconfined-write-reach")
    })

    test("a GET reaching an undeclared READ is unaffected", () => {
      const app = server().get("/x", () => ({ ok: true }))
      const codes = evaluateCapabilityAssurance(app, policy, {
        routes: [
          {
            method: "GET",
            path: "/x",
            covered: true,
            evidence: [{ id: "db.read", kind: "static", source: "app-db" }],
          },
        ],
      }).findings.map((f) => f.code)
      expect(codes).toContain("undeclared-capability-evidence")
      expect(codes).not.toContain("unconfined-write-reach")
    })
  })

  test("requires effect-specific request and durable command evidence", () => {
    const idempotent = withRouteAssurance((c: unknown) => c, {
      id: NIFRA_ASSURANCE.IDEMPOTENCY_KEY,
      source: "test-idempotency",
      scope: "plugin",
    })
    const durable = withRouteAssurance((c: unknown) => c, {
      id: NIFRA_ASSURANCE.DURABLE_COMMAND,
      source: "test-command",
      scope: "plugin",
    })
    const app = server()
      .post("/db", { capabilities: ["db.write"] }, idempotent as never)
      .post("/charge", { capabilities: ["payments.charge"] }, durable as never)
    const report = evaluateCapabilityAssurance(app, policy, {
      routes: [
        {
          method: "POST",
          path: "/db",
          covered: true,
          evidence: [{ id: "db.write", kind: "static", source: "app-db" }],
        },
        {
          method: "POST",
          path: "/charge",
          covered: true,
          evidence: [{ id: "payments.charge", kind: "static", source: "app-billing" }],
        },
      ],
    })
    expect(report).toMatchObject({ ok: true, findings: [] })
  })

  test("fails closed for unknown declarations, missing coverage, and missing durable proof", () => {
    const app = server().post(
      "/charge",
      { capabilities: ["payments.charge", "unknown.effect"] },
      () => null,
    )
    const report = evaluateCapabilityAssurance(app, policy, { routes: [] })
    expect(report.findings.map((finding) => finding.code)).toEqual([
      "unknown-capability",
      "provenance-uncovered",
      "missing-durable-idempotency",
    ])
  })

  test("runtime input validation rejects malformed tokens", () => {
    expect(() => useCapability({}, "Not Valid")).toThrow("invalid runtime capability")
  })

  test("snapshots are deterministic and contain tokens only", () => {
    const app = server()
      .post("/z", { capabilities: ["db.write"] }, () => null)
      .get("/a", { capabilities: ["db.read"] }, () => null)
    const report = evaluateCapabilityAssurance(app, policy, {
      routes: [
        { method: "POST", path: "/z", covered: true, evidence: [] },
        { method: "GET", path: "/a", covered: true, evidence: [] },
      ],
    })
    expect(snapshotCapabilities(report)).toEqual({
      nifraCapabilities: 1,
      routes: [
        { method: "GET", path: "/a", declared: ["db.read"], evidenced: [], unproven: ["db.read"] },
        {
          method: "POST",
          path: "/z",
          declared: ["db.write"],
          evidenced: [],
          unproven: ["db.write"],
        },
      ],
    })
  })
})

describe("capability ids", () => {
  const route = (id: string) => () => server().get("/", { capabilities: [id] }, () => ({}))

  test("join lowercase segments with `.`, `-` or `_`", () => {
    for (const id of ["db.read", "db.read-only", "db.read_only", "tool.execute.archive_notes"])
      expect(route(id)).not.toThrow()
  })

  test("refuse an empty segment, whichever separator leaves it", () => {
    for (const id of [
      "db..read",
      "db.-read",
      "db__read",
      "db._read",
      "db.read_",
      "_db",
      "Db.read",
      "bad\nid",
    ])
      expect(route(id)).toThrow(/invalid capability id/)
  })
})

describe("capability assurance boundaries and runtime semantics", () => {
  const untyped = (value: unknown) => JSON.parse(JSON.stringify(value))
  test("error classes expose stable names and messages", () => {
    expect(new CapabilityDeniedError("db.write", "e1").name).toBe("CapabilityDeniedError")
    expect(new CapabilityAdmissionAbortedError("db.write", "e1").name).toBe(
      "CapabilityAdmissionAbortedError",
    )
    expect(new CapabilityInterceptorProtocolError("db.write", "e1").name).toBe(
      "CapabilityInterceptorProtocolError",
    )
    expect(new CapabilityInterceptorTimeoutError("db.write", "e1", 50).name).toBe(
      "CapabilityInterceptorTimeoutError",
    )
    const transition = new CapabilityJournalTransitionError("db.write", "e1", "committed")
    expect(transition.name).toBe("CapabilityJournalTransitionError")
    expect(transition.message).toContain("db.write durable committed transition failed")
  })

  test("defineCapabilityPolicy validates provenance, lockfile default, optional, idempotency, and routeModules", () => {
    expect(() => defineCapabilityPolicy({ definitions: [], provenance: untyped(null) })).toThrow(
      "provenance policy is required",
    )
    expect(() =>
      defineCapabilityPolicy({
        definitions: [
          { id: "db.write", zone: "domain", access: "write", idempotency: untyped("bad") },
        ],
        provenance: { imports: [], forbiddenImports: [] },
      }),
    ).toThrow("invalid idempotency")
    expect(() =>
      defineCapabilityPolicy({
        definitions: [{ id: "db.read", zone: "domain", access: "read" }],
        provenance: {
          imports: [{ specifier: "@app/db", capabilities: untyped("db.read") }],
          forbiddenImports: [],
        },
      }),
    ).toThrow("must be an array")
    expect(() =>
      defineCapabilityPolicy({
        definitions: [{ id: "db.read", zone: "domain", access: "read" }],
        provenance: {
          imports: [{ specifier: "@app/db", capabilities: ["bad\nid"] }],
          forbiddenImports: [],
        },
      }),
    ).toThrow("invalid import capability id")
    const minimalPolicy = defineCapabilityPolicy({
      definitions: [{ id: "db.read", zone: "domain", access: "read" }],
      provenance: { imports: [], forbiddenImports: [] },
    })
    expect("routeModules" in minimalPolicy.provenance).toBe(false)
    const bareMatchPolicy = defineCapabilityPolicy({
      definitions: [],
      provenance: {
        imports: [],
        forbiddenImports: [],
        routeModules: [{ match: {}, modules: ["routes/x.ts"] }],
      },
    })
    expect("methods" in (bareMatchPolicy.provenance.routeModules?.[0]?.match ?? {})).toBe(false)
    expect("paths" in (bareMatchPolicy.provenance.routeModules?.[0]?.match ?? {})).toBe(false)
    expect(() =>
      defineCapabilityPolicy({
        definitions: [],
        provenance: {
          imports: [],
          forbiddenImports: [],
          routeModules: [{ match: { methods: ["GET"], paths: ["/x"] }, modules: [" "] }],
        },
      }),
    ).toThrow("invalid route module")

    const full = defineCapabilityPolicy({
      definitions: [{ id: "db.read", zone: "domain", access: "read" }],
      provenance: {
        imports: [{ specifier: "@app/db", capabilities: ["db.read", "db.read"], optional: true }],
        forbiddenImports: [],
        routeModules: [{ match: { methods: ["get"], paths: ["/x"] }, modules: ["routes/x.ts"] }],
      },
    })
    expect(full.lockfile).toBe("capabilities.lock.json")
    expect(full.provenance.imports[0]?.optional).toBe(true)
    expect(full.provenance.imports[0]?.capabilities).toEqual(["db.read"])
    expect(full.provenance.routeModules?.[0]?.match.paths).toEqual(["/x"])
  })

  test("evaluateCapabilityAssurance filters malformed/duplicate evidence and snapshots classification + opaque mounts", () => {
    const app = server().get("/ok", { capabilities: ["db.read"] }, () => ({ ok: true }))
    const max256 = "s".repeat(256)
    const report = evaluateCapabilityAssurance(app, policy, {
      mounts: [
        {
          path: "/ext/*",
          opaque: "external proxy",
          routes: [{ method: "GET", path: "/ext/inner", capabilities: ["db.read"] }],
        },
      ],
      routes: [
        {
          method: "GET",
          path: "/ok",
          covered: true,
          evidence: [
            { id: "db.read", kind: "static", source: max256 },
            { id: "db.read", kind: "static", source: max256 },
            { id: "db.read", kind: "runtime", source: "ok" },
            { id: "db.read", kind: untyped("bogus"), source: "x" },
            { id: "db.read", kind: "static", source: "" },
            { id: "db.read", kind: "static", source: "s".repeat(257) },
            { id: "db.read", kind: "static", source: "bad\nsource" },
          ],
        },
      ],
    })
    const okRoute = report.routes.find((r) => r.path === "/ok")
    expect(okRoute?.evidence.map((e) => e.kind)).toEqual(["static", "runtime"])
    expect(okRoute?.unproven).toEqual([])
    const snap = snapshotCapabilities(report)
    const okSnap = snap.routes.find((r) => r.path === "/ok")
    expect(okSnap).toBeDefined()
    if (okSnap !== undefined) {
      expect("classification" in okSnap).toBe(false)
      expect("analysis" in okSnap).toBe(false)
    }
    expect(snap.routes.find((r) => r.path === "/ext/inner")?.analysis).toBe("declared")

    const withClassification = snapshotCapabilities({
      ok: true,
      routes: [
        {
          method: "GET",
          path: "/classified",
          declared: [],
          evidence: [],
          unproven: [],
          covered: true,
          classification: "pii",
        },
      ],
      findings: [],
    })
    expect(withClassification.routes[0]?.classification).toBe("pii")
  })

  test("capability-runtime guard, recordCapabilityOutcome, narrowCapabilityContext, and nested interceptors", async () => {
    expect(() => normalizeRouteCapabilities(untyped("not-array"))).toThrow(TypeError)
    const tracked: Array<{ readonly committed: boolean }> = []
    const used: string[] = []
    const ctx = {}
    Object.defineProperty(ctx, CAPABILITY_GUARD, {
      value: createCapabilityGuard(
        ["db.read", "db.write"],
        "POST",
        "/items",
        (ev) => used.push(ev.capability),
        (_c, committed) => tracked.push({ committed }),
        [],
        [],
      ),
    })

    useCapability(ctx, "db.read")
    recordCapabilityOutcome(ctx, "db.write", { phase: "failed", error: { code: "err" } })
    recordCapabilityOutcome(ctx, "db.write", { phase: "committed" })
    recordCapabilityOutcome(ctx, "db.write", { phase: "compensated" })
    expect(used).toEqual(["db.read"])
    expect(tracked).toEqual([
      { committed: false },
      { committed: false },
      { committed: true },
      { committed: true },
    ])

    const narrowed = narrowCapabilityContext(ctx, ["db.read"])
    useCapability(narrowed, "db.read")
    expect(() => useCapability(narrowed, "db.write")).toThrow("not declared")

    const bareGuard = createCapabilityGuard(
      ["db.read"],
      "GET",
      "/bare",
      undefined,
      undefined,
      [],
      [],
    )
    expect("onUse" in bareGuard).toBe(false)
    expect("trackEffect" in bareGuard).toBe(false)

    await expect(executeCapability(ctx, "db.write", {}, untyped("not-fn"))).rejects.toThrow(
      TypeError,
    )

    // Without optional target/digest/approval fields, authorize and journal.intent omit those keys.
    const noExtrasJournal: CapabilityExecutionJournal = {
      intent(entry) {
        expect("target" in entry).toBe(false)
        expect("digest" in entry).toBe(false)
        expect("identity" in entry).toBe(false)
      },
      executing() {},
      committed() {},
      failed() {},
    }
    await executeCapability(ctx, "db.write", { journal: noExtrasJournal }, async () => {})
    await executeCapability(
      ctx,
      "db.write",
      {
        approval: {
          tenantId: "t1",
          principalId: "p1",
          gate: {
            authorize(input) {
              expect("target" in input).toBe(false)
              expect("digest" in input).toBe(false)
              expect("resumeToken" in input).toBe(false)
            },
          },
        },
      },
      async () => {},
    )

    // Signal aborted while an interceptor is running rejects with CapabilityAdmissionAbortedError.
    const aborted = new AbortController()
    const order: string[] = []
    const abortedCtx = { signal: aborted.signal }
    Object.defineProperty(abortedCtx, CAPABILITY_GUARD, {
      value: createCapabilityGuard(
        ["db.write"],
        "POST",
        "/aborted",
        undefined,
        undefined,
        [
          {
            interceptor: () =>
              new Promise<void>(() => {
                aborted.abort()
              }),
            timeoutMs: 100,
          },
        ],
        [],
      ),
    })
    await expect(
      executeCapability(abortedCtx, "db.write", {}, async () => {}),
    ).rejects.toBeInstanceOf(CapabilityAdmissionAbortedError)

    const withExtrasJournal: CapabilityExecutionJournal = {
      intent(entry) {
        expect(entry.target).toBe("repo:orders")
        expect(entry.digest).toBe("b".repeat(64))
        expect(entry.identity).toEqual({ tenantId: "t1", principalId: "p1" })
      },
      executing() {},
      committed() {},
      failed() {},
    }
    const app = server({ logger: { debug() {}, info() {}, warn() {}, error() {} } })
      .aroundCapability(async (_ev, next) => {
        order.push("1:in")
        await next()
        order.push("1:out")
      })
      .aroundCapability(async (_ev, next) => {
        order.push("2:in")
        await next()
        order.push("2:out")
      })
      .post("/run", { capabilities: ["db.write"] }, async (c) => {
        await executeCapability(
          c,
          "db.write",
          {
            target: "repo:orders",
            digest: "b".repeat(64),
            journal: withExtrasJournal,
            approval: {
              tenantId: "t1",
              principalId: "p1",
              resumeToken: "rt1",
              gate: {
                authorize(input) {
                  expect(input.target).toBe("repo:orders")
                  expect(input.digest).toBe("b".repeat(64))
                  expect(input.resumeToken).toBe("rt1")
                },
              },
            },
          },
          async () => {
            order.push("exec")
          },
        )
        return { ok: true }
      })
    expect((await app.fetch(new Request("http://nifra.test/run", { method: "POST" }))).status).toBe(
      200,
    )
    expect(order).toEqual(["1:in", "2:in", "2:out", "1:out", "exec"])
  })

  test("covers policy routeModules methods, guardFor messages, trace presence/absence, unbounded signal, and interceptor bounds", async () => {
    const p = defineCapabilityPolicy({
      definitions: [{ id: "db.write", zone: "domain", access: "write" }],
      provenance: {
        imports: [],
        forbiddenImports: [],
        routeModules: [{ match: { methods: ["post"] }, modules: ["./routes/run.ts"] }],
      },
    })
    expect(p.provenance.routeModules?.[0]?.match.methods).toEqual(["POST"])

    expect(() => useCapability({}, "db.write")).toThrow(/no capability declaration/)
    const unguardedChild = narrowCapabilityContext({}, [])
    expect(() => useCapability(unguardedChild, "db.write")).toThrow(/no capability declaration/)

    await expect(
      // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: testing runtime guard for non-function executor
      executeCapability({}, "db.write", {}, "not-fn" as never),
    ).rejects.toThrow("capability assurance: executeCapability executor must be a function")

    // Unbounded signal fallback when context has no signal, plus trace absent vs present on lifecycle events
    const noTraceEvents: Array<{ trace?: unknown }> = []
    const noSignalCtx = {}
    Object.defineProperty(noSignalCtx, CAPABILITY_GUARD, {
      value: createCapabilityGuard(
        ["db.write"],
        "POST",
        "/no-sig",
        undefined,
        undefined,
        [],
        [(ev) => noTraceEvents.push(ev)],
      ),
    })
    await executeCapability(noSignalCtx, "db.write", {}, async (exec) => {
      expect(exec.signal).toBeInstanceOf(AbortSignal)
    })
    expect(noTraceEvents.length).toBeGreaterThan(0)
    expect("trace" in noTraceEvents[0]!).toBe(false)

    const traceEvents: Array<{ trace?: unknown }> = []
    const trace = { traceId: "a".repeat(32), spanId: "b".repeat(16), sampled: true }
    const tracedCtx = { trace }
    Object.defineProperty(tracedCtx, CAPABILITY_GUARD, {
      value: createCapabilityGuard(
        ["db.write"],
        "POST",
        "/traced",
        undefined,
        undefined,
        [],
        [(ev) => traceEvents.push(ev)],
      ),
    })
    await executeCapability(tracedCtx, "db.write", {}, async () => {})
    expect(traceEvents[0]?.trace).toEqual(trace)

    // parentSignal aborted during approval.gate.authorize reaches withInterceptorBound(parentSignal.aborted)
    const preAborted = new AbortController()
    let interceptorCalled = false
    const preAbortedCtx = { signal: preAborted.signal }
    Object.defineProperty(preAbortedCtx, CAPABILITY_GUARD, {
      value: createCapabilityGuard(
        ["db.write"],
        "POST",
        "/pre-abort",
        undefined,
        undefined,
        [
          {
            interceptor: async () => {
              interceptorCalled = true
            },
            timeoutMs: 50,
          },
        ],
        [],
      ),
    })
    await expect(
      executeCapability(
        preAbortedCtx,
        "db.write",
        {
          approval: {
            tenantId: "t1",
            principalId: "p1",
            gate: {
              authorize() {
                preAborted.abort()
              },
            },
          },
        },
        async () => {},
      ),
    ).rejects.toBeInstanceOf(CapabilityAdmissionAbortedError)
    expect(interceptorCalled).toBe(false)

    // clearTimeout prevents fast interceptor signal from aborting after timeoutMs; removeEventListener & once:true
    const listenerOps: Array<{ op: string; once?: boolean }> = []
    const fakeCtrl = new AbortController()
    const fakeSignal = fakeCtrl.signal
    const origAdd = fakeSignal.addEventListener.bind(fakeSignal)
    const origRemove = fakeSignal.removeEventListener.bind(fakeSignal)
    fakeSignal.addEventListener = (
      type: string,
      listener: EventListenerOrEventListenerObject,
      opts?: boolean | AddEventListenerOptions,
    ) => {
      listenerOps.push(
        typeof opts === "object" && opts.once !== undefined
          ? { op: "add", once: opts.once }
          : { op: "add" },
      )
      origAdd(type, listener, opts)
    }
    fakeSignal.removeEventListener = (
      type: string,
      listener: EventListenerOrEventListenerObject,
      opts?: boolean | EventListenerOptions,
    ) => {
      listenerOps.push({ op: "remove" })
      origRemove(type, listener, opts)
    }

    let capturedInterceptorSignal: AbortSignal | undefined
    const fastCtx = { signal: fakeSignal }
    Object.defineProperty(fastCtx, CAPABILITY_GUARD, {
      value: createCapabilityGuard(
        ["db.write"],
        "POST",
        "/fast",
        undefined,
        undefined,
        [
          {
            interceptor: async (ev, next) => {
              capturedInterceptorSignal = ev.signal
              await next()
            },
            timeoutMs: 15,
          },
        ],
        [],
      ),
    })
    await executeCapability(fastCtx, "db.write", {}, async () => {})
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(capturedInterceptorSignal?.aborted).toBe(false)
    expect(listenerOps).toEqual([{ op: "add", once: true }, { op: "remove" }])

    // Unawaited next() is still awaited by runCapabilityInterceptors; late next() after return does not leak unhandled rejection
    const seq: string[] = []
    let latePromise: Promise<void> | undefined
    const unawaitedCtx = {}
    Object.defineProperty(unawaitedCtx, CAPABILITY_GUARD, {
      value: createCapabilityGuard(
        ["db.write"],
        "POST",
        "/unawaited",
        undefined,
        undefined,
        [
          {
            interceptor: async (_ev, next) => {
              seq.push("1:start")
              void next()
              setTimeout(() => {
                latePromise = next()
              }, 0)
            },
            timeoutMs: 100,
          },
          {
            interceptor: async (_ev, next) => {
              await new Promise((r) => setTimeout(r, 10))
              seq.push("2:done")
              await next()
            },
            timeoutMs: 100,
          },
        ],
        [],
      ),
    })
    await executeCapability(unawaitedCtx, "db.write", {}, async () => {
      seq.push("exec")
    })
    expect(seq).toEqual(["1:start", "2:done", "exec"])
    await new Promise((r) => setTimeout(r, 15))
    expect(latePromise).toBeDefined()
    await expect(latePromise!).rejects.toBeInstanceOf(CapabilityInterceptorProtocolError)
  })
})
