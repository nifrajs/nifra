# `@nifrajs/verify-core`

Framework-agnostic formal verification engine for TypeScript with **zero framework dependencies** (`dependencies: {}`). Works standalone in Next.js, Express, Hono, Fastify, React, Bun, or Node—and serves as the foundation for Nifra's `@nifrajs/verify` L5 adapter.

## What's Included

- **AST Subset & Frontend Boundary Gate** (`checkVerifiedSubset`): Checks a syntactic TypeScript subset - it rejects a fixed list of ambient calls and type escape hatches, which is not a proof that a module has no side effects - (configurable directive, e.g. `"use verified"` or `"use nifra-verified"`) and blocks server/ORM imports (`node:*`, `bun:*`, `prisma`, `drizzle-orm`, `pg`, etc.) and raw HTML sinks (`innerHTML`, `dangerouslySetInnerHTML`) in frontend modules.
- **Z3 SMT Proofs** (`definePolicyProof`, `defineContractProof`, `v`): Proves authorization/tenant isolation and arithmetic/contract postconditions across all symbolic inputs with concrete counterexamples.
- **Finite-State & Interleaving Model Checkers** (`defineStateMachine`, `definePredictiveProof`, `defineSagaProof`): BFS checks for UI safety/liveness/identity-cache isolation, optimistic UI convergence, and crash/retry/compensation saga interleavings. The saga checker proves only the invariants it is given, so state atomicity as a `terminalInvariants` entry. A check is exhaustive only within its bounds, so set them for the application: predictive proofs default to `maxDispatches: 3` and `maxInFlight: 2`, sagas to `maxRetries: 1`, and every checker to `maxStates: 50000`.
- **Signed Proof Certificates & Standalone Runner** (`verifyProject`, `buildProofCertificate`, `signProofCertificate`, `verifyProofCertificateSignature`): Deterministic SHA-256 + Ed25519 certificates for CI gates and compliance attestation.

## Documentation

- Package card: [LLM.md](https://github.com/nifrajs/nifra/blob/main/packages/verify-core/LLM.md)
- Full index: [llms-full.txt](https://github.com/nifrajs/nifra/blob/main/llms-full.txt)
