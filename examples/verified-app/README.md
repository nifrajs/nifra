# Formally Verified Full-Stack App (L0 → L5)

A minimal Nifra application that reaches **L5 (`formally verified`)** across both backend and frontend using `@nifrajs/verify` and `nifra verify`:

- **`backend/policy.ts`** (`"use nifra-verified"`):
  - `canReadOrder` — Z3 SMT proof (`definePolicyProof`) that guests are always denied and cross-tenant reads are impossible across all symbolic inputs.
  - `refundBalance` — Z3 SMT proof (`defineContractProof`) that valid refunds never produce a negative balance and preserve exact conservation (`next + amount === balance`).
- **`frontend/checkout.ts`** (`"use nifra-verified"`):
  - `checkoutTransition` — Exhaustive BFS state-machine proof (`defineStateMachine`) for safety (no unauthenticated submit, tenant cache cleared on sign-out) and reachability: from every submitting state some path leads back to idle. It does not prove that every run settles.
  - `predictCart` / `applyCartServer` / `reconcileCart` — Predictive UI convergence proof (`definePredictiveProof`), bounded to the sample deltas `1` and `2`, at most three dispatches and two operations in flight, with responses delivered in any order.

## Commands

Install [Z3](https://github.com/Z3Prover/z3) first: it discharges the SMT obligations. If the binary is
not on a standard path, set `NIFRA_Z3_PATH` to it.

```bash
# 1. Emit L2 capability lockfile and L3 route trust manifest
bunx nifra capabilities snapshot
bunx nifra manifest emit

# 2. Discharge all L5 obligations and emit nifra.proof.json
bunx nifra verify --emit-cert

# 3. Verify the full cumulative L0 → L5 ladder
bunx nifra levels --min 5

# 4. Emit SARIF diagnostics for GitHub Code Scanning
bunx nifra verify --verify-cert --sarif
```

## Coding Agent CEGIS Loop (MCP)

Coding agents connected to `nifra mcp` can call `nifra_verify` directly to receive structured `NF-V###` diagnostics with Z3 counterexamples or shortest BFS traces, patch the code, and re-verify until `ok: true`. Operator-only Ed25519 signing (`--sign <key-ref>`) remains CLI-only and is blocked on MCP.
