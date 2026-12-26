# @nifrajs/coding-agent

## 5.22.0

### Patch Changes

- Updated dependencies [036ec64]
- Updated dependencies [193bf37]
- Updated dependencies [4b12731]
- Updated dependencies [a5e4d38]
- Updated dependencies [cdeea12]
  - @nifrajs/core@5.22.0
  - @nifrajs/agent@5.22.0
  - @nifrajs/jobs@5.22.0
  - @nifrajs/agent-protocol@5.22.0
  - @nifrajs/agent-review@5.22.0
  - @nifrajs/pi@5.22.0
  - @nifrajs/utils@5.22.0

## 5.21.0

### Patch Changes

- Updated dependencies [e422a47]
- Updated dependencies [bc1f9fd]
- Updated dependencies [f3069ac]
- Updated dependencies [98526da]
- Updated dependencies [eeb9e00]
- Updated dependencies [11c0754]
- Updated dependencies [532f1e1]
- Updated dependencies [889b840]
- Updated dependencies [7cc6ec3]
  - @nifrajs/core@5.21.0
  - @nifrajs/agent@5.21.0
  - @nifrajs/jobs@5.21.0
  - @nifrajs/agent-protocol@5.21.0
  - @nifrajs/agent-review@5.21.0
  - @nifrajs/pi@5.21.0
  - @nifrajs/utils@5.21.0

## 5.20.0

### Patch Changes

- 5a62dab: Clear non-test/non-benchmark anti-slop findings across testing, coding-agent, and middleware, and eliminate within-package clones in coding-agent and middleware (no public API behavior changes).
- 4a149f1: Shut down the coding-agent CLI and release its signal handlers when a command fails. Apply the configured prototype-key policy to properties on arrays returned by custom body decoders.
- Updated dependencies [7cfaa40]
- Updated dependencies [797851b]
- Updated dependencies [c4eab72]
- Updated dependencies [725b079]
- Updated dependencies [4a149f1]
  - @nifrajs/jobs@5.20.0
  - @nifrajs/pi@5.20.0
  - @nifrajs/agent@5.20.0
  - @nifrajs/agent-protocol@5.20.0
  - @nifrajs/agent-review@5.20.0
  - @nifrajs/core@5.20.0
  - @nifrajs/utils@5.20.0

## 5.19.0

### Patch Changes

- a6a912a: Speed up dynamic route lookup (`Router.matchNode` and direct cache state) and zero-parameter native GET/HEAD dispatch on Bun, extract `@nifrajs/web/internal/route-slot-host` so UI adapters do not pull `route-slot-runtime` into apps without `<RouteSlot>`, and remove duplicate `noHelperCopy` helpers.
  
  Query strings with `+` or percent escapes are decoded in place, and urlencoded form bodies use the same
  parser.
- Updated dependencies [15e8c22]
- Updated dependencies [34342fd]
- Updated dependencies [a6a912a]
- Updated dependencies [ff5f9f9]
- Updated dependencies [14f6b4a]
  - @nifrajs/core@5.19.0
  - @nifrajs/agent-protocol@5.19.0
  - @nifrajs/agent@5.19.0
  - @nifrajs/pi@5.19.0
  - @nifrajs/jobs@5.19.0
  - @nifrajs/agent-review@5.19.0
  - @nifrajs/utils@5.19.0

## 5.18.1

### Patch Changes

- Updated dependencies [6566eb8]
  - @nifrajs/core@5.18.1
  - @nifrajs/agent@5.18.1
  - @nifrajs/jobs@5.18.1
  - @nifrajs/agent-protocol@5.18.1
  - @nifrajs/agent-review@5.18.1
  - @nifrajs/pi@5.18.1
  - @nifrajs/utils@5.18.1

## 5.18.0

### Minor Changes

- 702ce70: Add S3 and Google Cloud Storage adapters, storage provider diagnostics, and opt-in OS sandbox profiles for extension workers. Preserve quoted SQLite CTE names and use native Preact hooks for router and query subscriptions.

### Patch Changes

- f1e842e: Honor browser Fetch Metadata on origin-less form writes, block active content and network-path URL bindings in islands, and redact common secret formats in structured log values by default. Tighten Host and secret-comparison diagnostics, fix CLI help and JSON flags, and normalize trusted forwarded IPs. Node now rejects failed listener starts and shares the shutdown promise. The coding-agent host keeps unchanged extensions active across reloads and can retry failed module evaluation.
- c87a1db: Internal cleanup with no behavior change to routes: split the largest CLI modules, build project evidence without temporary spread objects, share the in-memory evidence store with the file store (a `FileEvidenceStore` is now also an `instanceof MemoryEvidenceStore`), and compare duplicate cookie names without slicing each one.
- f67674a: Closing a container-sandboxed extension worker on Windows now removes its container.
- Updated dependencies [f1e842e]
- Updated dependencies [36e5760]
- Updated dependencies [b54a11d]
- Updated dependencies [0bb38ba]
- Updated dependencies [833fc80]
- Updated dependencies [24fef16]
- Updated dependencies [233d58a]
- Updated dependencies [c87a1db]
- Updated dependencies [b7c4eca]
- Updated dependencies [800b3f7]
- Updated dependencies [0d6ac7f]
- Updated dependencies [1d693f4]
  - @nifrajs/core@5.18.0
  - @nifrajs/agent@5.18.0
  - @nifrajs/agent-review@5.18.0
  - @nifrajs/jobs@5.18.0
  - @nifrajs/agent-protocol@5.18.0
  - @nifrajs/pi@5.18.0
  - @nifrajs/utils@5.18.0

## 5.17.0

### Patch Changes

- Updated dependencies [a6d0e89]
  - @nifrajs/core@5.17.0
  - @nifrajs/agent@5.17.0
  - @nifrajs/jobs@5.17.0
  - @nifrajs/agent-protocol@5.17.0
  - @nifrajs/agent-review@5.17.0
  - @nifrajs/pi@5.17.0
  - @nifrajs/utils@5.17.0

## 5.16.0

### Patch Changes

- Updated dependencies [50718d5]
- Updated dependencies [50718d5]
- Updated dependencies [50718d5]
- Updated dependencies [0d6faf6]
- Updated dependencies [2096f4c]
  - @nifrajs/core@5.16.0
  - @nifrajs/agent@5.16.0
  - @nifrajs/jobs@5.16.0
  - @nifrajs/agent-protocol@5.16.0
  - @nifrajs/agent-review@5.16.0
  - @nifrajs/pi@5.16.0
  - @nifrajs/utils@5.16.0

## 5.15.1

### Patch Changes

- @nifrajs/agent@5.15.1
  - @nifrajs/agent-protocol@5.15.1
  - @nifrajs/agent-review@5.15.1
  - @nifrajs/core@5.15.1
  - @nifrajs/jobs@5.15.1
  - @nifrajs/pi@5.15.1
  - @nifrajs/utils@5.15.1

## 5.15.0

### Patch Changes

- Updated dependencies [d3d7b35]
- Updated dependencies [a04a073]
- Updated dependencies [e24956f]
- Updated dependencies [fda2682]
- Updated dependencies [5dfb947]
- Updated dependencies [1d956e6]
  - @nifrajs/core@5.15.0
  - @nifrajs/agent@5.15.0
  - @nifrajs/jobs@5.15.0
  - @nifrajs/agent-protocol@5.15.0
  - @nifrajs/agent-review@5.15.0
  - @nifrajs/pi@5.15.0
  - @nifrajs/utils@5.15.0

## 5.14.0

### Patch Changes

- ab4fa97: A command that exits normally no longer leaves the processes it started running: on POSIX its process group gets SIGTERM, then SIGKILL after two seconds. A background process that held the output open no longer delays the call by the drain grace.
- b1ae79d: Copied record, hash, hex and regex-escape helpers and a few chained type assertions are replaced by the shared `@nifrajs/utils` helpers and single assertions. The runtime expressions are the same, so behavior does not change.
- ae57f24: Chained type assertions in the source are replaced by single assertions or typed declarations. The edits are type-only, so behavior does not change.
- Updated dependencies [b87c76c]
- Updated dependencies [b1ae79d]
- Updated dependencies [b1ae79d]
- Updated dependencies [ae57f24]
  - @nifrajs/core@5.14.0
  - @nifrajs/utils@5.14.0
  - @nifrajs/agent@5.14.0
  - @nifrajs/agent-protocol@5.14.0
  - @nifrajs/pi@5.14.0
  - @nifrajs/jobs@5.14.0
  - @nifrajs/agent-review@5.14.0

## 5.13.0

### Patch Changes

- Updated dependencies [591f74e]
- Updated dependencies [b427443]
- Updated dependencies [3b39e39]
- Updated dependencies [16023e9]
- Updated dependencies [d75437b]
- Updated dependencies [9c8a464]
  - @nifrajs/core@5.13.0
  - @nifrajs/jobs@5.13.0
  - @nifrajs/agent@5.13.0
  - @nifrajs/agent-protocol@5.13.0
  - @nifrajs/agent-review@5.13.0
  - @nifrajs/pi@5.13.0

## 5.12.1

### Patch Changes

- Updated dependencies [eae0213]
  - @nifrajs/core@5.12.1
  - @nifrajs/agent@5.12.1
  - @nifrajs/jobs@5.12.1
  - @nifrajs/agent-protocol@5.12.1
  - @nifrajs/agent-review@5.12.1
  - @nifrajs/pi@5.12.1

## 5.12.0

### Patch Changes

- Updated dependencies [d274304]
- Updated dependencies [91cc290]
- Updated dependencies [28bdd6c]
- Updated dependencies [878bb89]
- Updated dependencies [c4bd5b2]
  - @nifrajs/core@5.12.0
  - @nifrajs/agent@5.12.0
  - @nifrajs/jobs@5.12.0
  - @nifrajs/agent-protocol@5.12.0
  - @nifrajs/agent-review@5.12.0
  - @nifrajs/pi@5.12.0

## 5.11.0

### Patch Changes

- Updated dependencies [d76f9d7]
- Updated dependencies [9a0f0a0]
- Updated dependencies [2f99093]
- Updated dependencies [abf5a0b]
  - @nifrajs/core@5.11.0
  - @nifrajs/agent@5.11.0
  - @nifrajs/jobs@5.11.0
  - @nifrajs/agent-protocol@5.11.0
  - @nifrajs/agent-review@5.11.0
  - @nifrajs/pi@5.11.0

## 5.10.0

### Patch Changes

- Updated dependencies [7e292dd]
- Updated dependencies [a6af4c9]
- Updated dependencies [1faf86c]
  - @nifrajs/core@5.10.0
  - @nifrajs/agent@5.10.0
  - @nifrajs/jobs@5.10.0
  - @nifrajs/agent-protocol@5.10.0
  - @nifrajs/agent-review@5.10.0
  - @nifrajs/pi@5.10.0

## 5.9.0

### Minor Changes

- 975a0f2: A `NativeApprovalPort` may `review` a tool call before `NifraBackend` raises an approval. An allow runs the call and a deny refuses it with `REVIEW_DENIED` and a reason the model reads, neither emitting approval events; an ask, any other answer, a throw, or a review still unsettled after the new `reviewTimeoutMs` (default 30 s, at most 10 minutes) raises the approval as before. An abort during a review stops the turn. `NativeApprovalRequest` and `NativeReviewAnswer` are exported.

### Patch Changes

- 93e7078: `@nifrajs/core/canonical-json` exports `canonicalJson(value)`: JSON text with object keys sorted by UTF-16 code unit, no whitespace, and `undefined` members left out. A `JSON.rawJSON` value is written verbatim. A value JSON cannot carry throws a `TypeError` instead of being written as something else: a non-finite number, an `undefined` or missing array item, a `Date`, `Map`, typed array or class instance, a function, a symbol, a bigint.
  
  Route manifests and their signatures, project evidence, idempotency fingerprints, agent resume and registry digests, `canonicalJson` from `@nifrajs/coding-agent/orchestration`, agent-eval and certification digests, contract-lab and adversarial body comparisons, and server-component input keys all use this encoding. Their bytes for JSON data are unchanged, so stored manifests, signatures, fingerprints and digests still match. Where one of them used to write a non-JSON value lossily (a `Date` as `{}`, `NaN` as `null`, an `undefined` array item as an empty slot), it now throws. In contract-lab and adversarial runs, an expected body's `undefined` members are left out, so they match a response that omits those members.
- 123409c: `@nifrajs/node` and `@nifrajs/deno` read core's WebSocket upgrade outcome through one generated type view, which core checks its own types against, instead of two hand-written mirrors.
  
  The CLI's MCP workers share one request reader, its project children one stdout guard, six `nifra check` security scans one file walker, and its route-text scans one string-aware scanner.
  
  The Bun and Vite builds of `@nifrajs/web` share their client-entry, manifest and server-build steps, and the Vite client leak guard and server zone guard share one plugin body. `bunBundler.buildServer` and `viteBundler.buildServer` pass every option they receive through to `buildServer` and `buildServerVite`, so an option the `Bundler` type leaves out, such as `conditions`, `minify` or `lazy`, takes effect instead of being dropped.
  
  Core's evidence, diff and saga code share their schema-part mapping and saga ownership steps, its SQL and Durable Object lease stores share their row mapping and held-lease update, and the JSON body lane's byte readers share one settle step.
  
  `@nifrajs/node`'s two request sources share one base for their URL and header reads, and its Web-request fallback and Request/Response forwarding each live once.
  
  The coding agent's dispatch store checks a lease once for every write, its host and tracer share one plan index and gate check, and its two UI extension calls share one handler.
  
  `@nifrajs/agent` checks a tool step's deadline through one helper before and after approval, and its fake and replay gateways validate their scripted responses once. `@nifrajs/testing`'s agent-eval composition records its contract-lab and certification components through one helper.
  
  `@nifrajs/schema` reads one record guard from a single module.
- 68d9f31: Internal cleanup: the CLI's check rules, the coding agent's per-node records, the durable backends' scan pages and the web build's steps each have one implementation where there were copies. No behaviour changes.
- 8da7dab: `NifraBackend` tells the model why a tool call was not approved. Its history for a denied, timed-out, or failed approval now holds the error code and the same bounded message `tool.completed` carries, including a reason given when denying, instead of the code alone. A blank denial reason counts as none.
- d6e6617: More helpers that several modules of a package each defined (SHA-256 to hex, the control-character check, code-unit string order, the child-process environment allowlist, realpath with a fallback, the MCP worker's console redirect and reply line) now have one definition per package. No API change. The `git diff` that `@nifrajs/coding-agent` runs now inherits `CI` like its other child processes.
- 5bc60b7: Small helpers that several modules of a package each defined (the object check, RegExp escaping, `\` to `/` path conversion, line lookup) now have one definition per package. No API or behavior change.
- Updated dependencies [8cdb138]
- Updated dependencies [be1c677]
- Updated dependencies [f399e06]
- Updated dependencies [93e7078]
- Updated dependencies [2c2f58b]
- Updated dependencies [123409c]
- Updated dependencies [7ee17d0]
- Updated dependencies [68d9f31]
- Updated dependencies [ddeb735]
- Updated dependencies [a3fb195]
- Updated dependencies [ffcf41a]
- Updated dependencies [7a15327]
- Updated dependencies [866c8ec]
- Updated dependencies [bc42fd2]
- Updated dependencies [9942748]
- Updated dependencies [77b98ea]
- Updated dependencies [a3caf9b]
- Updated dependencies [7ba5c9b]
- Updated dependencies [0445564]
- Updated dependencies [180bf9d]
- Updated dependencies [ff9bc11]
- Updated dependencies [8094874]
- Updated dependencies [a7b89ee]
- Updated dependencies [d6e6617]
- Updated dependencies [5bc60b7]
- Updated dependencies [6ba9740]
- Updated dependencies [5f4416a]
- Updated dependencies [c4ed3e9]
- Updated dependencies [5bc60b7]
- Updated dependencies [3299474]
  - @nifrajs/core@5.9.0
  - @nifrajs/agent@5.9.0
  - @nifrajs/agent-review@5.9.0
  - @nifrajs/pi@5.9.0
  - @nifrajs/agent-protocol@5.9.0
  - @nifrajs/jobs@5.9.0

## 5.8.0

### Patch Changes

- @nifrajs/agent@5.8.0
  - @nifrajs/jobs@5.8.0
  - @nifrajs/agent-protocol@5.8.0
  - @nifrajs/agent-review@5.8.0
  - @nifrajs/pi@5.8.0

## 5.7.0

### Patch Changes

- @nifrajs/agent@5.7.0
  - @nifrajs/jobs@5.7.0
  - @nifrajs/agent-protocol@5.7.0
  - @nifrajs/agent-review@5.7.0
  - @nifrajs/pi@5.7.0

## 5.6.0

### Minor Changes

- 5950141: `OrchestrationHost`'s `policy.allowedCapabilities` now bounds every catalog step a submitted plan
  resolves to, under any narrower `limits.allowedCapabilities`. `limits.maxChildren` counts every
  subagent a run starts, retries included, while a child whose executor never starts takes no slot. A
  plan with more subagent nodes than the ceiling (default 4) fails to compile with `E_MAX_CHILDREN`.
  `SubagentRunnerOptions.children` shares one count among several runners.

### Patch Changes

- 2248445: `@nifrajs/agent-protocol` exports `childProcessEnv` and `childProcessBaseEnv`: the environment a host
  hands a process it spawns, built from the platform and host environment the caller passes. The ACP
  and Pi backends and the coding agent's isolated extension worker build their child environments with
  it, so all three pass the same Windows set. An ACP agent on Windows now also receives `BUN_INSTALL`
  and `USERDOMAIN`.
- dfb59d1: `FileSessionStore` keeps token counts. A number under a plural `tokens` key (`usedTokens`,
  `windowTokens`, `max_output_tokens`) is a usage count and is stored as written; it was replaced with
  `"[redacted]"` along with real secrets. A key whose other words name a secret (`secretTokens`) is
  still redacted, and so is any other value under a token-like key.
- 8e63b16: An isolated extension whose module fails to load rejects `start()` with the module's own error, as documented. Under load it could instead reject with `isolated extension worker exited with code 1`: the worker's exit could be seen before its error line was read, and the worker could exit before that line was written. The worker now exits once the line is written, and the exit is reported only after the worker's output is read.
- 9d131d3: `migrateLegacySession` refuses overlapping roots on Windows. A `targetRoot` inside `sourceRoot`, or the
  reverse, was accepted there because only `/` counted as a separator; it now fails with
  `overlapping_roots` as it does on macOS and Linux. On Windows, roots that differ only in letter case
  also count as the same directory.
- 668becc: On Windows under Bun, `BoundedSubagentRunner` refuses a subagent `cwd` or isolated worktree at a
  drive root such as `"/"` or `D:\` when it lies outside the workspace `root`, and a `root` or
  `allowedRoots` entry at a drive root covers that whole drive. A drive root was read as the current
  directory on that drive.
- Updated dependencies [2248445]
  - @nifrajs/agent-protocol@5.6.0
  - @nifrajs/pi@5.6.0
  - @nifrajs/agent@5.6.0
  - @nifrajs/jobs@5.6.0
  - @nifrajs/agent-review@5.6.0

## 5.5.1

### Patch Changes

- @nifrajs/agent@5.5.1
  - @nifrajs/jobs@5.5.1
  - @nifrajs/agent-protocol@5.5.1
  - @nifrajs/agent-review@5.5.1
  - @nifrajs/pi@5.5.1

## 5.5.0

### Patch Changes

- 6fe9b8a: `ApprovalManager.request()`, `offer()` and `observe()` no longer wait on an `onRequired` hook that has not settled once the approval itself is decided. A broadcast that never finished kept the caller waiting after the approval had already timed out, been answered or been closed; the caller now gets the decision as soon as the approval settles.
- 945f634: An `onResolved` hook that throws synchronously no longer escapes from `ApprovalManager`. The decision already stood, but the throw surfaced from `resolve()` and `resolveMatched()`, stopped `close()` before it had denied every pending approval, and was raised from the expiry timer. A synchronous throw is now contained the same way a rejected promise from the hook already was.
- 16d085d: `IsolatedExtensionWorker.start()` now settles. A worker that exits before it reports ready, with status 0 as well as any other, rejects `start()` and every waiting call, and a worker that is not ready within the new `startTimeoutMs` option (default 30 s) is stopped and rejects them. Before, a clean early exit or an initializer that never settled left `start()` pending forever, since `timeoutMs` only bounds each tool call.
- Updated dependencies [abe746a]
- Updated dependencies [0658806]
  - @nifrajs/agent@5.5.0
  - @nifrajs/pi@5.5.0
  - @nifrajs/jobs@5.5.0
  - @nifrajs/agent-protocol@5.5.0
  - @nifrajs/agent-review@5.5.0

## 5.4.0

### Patch Changes

- @nifrajs/agent@5.4.0
  - @nifrajs/jobs@5.4.0
  - @nifrajs/agent-protocol@5.4.0
  - @nifrajs/agent-review@5.4.0
  - @nifrajs/pi@5.4.0

## 5.3.0

### Patch Changes

- b186218: An approval can no longer be granted after it expires. Expiry was enforced only by the timeout timer, so an approve that arrived after the deadline but before a delayed timer ran (a busy event loop, a suspended host) was accepted; `ApprovalManager` now checks the deadline when it admits a decision and denies a late approve with "approval timed out".
- 7093af2: A run cancelled while a dispatch transition is in flight stays cancelled. `complete`, `retry` and `deadLetter` on the durable jobs dispatch store checked the entry, awaited the job store, then wrote their terminal state over a `cancel` that had been accepted in between; they now recheck after the await and report `cancelled`. A dispatch cancelled while its lease was being issued is no longer handed out.
- d6b349c: A `turn.send` stream that fails, an event over `maxResponseBytes` included, now cancels the backend turn. The RPC server closed the response with an error frame but left the producer suspended and the backend running the turn for no reader; it now stops both, as a client disconnect already did, on the plain and the resumable turn paths.
- 36dc9d4: `NifraBackend` refuses an approval that arrives after `approvalTimeoutMs`, as `ApprovalManager` already does. Its deadline was enforced only by a timer, so an approve that came after the deadline while that timer had not yet run (a busy event loop, a suspended host, an `approval` callback settling late) was granted and the tool ran. The decision is now checked against the deadline when it is admitted and reported as `approval timed out` with `APPROVAL_TIMEOUT`.
- Updated dependencies [61724f9]
- Updated dependencies [df8da3a]
- Updated dependencies [1a3af3e]
  - @nifrajs/agent@5.3.0
  - @nifrajs/agent-protocol@5.3.0
  - @nifrajs/agent-review@5.3.0
  - @nifrajs/jobs@5.3.0
  - @nifrajs/pi@5.3.0

## 5.2.1

### Patch Changes

- @nifrajs/agent@5.2.1
  - @nifrajs/agent-protocol@5.2.1
  - @nifrajs/agent-review@5.2.1
  - @nifrajs/jobs@5.2.1
  - @nifrajs/pi@5.2.1

## 5.2.0

### Patch Changes

- 9498cf8: The package ships its `CHANGELOG.md`, so the installed package has the notes for every version, as the GitHub release does. Before, the tarball held only the code, `README.md`, `LICENSE` and `package.json`.
- Updated dependencies [9498cf8]
  - @nifrajs/agent@5.2.0
  - @nifrajs/agent-protocol@5.2.0
  - @nifrajs/agent-review@5.2.0
  - @nifrajs/jobs@5.2.0
  - @nifrajs/pi@5.2.0

## 5.1.0

### Minor Changes

- 2401057: `CodingAgentRpcServer` takes `approvals`, passed to the approval broker of the host it builds (`timeoutMs`, `maxPending`, `onRequired`, `onResolved`). Without it every RPC-hosted session kept the broker defaults of 5 minutes and 32 pending, so a person who took longer than 5 minutes to answer an approval or a coding tool's question over RPC was denied, and a later answer refused. `approval.request` and `approval.list` report `expiresAt` from the configured timeout. Leaving `approvals` out keeps the defaults.
- ddc8c5b: `ApprovalManager`'s `timeoutMs` and `NifraBackend`'s `approvalTimeoutMs` accept `"never"`, which keeps an approval (or a coding tool's question) pending with no timer. It still settles on an answer, a cancel, the end of its turn, session close, and host close, and `maxPending` still bounds how many can wait. A never-expiring `ApprovalRequest` reports `expiresAt: APPROVAL_NEVER_EXPIRES_AT` (8640000000000000, the largest time a `Date` holds): it survives JSON, and `now < expiresAt` keeps treating it as live. Numbers keep the 5-minute default and the 1 ms to 24 h range, and every other value is rejected. `approvalRequestFromEvent` takes the timeout as a second argument (pass `ApprovalManager.timeoutMs`) instead of assuming 5 minutes.

### Patch Changes

- abb4354: The package now ships the MIT `LICENSE` text, as every other @nifrajs package already did.
- 44798e8: On Windows, an extension module on a different drive from the project root is refused as outside the project, by both the in-process `ExtensionHost` and `IsolatedExtension`. A project directory whose name starts with `..` (such as `..cache`) is no longer mistaken for one outside it.
- f9c8c28: The coding agent's bounded commands (`nifra context`, `nifra review`, the verification gates, the diff reader) now finish when the command itself exits. Before, a command that exited cleanly but left a background process holding its output open was waited on until the full timeout and then reported as timed out, even though it had succeeded. Its output is still read for two seconds after the exit; past that the leftover process is no longer waited on, and the result carries the command's real exit status with `timedOut: false`.
- ddc8c5b: When the reader of `CodingAgentHost.prompt` leaves a turn early, such as an RPC client disconnecting from a non-resumable `turn.send`, the approvals the backend raised in that turn and the host's broker still holds are denied with `"approval turn ended"`, in the broker and the backend. Before, they stayed in `approval.list` until the broker's timeout, and an answer given meanwhile was reported as accepted though the backend had already dropped the approval.
- Updated dependencies [abb4354]
  - @nifrajs/agent@5.1.0
  - @nifrajs/agent-protocol@5.1.0
  - @nifrajs/agent-review@5.1.0
  - @nifrajs/jobs@5.1.0
  - @nifrajs/pi@5.1.0

## 5.0.0

### Minor Changes

- a3b3c51: Backends can send their own events. A `type` of `x-<vendor>.<name>` (lowercase, at most 64 characters) with an optional `turnId` and a bounded `data` value is now a valid `AgentEvent` (`AgentExtensionEvent`, `isAgentExtensionEventType`). Before, `isAgentEvent` refused every type the protocol did not define, so a vendor frame such as Codex's plan or a reviewer notice failed the whole turn. `CodingAgentHost` passes extension events through, records only their type and turn as evidence, and takes `extensionEvents: { "x-codex.plan": (event) => boolean }` to check the types it knows; a refused one fails the turn like a malformed event. `@nifrajs/agent-app`'s `toEventView` projects one to `ExtensionEventView` (type, turn, `hasData`, never the data). An exhaustive `switch` over `event.type` now needs a `default` branch for extension events.

  `agentEventProblem(value)` says why an event is invalid, naming the field and the limit it broke but never its content, and the host's `BACKEND_PROTOCOL` failure now carries it: `backend emitted an invalid agent event: turn.started.prompt is longer than 262144 characters` instead of the bare first half.

- b435f13: Three events join the protocol: `reasoning.delta` (`turnId`, optional `itemId`, `text`), `plan.updated` (`turnId`, optional `callId` and `explanation`, and `entries` of `content` up to 4096 characters, `status` `pending` | `in_progress` | `completed`, optional `priority`; each event is the whole plan), and `context.usage` (`usedTokens`, optional `windowTokens`, `inputTokens`, `outputTokens`, `cachedInputTokens`, `reasoningTokens`, `estimated`). The plan entry shape is ACP's. `NifraBackend`'s model port can stream `{ type: "reasoning_delta", text, itemId? }` and `{ type: "usage", usedTokens, ... }` chunks, which become those events; a count that is not a non-negative integer is dropped. `CodingAgentHost` keeps only counts as evidence (a plan's entry and completed counts, never its text), and `toEventView` projects them to `ReasoningDeltaView`, `PlanUpdatedView`, and `ContextUsageView` (with `fill` when the window is known). An exhaustive `switch` over `event.type` needs the three new cases.
- 794c5f2: `RunRecoveryMachine` records an `effect-started` checkpoint before it invokes an effect. A dispatch redelivered after its worker was lost mid-effect is dead-lettered with `idempotency_required` unless its idempotency proof exists; it is no longer run again. `DispatchBoundary` gains `"effect-started"`, so a custom `RunDispatchStore` must accept it. An effect that calls `checkpoint("before-effect")` still declares that a redelivery may rerun it.
- 64e7416: A post-turn gate whose command is not installed no longer starts repair turns. `runNifraVerification` returns `unavailable: true` when the gate's command cannot be found or run (a missing working directory still counts as a failure), and `createVerificationRepairTask` makes no task for it, so the host emits one `verification.completed` with `ok: false` and the turn ends. Before, a missing `nifra` binary sent the agent up to `maxRepairAttempts` repair turns asking it to fix the project. `isVerificationAvailable(name, { cwd, command?, env? })` answers the same question before a turn without running the gate.
- a08e400: `HandoffCoordinator` now expires overdue boundaries when it opens, lists or inspects them, so a pending handoff nobody decided no longer holds a `maxPending` slot past its deadline. Settled boundaries are kept up to a new `maxRetained` option (default 256) and evicted oldest first.
- 854315c: `CodingAgentRpcServer` takes `resumableTurns`, so a desktop or mobile client that drops its connection no longer loses the turn. Each `turn.send` SSE frame now carries `id: <seq>`. With `resumableTurns: true`, the turn runs on the server whether or not a client is reading; `turn.attach` with `{ afterSeq }` or a `Last-Event-ID` header replays the frames after that seq and follows the rest. The newest `replayEvents` frames (default 1024), up to `replayBytes` (default 8 MiB), are held; an older cursor answers `409 resync_required`, a second `turn.send` while one runs answers `409 turn_running`, and a turn no client has followed for `detachedTimeoutMs` (default 2 minutes) is cancelled. Without the option a disconnect still cancels the turn and `turn.attach` answers `501 feature_unsupported`. The server also passes `extensionEvents` through to its host.
- 191a235: `OrchestrationHost` keeps one values map for every layer of a run, so a node reads what a node in an earlier layer set, across a pause too. The values stay in memory for the run and are not written into its evidence. `WorkflowRunnerOptions.values` takes the map a runner reads and writes, so a driver can carry values from one run into the next.
- d06daf1: `OrchestrationHost` takes `onStepFailed(runId, nodeId, failure)`, so an app can say why a run failed without wrapping every catalog step. `failure.code` is `STEP_FAILED` or `GATE_REJECTED`; `failure.message` is what the step threw (bounded to 4096 characters, as the workflow kernel already bounds it) or a rejecting verify gate's string `reason`. Run evidence and `RunResult` stay content-free, so the message is not masked: mask anything sensitive before keeping it. A throw from the callback is ignored.
- 6b0db44: fix(coding-agent): a native tool call whose input holds a string past 64 KiB (a `write_file` of a large file) runs, instead of failing the turn with `NATIVE_TURN_FAILED` before the tool is called. The `tool.started` event carries a bounded display copy of the input; approval and the tool get all of it. A reply longer than one event's text arrives whole as consecutive `assistant.message` events, and the model's history keeps it whole, instead of being cut at `maxMessageChars`. The new `maxReplyChars` option (default 1 MiB, at least 256) caps the reply and its stream; `maxMessageChars` now caps only the message `send` accepts, and a message past one event's text runs with a bounded `turn.started` prompt. NUL in a prompt, reply, tool input, or tool output, a tool call without input, a model asking for a tool name the protocol refuses, and an empty error message no longer produce an event `isAgentEvent` refuses; a prompt with NUL used to leave the turn's stream open forever. A failing tool's message is kept to 64 KiB, like its output.

### Patch Changes

- c8577dd: The coding-agent RPC `approval.list` names each pending approval `approvalId`, the name `approval.resolve` takes, and keeps `id`. `AgentAppClient.listApprovals()` reads either name, so pending approvals from the RPC host are no longer dropped. The workbench refreshes its approval list when a turn reports `approval.required` or `approval.resolved`, while the turn is still streaming.
- 1af7543: Event streams stay bounded for a client that stops reading. `mountAgent` takes `maxOutputBytes` (default 4 MiB): past it an SSE response ends with an `output_limit` error frame, and with an `evidenceLog` a `Last-Event-ID` reconnect reads on. `respondMcpHttp` and `createMcpServer` take `maxPendingBytes` (default 4 MiB): an SSE stream with more than that waiting for its client is dropped and its tool call cancelled. The coding agent's `turn.send` stream advances the backend only as the client reads, and a resumable follower that falls `replayBytes` behind is dropped and can attach again from its cursor.
- f41c20c: The interactive `nifra-agent` CLI answers `/approve`, `/deny` and `/approvals` while a turn is running. Before, it read no input until the turn ended, so a turn waiting on an approval could never get one. Other prompts and commands typed during a turn still run in order once it ends.
- a1cfb14: `CodingAgentHost.resolveApproval` settles the approval with the host's broker before telling the backend, and returns `undefined` without telling the backend when the broker no longer holds it (unknown, expired, already settled, or bound to a coordinate). An approval the broker denies on its own, by timeout or when it closes, is denied in the backend too, so a backend that keeps approvals open longer than the host, or a Pi confirmation still waiting, can no longer run the action after the host expired it.
- bf3e16e: `CodingAgentHost.start` refuses a second start while one is in flight, and `stop()` during startup waits for it and closes the session it created, so neither leaves a live backend session behind. Concurrent RPC `session.create` and `session.resume` requests share one start and return the same session.
- 7403d72: `FileSessionStore` reads a directory written by `nifra-agent --migrate-session`: each migrated record comes back as a content-free entry whose type is its stable event code, and the next append continues the sequence. Before, the store read the migrated history as empty and restarted at sequence 0.
- 4beafe6: `migrateLegacySession` now stops reading a legacy session file as soon as it passes `maxSourceBytes`, instead of reading the whole file into memory before checking. The committed target is re-read against its expected size the same way.
- d608a8d: `ContextWindow` compaction keeps pinned and authoritative records, newest first, within half of `maxTokens` and folds older ones into the summary, and the summary is no longer than `maxTokens` characters. A long run of approvals no longer grows the window past its bound; the session store still keeps every record.
- f315597: `runNifraVerification`, `runNifraReview`, `runNifraContext` and `readProjectDiff` run their command as the leader of its own process group on POSIX. A timeout sends SIGTERM to the whole group, then SIGKILL after a grace period of up to 2 seconds, and stops waiting on output pipes once the command is gone, so a child that ignores SIGTERM or leaves a process behind no longer keeps the call pending.
- 2edff3a: `CodingAgentRpcServer` session snapshots now list the Agent App features the server answers itself: `approvals` and `resume` always, `checkpoint` and `fork` with a session store or a backend that supports them, and `workflows` with an extension host. An `AgentAppClient` connected to it can call `resume()` instead of being refused for a feature the host never granted.
- f0474f3: `FileSessionStore.append` keeps a running count of each session file's entries and bytes, so an append under `maxEntries` and `maxBytes` no longer reads the log back. When a log passes either cap, it is compacted down to three quarters of both caps, so the next rewrite is many appends away instead of on every append.
- 4f8dc55: A subagent's `timeoutMs` and cancellation now cover acquiring its isolated worktree: the run settles at the deadline even while `isolatedWorktree` is still pending, and a lease that arrives later is cleaned up without starting work in it.
- 0e1b263: `UiExtensionHost` now type-checks every manifest field, so an array id, an object label, a string theme or an unknown slot or density rolls the reload back. The active graph holds only the documented manifest fields; extra keys are dropped.
- d5ea565: The RPC `workflow.run` reply now carries the workflow's `values` as a plain object. They were sent as a `Map`, which serialises to `{}`, so a remote caller never saw what the steps set.
- 8ea8d46: The evidence stores hash each record synchronously instead of through `crypto.subtle`, which sent every append to a worker thread and back: 10,000 appends take about 21 ms instead of 141 ms (more on a loaded machine). Digests are unchanged.
- Updated dependencies [36bdc71]
- Updated dependencies [2198640]
- Updated dependencies [6b0db44]
- Updated dependencies [a3b3c51]
- Updated dependencies [6b96131]
- Updated dependencies [d6a7fa0]
- Updated dependencies [343bae0]
- Updated dependencies [b435f13]
- Updated dependencies [6340cd8]
- Updated dependencies [34b3014]
- Updated dependencies [848ce97]
- Updated dependencies [42153fb]
- Updated dependencies [1af7543]
- Updated dependencies [8118abd]
- Updated dependencies [22581a1]
- Updated dependencies [4d5208c]
- Updated dependencies [7cc6505]
- Updated dependencies [4dcf69b]
- Updated dependencies [6b0db44]
- Updated dependencies [c52c8e5]
  - @nifrajs/agent-protocol@5.0.0
  - @nifrajs/pi@5.0.0
  - @nifrajs/agent@5.0.0
  - @nifrajs/agent-review@5.0.0
  - @nifrajs/jobs@5.0.0

## 4.0.2

### Patch Changes

- @nifrajs/agent@4.0.2
- @nifrajs/agent-protocol@4.0.2
- @nifrajs/agent-review@4.0.2
- @nifrajs/jobs@4.0.2
- @nifrajs/pi@4.0.2

## 4.0.1

### Patch Changes

- @nifrajs/agent@4.0.1
- @nifrajs/agent-protocol@4.0.1
- @nifrajs/agent-review@4.0.1
- @nifrajs/jobs@4.0.1
- @nifrajs/pi@4.0.1

## 4.0.0

### Minor Changes

- d36c997: `BoundedSubagentRunner` reports an executor that keeps running after its run timed out or was cancelled. `onAbandoned` receives the spec, the reason, the cwd it was given, and a `settled` promise; the runner's `abandoned` count holds it until it settles; and `maxAbandoned` refuses new children while that many still run. Runners that share an `abandonment` ledger are counted together. An executor that honours its abort signal is not reported. The orchestration host counts across all its runs, with `onSubagentAbandoned(runId, nodeId, abandonment)`, `abandonedSubagents`, and `limits.maxAbandonedSubagents`.
- 62fd960: `ApprovalManager` and the handoff approval mirror:

  - An approval opened with a `coordinate` is approved only through `resolveMatched()`. `resolve(id, true)` returns `undefined` and leaves it pending; `resolve(id, false)` still denies it.
  - `HandoffCoordinator` gives the approval it pairs with a handoff that handoff's coordinate, and settles it through `resolveMatched()` with its own clock. An untyped approve over RPC no longer settles the approval while the handoff stays open.
  - `request()` resolves with a decision made while `onRequired` is still running. Previously that decision was broadcast but the waiter resolved `false`.
  - `offer()` and `request()` for an id that is already pending return `undefined` and `false`, and the pending approval is unchanged. Previously the second call replaced the first, which then never settled.
  - Approval and session ids accept the agent protocol's full token alphabet, including `/`. `observe()` cuts an action label longer than 512 characters instead of throwing, so a protocol-valid `approval.required` event no longer ends the turn.
  - A rejected `onResolved` promise, or an `onRequired` failure behind a handoff's approval, no longer surfaces as an unhandled rejection.
  - `HandoffCoordinator.open()` refuses a `sessionId` outside the token alphabet with `invalid_handoff`.

- 2cbcca8: The orchestration evidence digest (`evidenceDigest`, `EvidenceStore.digest()`) now counts repeated records. A run whose node retried before succeeding no longer has the same digest as a clean run. Previously retries with an even number of repeats cancelled out. The digest is still independent of record order, `seq`, timing and run id. Digests recorded by earlier versions do not match the new ones, so re-record any stored baselines.

### Patch Changes

- c7dcc3e: `nifra-agent` loads `.nifra/extensions/**` only when started with the new `--extensions` flag. An extension's top-level code runs as soon as it is imported, before its `capabilities` can be refused, so starting the agent in a cloned repository no longer runs that repository's code.
- 23cd462: `NifraBackend` takes a `maxHistoryChars` option (default 1 MiB) that caps the conversation a session sends to the model. Past it, whole earlier turns are dropped, oldest first; the current turn is always sent in full. Each model request gets a frozen snapshot of the history without re-copying every message.
- 3235050: A `parallel` workflow step stops at its first failure. No queued step starts after a step fails, and `WorkflowRunner.run()` returns only after the steps already running have finished. Previously the failure was reported at once while the remaining steps kept starting.
- 07ce32c: The agent RPC server throttles only failed authorization attempts. A request carrying the right token is served during a backoff, so wrong guesses from another caller no longer block the real client.
- e6cc620: On Windows, a session id containing `:` (including the default `<id>:fork:<time>` id `FileSessionStore.fork()` makes) is stored under a file name with `:` written as `%3A`, so forks, checkpoints and session migration no longer address an NTFS alternate data stream. File names on other platforms are unchanged.
- 1c9efd8: `BoundedSubagentRunner` releases a workspace lease only after its executor settles. A run that times out or is cancelled still returns at once, and its lease's `cleanup` runs when the executor finishes, so an executor that ignores the signal keeps its `cwd` until it stops. A run whose signal is already aborted no longer asks `isolatedWorktree` for a lease.
- 915e9d7: `BoundedSubagentRunner` checks a subagent's working directory against the workspace `root` and `allowedRoots` by physical path. A symlink inside the root that points outside it is refused like any other path outside the root, whether it comes from `spec.cwd` or from an `isolatedWorktree` lease. A directory that does not exist yet is checked through its nearest existing parent. On Windows, a working directory on another drive is refused.
- 438d19b: Under a workspace policy, `BoundedSubagentRunner` hands its executor the `cwd` it checked with that path's symlinks already resolved, instead of the path as written. Re-pointing a link after the check no longer changes where the executor runs.
- e129e80: A subagent's `timeoutMs` now ends `BoundedSubagentRunner.run()` even when the executor ignores the abort signal: the result is `{ ok: false, error: "subagent timed out" }` (or `"subagent cancelled"` when the runner's `signal` aborts), and the workspace lease is cleaned up. A runner whose `signal` is already aborted no longer starts the executor.
- ae0f696: On Windows, a session whose id starts with a reserved device name (`con`, `nul`, `aux`, `prn`, `com0`-`com9`, `lpt0`-`lpt9`, in any case, alone or before a `.`) is stored under a file name with its first character percent-encoded, since Windows treats `nul.jsonl` as the NUL device.
- 3090e51: The `test` verification gate runs the project's suite with `bun test`. `--verify-after-turn test` in `nifra-agent` and the Pi extension's `nifra_test` tool used to run a `nifra test` command that does not exist, so the gate failed on every project.
- Updated dependencies [6695a23]
- Updated dependencies [7b2ff47]
- Updated dependencies [422248c]
- Updated dependencies [62115dd]
- Updated dependencies [dbc91b6]
- Updated dependencies [d2329f5]
- Updated dependencies [1eb77df]
- Updated dependencies [1afbe9f]
- Updated dependencies [db535da]
- Updated dependencies [0e41410]
- Updated dependencies [3090e51]
  - @nifrajs/agent@4.0.0
  - @nifrajs/jobs@4.0.0
  - @nifrajs/pi@4.0.0
  - @nifrajs/agent-protocol@4.0.0
  - @nifrajs/agent-review@4.0.0

## 3.5.0

### Patch Changes

- 6430334: Add the provider-neutral, content-free review report contract and expose `nifra review` through the CLI, authenticated agent RPC, and Workbench-safe view projections.
- 322786e: Keep the session store loadable on Windows by reading file-open flags from the platform-safe filesystem constants.
- Updated dependencies [6430334]
- Updated dependencies [82c3018]
- Updated dependencies [e95cd7e]
  - @nifrajs/agent-review@3.5.0
  - @nifrajs/jobs@3.5.0
  - @nifrajs/pi@3.5.0
  - @nifrajs/agent@3.5.0
  - @nifrajs/agent-protocol@3.5.0

## 3.4.0

### Patch Changes

- 719d82e: Centralize release-facing evidence and certification seams so generated views, runtime adapters, and
  consumer checks stay aligned.
- Updated dependencies [8d23613]
- Updated dependencies
  - @nifrajs/agent-protocol@3.4.0
  - @nifrajs/agent@3.4.0
  - @nifrajs/pi@3.4.0
  - @nifrajs/jobs@3.4.0

## 3.3.0

### Minor Changes

- 10085ce: Add the native approval protocol flow to `@nifrajs/coding-agent`. Native turns can now emit bounded, ordered approval events and resolve pending approvals through the backend protocol, while retaining compatibility with the existing boolean approval callback.

### Patch Changes

- @nifrajs/agent@3.3.0
- @nifrajs/agent-protocol@3.3.0
- @nifrajs/jobs@3.3.0
- @nifrajs/pi@3.3.0

## 3.2.0

### Minor Changes

- e3e197b: Add the isolated Nifra agent protocol, Pi backend adapter, extensible coding-agent CLI, secure local RPC, workflows, sessions, verification, self-healing extensions, and Workbench integration.

### Patch Changes

- 1a041a9: Add provider-neutral gateway and deployment contracts with deterministic reference adapters and evidence-safe policy checks.
- Updated dependencies [7aee593]
- Updated dependencies [8486ed8]
- Updated dependencies [1a041a9]
- Updated dependencies [3eacb4a]
- Updated dependencies [e3e197b]
- Updated dependencies [893f7b3]
- Updated dependencies [7551709]
  - @nifrajs/agent@3.2.0
  - @nifrajs/agent-protocol@3.2.0
  - @nifrajs/pi@3.2.0
  - @nifrajs/jobs@3.2.0
