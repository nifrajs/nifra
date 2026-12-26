# @nifrajs/verify

## 5.22.0

### Patch Changes

- Updated dependencies [036ec64]
- Updated dependencies [193bf37]
- Updated dependencies [4b12731]
- Updated dependencies [a5e4d38]
- Updated dependencies [cdeea12]
  - @nifrajs/core@5.22.0
  - @nifrajs/verify-core@5.22.0

## 5.21.0

### Minor Changes

- f3069ac: Add L5 formal verification on `@nifrajs/verify-core`: `@nifrajs/verify`, `nifra verify`, route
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

### Patch Changes

- Updated dependencies [e422a47]
- Updated dependencies [bc1f9fd]
- Updated dependencies [f3069ac]
- Updated dependencies [a6a1f35]
- Updated dependencies [98526da]
- Updated dependencies [eeb9e00]
- Updated dependencies [11c0754]
- Updated dependencies [532f1e1]
- Updated dependencies [889b840]
- Updated dependencies [7cc6ec3]
  - @nifrajs/core@5.21.0
  - @nifrajs/verify-core@5.21.0

## 5.20.0

- New package. Its first published release is the next version.
