---
"@nifrajs/verify": minor
"@nifrajs/cli": minor
"@nifrajs/core": minor
---

Add L5 formal verification on `@nifrajs/verify-core`: `@nifrajs/verify`, `nifra verify`, route
binding, proof certificates for a project and zero-code auto-extraction.

What a proof claims is narrower than "the code is correct":

- Integer domains are JavaScript's safe range, and arithmetic that can leave it is not proved.
  Arithmetic on reals is not modelled. A TypeScript `number` in an extracted proof is a real.
- A route is proved through a helper only when its handler answers with that helper.
- `defineAgentCapability` predictors get no extracted convergence proof: declare
  `definePredictiveProof` with a server model.
- A state-machine liveness rule shows that a target state stays reachable, not that every run gets there.

`nifra verify` and the `nifra_verify` MCP tool now run formal verification. The package-script
feedback plan they ran by default is gone; `--release` still runs the release plan.

A route is proved through a helper only when the registration the running app reports uses a handler
that does nothing but pass validated request values to it and return the result. Arithmetic has to be
exact only on the paths that run it.

`defineAssuranceConfig` accepts a `verification` block, typed as `FormalVerificationConfig` in
`@nifrajs/core/assurance`, that configures what `nifra verify` proves and how its certificate is signed.
