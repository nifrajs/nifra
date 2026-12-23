# nifra API reference (generated)

Every public export of every package and documented subpath - name, kind, signature, and doc summary - extracted from each package's `exports` map with the TypeScript compiler API, so it cannot drift from the code. Packages that ship non-TypeScript bundles without public source exports, such as `@nifrajs/skills`, are intentionally omitted. For HTTP route shapes (request/response bodies), see the OpenAPI + Scalar reference your app serves at `/reference`. For prose guides, see `llms-full.txt`.

## @nifrajs/a2a

- **A2AAgentCard** _(interface)_ - `interface A2AAgentCard`
- **A2AAgentSkill** _(interface)_ - `interface A2AAgentSkill`
- **A2ACardInfo** _(interface)_ - `interface A2ACardInfo`
  Caller-supplied card identity; everything else derives from the agent definition.
- **A2AMountableApp** _(interface)_ - `interface A2AMountableApp`
  The structural slice of a nifra server `mountA2A` needs.
- **A2ARouteContext** _(interface)_ - `interface A2ARouteContext`
  The structural slice of a route context the seam needs.
- **A2ATaskState** _(type)_ - `type A2ATaskState = | "TASK_STATE_SUBMITTED" | "TASK_STATE_WORKING" | "TASK_STATE_INPUT_REQUIRED" | "TASK_STATE_COMPLETED" | "TASK_STATE_FAILED" | "TASK_STATE_CANCELED"`
- **A2A_ERROR_CODES** _(const)_ - `A2A_ERROR_CODES: { readonly parseError: -32700; readonly invalidRequest: -32600; readonly methodNotFound: -32601; readonly invalidParams: -32602; readonly internalError: -32603; readonly taskNotFound: -32001; readonly u…`
- **A2A_PROTOCOL_VERSION** _(const)_ - `A2A_PROTOCOL_VERSION: "1.0"`
- **AGENT_CARD_WELL_KNOWN_PATH** _(const)_ - `AGENT_CARD_WELL_KNOWN_PATH: "/.well-known/agent-card.json"`
- **MountA2AOptions** _(interface)_ - `interface MountA2AOptions<InputSchema extends StandardSchemaV1, OutputSchema extends StandardSchemaV1>`
- **agentCard** _(function)_ - `agentCard: <InputSchema extends StandardSchemaV1, OutputSchema extends StandardSchemaV1>(agent: AgentDefinition<InputSchema, OutputSchema>, info: A2ACardInfo) => A2AAgentCard`
  Derive a spec-shaped agent card from the agent definition plus the caller's identity fields.
- **mountA2A** _(function)_ - `mountA2A: <InputSchema extends StandardSchemaV1, OutputSchema extends StandardSchemaV1>(app: A2AMountableApp, options: MountA2AOptions<InputSchema, OutputSchema>) => void`
  Mount an agent as an A2A server: the agent card on GET, the JSON-RPC binding on POST.

## @nifrajs/acp

- **AcpBackend** _(class)_ - `class AcpBackend`
  Drive an agent that speaks the Agent Client Protocol (version 1) over stdio, one agent process per session, and translate its session updates into the Nifra agent protocol.
- **AcpBackendOptions** _(interface)_ - `interface AcpBackendOptions`
- **AcpClientInfo** _(interface)_ - `interface AcpClientInfo`

## @nifrajs/ag-ui

- **AgUIMountableApp** _(interface)_ - `interface AgUIMountableApp`
  The structural slice of a nifra server `mountAgUI` needs.
- **AgUIRouteContext** _(interface)_ - `interface AgUIRouteContext`
  The structural slice of a route context the seam needs.
- **AgUIRunContext** _(interface)_ - `interface AgUIRunContext`
  Per-run context handed to the `ports` factory alongside the route context.
- **AgUIRunUsage** _(interface)_ - `interface AgUIRunUsage`
  One aggregated token-usage entry in the spec's `RUN_FINISHED.usage` array: the model port's `usage` deltas summed per `(provider, model)` pair, matching AG-UI's `TokenUsage` shape.
- **MountAgUIOptions** _(interface)_ - `interface MountAgUIOptions<InputSchema extends StandardSchemaV1, OutputSchema extends StandardSchemaV1>`
- **mountAgUI** _(function)_ - `mountAgUI: <InputSchema extends StandardSchemaV1, OutputSchema extends StandardSchemaV1>(app: AgUIMountableApp, options: MountAgUIOptions<InputSchema, OutputSchema>) => void`
  Mount a single agent as an AG-UI `POST {path}` SSE endpoint.

## @nifrajs/agent

### `@nifrajs/agent`

- **AgentApprovalPort** _(interface)_ - `interface AgentApprovalPort`
- **AgentApprovalResult** _(type)_ - `type AgentApprovalResult = | { readonly status: "approved"; readonly approval: ToolApproval } | { readonly status: "denied"; readonly reason?: string } | { readonly status: "pending"; readonly effectId: string }`
- **AgentDefinition** _(interface)_ - `interface AgentDefinition<InputSchema extends StandardSchemaV1, OutputSchema extends StandardSchemaV1>`
- **AgentDeltaSink** _(interface)_ - `interface AgentDeltaSink`
  A transient observer of model deltas - an SSE bridge, a live console, a progress meter.
- **AgentDeployment** _(class)_ - `class AgentDeployment`
  Host-owned deterministic lifecycle wrapper for an adapter.
- **AgentDeploymentAdapter** _(interface)_ - `interface AgentDeploymentAdapter`
- **AgentDeploymentPlan** _(interface)_ - `interface AgentDeploymentPlan`
- **AgentModelDelta** _(type)_ - `type AgentModelDelta`
  One progressive chunk of a model decision in flight: user-visible text, reasoning text, or the raw argument text of the tool call being formed (`name` on the first chunk when the provider announces it). A `usage` delta reports the decision's token counts once the provider settles them, optionally a…
- **AgentModelPort** _(interface)_ - `interface AgentModelPort`
- **AgentModelRequest** _(interface)_ - `interface AgentModelRequest`
- **AgentModelResponse** _(type)_ - `type AgentModelResponse = | { readonly kind: "output"; readonly value: unknown } | { readonly kind: "tool"; readonly name: string; readonly input: unknown }`
- **AgentPendingContinuation** _(interface)_ - `interface AgentPendingContinuation`
- **AgentPendingKind** _(type)_ - `type AgentPendingKind = "approval" | "budget" | "model" | "cancelled"`
- **AgentPorts** _(interface)_ - `interface AgentPorts`
- **AgentResumeMismatchError** _(class)_ - `class AgentResumeMismatchError`
  A resume whose continuation is not the step the turn suspended on.
- **AgentRunResult** _(type)_ - `type AgentRunResult<Output> = | AgentTurnResult<Output> | (AgentTurnBaseResult & { readonly status: "suspended"; readonly pending: AgentPendingContinuation; readonly reason: "max_turns" })`
- **AgentSharedState** _(interface)_ - `interface AgentSharedState<State = unknown>`
  A shared, observable state document for one run - the state a live UI mirrors while the agent works. App code (a model port, a tool executor) calls `patch` with RFC 6902 operations; every subscriber sees the applied ops, and protocol bridges project them onto their wire (AG-UI `STATE_SNAPSHOT`/`STA…
- **AgentStatePatchOp** _(type)_ - `type AgentStatePatchOp = | { readonly op: "add" | "replace"; readonly path: string; readonly value: unknown } | { readonly op: "remove"; readonly path: string }`
  One RFC 6902 operation from the applied subset: `add`, `replace`, `remove`.
- **AgentStateStore** _(interface)_ - `interface AgentStateStore`
- **AgentStatus** _(type)_ - `type AgentStatus = "continue" | "completed" | "suspended"`
- **AgentStepEvidence** _(interface)_ - `interface AgentStepEvidence`
- **AgentTelemetryPort** _(interface)_ - `interface AgentTelemetryPort`
- **AgentToolContract** _(type)_ - `type AgentToolContract = ToolContract<any, any>`
  Heterogeneous tool collection used by an agent definition. Runtime schemas remain authoritative.
- **AgentToolDescriptor** _(type)_ - `type AgentToolDescriptor = ToolCatalogEntry`
  The model-facing descriptor is the complete descriptive catalog entry.
- **AgentToolResult** _(interface)_ - `interface AgentToolResult`
- **AgentTranscript** _(interface)_ - `interface AgentTranscript`
- **AgentTurnBaseResult** _(interface)_ - `interface AgentTurnBaseResult`
- **AgentTurnError** _(interface)_ - `interface AgentTurnError`
- **AgentTurnInput** _(interface)_ - `interface AgentTurnInput`
- **AgentTurnResult** _(type)_ - `type AgentTurnResult<Output>`
- **AgentTurnState** _(interface)_ - `interface AgentTurnState`
- **ApprovalClass** _(type)_ - `type ApprovalClass = | { readonly kind: "none" } | { readonly kind: "required" } | { readonly kind: "threshold"; readonly level: number }`
  Host approval requirement. Mirrors the core tool approval policy; a numeric level is not content.
- **CAPABILITY_DESCRIPTOR_VERSION** _(const)_ - `CAPABILITY_DESCRIPTOR_VERSION: 1`
- **CapabilityDescriptor** _(interface)_ - `interface CapabilityDescriptor`
- **CapabilityKind** _(type)_ - `type CapabilityKind = | "tool" | "mcp-tool" | "extension" | "model-adapter" | "deployment-adapter"`
  Producer families a descriptor can describe. A value outside this set fails `unsupported_kind`.
- **ContextAssembly** _(interface)_ - `interface ContextAssembly`
- **ContextAssemblyOptions** _(interface)_ - `interface ContextAssemblyOptions`
- **ContextBudget** _(interface)_ - `interface ContextBudget`
- **ContextBudgetError** _(class)_ - `class ContextBudgetError`
- **ContextItem** _(interface)_ - `interface ContextItem`
- **ContextSource** _(interface)_ - `interface ContextSource<Input = unknown>`
- **ContextTokenCounter** _(type)_ - `type ContextTokenCounter = (text: string) => number`
- **DeploymentActivationOptions** _(interface)_ - `interface DeploymentActivationOptions`
- **DeploymentAuthority** _(interface)_ - `interface DeploymentAuthority`
- **DeploymentCancelRequest** _(interface)_ - `interface DeploymentCancelRequest`
- **DeploymentCancelResult** _(interface)_ - `interface DeploymentCancelResult`
- **DeploymentCancellation** _(type)_ - `type DeploymentCancellation = "none" | "cooperative" | "forced"`
- **DeploymentCapabilities** _(interface)_ - `interface DeploymentCapabilities`
- **DeploymentCapabilityReport** _(interface)_ - `interface DeploymentCapabilityReport`
- **DeploymentDisposeRequest** _(interface)_ - `interface DeploymentDisposeRequest`
- **DeploymentDisposeResult** _(interface)_ - `interface DeploymentDisposeResult`
- **DeploymentError** _(class)_ - `class DeploymentError`
- **DeploymentErrorCode** _(type)_ - `type DeploymentErrorCode = | "invalid_capabilities" | "capability_denied" | "hostile_code_requires_isolation" | "authority_expanded" | "invalid_plan" | "invalid_transition" | "malformed_callback" | "adapter_error" | "ca…`
- **DeploymentEvidence** _(type)_ - `type DeploymentEvidence = { readonly kind: "prepared" | "started" | "inspected" | "cancelled" | "disposed" | "failed"; readonly deploymentId: string; readonly state: DeploymentState | "new"; readonly code?: DeploymentEr…`
- **DeploymentFilesystem** _(type)_ - `type DeploymentFilesystem = "none" | "workspace" | "host"`
- **DeploymentInspectRequest** _(interface)_ - `interface DeploymentInspectRequest`
- **DeploymentInspection** _(interface)_ - `interface DeploymentInspection`
- **DeploymentNetwork** _(type)_ - `type DeploymentNetwork = "none" | "outbound" | "inbound" | "unrestricted"`
- **DeploymentPrepareRequest** _(interface)_ - `interface DeploymentPrepareRequest`
- **DeploymentPrepareResult** _(interface)_ - `interface DeploymentPrepareResult`
- **DeploymentProcess** _(type)_ - `type DeploymentProcess = "none" | "child"`
- **DeploymentRuntime** _(type)_ - `type DeploymentRuntime = "local" | "ci" | "replay" | "worker" | "unknown"`
- **DeploymentSecrets** _(type)_ - `type DeploymentSecrets = "none" | "caller"`
- **DeploymentStartRequest** _(interface)_ - `interface DeploymentStartRequest`
- **DeploymentStartResult** _(interface)_ - `interface DeploymentStartResult`
- **DeploymentState** _(type)_ - `type DeploymentState = "prepared" | "running" | "cancelled" | "disposed"`
- **DescriptorInput** _(interface)_ - `interface DescriptorInput`
  The fields an adapter supplies. The schema digest is derived from `inputSchema`, never passed in.
- **ExecutionPolicy** _(interface)_ - `interface ExecutionPolicy`
  A public, token-only execution policy. It describes a required capability; it is not an isolation mechanism by itself.
- **ExecutionPolicyAdapter** _(interface)_ - `interface ExecutionPolicyAdapter`
  An adapter that can prove whether it satisfies a contract's execution policy.
- **FakeModelGateway** _(class)_ - `class FakeModelGateway`
  Deterministic, network-free gateway for tests and local examples. It records no request input.
- **FakeModelGatewayOptions** _(interface)_ - `interface FakeModelGatewayOptions`
- **HostileCodeIsolation** _(type)_ - `type HostileCodeIsolation = "none" | "os"`
- **IdempotencyClass** _(type)_ - `type IdempotencyClass = "none" | "request" | "durable"`
  Idempotency guarantee a capability declares, mirroring the tool idempotency scope.
- **IsolationClass** _(type)_ - `type IsolationClass = "inherit" | "process" | "sandbox"`
  Isolation the host must provide to invoke the capability.
- **LOCAL_PROCESS_LIMITATION** _(const)_ - `LOCAL_PROCESS_LIMITATION: "The local adapter is NOT a security boundary."`
  This statement is intentionally repeated in the API and runtime result.
- **LocalProcessAdapter** _(interface)_ - `interface LocalProcessAdapter`
- **LocalProcessAdapterOptions** _(interface)_ - `interface LocalProcessAdapterOptions`
- **LocalProcessPolicyError** _(class)_ - `class LocalProcessPolicyError`
- **LocalProcessRequest** _(interface)_ - `interface LocalProcessRequest`
- **LocalProcessResult** _(interface)_ - `interface LocalProcessResult`
- **MODEL_GATEWAY_ERROR_CODES** _(const)_ - `MODEL_GATEWAY_ERROR_CODES: readonly ["malformed_output", "refusal", "timeout", "rate_limit", "unavailable", "policy_denied", "cancelled", "internal"]`
- **MemoryAgentStateStore** _(class)_ - `class MemoryAgentStateStore`
- **ModelGateway** _(interface)_ - `interface ModelGateway`
  A leaf adapter may be backed by any provider, but it must return this parsed envelope.
- **ModelGatewayAttemptRequest** _(interface)_ - `interface ModelGatewayAttemptRequest<Input = unknown>`
  The transient request given to a leaf adapter. Never copy `input` into evidence.
- **ModelGatewayBudget** _(interface)_ - `interface ModelGatewayBudget`
- **ModelGatewayEnvelope** _(interface)_ - `interface ModelGatewayEnvelope`
- **ModelGatewayError** _(interface)_ - `interface ModelGatewayError`
- **ModelGatewayErrorCode** _(type)_ - `type ModelGatewayErrorCode = (typeof MODEL_GATEWAY_ERROR_CODES)[number]`
- **ModelGatewayEvidence** _(type)_ - `type ModelGatewayEvidence`
- **ModelGatewayExecutionResult** _(type)_ - `type ModelGatewayExecutionResult<Output> = | ModelGatewayResult<Output> | ModelGatewayTerminalFailure`
- **ModelGatewayFailure** _(interface)_ - `interface ModelGatewayFailure`
- **ModelGatewayFailureError** _(class)_ - `class ModelGatewayFailureError`
- **ModelGatewayRawResult** _(type)_ - `type ModelGatewayRawResult = ModelGatewaySuccess | ModelGatewayFailure`
- **ModelGatewayRequest** _(interface)_ - `interface ModelGatewayRequest<Input = unknown, Output = unknown>`
- **ModelGatewayResult** _(interface)_ - `interface ModelGatewayResult<Output>`
- **ModelGatewaySuccess** _(interface)_ - `interface ModelGatewaySuccess`
- **ModelGatewayTerminalFailure** _(interface)_ - `interface ModelGatewayTerminalFailure`
- **ModelGatewayUsage** _(interface)_ - `interface ModelGatewayUsage`
- **ModelRoute** _(interface)_ - `interface ModelRoute`
- **ModelRoutePolicy** _(interface)_ - `interface ModelRoutePolicy`
- **ModelRouteRef** _(type)_ - `type ModelRouteRef = string | ModelRoute`
- **REGISTRY_SNAPSHOT_VERSION** _(const)_ - `REGISTRY_SNAPSHOT_VERSION: 1`
- **RegistryError** _(class)_ - `class RegistryError`
  A stable, content-free failure. `code` is the machine-addressable reason; the message is generic.
- **RegistryErrorCode** _(type)_ - `type RegistryErrorCode`
- **RegistrySnapshot** _(interface)_ - `interface RegistrySnapshot`
- **ReplayModelGateway** _(class)_ - `class ReplayModelGateway`
  Network-free deterministic gateway for a caller-owned, already prepared response sequence.
- **ReplayModelGatewayOptions** _(interface)_ - `interface ReplayModelGatewayOptions`
- **RetryClass** _(type)_ - `type RetryClass = "none" | "idempotent"`
  Whether a failed invocation may be retried. A capability is retry-eligible only when idempotent.
- **RunAgentOptions** _(interface)_ - `interface RunAgentOptions`
- **StructuredOutputParser** _(interface)_ - `interface StructuredOutputParser<Output>`
- **ToolDescriptorOptions** _(interface)_ - `interface ToolDescriptorOptions`
- **approximateContextTokens** _(function)_ - `approximateContextTokens: (text: string) => number`
  A deterministic, provider-free token estimate suitable for local reference behavior.
- **assembleContext** _(function)_ - `assembleContext: (items: readonly ContextItem[], options: ContextAssemblyOptions) => ContextAssembly`
  Assemble already-collected items under a hard budget without mutating caller data.
- **assertDeploymentAuthorityMonotonic** _(function)_ - `assertDeploymentAuthorityMonotonic: (parent: DeploymentAuthority, child: DeploymentAuthority) => void`
  Prove a child deployment authority is a subset of its parent's authority.
- **collectContext** _(function)_ - `collectContext: <Input>(input: Input, sources: readonly ContextSource<Input>[], options: ContextAssemblyOptions) => Promise<ContextAssembly>`
  Collect source-owned items in source order, then apply the same deterministic assembly rules.
- **combineAgentDeltaSinks** _(function)_ - `combineAgentDeltaSinks: (...sinks: readonly (AgentDeltaSink | undefined)[]) => AgentDeltaSink | undefined`
  Fan model deltas out to several sinks - a protocol bridge and a logger can watch the same run. `undefined` entries are skipped, and the combined sink is `undefined` when none remain. Each sink is isolated: one sink throwing never starves the others.
- **combineAgentTelemetry** _(function)_ - `combineAgentTelemetry: (...ports: readonly (AgentTelemetryPort | undefined)[]) => AgentTelemetryPort | undefined`
  Fan one run's step evidence out to several telemetry ports - an SSE evidence stream and an exporter can observe the same turn. Ports are awaited in argument order; `undefined` entries are skipped, and the combined port is `undefined` when none remain.
- **composeDescriptor** _(function)_ - `composeDescriptor: (input: DescriptorInput) => Promise<CapabilityDescriptor>`
  Build a validated descriptor from adapter fields, digesting the input schema. Two adapters that describe the same capability (same kind, name, version, schema, and classes) produce byte-identical descriptors and therefore the same digest, which is what makes cross-package parity checkable.
- **composeRegistrySnapshot** _(function)_ - `composeRegistrySnapshot: (descriptors: readonly CapabilityDescriptor[]) => Promise<RegistrySnapshot>`
  Compose a deterministic registry snapshot. Descriptors are validated, checked for identity collisions, canonically ordered, and digested. Two descriptors that share a (kind, name) identity fail `descriptor_collision` when their schema digests agree and `schema_drift` when they differ - a drifted sc…
- **createAgentSharedState** _(function)_ - `createAgentSharedState: <State>(initial: State) => AgentSharedState<State>`
- **createAgentState** _(function)_ - `createAgentState: (turnId: string) => AgentTurnState`
- **createDeploymentAuthority** _(function)_ - `createDeploymentAuthority: (input: { readonly workspaceMaxBytes: number; readonly deadlineAt?: number; readonly cancellation?: DeploymentCancellation; readonly hostileCodeIsolation?: HostileCodeIsolation; }) => Deployme…`
- **createLocalProcessAdapter** _(function)_ - `createLocalProcessAdapter: (options?: LocalProcessAdapterOptions) => LocalProcessAdapter`
  Run a command with the host controls available to a normal child process. The local adapter is NOT a security boundary. Without OS-level sandboxing it contains crashes and accidents, not hostile code.
- **createStructuredOutputParser** _(function)_ - `createStructuredOutputParser: <Schema extends StandardSchemaV1>(schema: Schema) => StructuredOutputParser<NonNullable<Schema["~standard"]["types"]>["output"]>`
  Adapt any Standard Schema validator into a strict structured-output parser.
- **descriptorFromTool** _(function)_ - `descriptorFromTool: <Input, Output>(tool: ToolContract<Input, Output>, options?: ToolDescriptorOptions) => Promise<CapabilityDescriptor>`
  Adapt a Nifra core {@link ToolContract} into a descriptor without touching its execution contract. The schema digest is taken over the tool's own input JSON schema, retry follows idempotency, and the approval policy is carried through unchanged, so the descriptor is a faithful, content-free project…
- **isModelGatewayErrorCode** _(function)_ - `isModelGatewayErrorCode: (value: unknown) => value is ModelGatewayErrorCode`
- **parseAgentResume** _(function)_ - `parseAgentResume: (raw: unknown) => AgentTurnInput["resume"] | undefined`
  The `resume` of an {@link AgentTurnInput} read from an untrusted wire value, or `undefined` when it is not one. Every agent transport parses a resume with this, so a continuation is accepted on the same terms however it arrives.
- **parseCapabilityDescriptor** _(function)_ - `parseCapabilityDescriptor: (value: unknown) => CapabilityDescriptor`
  Validate an untrusted value as a {@link CapabilityDescriptor}, normalizing capability order. Missing, unknown, or content-bearing fields are rejected with a stable code. This is the single admission point: every adapter output and every wire value passes through it before it enters a snapshot.
- **parseDeploymentCapabilityReport** _(function)_ - `parseDeploymentCapabilityReport: (value: unknown) => DeploymentCapabilityReport`
  Parse an untrusted capability report before the host admits an adapter.
- **parseDeploymentPlan** _(function)_ - `parseDeploymentPlan: (value: unknown) => AgentDeploymentPlan`
- **parseModelGatewayError** _(function)_ - `parseModelGatewayError: (value: unknown) => ModelGatewayError`
  Normalize arbitrary adapter failures without retaining their message, stack, or cause.
- **parseModelGatewayResult** _(function)_ - `parseModelGatewayResult: (value: unknown) => ModelGatewayRawResult`
  Parse the leaf result before policy or structured-output code sees it.
- **replayAgent** _(function)_ - `replayAgent: <InputSchema extends StandardSchemaV1, OutputSchema extends StandardSchemaV1>(definition: AgentDefinition<InputSchema, OutputSchema>, input: AgentTurnInput, ports: Omit<AgentPorts, "model">, transcript: Age…`
- **resumeAgent** _(function)_ - `resumeAgent: <InputSchema extends StandardSchemaV1, OutputSchema extends StandardSchemaV1>(definition: AgentDefinition<InputSchema, OutputSchema>, turnId: string, input: AgentTurnInput, ports: AgentPorts, options?: Omit…`
  Load a saved token-only state record and continue a bounded run.
- **runAgent** _(function)_ - `runAgent: <InputSchema extends StandardSchemaV1, OutputSchema extends StandardSchemaV1>(definition: AgentDefinition<InputSchema, OutputSchema>, input: AgentTurnInput, ports: AgentPorts, options: RunAgentOptions) => Prom…`
- **runModelGateway** _(function)_ - `runModelGateway: <Input, Output>(gateway: ModelGateway, request: ModelGatewayRequest<Input, Output>, policy: ModelRoutePolicy) => Promise<ModelGatewayExecutionResult<Output>>`
  Execute a gateway under an explicit route, retry, fallback, budget, and deadline policy.
- **scopeAgentStateStore** _(function)_ - `scopeAgentStateStore: (store: AgentStateStore, owner: string) => AgentStateStore`
  A view of `store` holding one owner's turns: every turn id is saved and loaded under `owner` (the caller's user or tenant id), so another owner's `GetTask` or resume finds none of this caller's state. Returned states preserve the caller's unprefixed `turnId`.
- **structuredOutputParser** _(function)_ - `structuredOutputParser: <Output>(parse: (value: unknown) => Output | PromiseLike<Output>) => StructuredOutputParser<Output>`
- **turn** _(function)_ - `turn: <InputSchema extends StandardSchemaV1, OutputSchema extends StandardSchemaV1>(definition: AgentDefinition<InputSchema, OutputSchema>, state: AgentTurnState, input: AgentTurnInput, ports: AgentPorts) => Promise<Age…`

### `@nifrajs/agent/context`

- **ContextAssembly** _(interface)_ - `interface ContextAssembly`
- **ContextAssemblyOptions** _(interface)_ - `interface ContextAssemblyOptions`
- **ContextBudget** _(interface)_ - `interface ContextBudget`
- **ContextBudgetError** _(class)_ - `class ContextBudgetError`
- **ContextItem** _(interface)_ - `interface ContextItem`
- **ContextSource** _(interface)_ - `interface ContextSource<Input = unknown>`
- **ContextTokenCounter** _(type)_ - `type ContextTokenCounter = (text: string) => number`
- **approximateContextTokens** _(function)_ - `approximateContextTokens: (text: string) => number`
  A deterministic, provider-free token estimate suitable for local reference behavior.
- **assembleContext** _(function)_ - `assembleContext: (items: readonly ContextItem[], options: ContextAssemblyOptions) => ContextAssembly`
  Assemble already-collected items under a hard budget without mutating caller data.
- **collectContext** _(function)_ - `collectContext: <Input>(input: Input, sources: readonly ContextSource<Input>[], options: ContextAssemblyOptions) => Promise<ContextAssembly>`
  Collect source-owned items in source order, then apply the same deterministic assembly rules.

### `@nifrajs/agent/events`

- **AgentEvidenceLog** _(interface)_ - `interface AgentEvidenceLog`
  Seam for resumable evidence streams. An HTTP seam records one turn's step evidence through `open`, stores the terminal wire frame through `finish`, and serves SSE reconnects through `replay` (`Last-Event-ID` maps to evidence `seq`). The stored result value is opaque to the log - each seam stores wh…
- **AgentEvidenceReplay** _(interface)_ - `interface AgentEvidenceReplay`
  One turn's replayable evidence view - see {@link AgentEvidenceLog.replay}.
- **AgentEvidenceStream** _(interface)_ - `interface AgentEvidenceStream`
  The existing step evidence as an async iterable. No second event vocabulary is introduced.
- **AgentEvidenceStreamOptions** _(interface)_ - `interface AgentEvidenceStreamOptions`
  Options for the lifecycle evidence stream.
- **MemoryAgentEvidenceLogOptions** _(interface)_ - `interface MemoryAgentEvidenceLogOptions`
- **createAgentEvidenceStream** _(function)_ - `createAgentEvidenceStream: (options?: AgentEvidenceStreamOptions) => AgentEvidenceStream`
  Create an async iterable that yields the exact evidence values received by `step`.
- **createMemoryAgentEvidenceLog** _(function)_ - `createMemoryAgentEvidenceLog: (options?: MemoryAgentEvidenceLogOptions) => AgentEvidenceLog`
  In-memory {@link AgentEvidenceLog} reference for local development and tests. Single-process by construction: replay only sees runs recorded by this instance. Retention is bounded by `maxTurns` with oldest-first eviction and by `maxEvidencePerTurn` within a turn, so a reconnect to an evicted turn o…
- **scopeAgentEvidenceLog** _(function)_ - `scopeAgentEvidenceLog: (log: AgentEvidenceLog, owner: string) => AgentEvidenceLog`
  A view of `log` holding one owner's turns: every turn id is recorded and replayed under `owner` (the caller's user or tenant id), so another owner's reconnect or reused turn id finds none of them. The HTTP seams apply it per request through their `evidenceOwner` option.

### `@nifrajs/agent/mount`

- **AgentMountableApp** _(interface)_ - `interface AgentMountableApp`
  The structural slice of a nifra server `mountAgent` needs.
- **AgentRouteContext** _(interface)_ - `interface AgentRouteContext`
  The structural slice of a route context the seam needs. Kept loose so core stays a peer dependency.
- **MountAgentOptions** _(interface)_ - `interface MountAgentOptions<InputSchema extends StandardSchemaV1, OutputSchema extends StandardSchemaV1>`
- **mountAgent** _(function)_ - `mountAgent: <InputSchema extends StandardSchemaV1, OutputSchema extends StandardSchemaV1>(app: AgentMountableApp, options: MountAgentOptions<InputSchema, OutputSchema>) => void`
  Mount a single agent as `POST {path}`, negotiating an SSE evidence stream on `Accept`.

### `@nifrajs/agent/registry`

- **ApprovalClass** _(type)_ - `type ApprovalClass = | { readonly kind: "none" } | { readonly kind: "required" } | { readonly kind: "threshold"; readonly level: number }`
  Host approval requirement. Mirrors the core tool approval policy; a numeric level is not content.
- **CAPABILITY_DESCRIPTOR_VERSION** _(const)_ - `CAPABILITY_DESCRIPTOR_VERSION: 1`
- **CapabilityDescriptor** _(interface)_ - `interface CapabilityDescriptor`
- **CapabilityKind** _(type)_ - `type CapabilityKind = | "tool" | "mcp-tool" | "extension" | "model-adapter" | "deployment-adapter"`
  Producer families a descriptor can describe. A value outside this set fails `unsupported_kind`.
- **DescriptorInput** _(interface)_ - `interface DescriptorInput`
  The fields an adapter supplies. The schema digest is derived from `inputSchema`, never passed in.
- **IdempotencyClass** _(type)_ - `type IdempotencyClass = "none" | "request" | "durable"`
  Idempotency guarantee a capability declares, mirroring the tool idempotency scope.
- **IsolationClass** _(type)_ - `type IsolationClass = "inherit" | "process" | "sandbox"`
  Isolation the host must provide to invoke the capability.
- **REGISTRY_SNAPSHOT_VERSION** _(const)_ - `REGISTRY_SNAPSHOT_VERSION: 1`
- **RegistryError** _(class)_ - `class RegistryError`
  A stable, content-free failure. `code` is the machine-addressable reason; the message is generic.
- **RegistryErrorCode** _(type)_ - `type RegistryErrorCode`
- **RegistrySnapshot** _(interface)_ - `interface RegistrySnapshot`
- **RetryClass** _(type)_ - `type RetryClass = "none" | "idempotent"`
  Whether a failed invocation may be retried. A capability is retry-eligible only when idempotent.
- **ToolDescriptorOptions** _(interface)_ - `interface ToolDescriptorOptions`
- **composeDescriptor** _(function)_ - `composeDescriptor: (input: DescriptorInput) => Promise<CapabilityDescriptor>`
  Build a validated descriptor from adapter fields, digesting the input schema. Two adapters that describe the same capability (same kind, name, version, schema, and classes) produce byte-identical descriptors and therefore the same digest, which is what makes cross-package parity checkable.
- **composeRegistrySnapshot** _(function)_ - `composeRegistrySnapshot: (descriptors: readonly CapabilityDescriptor[]) => Promise<RegistrySnapshot>`
  Compose a deterministic registry snapshot. Descriptors are validated, checked for identity collisions, canonically ordered, and digested. Two descriptors that share a (kind, name) identity fail `descriptor_collision` when their schema digests agree and `schema_drift` when they differ - a drifted sc…
- **descriptorFromTool** _(function)_ - `descriptorFromTool: <Input, Output>(tool: ToolContract<Input, Output>, options?: ToolDescriptorOptions) => Promise<CapabilityDescriptor>`
  Adapt a Nifra core {@link ToolContract} into a descriptor without touching its execution contract. The schema digest is taken over the tool's own input JSON schema, retry follows idempotency, and the approval policy is carried through unchanged, so the descriptor is a faithful, content-free project…
- **parseCapabilityDescriptor** _(function)_ - `parseCapabilityDescriptor: (value: unknown) => CapabilityDescriptor`
  Validate an untrusted value as a {@link CapabilityDescriptor}, normalizing capability order. Missing, unknown, or content-bearing fields are rejected with a stable code. This is the single admission point: every adapter output and every wire value passes through it before it enters a snapshot.

## @nifrajs/agent-app

- **AGENT_APP_FEATURES** _(const)_ - `AGENT_APP_FEATURES: readonly ["approvals", "checkpoint", "fork", "handoff", "inbox", "reload", "resume", "run-studio", "workflows"]`
  Interaction features the client knows how to drive. A host grants the subset it supports.
- **AgentAppClient** _(class)_ - `class AgentAppClient`
- **AgentAppClientOptions** _(interface)_ - `interface AgentAppClientOptions`
- **AgentAppError** _(class)_ - `class AgentAppError`
- **AgentEventView** _(type)_ - `type AgentEventView`
- **AgentTransport** _(interface)_ - `interface AgentTransport`
- **AgentTransportError** _(class)_ - `class AgentTransportError`
  Thrown only for transport-level faults (network, malformed body) and for a stream the host refused, which carries the response `status`. Carries no credential.
- **AgentTransportRequest** _(interface)_ - `interface AgentTransportRequest`
  One RPC-style call. `params` is JSON-serializable; `signal` cancels the in-flight request.
- **AgentTurnError** _(class)_ - `class AgentTurnError`
  The host ended a streamed turn with its terminal `event: error` frame. The work failed; the connection did not, so it is never retried by attaching again. Carries the host's short failure `code` (`turn_failed` when the frame names none it can trust), never the host's diagnostic text.
- **ApprovalRequiredView** _(interface)_ - `interface ApprovalRequiredView`
- **ApprovalResolvedView** _(interface)_ - `interface ApprovalResolvedView`
- **AssistantChunkView** _(interface)_ - `interface AssistantChunkView`
- **AuthProvider** _(type)_ - `type AuthProvider = () => string | undefined | Promise<string | undefined>`
  Returns a bearer token for the next request, or `undefined` for an unauthenticated call.
- **BoundaryDecisionResult** _(type)_ - `type BoundaryDecisionResult = | { readonly ok: true; readonly item: BoundaryItemView } | { readonly ok: false; readonly code: string }`
  The bounded outcome of a boundary decision: the resulting item, or a content-free refusal code.
- **BoundaryItemView** _(interface)_ - `interface BoundaryItemView`
  One pending decision boundary in the inbox, projected to structural coordinates and a state only. It never carries a prompt, a free-text reason, tool data, model output, a diagnostic, or an artifact - just enough identity for the UI to address the exact boundary a decision resolves.
- **BoundaryStateView** _(interface)_ - `interface BoundaryStateView`
  The minimal boundary facts a decision needs. A `BoundaryItemView` from the client satisfies it.
- **CommandOutcome** _(type)_ - `type CommandOutcome<T> = | { readonly ok: true; readonly status: number; readonly value: T } | { readonly ok: false; readonly status: number; readonly error: string }`
  The outcome of a command. Non-ok responses never throw here so a caller can render a bounded state instead of unwinding; `error` carries only the server's status text, never a credential.
- **ContextUsageView** _(interface)_ - `interface ContextUsageView`
- **CreateSessionInput** _(interface)_ - `interface CreateSessionInput`
- **EvalComparisonView** _(interface)_ - `interface EvalComparisonView`
- **EvidenceTimelineView** _(interface)_ - `interface EvidenceTimelineView`
- **ExtensionEventView** _(interface)_ - `interface ExtensionEventView`
  A backend's `x-<vendor>.<name>` event: its type and turn, never its data.
- **ExtensionReloadedView** _(interface)_ - `interface ExtensionReloadedView`
- **FaultInjectionView** _(interface)_ - `interface FaultInjectionView`
- **HandoffView** _(interface)_ - `interface HandoffView`
  A handoff reduced to routing identifiers and status - the reason string is content and is dropped.
- **HttpAgentTransport** _(class)_ - `class HttpAgentTransport`
  Web `fetch` + SSE transport. Browser- and Bun-compatible; depends on no Node or framework code.
- **HttpAgentTransportOptions** _(interface)_ - `interface HttpAgentTransportOptions`
- **MemoryCompactedView** _(interface)_ - `interface MemoryCompactedView`
- **OrderedEventBuffer** _(class)_ - `class OrderedEventBuffer`
  Orders events by their sequence number and suppresses duplicates before they reach the UI.
- **PendingApprovalView** _(interface)_ - `interface PendingApprovalView`
- **PlanUpdatedView** _(interface)_ - `interface PlanUpdatedView`
  A plan as counts per status: its entries' text stays with the event.
- **ReasoningDeltaView** _(interface)_ - `interface ReasoningDeltaView`
- **RegistryCapabilityView** _(interface)_ - `interface RegistryCapabilityView`
  A registry capability projected to its content-free identity card.
- **RepairRequiredView** _(interface)_ - `interface RepairRequiredView`
- **ReplayEntryView** _(interface)_ - `interface ReplayEntryView`
  One persisted log record reduced to ordering and a type label - never its payload.
- **ReplayResult** _(type)_ - `type ReplayResult`
- **ResolveHandoffInput** _(interface)_ - `interface ResolveHandoffInput`
- **ResumeInput** _(interface)_ - `interface ResumeInput`
- **ReviewView** _(interface)_ - `interface ReviewView`
- **ReviewViewCheck** _(interface)_ - `interface ReviewViewCheck`
- **ReviewViewEvidence** _(interface)_ - `interface ReviewViewEvidence`
- **ReviewViewFinding** _(interface)_ - `interface ReviewViewFinding`
- **ReviewViewStatus** _(type)_ - `type ReviewViewStatus = "pass" | "fail" | "inconclusive" | "unavailable"`
- **RunStudioNodeState** _(type)_ - `type RunStudioNodeState = | "pending" | "running" | "paused" | "succeeded" | "failed" | "cancelled" | "recovered"`
- **RunStudioNodeView** _(interface)_ - `interface RunStudioNodeView`
- **RunStudioView** _(interface)_ - `interface RunStudioView`
- **RunView** _(interface)_ - `interface RunView`
  A run reduced to plan reference, lifecycle state, and progress counters - no node payloads.
- **SessionFailedView** _(interface)_ - `interface SessionFailedView`
- **SessionLifecycleView** _(interface)_ - `interface SessionLifecycleView`
- **SessionStoppedView** _(interface)_ - `interface SessionStoppedView`
- **SessionView** _(interface)_ - `interface SessionView`
  A session reduced to lifecycle and capability facts. The working directory is deliberately omitted.
- **ToolCompletedView** _(interface)_ - `interface ToolCompletedView`
- **ToolDeltaView** _(interface)_ - `interface ToolDeltaView`
- **ToolStartedView** _(interface)_ - `interface ToolStartedView`
- **TurnStartedView** _(interface)_ - `interface TurnStartedView`
- **VerificationCompletedView** _(interface)_ - `interface VerificationCompletedView`
- **boundaryCommands** _(function)_ - `boundaryCommands: (item: BoundaryStateView, options: { readonly inbox: boolean; readonly now: number; }) => readonly BoundaryCommand[]`
  The boundary commands a UI may currently offer for one item. A command appears only when the host has negotiated the `inbox` feature, the boundary has not expired, and the op is a legal transition from the boundary's live state. An unknown or terminal state yields no commands, so a stale, unsupport…
- **boundaryIsStale** _(function)_ - `boundaryIsStale: (item: BoundaryStateView, now: number) => boolean`
  True once `now` reaches or passes the boundary's expiry, or when either is not a number. A stale boundary fails every command closed.
- **parseEventStream** _(function)_ - `parseEventStream: (body: ReadableStream<Uint8Array>, method: string, maxFrameBytes?: number) => AsyncIterable<AgentEvent>`
  Parse an SSE body into protocol events, skipping any frame whose data is not a valid event.
- **toEvalComparisonView** _(function)_ - `toEvalComparisonView: (value: unknown) => EvalComparisonView | undefined`
- **toEventView** _(function)_ - `toEventView: (event: AgentEvent) => AgentEventView`
  Project one protocol event to its content-free view. Total over the event union - never returns undefined.
- **toEvidenceTimelineView** _(function)_ - `toEvidenceTimelineView: (value: unknown) => readonly EvidenceTimelineView[]`
  Drop every field except bounded timeline evidence and sort by sequence.
- **toFaultInjectionViews** _(function)_ - `toFaultInjectionViews: (value: unknown) => readonly FaultInjectionView[]`
- **toHandoffView** _(function)_ - `toHandoffView: (snapshot: HandoffSnapshot) => HandoffView`
- **toRegistryCapabilityView** _(function)_ - `toRegistryCapabilityView: (value: unknown) => RegistryCapabilityView | undefined`
  Project one raw registry descriptor to a content-free {@link RegistryCapabilityView}, or `undefined` when a required identifier is missing or malformed. Only whitelisted structural fields are read, so an unexpected content field on the record can never reach the returned view.
- **toReviewView** _(function)_ - `toReviewView: (value: unknown) => ReviewView | undefined`
  Project a review report or host RPC result into a bounded, content-free browser view.
- **toRunStudioView** _(function)_ - `toRunStudioView: (value: unknown) => RunStudioView | undefined`
  Project an evidence-only run graph; malformed or content-bearing input is rejected.
- **toRunView** _(function)_ - `toRunView: (snapshot: RunSnapshot) => RunView`
- **toSessionView** _(function)_ - `toSessionView: (snapshot: AgentSessionSnapshot) => SessionView`
- **virtualizeEvidenceRows** _(function)_ - `virtualizeEvidenceRows: <T>(rows: readonly T[], cursor: number, windowSize?: number) => { readonly offset: number; readonly rows: readonly T[]; }`
  Keep browser work bounded when a run has more than 1,000 evidence rows.

## @nifrajs/agent-protocol

### `@nifrajs/agent-protocol`

- **AGENT_MAX_EVENT_TEXT** _(const)_ - `AGENT_MAX_EVENT_TEXT: number`
  Longest `text`, `prompt`, or error message an event may carry, in UTF-16 code units.
- **AGENT_MAX_PAYLOAD_STRING** _(const)_ - `AGENT_MAX_PAYLOAD_STRING: number`
  Longest string an event's `input`, `output`, or `details` value may carry.
- **AGENT_PROTOCOL_VERSION** _(const)_ - `AGENT_PROTOCOL_VERSION: 1`
  The session protocol version every snapshot and event carries; one with another version is refused.
- **AgentApprovalRequiredEvent** _(interface)_ - `interface AgentApprovalRequiredEvent`
- **AgentApprovalResolvedEvent** _(interface)_ - `interface AgentApprovalResolvedEvent`
- **AgentAssistantDeltaEvent** _(interface)_ - `interface AgentAssistantDeltaEvent`
- **AgentAssistantMessageEvent** _(interface)_ - `interface AgentAssistantMessageEvent`
- **AgentBackend** _(interface)_ - `interface AgentBackend`
- **AgentBackendInfo** _(interface)_ - `interface AgentBackendInfo`
- **AgentContextUsageEvent** _(interface)_ - `interface AgentContextUsageEvent`
  How full the model's context is after its latest request. Token counts only.
- **AgentError** _(interface)_ - `interface AgentError`
- **AgentEvent** _(type)_ - `type AgentEvent`
- **AgentEventPayload** _(type)_ - `type AgentEventPayload`
  Event payload before the transport adds protocol version, session id, sequence, and timestamp.
- **AgentEventSink** _(interface)_ - `interface AgentEventSink`
- **AgentEventStream** _(interface)_ - `interface AgentEventStream`
- **AgentEventType** _(type)_ - `type AgentEventType`
- **AgentExtensionEvent** _(interface)_ - `interface AgentExtensionEvent`
  A backend's own event, such as a vendor's plan or reasoning frames. Hosts that do not know the type pass it through; `data` is a display copy inside the payload bounds, like a tool's output.
- **AgentExtensionEventType** _(type)_ - `` type AgentExtensionEventType = `x-${string}` ``
  The type of an event the protocol does not define: `x-<vendor>.<name>`, lowercase, at most 64 characters, such as `x-codex.plan` or `x-acme.context.usage`. See {@link isAgentExtensionEventType}.
- **AgentExtensionReloadedEvent** _(interface)_ - `interface AgentExtensionReloadedEvent`
- **AgentMemoryCompactedEvent** _(interface)_ - `interface AgentMemoryCompactedEvent`
- **AgentPlanEntry** _(interface)_ - `interface AgentPlanEntry`
- **AgentPlanEntryStatus** _(type)_ - `type AgentPlanEntryStatus = "pending" | "in_progress" | "completed"`
- **AgentPlanUpdatedEvent** _(interface)_ - `interface AgentPlanUpdatedEvent`
  The agent's whole current plan: each event replaces the one before.
- **AgentReasoningDeltaEvent** _(interface)_ - `interface AgentReasoningDeltaEvent`
  A piece of the model's reasoning. `itemId` groups the pieces of one reasoning block.
- **AgentRepairRequiredEvent** _(interface)_ - `interface AgentRepairRequiredEvent`
- **AgentRepairTask** _(interface)_ - `interface AgentRepairTask`
- **AgentSessionCheckpoint** _(interface)_ - `interface AgentSessionCheckpoint`
- **AgentSessionCompletedEvent** _(interface)_ - `interface AgentSessionCompletedEvent`
- **AgentSessionEventBase** _(interface)_ - `interface AgentSessionEventBase`
- **AgentSessionFailedEvent** _(interface)_ - `interface AgentSessionFailedEvent`
- **AgentSessionSnapshot** _(interface)_ - `interface AgentSessionSnapshot`
- **AgentSessionStartedEvent** _(interface)_ - `interface AgentSessionStartedEvent`
- **AgentSessionStatus** _(type)_ - `type AgentSessionStatus = "idle" | "running" | "waiting" | "completed" | "failed" | "stopped"`
- **AgentSessionStoppedEvent** _(interface)_ - `interface AgentSessionStoppedEvent`
- **AgentSessionUpdatedEvent** _(interface)_ - `interface AgentSessionUpdatedEvent`
- **AgentToolCompletedEvent** _(interface)_ - `interface AgentToolCompletedEvent`
- **AgentToolDeltaEvent** _(interface)_ - `interface AgentToolDeltaEvent`
- **AgentToolStartedEvent** _(interface)_ - `interface AgentToolStartedEvent`
- **AgentTurnStartedEvent** _(interface)_ - `interface AgentTurnStartedEvent`
- **AgentVerificationCompletedEvent** _(interface)_ - `interface AgentVerificationCompletedEvent`
- **ApprovalLifecycleState** _(type)_ - `type ApprovalLifecycleState = "pending" | "approved" | "denied" | "expired" | "cancelled"`
  Approval lifecycle. Terminal states accept no further transition.
- **ArtifactContext** _(interface)_ - `interface ArtifactContext`
  What a payload is and where it came from, handed to the port at `put` time.
- **ArtifactPort** _(interface)_ - `interface ArtifactPort`
  Caller-owned sink for raw payloads - the ONLY place payload bytes leave transient execution. The public repo ships only a discarding no-op and a disposable in-memory test port. No public implementation persists.
- **ArtifactRef** _(interface)_ - `interface ArtifactRef`
  A content-free pointer to a payload the caller chose to retain out of band.
- **BOUNDARY_COMMANDS** _(const)_ - `BOUNDARY_COMMANDS: readonly ["list", "inspect", "approve", "deny", "assign", "resolve", "expire", "cancel"]`
  The negotiated command surface for the inbox: a superset of {@link BoundaryOp} plus the read verbs `list` and `inspect`. A host advertises the subset it supports; a client drives only the granted commands. Order here is the canonical advertisement order.
- **BoundaryCommand** _(type)_ - `type BoundaryCommand = (typeof BOUNDARY_COMMANDS)[number]`
- **BoundaryKind** _(type)_ - `type BoundaryKind = "approval" | "handoff"`
  The two boundary families a host pauses on.
- **BoundaryOp** _(type)_ - `type BoundaryOp = | "approve" | "deny" | "assign" | "accept" | "decline" | "resolve" | "expire" | "cancel"`
  The operations that drive a boundary. Not every op is legal from every state.
- **BoundaryRejection** _(type)_ - `type BoundaryRejection = | "unknown_boundary" | "identity_mismatch" | "stale_vector" | "expired" | "illegal_transition"`
  Stable, content-free reasons a boundary decision is refused.
- **BoundedTransportRead** _(type)_ - `type BoundedTransportRead = | { readonly ok: true; readonly bytes: Uint8Array } | { readonly ok: false; readonly reason: "too-large" | "read-error"; readonly error?: unknown }`
- **CURSOR_BEFORE_ALL** _(const)_ - `CURSOR_BEFORE_ALL: -1`
  Sentinel cursor meaning "before any record". A fresh subscription passes this or `undefined`.
- **ChildProcessEnvInput** _(interface)_ - `interface ChildProcessEnvInput`
- **CreateSessionInput** _(interface)_ - `interface CreateSessionInput`
- **CursorResume** _(type)_ - `type CursorResume<T> = CursorResumeOk<T> | CursorResyncRequired`
- **CursorResumeOk** _(interface)_ - `interface CursorResumeOk<T>`
  Events after the cursor were retained; deliver them and advance.
- **CursorResyncReason** _(type)_ - `type CursorResyncReason = "stale_cursor"`
- **CursorResyncRequired** _(interface)_ - `interface CursorResyncRequired`
  The bounded window no longer contains the record after the cursor; a full resync is required.
- **DecisionCoordinate** _(interface)_ - `interface DecisionCoordinate`
  The content-free identity of one decision boundary. `vector` is the run's monotonic child index at which the boundary opened; a decision must carry the boundary's exact vector, so a replayed or superseded decision (a lower or mismatched vector) is refused. `expiresAt` is an absolute epoch-ms deadli…
- **EVIDENCE_MAX_BYTES** _(const)_ - `EVIDENCE_MAX_BYTES: 4096`
  Hard cap on a single serialized evidence record. A content-free record never approaches this.
- **EvidenceRef** _(interface)_ - `interface EvidenceRef`
  A content-free pointer to one evidence record, with the stable dedupe identity.
- **FORBIDDEN_CONTENT_KEYS** _(const)_ - `FORBIDDEN_CONTENT_KEYS: readonly string[]`
  Keys that represent raw model, prompt, or tool payload content. Any record carrying one of these is rejected by the strict parsers even if it would otherwise fit the size cap.
- **FeatureNegotiation** _(interface)_ - `interface FeatureNegotiation`
  The result of reconciling a client's requested features against a host's offered set.
- **ForkSessionInput** _(interface)_ - `interface ForkSessionInput`
- **ForkSessionResult** _(interface)_ - `interface ForkSessionResult`
- **HandoffLifecycleState** _(type)_ - `type HandoffLifecycleState = | "pending" | "assigned" | "accepted" | "declined" | "resolved" | "expired" | "cancelled"`
  Handoff lifecycle. `assigned` is the only non-pending live state; the rest are terminal.
- **HandoffSnapshot** _(interface)_ - `interface HandoffSnapshot`
  A content-free snapshot of one handoff between roles/agents within a run.
- **HandoffStatus** _(type)_ - `type HandoffStatus = "pending" | "accepted" | "declined"`
  Handoff resolution state, surfaced content-free.
- **MAX_TRANSPORT_BYTES** _(const)_ - `MAX_TRANSPORT_BYTES: number`
  Protocol-neutral byte limits for HTTP adapters.
- **NodeEffectKey** _(interface)_ - `interface NodeEffectKey`
  The stable, content-free identity of one side-effecting node attempt-boundary.
- **RUN_LIFECYCLE_VERSION** _(const)_ - `RUN_LIFECYCLE_VERSION: 1`
  Run-lifecycle contract version. Additive to the session `AGENT_PROTOCOL_VERSION`.
- **RUN_PLAN_VERSION** _(const)_ - `RUN_PLAN_VERSION: 1`
  Orchestration contract version. Additive to the session `AGENT_PROTOCOL_VERSION`.
- **ReloadResult** _(interface)_ - `interface ReloadResult`
- **RunBranchNode** _(interface)_ - `interface RunBranchNode`
  A conditional. `step` names a predicate catalog handler selecting `then` or `otherwise`.
- **RunContractError** _(class)_ - `class RunContractError`
  Thrown by every parser in orchestration and run-lifecycle on malformed or content-bearing input. Fails closed.
- **RunCounters** _(interface)_ - `interface RunCounters`
  Running tallies over a run's evidence stream.
- **RunEvidence** _(interface)_ - `interface RunEvidence`
  The content-free projection of one run transition. Every field is id/hash/counter/status/timing.
- **RunEvidenceEvent** _(interface)_ - `interface RunEvidenceEvent`
  A transport envelope wrapping one strict evidence record with its stable dedupe identity.
- **RunEvidenceStatus** _(type)_ - `type RunEvidenceStatus = "started" | "completed" | "failed"`
- **RunLeafKind** _(type)_ - `type RunLeafKind = "task" | "verify" | "approve" | "checkpoint" | "handoff" | "subagent"`
  Leaf kinds resolve a StepCatalog handler; structural kinds compose child nodes.
- **RunLeafNode** _(interface)_ - `interface RunLeafNode`
  A leaf plan node. `step` names a handler resolved locally through a StepCatalog.
- **RunLifecycleState** _(type)_ - `type RunLifecycleState = | "submitted" | "running" | "paused" | "succeeded" | "failed" | "cancelled"`
  Terminal-or-transient state of a run as observed through evidence.
- **RunNode** _(type)_ - `type RunNode = RunLeafNode | RunSequenceNode | RunParallelNode | RunRetryNode | RunBranchNode`
  A serializable, closure-free plan node. Structural kinds nest into a tree.
- **RunNodeKind** _(type)_ - `type RunNodeKind = RunLeafKind | RunStructuralKind`
  Declarative node kinds. Each maps to an existing workflow primitive at compile time.
- **RunParallelNode** _(interface)_ - `interface RunParallelNode`
  A bounded fan-out. Effective concurrency is the lower of this, the host, and the child count.
- **RunPlan** _(interface)_ - `interface RunPlan`
  A serializable, closure-free run plan. Top-level nodes form a DAG; each node may nest a tree.
- **RunPlanRef** _(interface)_ - `interface RunPlanRef`
  A content-free pointer to the plan a run is executing.
- **RunRetryNode** _(interface)_ - `interface RunRetryNode`
  A bounded retry wrapping a single child node.
- **RunRetryPolicy** _(interface)_ - `interface RunRetryPolicy`
  Bounded retry policy for a leaf node. Attempts map to the kernel's retry step.
- **RunSequenceNode** _(interface)_ - `interface RunSequenceNode`
  An ordered composite. Children run in declaration order.
- **RunSnapshot** _(interface)_ - `interface RunSnapshot`
  The bounded current view of a run: its plan pointer, lifecycle state, resume cursor, and counters. `cursor` is the highest evidence `seq` reflected here; a client resumes with everything after it.
- **RunStructuralKind** _(type)_ - `type RunStructuralKind = "sequence" | "parallel" | "retry" | "branch"`
- **SendMessageInput** _(interface)_ - `interface SendMessageInput`
- **TransportByteLimitOptions** _(interface)_ - `interface TransportByteLimitOptions`
- **agentError** _(function)_ - `agentError: (code: string, message: string, details?: unknown) => AgentError`
- **agentEventProblem** _(function)_ - `agentEventProblem: (value: unknown) => string | undefined`
  Why `value` is not a valid agent event, naming the field and the limit it broke but never its content, so the text is safe to log or show; `undefined` when it is valid.
- **assertEvidenceSize** _(function)_ - `assertEvidenceSize: (evidence: RunEvidence) => void`
  Assert a record serializes within the hard cap. Public reference records are content-free.
- **assertTransportByteLimit** _(function)_ - `assertTransportByteLimit: (value: number, options?: TransportByteLimitOptions) => void`
- **boundAgentText** _(function)_ - `boundAgentText: (text: string, maxChars?: number) => string`
  Bound text for one event field: NUL becomes U+FFFD and text past `maxChars` is cut, ending in a truncation marker, never between the halves of a surrogate pair.
- **boundAgentValue** _(function)_ - `boundAgentValue: (value: unknown) => unknown`
  A copy of a JSON-like value that fits an event's `input`, `output`, or `details`, for display only: the tool, model, or store keeps the full value. Strings are cut with a truncation marker (and their NULs replaced); arrays keep their first items and end with a marker string; objects keep their firs…
- **childProcessBaseEnv** _(function)_ - `childProcessBaseEnv: (platform: string) => readonly string[]`
  What a spawned process needs to start on `platform`. None of it is a credential.
- **childProcessEnv** _(function)_ - `childProcessEnv: (input: ChildProcessEnvInput) => Record<string, string>`
  The environment for a spawned process: the {@link childProcessBaseEnv} names and `names`, read from `env`, with `values` over them. A name with no value is left out.
- **coordinateIsFresh** _(function)_ - `coordinateIsFresh: (coordinate: DecisionCoordinate, now: number) => boolean`
  True while `now` is strictly before the coordinate's expiry. At or past expiry fails closed.
- **coordinatesMatch** _(function)_ - `coordinatesMatch: (a: DecisionCoordinate, b: DecisionCoordinate) => boolean`
  True when both coordinates address the same boundary at the same child vector.
- **createAgentEventStream** _(function)_ - `createAgentEventStream: (maxQueueSize?: number) => AgentEventStream`
  Small bounded event stream for RPC clients and UIs. When a consumer falls behind, the oldest delta goes first; a lifecycle event is dropped only once no delta is left to drop.
- **evidenceEventId** _(function)_ - `evidenceEventId: (runId: string, seq: number) => string`
  The stable dedupe identity for an evidence record.
- **isAgentEvent** _(function)_ - `isAgentEvent: (value: unknown) => value is AgentEvent`
  Validate the complete discriminated event union before a projection or UI consumer sees it.
- **isAgentExtensionEventType** _(function)_ - `isAgentExtensionEventType: (type: unknown) => type is AgentExtensionEventType`
  Whether `type` names an extension event: `x-<vendor>.<name>` in lowercase letters, digits, and single `-`, `.`, or `_` separators, at most 64 characters.
- **isTerminalApprovalState** _(function)_ - `isTerminalApprovalState: (state: ApprovalLifecycleState) => boolean`
  True once a boundary state accepts no further op.
- **isTerminalHandoffState** _(function)_ - `isTerminalHandoffState: (state: HandoffLifecycleState) => boolean`
  True once a handoff state accepts no further op.
- **negotiateFeatures** _(function)_ - `negotiateFeatures: (offered: readonly string[], requested: readonly string[]) => FeatureNegotiation`
  Reconcile requested features against the offered set. A requested feature the host does not offer is reported as unsupported rather than silently dropped, so a client can degrade deliberately.
- **nextApprovalState** _(function)_ - `nextApprovalState: (from: ApprovalLifecycleState, op: BoundaryOp) => ApprovalLifecycleState | undefined`
  The next approval state for an op, or `undefined` when the transition is illegal.
- **nextHandoffState** _(function)_ - `nextHandoffState: (from: HandoffLifecycleState, op: BoundaryOp) => HandoffLifecycleState | undefined`
  The next handoff state for an op, or `undefined` when the transition is illegal.
- **parseArtifactRef** _(function)_ - `parseArtifactRef: (value: unknown) => ArtifactRef`
  Parse a content-free artifact reference. Rejects any non-schema or content key.
- **parseDecisionCoordinate** _(function)_ - `parseDecisionCoordinate: (value: unknown) => DecisionCoordinate`
  Decode a decision coordinate. Content-free: forbidden payload keys are rejected, and only the declared structural fields are read. `vector` and `expiresAt` must be non-negative safe integers.
- **parseHandoffSnapshot** _(function)_ - `parseHandoffSnapshot: (value: unknown) => HandoffSnapshot`
  Decode a handoff snapshot. Forward-compatible about unknown additive fields; forbidden content keys are rejected.
- **parseRunEvidence** _(function)_ - `parseRunEvidence: (value: unknown) => RunEvidence`
  Parse a content-free evidence record. Rejects content keys and any record over the size cap.
- **parseRunEvidenceEvent** _(function)_ - `parseRunEvidenceEvent: (value: unknown) => RunEvidenceEvent`
  Decode an evidence-event envelope. The envelope is forward-compatible, but the inner record is validated strictly by {@link parseRunEvidence}, and its identity must match `${runId}:${seq}`.
- **parseRunPlan** _(function)_ - `parseRunPlan: (value: unknown) => RunPlan`
  Parse a declarative run plan. Rejects closures, unknown keys, and structural errors.
- **parseRunPlanRef** _(function)_ - `parseRunPlanRef: (value: unknown) => RunPlanRef`
  Decode a content-free plan reference. Lenient about unknown additive keys, never content.
- **parseRunSnapshot** _(function)_ - `parseRunSnapshot: (value: unknown) => RunSnapshot`
  Decode a bounded run snapshot. Forward-compatible: unknown additive fields are ignored so an older client tolerates a newer host. Forbidden content keys are still rejected.
- **parseTransportContentLength** _(function)_ - `parseTransportContentLength: (value: string | null) => number | undefined`
  Parse a decimal Content-Length without allowing malformed or unsafe values to pass as a size.
- **readBoundedTransportBytes** _(function)_ - `readBoundedTransportBytes: (body: ReadableStream<Uint8Array>, maxBytes: number) => Promise<BoundedTransportRead>`
  Read a Web stream under one byte cap, canceling the source as soon as the cap is exceeded.
- **resumeFromCursor** _(function)_ - `resumeFromCursor: <T extends { readonly seq: number; }>(window: readonly T[], cursor?: number) => CursorResume<T>`
  Resume an ordered, seq-keyed window from a cursor.
- **splitAgentText** _(function)_ - `splitAgentText: (text: string, maxChars?: number) => string[]`
  Split text into pieces that each fit an event's text field, so a long reply travels as consecutive events instead of failing validation. Joined, the pieces give back the text with each NUL replaced by U+FFFD. A piece ends after a line break when one falls in its last quarter, and never between the …
- **vectorAdvances** _(function)_ - `vectorAdvances: (last: number, next: number) => boolean`
  Monotonic child-vector check: a newly opened boundary must advance strictly past the run's last allocated vector. A non-advancing vector is a replay and is refused. `last` is `-1` before any boundary has opened for the run.

### `@nifrajs/agent-protocol/conformance`

- **AgentBackendConformanceOptions** _(interface)_ - `interface AgentBackendConformanceOptions`
- **AgentBackendConformanceReport** _(interface)_ - `interface AgentBackendConformanceReport`
- **AgentConformanceCheck** _(interface)_ - `interface AgentConformanceCheck`
- **AgentConformanceStatus** _(type)_ - `type AgentConformanceStatus = "passed" | "failed" | "skipped"`
- **checkAgentBackend** _(function)_ - `checkAgentBackend: (options: AgentBackendConformanceOptions) => Promise<AgentBackendConformanceReport>`
  Drive a backend through the scenarios a host depends on: a session's snapshot, a whole turn's events (valid, in order, one turn, one terminal event), a refused second message while busy, cancellation, approvals granted, denied, unknown and cancelled, and a closed session. Scenarios whose prompt is …

## @nifrajs/agent-review

- **REVIEW_MAX_ARRAY_ITEMS** _(const)_ - `REVIEW_MAX_ARRAY_ITEMS: 1024`
- **REVIEW_MAX_BYTES** _(const)_ - `REVIEW_MAX_BYTES: number`
- **REVIEW_MAX_CODE_BYTES** _(const)_ - `REVIEW_MAX_CODE_BYTES: 64`
- **REVIEW_MAX_DEPTH** _(const)_ - `REVIEW_MAX_DEPTH: 8`
- **REVIEW_MAX_ID_BYTES** _(const)_ - `REVIEW_MAX_ID_BYTES: 128`
- **REVIEW_MAX_OBJECT_KEYS** _(const)_ - `REVIEW_MAX_OBJECT_KEYS: 32`
- **REVIEW_MAX_PATH_BYTES** _(const)_ - `REVIEW_MAX_PATH_BYTES: 512`
- **REVIEW_MAX_REF_BYTES** _(const)_ - `REVIEW_MAX_REF_BYTES: 256`
- **REVIEW_REPORT_VERSION** _(const)_ - `REVIEW_REPORT_VERSION: 1`
  Stable version of the content-free review report contract.
- **ReviewCategory** _(type)_ - `type ReviewCategory = | "correctness" | "security" | "boundary" | "assurance" | "capability" | "contract" | "dependency" | "hydration" | "coverage" | "configuration" | "operational"`
- **ReviewCheckId** _(type)_ - `type ReviewCheckId`
- **ReviewCheckResult** _(interface)_ - `interface ReviewCheckResult`
- **ReviewCheckStatus** _(type)_ - `type ReviewCheckStatus = "pass" | "fail" | "skipped" | "unavailable" | "error"`
- **ReviewCounts** _(interface)_ - `interface ReviewCounts`
- **ReviewDurationBucket** _(type)_ - `type ReviewDurationBucket = "none" | "fast" | "standard" | "slow" | "timeout"`
- **ReviewEvidenceRef** _(interface)_ - `interface ReviewEvidenceRef`
- **ReviewEvidenceSource** _(type)_ - `type ReviewEvidenceSource = | "check" | "assurance" | "capability" | "manifest" | "contract" | "coverage" | "git-scope" | "collector"`
- **ReviewFinding** _(interface)_ - `interface ReviewFinding`
- **ReviewFixRecipeId** _(type)_ - `type ReviewFixRecipeId = "manifest.sync" | "workspace-dist.rebuild"`
- **ReviewFixRef** _(interface)_ - `interface ReviewFixRef`
- **ReviewFixResult** _(interface)_ - `interface ReviewFixResult`
- **ReviewFixStatus** _(type)_ - `type ReviewFixStatus = "planned" | "changed" | "no-op" | "failed"`
- **ReviewLocation** _(interface)_ - `interface ReviewLocation`
- **ReviewParserError** _(class)_ - `class ReviewParserError`
  Error raised for every malformed, unsafe, or payload-bearing report.
- **ReviewParserErrorCode** _(type)_ - `type ReviewParserErrorCode`
- **ReviewReasonCode** _(type)_ - `type ReviewReasonCode`
- **ReviewReport** _(interface)_ - `interface ReviewReport`
- **ReviewReportDraft** _(interface)_ - `interface ReviewReportDraft`
  Sanitized structural inputs accepted by the deterministic composer.
- **ReviewScope** _(interface)_ - `interface ReviewScope`
- **ReviewSeverity** _(type)_ - `type ReviewSeverity = "error" | "warning" | "info"`
- **ReviewStatus** _(type)_ - `type ReviewStatus = "pass" | "fail" | "inconclusive"`
- **canonicalizeReviewReport** _(function)_ - `canonicalizeReviewReport: (report: ReviewReport) => string`
  Return the stable UTF-8 text that identifies a review report's structural result.
- **composeReviewReport** _(function)_ - `composeReviewReport: (input: ReviewReportDraft) => Promise<ReviewReport>`
  Compose a report from already-sanitized structural values. This function has no repository, collector, CLI, filesystem, provider, or persistence access. The parser is run once more over the assembled value so the returned report has the same boundary guarantees as external input.
- **digestReviewReport** _(function)_ - `digestReviewReport: (report: ReviewReport) => Promise<string>`
  Compute a lowercase Web Crypto SHA-256 digest of the canonical report representation.
- **parseReviewReport** _(function)_ - `parseReviewReport: (input: unknown) => Promise<ReviewReport>`
  Parse a JSON string or unknown value into a bounded, deeply frozen review report.

## @nifrajs/agent-telemetry

- **AgentRunEvidence** _(interface)_ - `interface AgentRunEvidence`
  Structural twin of `@nifrajs/agent`'s `AgentStepEvidence`.
- **AgentRunOutcome** _(interface)_ - `interface AgentRunOutcome`
  Structural slice of the runner's `AgentRunResult` that `end()` reads.
- **AgentRunTrace** _(interface)_ - `interface AgentRunTrace`
- **AgentTelemetryOptions** _(interface)_ - `interface AgentTelemetryOptions`
- **OrchestrationTelemetry** _(interface)_ - `interface OrchestrationTelemetry`
- **OrchestrationTelemetryEvent** _(interface)_ - `interface OrchestrationTelemetryEvent`
  Allowlisted correlation fields. No index signature is intentional: arbitrary attributes are rejected.
- **OrchestrationTelemetryKind** _(type)_ - `type OrchestrationTelemetryKind = | "started" | "checkpointed" | "retrying" | "recovered" | "cancelled" | "completed" | "failed" | "dead-lettered"`
  Content-free lifecycle kinds emitted by run dispatch and recovery.
- **OrchestrationTelemetryOptions** _(interface)_ - `interface OrchestrationTelemetryOptions`
- **TraceAgentRunOptions** _(interface)_ - `interface TraceAgentRunOptions`
- **agentTelemetry** _(function)_ - `agentTelemetry: (options: AgentTelemetryOptions) => { name: string; beforeHandle(context: HookContext): undefined; onError(error: unknown, context: HookContext): undefined; onResponse(response: Response, request: Reques…`
  Agent telemetry middleware. Register via `app.use(agentTelemetry({ exporter }))`.
- **consoleAgentExporter** _(function)_ - `consoleAgentExporter: (log?: (line: string) => void) => ObservationAdapter`
  Pretty-prints agent tool call traces to the terminal.
- **orchestrationTelemetry** _(function)_ - `orchestrationTelemetry: (options?: OrchestrationTelemetryOptions) => OrchestrationTelemetry`
  Create an opt-in, bounded telemetry bridge for run/retry/recovery correlation.
- **traceAgentRun** _(function)_ - `traceAgentRun: (options: TraceAgentRunOptions) => AgentRunTrace`
  Open a run span and adapt the runner's step evidence into child spans.

## @nifrajs/auth

- **AuthorizationRequest** _(interface)_ - `interface AuthorizationRequest<Subject = unknown, Resource = unknown>`
  What a policy is asked to decide: this subject, doing this action, optionally to this resource.
- **Authorizer** _(type)_ - `type Authorizer<Subject = unknown, Resource = unknown> = ( request: AuthorizationRequest<Subject, Resource>, ) => boolean | Promise<boolean>`
- **CsrfOptions** _(interface)_ - `interface CsrfOptions`
- **GuardOptions** _(interface)_ - `interface GuardOptions`
  What a guard does when the check fails: 302 to `redirectTo` (a same-origin path), or - omitted - the `unauthenticated` response, by default a 401 JSON (`{ ok: false, error: "unauthorized" }`).
- **KVNamespaceLike** _(interface)_ - `interface KVNamespaceLike`
  Minimal structural shape of a Cloudflare Workers **KV namespace** binding - just the three methods {@link KVSessionStore} uses. Structural (no `@cloudflare/workers-types` dependency) so any KV-like binding satisfies it and tests can pass an in-memory double.
- **KVSessionStore** _(class)_ - `class KVSessionStore`
  Legacy Cloudflare Workers KV persistence, retained for reading and migrating existing records. `createSessions` rejects this adapter: cached records and missing revocation markers can resurrect a logged-out session. Use a strongly consistent {@link SessionStore} for authenticated sessions. Records …
- **MemorySessionStore** _(class)_ - `class MemorySessionStore`
  In-process session store. Refuses to run in production unless explicitly allowed (mirrors the ISR `MemoryCacheStore` + the rate-limit `MemoryStore` - a per-instance store is unsafe across instances). Bounded: oldest-inserted entries evict past `max`, sessions and revocation markers each on their ow…
- **MemorySessionStoreOptions** _(interface)_ - `interface MemorySessionStoreOptions`
- **Session** _(interface)_ - `interface Session<Data extends Record<string, unknown> = Record<string, unknown>>`
  A typed session handle. Every key is optional - a fresh session is empty.
- **SessionContext** _(interface)_ - `interface SessionContext`
  The cookie + response surface the manager needs - a structural subset of nifra's `Context`, so any `c` satisfies it and it's testable with a stub.
- **SessionCookieOptions** _(type)_ - `type SessionCookieOptions = Pick<CookieOptions, "secure" | "sameSite" | "path" | "domain">`
  Cookie attributes a session may tune. `httpOnly` is **not** offered - a session cookie is always HttpOnly; `maxAge`/`expires` are derived from the session's lifetime.
- **SessionManager** _(interface)_ - `interface SessionManager<Data extends Record<string, unknown> = Record<string, unknown>>`
- **SessionOptions** _(interface)_ - `interface SessionOptions<Data extends Record<string, unknown> = Record<string, unknown>>`
- **SessionRecord** _(interface)_ - `interface SessionRecord`
  A persisted session - its data plus an absolute expiry (ms epoch).
- **SessionStore** _(interface)_ - `interface SessionStore`
  Pluggable session backend (store mode). Reads must observe completed writes and deletes, including revocation markers, across all instances. Eventual consistency cannot provide logout guarantees. **Production needs a shared/durable store** so sessions hold across instances - {@link MemorySessionSto…
- **UnauthenticatedResponse** _(interface)_ - `interface UnauthenticatedResponse`
  Override the default response to a missing session.
- **createSessions** _(function)_ - `createSessions: <Data extends Record<string, unknown> = Record<string, unknown>>(options: SessionOptions<Data>) => SessionManager<Data>`
- **csrf** _(function)_ - `csrf: (options?: CsrfOptions) => Middleware`
- **isAuthorized** _(function)_ - `isAuthorized: <Subject, Resource>(authorizer: Authorizer<Subject, Resource>, request: AuthorizationRequest<Subject, Resource>) => Promise<boolean>`
  Evaluate a policy, failing closed for any non-true result.
- **requireAuthorization** _(function)_ - `requireAuthorization: <Subject, Resource>(authorizer: Authorizer<Subject, Resource>, request: AuthorizationRequest<Subject, Resource>) => Promise<void>`
  Require an application/data-layer policy to allow an action. A denied request throws a plain `status(403)` render - the same control-flow signal a guard throws, on the same rendering lane as a returned one, so the denial never builds a `Response`. Like the guards, it throws because it is called for…
- **requireSession** _(function)_ - `requireSession: <Data extends Record<string, unknown>>(session: Session<Data>, options?: GuardOptions) => Session<Data>`
  Require a non-empty session. Returns it when present; otherwise throws a `status(...)` render (302/401) - control flow, not a `Response`; see the module docs above. Use at the top of a protected loader: `const session = requireSession(await sessions.get(c), { redirectTo: "/login" })`.
- **requireUser** _(function)_ - `requireUser: <Data extends Record<string, unknown>, K extends keyof Data>(session: Session<Data>, key: K, options?: GuardOptions) => NonNullable<Data[K]>`
  Require a specific session key (e.g. the `userId` a login set) to be present. Returns its value (narrowed non-nullish); otherwise throws like {@link requireSession}. The common "who is the user" guard: `const userId = requireUser(await sessions.get(c), "userId", { redirectTo: "/login" })`.

## @nifrajs/authjs

### `@nifrajs/authjs`

- **AuthGuardOptions** _(interface)_ - `interface AuthGuardOptions`
  What a guard does when the check fails: 302 to `redirectTo` (same-origin path), else the `unauthenticated` response, by default a 401 JSON. Pass the `basePath`, `authUrl` and `trustProxy` the mount was given, so the session is read on the origin and path the mount serves it from.
- **AuthJSConfig** _(type)_ - `type AuthJSConfig = Omit<AuthConfig, "raw">`
  The Auth.js config this integration drives - everything `@auth/core` accepts except `raw`.
- **AuthJSOptions** _(interface)_ - `interface AuthJSOptions`
- **Session** _(interface)_ - `interface Session`
  The active session of the logged in user.
- **UnauthenticatedResponse** _(interface)_ - `interface UnauthenticatedResponse`
  Override the default response to a missing session.
- **authjs** _(function)_ - `authjs: (config: AuthJSConfig, options?: AuthJSOptions) => import("@nifrajs/core").IdentityPlugin<never>`
  Mount an Auth.js instance into a nifra app: serves `${basePath}/*` (default `/api/auth/*`) for `GET` + `POST`, so sign-in, OAuth callbacks, session, sign-out, and CSRF all run on your server through `@auth/core` itself. A type-IDENTITY plugin (see `defineIdentityPlugin`): mounting never changes the…
- **getSession** _(function)_ - `getSession: (req: Request, config: AuthJSConfig, options?: AuthGuardOptions) => Promise<Session | null>`
  Resolve the Auth.js session for a request - `null` when unauthenticated. Takes the raw `Request` so it works in handlers (`c.req`), loaders/actions (`request`), and middleware. Mirrors the session-callback interception `@hono/auth-js` uses: the full `{ session, user }` flows through your configured…
- **requireAuthUser** _(function)_ - `requireAuthUser: (req: Request, config: AuthJSConfig, options?: AuthGuardOptions) => Promise<NonNullable<Session["user"]>>`
  Require an authenticated user. Returns `session.user`; otherwise throws a `status(...)` render (302/401) - control flow, caught by nifra's plain-data lane like `@nifrajs/auth` guards. Call at the top of a protected handler/loader/action.

### `@nifrajs/authjs/client`

- **AuthClient** _(interface)_ - `interface AuthClient`
- **AuthClientOptions** _(interface)_ - `interface AuthClientOptions`
- **Session** _(interface)_ - `interface Session`
  The active session of the logged in user.
- **SignInOptions** _(interface)_ - `interface SignInOptions`
- **SignOutOptions** _(interface)_ - `interface SignOutOptions`
- **createAuthClient** _(function)_ - `createAuthClient: (options?: AuthClientOptions) => AuthClient`
  Create the client. Stateless - every call hits the endpoints, so servers stay authoritative.
- **signInUrl** _(function)_ - `signInUrl: (providerId: string, options: { readonly basePath?: string; readonly callbackUrl: string; }) => string`
  Build `/api/auth/signin/:provider?callbackUrl=…` without touching `window` (testable).

### `@nifrajs/authjs/react`

- **AuthSession** _(interface)_ - `interface AuthSession`
- **AuthSessionProvider** _(function)_ - `AuthSessionProvider: (props: AuthSessionProviderProps) => ReactNode`
  Provide the Auth.js session to the subtree. Memoized on client + seed; refresh re-reads. A new `initialSession` (a loader re-run on navigation) replaces the session, as a remount would.
- **AuthSessionProviderProps** _(interface)_ - `interface AuthSessionProviderProps`
- **AuthStatus** _(type)_ - `type AuthStatus = "loading" | "authenticated" | "unauthenticated"`
- **Session** _(interface)_ - `interface Session`
  The active session of the logged in user.
- **useAuthSession** _(function)_ - `useAuthSession: () => AuthSession`
  Read the Auth.js session (`{ status, session }`). Throws if no `<AuthSessionProvider>` is above.

## @nifrajs/aws-lambda

- **FetchHandler** _(interface)_ - `interface FetchHandler`
  Anything with a fetch-shaped entry point - a nifra `server()` app satisfies this.
- **LambdaContext** _(interface)_ - `interface LambdaContext`
  The Lambda invocation context. The adapter only forwards it; declare fields structurally.
- **LambdaEnv** _(interface)_ - `interface LambdaEnv`
  What handlers see as `c.env` (declare your app as `server<LambdaEnv>()` for typed access).
- **LambdaEvent** _(interface)_ - `interface LambdaEvent`
  The slice of an API Gateway HTTP API / Function URL payload-v2 event the adapter reads. Extra fields pass through untouched on `c.env.event`.
- **LambdaOptions** _(interface)_ - `interface LambdaOptions`
- **LambdaPlatform** _(interface)_ - `interface LambdaPlatform`
  Platform fields the adapter feeds into `app.fetch` (mirrors nifra core's `Platform`).
- **LambdaResult** _(interface)_ - `interface LambdaResult`
  A payload-v2 result object, as API Gateway and Function URLs consume it.
- **ResponseStream** _(interface)_ - `interface ResponseStream`
  The Node `Writable`-shaped stream Lambda hands a streaming handler. Declared structurally.
- **handle** _(function)_ - `handle: (app: FetchHandler, options?: LambdaOptions) => (event: LambdaEvent, context?: LambdaContext) => Promise<LambdaResult>`
  A buffered Lambda handler for API Gateway HTTP APIs (payload v2) and Function URLs.
- **streamHandle** _(function)_ - `streamHandle: (app: FetchHandler, options?: LambdaOptions) => (event: LambdaEvent, responseStream: ResponseStream, context?: LambdaContext) => Promise<void>`
  A streaming Lambda handler for Function URLs with `InvokeMode: RESPONSE_STREAM`, via the runtime's `awslambda.streamifyResponse`. Response bytes flow as the app produces them - no buffering, no base64. Requires the managed AWS Lambda Node runtime (the `awslambda` global); API Gateway does not suppo…

## @nifrajs/better-auth

- **AuthedOptions** _(interface)_ - `interface AuthedOptions<User>`
  Options for {@link requirePrincipal} / {@link authed}.
- **BetterAuthLike** _(interface)_ - `interface BetterAuthLike`
  The structural slice of a [better-auth](https://better-auth.com) instance this package needs. Declared structurally rather than imported, so `@nifrajs/better-auth` has **no runtime dependency** on better-auth: you pass your own `auth` object and its concrete types flow through {@link getSession} / …
- **BetterAuthOptions** _(interface)_ - `interface BetterAuthOptions`
- **Principal** _(interface)_ - `interface Principal<User>`
  The authenticated caller of a request, mapped from a better-auth session. Built by {@link requirePrincipal} / {@link authed} and threaded onto the handler context as `c.principal`.
- **PrincipalFor** _(type)_ - `type PrincipalFor<User, RequireTenant extends boolean> = RequireTenant extends true ? Principal<User> & { readonly tenantId: string } : Principal<User>`
  The principal type for a given `requireTenant` flag: `tenantId` narrows to a required `string` when `requireTenant` is `true`, otherwise stays optional (`string | undefined`). The flag is captured as a literal `const` type parameter at the call sites so `{ requireTenant: true }` selects the narrowe…
- **RequireSessionOptions** _(interface)_ - `interface RequireSessionOptions`
  What {@link requireSession} does on a missing session: `302` to `redirectTo` (a same-origin path), or - when omitted - the `unauthenticated` response, by default a `401` JSON (`{ ok: false, error: "unauthorized" }`). Mirrors `@nifrajs/auth` guards.
- **SessionOf** _(type)_ - `type SessionOf<A extends BetterAuthLike> = NonNullable< Awaited<ReturnType<A["api"]["getSession"]>> >`
  The non-null session payload of a concrete better-auth instance `A`, inferred from its `api.getSession` return type (typically `{ user: User; session: Session }`).
- **SessionUserOf** _(type)_ - `type SessionUserOf<A extends BetterAuthLike> = SessionOf<A> extends { user: infer U } ? U : unknown`
  The non-null user type of a concrete better-auth instance `A` (`SessionOf<A>["user"]`). Collapses to `unknown` only for the erased structural `BetterAuthLike`; a real instance recovers the concrete user.
- **UnauthenticatedResponse** _(interface)_ - `interface UnauthenticatedResponse`
  Override the default response to a missing session.
- **WithPrincipal** _(type)_ - `type WithPrincipal<S extends AnyServer, P> = S extends Server<infer R, infer C> ? Server<R, C & { principal: P }> : never`
  Add `{ principal: P }` to a server's context while preserving its route registry `R` (no collapse to `any`). This is the type that makes `.use(authed(auth))` thread a NON-NULL `c.principal`.
- **authed** _(function)_ - `authed: <A extends BetterAuthLike, const RequireTenant extends boolean = false>(auth: A, options?: AuthedOptions<SessionUserOf<A>> & { readonly requireTenant?: RequireTenant; }) => <S extends AnyServer>(app: S) => WithP…`
  A nifra plugin that authenticates the request before untrusted input validation and threads a fail-closed {@link Principal} onto every downstream handler as `c.principal`. After `server().use(authed(auth))`, `c.principal.user` / `c.principal.userId` are typed and **non-null** - a handler CANNOT run…
- **betterAuth** _(function)_ - `betterAuth: (auth: BetterAuthLike, options?: BetterAuthOptions) => import("@nifrajs/core").IdentityPlugin<never>`
  Mount a better-auth instance into a nifra app: registers its handler at `${basePath}/*` (default `/api/auth/*`) for `GET` + `POST`, so every better-auth endpoint - sign-in/up/out, OAuth callbacks, session, 2FA, magic links, … - is served by your nifra server.
- **getSession** _(function)_ - `getSession: <A extends BetterAuthLike>(auth: A, input: Request | Headers | AuthHeaders) => Promise<SessionOf<A> | null>`
  Resolve the better-auth session for a request - a thin, typed wrapper over `auth.api.getSession`. Returns `null` when unauthenticated. Accepts a raw `Request` for handlers/loaders, native `Headers`, or the body-blind `AuthHeaders` capsule supplied by `authenticate()`.
- **requirePrincipal** _(function)_ - `requirePrincipal: <A extends BetterAuthLike, const RequireTenant extends boolean = false>(auth: A, request: Request, options?: AuthedOptions<SessionUserOf<A>> & { readonly requireTenant?: RequireTenant; }) => Promise<Pr…`
  Resolve the better-auth session and map it to a {@link Principal}, or **throw a Nifra `ResponseResult`** so the handler never runs unauthenticated:
- **requireSession** _(function)_ - `requireSession: <A extends BetterAuthLike>(auth: A, request: Request, options?: RequireSessionOptions) => Promise<SessionOf<A>>`
  Require an authenticated better-auth session at the top of a protected handler/loader/action. Returns the (non-null) session when present; otherwise **throws a Nifra `ResponseResult`** (302/401). Nifra handles the thrown control-flow value on the same rendering lane as `@nifrajs/auth`.

## @nifrajs/cache

- **Cache** _(interface)_ - `interface Cache`
- **CacheCapabilities** _(interface)_ - `interface CacheCapabilities`
  Capability tokens this cache announces. Defaults: `cache.read` and `cache.write`.
- **CacheEvent** _(interface)_ - `interface CacheEvent`
  One settled cache operation, as an observer sees it.
- **CacheObserver** _(type)_ - `type CacheObserver = (event: CacheEvent) => void`
  Called once per operation after it settles, never before the caller sees the result. A throwing (or rejecting) observer is swallowed: it cannot change a cache result.
- **CacheOperation** _(type)_ - `type CacheOperation = | "get" | "has" | "set" | "wrap" | "delete" | "invalidateTag" | "clear" | "revalidate"`
  A cache operation reported to a {@link CacheObserver}. `revalidate` is the background SWR refresh.
- **CacheOptions** _(interface)_ - `interface CacheOptions`
- **CacheOutcome** _(type)_ - `type CacheOutcome = "hit" | "stale" | "miss" | "ok" | "error"`
  How an operation ended. Reads report `hit`, `stale` (served from the SWR window) or `miss`; writes and a completed revalidation report `ok`; `error` means the store or the loader threw.
- **CacheStore** _(interface)_ - `interface CacheStore`
  Raw key→entry storage. The default {@link MemoryCache} is in-process; implement this over CF KV / Redis / etc. for a cache shared across instances. All methods may be sync or async - the cache awaits them.
- **CacheStoreOp** _(type)_ - `type CacheStoreOp = "get" | "set" | "fence"`
  The store call a {@link CacheOptions.onStoreError} report is about.
- **CapabilityBeacon** _(type)_ - `type CapabilityBeacon = (context: object, capability: string) => void`
  `useCapability` from `@nifrajs/core/capabilities`, taken as a parameter rather than imported so this package keeps its zero dependencies - a cache should not drag the server into a bundle that only wanted a cache. Wiring it is one line where the cache is created.
- **MemoryCache** _(class)_ - `class MemoryCache`
- **MemoryCacheOptions** _(interface)_ - `interface MemoryCacheOptions`
- **SetOptions** _(interface)_ - `interface SetOptions`
- **StoredEntry** _(interface)_ - `interface StoredEntry`
  A cached entry as the store holds it.
- **WrapOptions** _(type)_ - `type WrapOptions = SetOptions`
- **createCache** _(function)_ - `createCache: (options?: CacheOptions) => Cache`
  Create a cache over the given (or a fresh in-memory) store.

## @nifrajs/cli

### `@nifrajs/cli/assure`

- **AssureBundle** _(interface)_ - `interface AssureBundle`
- **AssureSink** _(interface)_ - `interface AssureSink`
- **DEFAULT_ASSURANCE_CONFIG** _(const)_ - `DEFAULT_ASSURANCE_CONFIG: "nifra.assurance.ts"`
- **GateResult** _(interface)_ - `interface GateResult`
- **MemoryAssureSink** _(interface)_ - `interface MemoryAssureSink`
- **RESPONSE_CONTRACT_BASELINE_HINT** _(const)_ - `RESPONSE_CONTRACT_BASELINE_HINT: "to fail route assurance on these, add baseline: [{ name: \"response-contract\", match: { hasResponse: true }, require: [\"nifra.response-contract\"] }] to the policy"`
  The policy line that turns an unenforced contract into a route-assurance failure.
- **ResponseContractGaps** _(interface)_ - `interface ResponseContractGaps`
  Why declared response/error schemas go unenforced, phrased for the server that has to change.
- **collectAssuranceReport** _(function)_ - `collectAssuranceReport: (cwd: string, configPath?: string) => Promise<AssuranceReport>`
- **collectAssureBundle** _(function)_ - `collectAssureBundle: (cwd: string, options?: { readonly config?: string; readonly strict?: boolean; readonly hydration?: boolean; readonly interact?: boolean; }) => Promise<AssureBundle>`
- **createMemoryAssureSink** _(function)_ - `createMemoryAssureSink: () => MemoryAssureSink`
- **formatAssuranceReport** _(function)_ - `formatAssuranceReport: (report: AssuranceReport) => string`
- **loadAssuranceConfig** _(function)_ - `loadAssuranceConfig: (cwd: string, configPath?: string) => Promise<AssuranceConfig>`
- **responseContractGaps** _(function)_ - `responseContractGaps: (routes: readonly AssuredRoute[]) => ResponseContractGaps`
- **runAssurance** _(function)_ - `runAssurance: (cwd: string, options?: { readonly json?: boolean; readonly config?: string; readonly bundle?: boolean; readonly strict?: boolean; readonly out?: string; readonly hydration?: boolean; readonly interact?: b…`

### `@nifrajs/cli/diagnostics`

- **Diagnostic** _(interface)_ - `interface Diagnostic`
- **DiagnosticCompatibility** _(interface)_ - `interface DiagnosticCompatibility`
  The richer compatibility view used by the original `nifra check` renderer. It is deliberately kept out of the enumerable diagnostic shape: SARIF, MCP structured output, and JSON consumers get the small stable diagnostic contract, while the legacy text view can still explain an exact edit.
- **DiagnosticFix** _(interface)_ - `interface DiagnosticFix`
- **DiagnosticSuggestion** _(interface)_ - `interface DiagnosticSuggestion`
- **SarifLocation** _(interface)_ - `interface SarifLocation`
- **SarifLog** _(interface)_ - `interface SarifLog`
  The subset of SARIF 2.1.0 emitted by {@link toSarifLog}.
- **SarifProjectionOptions** _(interface)_ - `interface SarifProjectionOptions`
- **SarifResult** _(interface)_ - `interface SarifResult`
- **SarifRule** _(interface)_ - `interface SarifRule`
- **SarifRun** _(interface)_ - `interface SarifRun`
- **Severity** _(type)_ - `type Severity = "error" | "warn" | "info"`
  Stable, machine-actionable diagnostics shared by CLI gates and MCP renderers.
- **diagnostic** _(const)_ - `diagnostic: (value: Diagnostic) => Diagnostic`
- **diagnosticCompatibilityOf** _(function)_ - `diagnosticCompatibilityOf: (value: Diagnostic) => DiagnosticCompatibility | undefined`
  Read legacy-only rendering metadata. Undefined means the diagnostic has no compatibility view.
- **diagnosticWithCompatibility** _(function)_ - `diagnosticWithCompatibility: (value: Diagnostic, compatibility: DiagnosticCompatibility) => Diagnostic`
  Attach legacy-only rendering metadata without widening the serialized diagnostic protocol.
- **normalizeSeverity** _(function)_ - `normalizeSeverity: (value: "error" | "warning" | "warn" | "info") => Severity`
- **severityFails** _(function)_ - `severityFails: (severity: Severity, strict?: boolean) => boolean`
- **toSarifLog** _(function)_ - `toSarifLog: (diagnostics: readonly Diagnostic[], options?: SarifProjectionOptions) => SarifLog`
  Project stable Nifra diagnostics into SARIF for code-host and external review surfaces.

### `@nifrajs/cli/fix-recipes`

- **FixRecipe** _(interface)_ - `interface FixRecipe`
- **applyDiagnosticRecipe** _(function)_ - `applyDiagnosticRecipe: (root: string, diagnostic: Diagnostic) => Promise<readonly string[]>`
- **getFixRecipe** _(function)_ - `getFixRecipe: (id: string) => FixRecipe | undefined`
- **listFixRecipes** _(function)_ - `listFixRecipes: () => readonly FixRecipe[]`
- **registerFixRecipe** _(function)_ - `registerFixRecipe: (recipe: FixRecipe) => void`

### `@nifrajs/cli/mcp`

- **Example** _(interface)_ - `interface Example`
- **McpHttpOptions** _(interface)_ - `interface McpHttpOptions`
- **TypeEntry** _(interface)_ - `interface TypeEntry`
- **default** _(const)_ - `default: { port: number; fetch: (request: Request) => Promise<Response>; }`
  Worker/edge + local entry. `export default { fetch }` is the universal server shape: Cloudflare / Vercel edge / Deno deploy use `fetch` (and ignore `port`); `bun run mcp-http.ts` auto-serves it on `port` (PORT env, default 8787) - Bun serves a module's default-exported server, so NO manual `Bun.ser…
- **docsTools** _(function)_ - `docsTools: (loadDocs: () => Promise<string | undefined>, loadExamples: () => Promise<Example[] | undefined>, loadTypes: () => Promise<TypeEntry[] | undefined>) => McpTool[]`
  Build the read-only docs, examples, types, learning, and frontend tools over injected loaders.
- **examplesAppTool** _(function)_ - `examplesAppTool: (loadExamples: () => Promise<Example[] | undefined>) => McpTool`
  The widget-backed tool. `loadExamples` is injected (disk on the CLI, cached fetch on the edge).
- **examplesWidget** _(const)_ - `examplesWidget: import("@nifrajs/mcp").McpWidget`
  The widget: renders `structuredContent.examples` as a filterable list of example cards.
- **handleMcpHttp** _(function)_ - `handleMcpHttp: (request: Request) => Promise<Response>`
  The CLI HTTP handler: serves the disk-backed corpus tools + registers the examples widget's `ui://` resource so MCP Apps hosts can render `nifra_gallery`. (`nifra docs-mcp` / `bun run` this file.)
- **publicDocsTools** _(function)_ - `publicDocsTools: () => McpTool[]`
  The project-independent tools, reading the package's bundled corpus from disk (CLI use): the text docs tools plus the `nifra_gallery` MCP Apps widget tool.
- **respondMcpHttp** _(function)_ - `respondMcpHttp: (request: Request, tools: McpTool[], options?: McpHttpOptions) => Promise<Response>`
  Handle one MCP request against the given `tools` with the docs server identity. A thin docs-flavored wrapper over the shared {@link respondMcpHttpCore} so the `@nifrajs/cli/mcp` self-host surface keeps its `(request, tools, options?)` shape (the site's edge worker calls it with two args).

### `@nifrajs/cli/rules`

- **CheckRule** _(interface)_ - `interface CheckRule`
- **ProjectFacts** _(interface)_ - `interface ProjectFacts`
- **RuleContext** _(interface)_ - `interface RuleContext`
- **RulePack** _(interface)_ - `interface RulePack`
- **SourceFile** _(interface)_ - `interface SourceFile`
- **SourceIndex** _(interface)_ - `interface SourceIndex`
- **parseRulePacks** _(function)_ - `parseRulePacks: (value: unknown) => readonly RulePack[]`
- **runRuleRegistry** _(function)_ - `runRuleRegistry: (ctx: RuleContext, builtIns: readonly CheckRule[], packs?: readonly RulePack[]) => Promise<Diagnostic[]>`
- **sourceIndex** _(function)_ - `sourceIndex: (files: readonly SourceFile[]) => SourceIndex`
- **validateRulePacks** _(function)_ - `validateRulePacks: (packs: readonly RulePack[] | undefined) => readonly RulePack[]`

### `@nifrajs/cli/work-graph`

- **BuildFreshness** _(interface)_ - `interface BuildFreshness`
- **EvidenceBundle** _(interface)_ - `interface EvidenceBundle`
- **ImpactReport** _(interface)_ - `interface ImpactReport`
- **ProjectWorkGraphResult** _(interface)_ - `interface ProjectWorkGraphResult`
- **ProofEvidence** _(interface)_ - `interface ProofEvidence`
- **ProofKind** _(type)_ - `type ProofKind = VerificationGate["kind"]`
- **ProofPlan** _(interface)_ - `interface ProofPlan`
- **ProofStatus** _(type)_ - `type ProofStatus = "pass" | "fail" | "skip" | "pending"`
- **ProofStep** _(interface)_ - `interface ProofStep`
- **StaleBuildError** _(class)_ - `class StaleBuildError`
- **WorkGraph** _(interface)_ - `interface WorkGraph`
- **WorkGraphBuildInput** _(interface)_ - `interface WorkGraphBuildInput`
- **WorkGraphEdge** _(interface)_ - `interface WorkGraphEdge`
- **WorkGraphNode** _(interface)_ - `interface WorkGraphNode`
- **WorkGraphNodeKind** _(type)_ - `type WorkGraphNodeKind = | "route" | "schema" | "capability" | "assurance" | "test" | "file" | "manifest"`
- **WorkGraphSourceFile** _(interface)_ - `interface WorkGraphSourceFile`
- **buildProjectWorkGraph** _(function)_ - `buildProjectWorkGraph: (input: WorkGraphBuildInput, options?: { readonly changedFiles?: readonly string[]; readonly minLevel?: number; }) => Promise<ProjectWorkGraphResult>`
- **buildWorkGraph** _(function)_ - `buildWorkGraph: (input: WorkGraphBuildInput) => Promise<WorkGraph>`
- **collectProjectWorkGraph** _(function)_ - `collectProjectWorkGraph: (cwd: string, options?: WorkGraphOptions) => Promise<ProjectWorkGraphResult>`
- **createEvidenceBundle** _(function)_ - `createEvidenceBundle: (graph: WorkGraph, impact: ImpactReport, plan: ProofPlan, proofs?: readonly ProofEvidence[]) => EvidenceBundle`
- **evaluateBuildFreshness** _(function)_ - `evaluateBuildFreshness: (input: { readonly hasArtifact: boolean; readonly newestSourceMs: number; readonly newestBuildMs: number; readonly buildDir?: string; }) => BuildFreshness`
- **inspectBuildFreshness** _(function)_ - `inspectBuildFreshness: (cwd: string) => Promise<BuildFreshness>`
- **planProofs** _(function)_ - `planProofs: (graph: WorkGraph, impact: ImpactReport, targetLevel?: number) => ProofPlan`
- **queryImpact** _(function)_ - `queryImpact: (graph: WorkGraph, changedFiles: readonly string[]) => ImpactReport`
- **recordProof** _(function)_ - `recordProof: (bundle: EvidenceBundle, proof: ProofEvidence) => EvidenceBundle`
- **renderWorkGraphJson** _(function)_ - `renderWorkGraphJson: (result: ProjectWorkGraphResult) => string`
- **renderWorkGraphText** _(function)_ - `renderWorkGraphText: (result: ProjectWorkGraphResult) => string`
- **runWorkGraph** _(function)_ - `runWorkGraph: (cwd: string, options?: WorkGraphOptions & { readonly json?: boolean; }) => Promise<boolean>`

## @nifrajs/client

- **ActionArgs** _(type)_ - `type ActionArgs<Api, Env = unknown, Search = undefined> = LoaderArgs<Api, Env, Search>`
  Context a route `action` (a mutation, run on POST) receives - identical to a loader's: route params, the request (read the form/JSON body off this), and the typed in-process `api` + platform `env`. An action returns either data (surfaced to the page as `actionData`) or a `Response` (e.g. a `redirec…
- **ActionData** _(type)_ - `type ActionData<A>`
  The (awaited) data return of an `action`, for typing a page component's `actionData` prop. A `Response` return (redirect/custom) is excluded - it never reaches the component. A `revalidate(paths, data)` wrapper (from `@nifrajs/web`) is transparent: matched structurally (so this stays decoupled from…
- **ApiError** _(interface)_ - `interface ApiError`
  A structured API error, mirroring the server's `{ ok: false, error, issues }`.
- **ApiProxy** _(type)_ - `type ApiProxy<Api> = Api extends ContractShape ? TreatyFromRegistry<RegistryFor<Api>> : Treaty<Api>`
  The typed client proxy for an API type - either a server type (`typeof app`, coupled) or a contract value type (decoupled). Graduating a loader from `typeof app` to a versioned contract is just changing this one type argument; the loader body is identical.
- **ClientOptions** _(interface)_ - `interface ClientOptions`
- **ClientRetryOptions** _(interface)_ - `interface ClientRetryOptions`
  Safe retry policy. Off unless `retry` is set; retries ONLY idempotent methods and transient 5xx - never a 4xx/429 and never a non-idempotent method, so a retry can't double a side effect.
- **FetchFn** _(type)_ - `type FetchFn = (input: string, init?: RequestInit) => Promise<Response>`
  The fetch shape the client needs - looser than `typeof fetch` so an in-process bridge or a test mock satisfies it without the extra members (`.preconnect`, overloads) of the global.
- **InProcessClient** _(type)_ - `type InProcessClient<App> = Treaty<App> & BackendMount`
  Typed route client plus the explicit platform-aware backend mount capability.
- **InProcessClientOptions** _(interface)_ - `interface InProcessClientOptions`
- **InputOf** _(type)_ - `type InputOf<Module, Name extends string> = Module extends { readonly [K in Name]: infer S } ? S extends StandardSchemaV1 ? InferInput<S> : never : null`
  What a route module's output schema accepts from its loader or action: the input type of its `Name` export, or `null` when the module declares none. A `t.deferred(inner)` field accepts `defer(...)`.
- **Jsonify** _(type)_ - `type Jsonify<T>`
- **LoaderArgs** _(interface)_ - `interface LoaderArgs<Api, Env = unknown, Search = undefined>`
  Context a route `loader` receives: the route params, the request, a typed in-process `api` (an {@link ApiProxy} for the app contract `Api`), and the platform `env`. Pair with `inProcessClient`.
- **LoaderData** _(type)_ - `type LoaderData<L> = L extends (...args: never[]) => infer R ? Awaited<R> : never`
  The (awaited) return of a `loader`, for typing a page component's `data` prop.
- **LoaderResponseControls** _(interface)_ - `interface LoaderResponseControls`
  Response controls a loader or action reaches as `ctx.set` - the page counterpart of a route handler's `c.set`. Write before the loader or action returns; a write from a deferred promise that settles later throws.
- **NAMESPACED_KEYS** _(const)_ - `NAMESPACED_KEYS: readonly ["$query"]`
  Capabilities added after the lists above froze, intercepted by exact match. Only ever `$`-prefixed: `$query` calls a route under the QUERY method, which has no plain verb key because `query` is a common route segment.
- **OutputOf** _(type)_ - `type OutputOf<Module, Name extends string> = Module extends { readonly [K in Name]: infer S } ? S extends StandardSchemaV1 ? InferOutput<S> : never : null`
  What a route module's output schema lets through to the browser: the output type of its `Name` export (`loaderOutput`, `actionOutput`), or `null` when the module declares none - a loader without one sends no data.
- **RESERVED_EXACT_KEYS** _(const)_ - `RESERVED_EXACT_KEYS: readonly ["subscribe", "ws", "index", "then"]`
  Intercepted by exact match: `subscribe`/`ws` are transports, `index` is `/`, `then` is the await guard.
- **RESERVED_KEY_READOUT** _(const)_ - `RESERVED_KEY_READOUT: string`
  Human-readable readout of the closed set, for diagnostics that have to teach it.
- **RESERVED_VERB_KEYS** _(const)_ - `RESERVED_VERB_KEYS: readonly ["get", "post", "put", "patch", "delete", "head", "options"]`
  Intercepted case-insensitively: `/api/Delete` collides just as `/api/delete` does.
- **Register** _(interface)_ - `interface Register`
  The app's registered types. `nifra types` writes `.nifra/types/register.d.ts`, which fills it in from `backend/app.ts`, so a route's generated `Route.LoaderArgs` types `api` without the route importing the backend:
- **RegisteredBackend** _(type)_ - `type RegisteredBackend = Register extends { readonly backend: infer Backend } ? Backend : unknown`
  The registered backend (`Register["backend"]`), or `unknown` before one is registered.
- **RegisteredEnv** _(type)_ - `type RegisteredEnv = Register extends { readonly env: infer Env } ? Env : unknown`
  The registered platform bindings (`Register["env"]`), or `unknown`.
- **RegistryOf** _(type)_ - `type RegistryOf<App> = App extends Server<infer R, infer _Ctx> ? R : App extends { readonly "~nifraEdgeRoutes": infer Routes } ? Routes : never`
  Extract the accumulated route registry from a server's type (`typeof app`), ignoring its middleware context.
- **ResponseContractViolation** _(class)_ - `class ResponseContractViolation`
  A response body that broke its route's declared contract. Thrown THROUGH the "never throws" client on purpose: this is a test assertion about the server's honesty, not a call outcome the caller should branch on - swallowing it into a `Result` would let the drift pass the test.
- **Result** _(type)_ - `type Result<Data, Errors = unknown, Responses = unknown>`
  The outcome of a client call. The client never throws - inspect `ok` to branch.
- **RouteActionReturn** _(type)_ - `type RouteActionReturn<Module>`
  What a route module's `action` may return: as {@link RouteLoaderReturn} against `actionOutput`, plus that data wrapped in `revalidate(paths, data)`.
- **RouteLoaderArgs** _(type)_ - `type RouteLoaderArgs<Params, Search = undefined> = Omit< LoaderArgs<RegisteredBackend, RegisteredEnv, Search>, "params" > & { readonly params: Params }`
  A route's loader or action context: its own `params`, and `api` typed by the registered backend.
- **RouteLoaderReturn** _(type)_ - `type RouteLoaderReturn<Module> = | InputOf<Module, "loaderOutput"> | RouteControl | Promise<InputOf<Module, "loaderOutput"> | RouteControl>`
  What a route module's `loader` may return: data its `loaderOutput` accepts, a `Response` or a `ResponseResult` such as `redirect(...)`, or nothing. With no `loaderOutput`, returning data is a type error, as it is a refusal at runtime.
- **SearchSchemaOf** _(type)_ - `type SearchSchemaOf<Module> = Module extends { readonly searchSchema: infer S } ? S : undefined`
  The `searchSchema` a route's frontend half declares, or `undefined`.
- **SubscribeOptions** _(interface)_ - `interface SubscribeOptions<I extends RouteInfo>`
- **Subscription** _(interface)_ - `interface Subscription`
- **TestClientOptions** _(interface)_ - `interface TestClientOptions`
- **Treaty** _(type)_ - `type Treaty<App> = TreatyFromRegistry<RegistryOf<App>>`
  The Eden-style proxy type for a server. Use a named alias for readable errors:
- **TreatyFromRegistry** _(type)_ - `type TreatyFromRegistry<R> = TreatyNode<R, ""> & RootIndex<R>`
  The Eden-style proxy type for a route registry - the shared core used by both `Treaty<App>` (coupled, from `typeof app`) and `client(contract, url)` (decoupled, from a contract's `RegistryFor`).
- **WsCallOptions** _(interface)_ - `interface WsCallOptions<Out = unknown>`
  `Out` is what the handle delivers: a `validateReceive` schema must produce that type.
- **WsHandle** _(interface)_ - `interface WsHandle<In, Out>`
  A live typed WebSocket connection to an `app.ws()` route. `send` accepts the route's `messageSchema` input type (validated server-side at the trust boundary); received frames are typed from its `sendSchema` and JSON-parsed. Binary frames are not part of the typed contract and are ignored by `messag…
- **client** _(function)_ - `client: { <App>(baseUrl: string, options?: ClientOptions): Treaty<App>; <const C extends ContractShape>(contract: C, baseUrl: string, options?: ClientOptions): TreatyFromRegistry<RegistryFor<C>>; }`
  Create an end-to-end-typed client for a nifra server. Two modes:
- **inProcessClient** _(function)_ - `inProcessClient: <App extends { fetch(request: Request): Response | Promise<Response>; }>(app: App, options?: InProcessClientOptions) => InProcessClient<App>`
- **reservedKeyFor** _(function)_ - `reservedKeyFor: (segment: string) => string | undefined`
  The reserved key a static path segment collides with, or undefined. Params (`:id`) and wildcards (`*rest`) never collide - they are not spelled as property accesses.
- **testClient** _(function)_ - `testClient: <App extends { fetch(request: Request): Response | Promise<Response>; }>(app: App, options?: TestClientOptions) => InProcessClient<App>`
  The in-process test client - the Fastify-`inject` / supertest equivalent for nifra. Drives the app's own `fetch` directly: no server, no port, no network, the full real lifecycle (validation, middleware, contracts, auth), and end-to-end types from `App`. Calls never throw - branch on `res.ok`. It i…

## @nifrajs/coding-agent

### `@nifrajs/coding-agent`

- **AGENT_CAPABILITY_MANIFEST_VERSION** _(const)_ - `AGENT_CAPABILITY_MANIFEST_VERSION: 1`
  Small, backend-neutral capability manifest.
- **AGENT_PRESETS** _(const)_ - `AGENT_PRESETS: Readonly<Record<AgentPresetName, AgentPreset>>`
- **APPROVAL_NEVER_EXPIRES_AT** _(const)_ - `APPROVAL_NEVER_EXPIRES_AT: 8640000000000000`
  The `expiresAt` of an approval that never times out: the largest epoch-ms a `Date` holds (+275760-09-13). It survives JSON, unlike `Infinity`, and `new Date(expiresAt)` stays valid.
- **AgentCapability** _(type)_ - `type AgentCapability = | "filesystem.read" | "filesystem.write" | "process.exec" | "network.request" | "credentials.read"`
- **AgentCapabilityManifest** _(interface)_ - `interface AgentCapabilityManifest`
- **AgentPlan** _(interface)_ - `interface AgentPlan`
- **AgentPreset** _(interface)_ - `interface AgentPreset`
- **AgentPresetName** _(type)_ - `type AgentPresetName = | "planner" | "implementer" | "test-fixer" | "reviewer" | "security-reviewer" | "final-verifier"`
- **ApprovalDecision** _(interface)_ - `interface ApprovalDecision`
- **ApprovalManager** _(class)_ - `class ApprovalManager`
  Small approval broker shared by RPC, Workbench, and workflow extensions.
- **ApprovalManagerOptions** _(interface)_ - `interface ApprovalManagerOptions`
- **ApprovalMatchRejection** _(type)_ - `type ApprovalMatchRejection = | "unknown_boundary" | "identity_mismatch" | "stale_vector" | "expired" | "illegal_transition"`
  Stable, content-free reasons a coordinate-matched resolution is refused.
- **ApprovalMatchResult** _(type)_ - `type ApprovalMatchResult = | { readonly ok: true; readonly decision: ApprovalDecision } | { readonly ok: false; readonly code: ApprovalMatchRejection }`
- **ApprovalRequest** _(interface)_ - `interface ApprovalRequest`
- **ApprovalTimeout** _(type)_ - `type ApprovalTimeout = number | "never"`
  How long an approval may wait: whole milliseconds from 1 ms to 24 h, or `"never"` for no timer. A `"never"` approval still settles on an answer, a cancel, the end of its turn, and close.
- **BoundedSubagentRunner** _(class)_ - `class BoundedSubagentRunner`
  Explicitly bounded child execution. Recursive fan-out is impossible without a caller budget.
- **BoundedText** _(interface)_ - `interface BoundedText`
- **CapabilityDescriptor** _(interface)_ - `interface CapabilityDescriptor`
- **CiDeploymentAdapter** _(class)_ - `class CiDeploymentAdapter`
- **CodingAgentExtension** _(interface)_ - `interface CodingAgentExtension`
- **CodingAgentHost** _(class)_ - `class CodingAgentHost`
  Small lifecycle host shared by the CLI, RPC server, and future Workbench.
- **CodingAgentHostOptions** _(interface)_ - `interface CodingAgentHostOptions`
- **CodingAgentRpcServer** _(class)_ - `class CodingAgentRpcServer`
  Minimal loopback RPC surface for the CLI, Workbench, CI clients, and a future mobile companion. Turn output is SSE so clients do not need a WebSocket dependency; every event is still a versioned protocol event from the backend.
- **CodingAgentRpcServerHandle** _(interface)_ - `interface CodingAgentRpcServerHandle`
- **CodingAgentRpcServerOptions** _(interface)_ - `interface CodingAgentRpcServerOptions`
- **CompactionReport** _(interface)_ - `interface CompactionReport`
- **ContainerSandboxProfile** _(interface)_ - `interface ContainerSandboxProfile`
- **ContextRecord** _(interface)_ - `interface ContextRecord`
- **ContextWindow** _(class)_ - `class ContextWindow`
  In-memory prompt window with automatic, deterministic compaction and a hard size ceiling. Pinned and authoritative records survive compaction, newest first, within half of `maxTokens`; older ones are folded into the summary like any other record. The session store keeps every one of them.
- **ContextWindowOptions** _(interface)_ - `interface ContextWindowOptions`
- **CustomSandboxProfile** _(interface)_ - `interface CustomSandboxProfile`
- **DEPLOYMENT_REFERENCE_PROFILES** _(const)_ - `DEPLOYMENT_REFERENCE_PROFILES: Readonly<{ localProcess: DeploymentCapabilityReport; ci: DeploymentCapabilityReport; replay: DeploymentCapabilityReport; }>`
- **ExtensionCommand** _(type)_ - `type ExtensionCommand = ( args: string, context: ExtensionContext, ) => unknown | PromiseLike<unknown>`
- **ExtensionContext** _(interface)_ - `interface ExtensionContext`
- **ExtensionDescriptorOptions** _(interface)_ - `interface ExtensionDescriptorOptions`
- **ExtensionDescriptorSource** _(interface)_ - `interface ExtensionDescriptorSource`
  The minimal shape an extension exposes for projection: an identity and an explicit capability grant.
- **ExtensionEventHandler** _(type)_ - `type ExtensionEventHandler = ( payload: unknown, context: ExtensionContext, ) => unknown | PromiseLike<unknown>`
- **ExtensionHost** _(class)_ - `class ExtensionHost`
  Transactional TypeScript extension loader for the Nifra-native backend.
- **ExtensionHostOptions** _(interface)_ - `interface ExtensionHostOptions`
- **ExtensionProvider** _(interface)_ - `interface ExtensionProvider`
- **ExtensionReloadResult** _(interface)_ - `interface ExtensionReloadResult`
- **ExtensionSandboxProfile** _(type)_ - `type ExtensionSandboxProfile = | ContainerSandboxProfile | MacOsSeatbeltSandboxProfile | CustomSandboxProfile`
- **ExtensionSubagent** _(interface)_ - `interface ExtensionSubagent`
- **ExtensionTool** _(interface)_ - `interface ExtensionTool`
- **FileSessionStore** _(class)_ - `class FileSessionStore`
  Small append-only JSONL store. It stores redacted, bounded event evidence rather than raw model transcripts, so session recovery is useful without turning the agent into a memory sink.
- **FileSessionStoreOptions** _(interface)_ - `interface FileSessionStoreOptions`
- **HandoffCoordinator** _(class)_ - `class HandoffCoordinator`
- **HandoffCoordinatorOptions** _(interface)_ - `interface HandoffCoordinatorOptions`
- **HandoffDecision** _(interface)_ - `interface HandoffDecision`
  A decision against a live boundary. The coordinate must match the boundary exactly.
- **HandoffError** _(class)_ - `class HandoffError`
  Thrown on any refused handoff operation. `code` is the machine-addressable reason.
- **HandoffRejection** _(type)_ - `type HandoffRejection = | "unknown_boundary" | "identity_mismatch" | "stale_vector" | "expired" | "illegal_transition" | "authority_expanded" | "duplicate" | "invalid_handoff"`
  Stable, content-free reasons the coordinator refuses a handoff request or decision.
- **HandoffView** _(interface)_ - `interface HandoffView`
  Content-free projection of one handoff boundary for a list/inspect view.
- **HealingEvent** _(type)_ - `type HealingEvent`
- **HealingOptions** _(interface)_ - `interface HealingOptions`
- **HealingResult** _(interface)_ - `interface HealingResult`
- **IsolatedExtensionSnapshot** _(interface)_ - `interface IsolatedExtensionSnapshot`
- **IsolatedExtensionTool** _(interface)_ - `interface IsolatedExtensionTool`
- **IsolatedExtensionWorker** _(class)_ - `class IsolatedExtensionWorker`
  Optional process-backed extension runner. A worker crash rejects callers instead of taking down the host. Built-in container and macOS Seatbelt profiles apply an OS-level boundary. With a custom profile, the caller supplies the boundary through its wrap callback.
- **IsolatedExtensionWorkerOptions** _(interface)_ - `interface IsolatedExtensionWorkerOptions`
- **LocalProcessDeploymentAdapter** _(class)_ - `class LocalProcessDeploymentAdapter`
- **MacOsSeatbeltSandboxProfile** _(interface)_ - `interface MacOsSeatbeltSandboxProfile`
- **MigrateLegacySessionOptions** _(interface)_ - `interface MigrateLegacySessionOptions`
- **NIFRA_AGENT_INSTRUCTIONS** _(const)_ - `NIFRA_AGENT_INSTRUCTIONS: string`
  Short, provider-neutral instructions injected into Pi only when the optional agent is used.
- **NativeApprovalPort** _(interface)_ - `interface NativeApprovalPort`
- **NativeApprovalRequest** _(interface)_ - `interface NativeApprovalRequest`
  One tool call an approval port is asked about.
- **NativeGatewayModelPortOptions** _(interface)_ - `interface NativeGatewayModelPortOptions`
- **NativeMessage** _(interface)_ - `interface NativeMessage`
- **NativeModelChunk** _(type)_ - `type NativeModelChunk`
- **NativeModelPort** _(interface)_ - `interface NativeModelPort`
- **NativeModelRequest** _(interface)_ - `interface NativeModelRequest`
- **NativeModelResponse** _(type)_ - `type NativeModelResponse = | { readonly type: "text"; readonly text: string } | { readonly type: "tool"; readonly name: string; readonly input: unknown }`
- **NativeReviewAnswer** _(type)_ - `type NativeReviewAnswer = | { readonly decision: "allow" } | { readonly decision: "deny"; readonly reason: string } | { readonly decision: "ask" }`
  A review's decision on one tool call. A deny's reason reaches the model.
- **NativeTool** _(interface)_ - `interface NativeTool`
- **NifraAgentTool** _(interface)_ - `interface NifraAgentTool`
- **NifraBackend** _(class)_ - `class NifraBackend`
  Small provider port for a future Nifra-native backend.
- **NifraBackendOptions** _(interface)_ - `interface NifraBackendOptions`
- **NifraContextOptions** _(interface)_ - `interface NifraContextOptions`
- **NifraContextResult** _(interface)_ - `interface NifraContextResult`
- **OpenHandoffInput** _(interface)_ - `interface OpenHandoffInput`
- **PiBackend** _(class)_ - `class PiBackend`
  Spawn Pi in its documented JSONL RPC mode and translate its events into the Nifra protocol.
- **PiBackendOptions** _(interface)_ - `interface PiBackendOptions`
- **PlanEvent** _(interface)_ - `interface PlanEvent`
- **PlanPhase** _(interface)_ - `interface PlanPhase`
- **PlanResult** _(interface)_ - `interface PlanResult`
- **PlanRunner** _(class)_ - `class PlanRunner`
  First-party plan mode built on the bounded workflow primitives; no model or UI dependency.
- **PlanRunnerOptions** _(interface)_ - `interface PlanRunnerOptions`
- **ProjectDiffOptions** _(interface)_ - `interface ProjectDiffOptions`
- **ProjectDiffResult** _(interface)_ - `interface ProjectDiffResult`
- **RepairProposal** _(interface)_ - `interface RepairProposal<State = unknown>`
- **ReplayBackend** _(class)_ - `class ReplayBackend`
  Deterministic protocol backend for demos, CI, and UI regression tests.
- **ReplayBackendOptions** _(interface)_ - `interface ReplayBackendOptions`
- **ReplayDeploymentAdapter** _(class)_ - `class ReplayDeploymentAdapter`
- **ReviewExecutionErrorCode** _(type)_ - `type ReviewExecutionErrorCode = | "timeout" | "output-truncated" | "invalid-report" | "spawn-failed"`
- **ReviewExecutionResult** _(interface)_ - `interface ReviewExecutionResult`
- **ReviewOptions** _(interface)_ - `interface ReviewOptions`
- **SESSION_EVIDENCE_VERSION** _(const)_ - `SESSION_EVIDENCE_VERSION: 1`
  Version of the evidence-only legacy session file format.
- **SandboxedSpawnSpec** _(interface)_ - `interface SandboxedSpawnSpec`
- **SelfHealingController** _(class)_ - `class SelfHealingController`
  Staged repair loop for extensions, tools, and workflows. It never activates an unverified change.
- **SessionEvidenceRecord** _(interface)_ - `interface SessionEvidenceRecord`
  A single legacy session record after content has been removed.
- **SessionLogEntry** _(interface)_ - `interface SessionLogEntry`
- **SessionMigrationError** _(class)_ - `class SessionMigrationError`
- **SessionMigrationReport** _(interface)_ - `interface SessionMigrationReport`
  Counts and integrity metadata emitted after a target has been fully validated.
- **SessionStore** _(interface)_ - `interface SessionStore`
- **SubagentAbandonment** _(interface)_ - `interface SubagentAbandonment`
  A run that returned while its executor kept running, having ignored its abort signal.
- **SubagentAbandonmentLedger** _(interface)_ - `interface SubagentAbandonmentLedger`
  Abandoned executors still running. Runners sharing one ledger are counted, and bounded by `maxAbandoned`, together.
- **SubagentChildLedger** _(interface)_ - `interface SubagentChildLedger`
  Children started, plus those still acquiring a workspace. Runners sharing one ledger are counted, and bounded by `maxChildren`, together.
- **SubagentExecutor** _(interface)_ - `interface SubagentExecutor`
- **SubagentResult** _(interface)_ - `interface SubagentResult`
- **SubagentRunnerOptions** _(interface)_ - `interface SubagentRunnerOptions`
- **SubagentSpec** _(interface)_ - `interface SubagentSpec`
- **UiExtensionHost** _(class)_ - `class UiExtensionHost`
  Data-only UI extension registry. The stable Workbench shell owns rendering and approval UX.
- **UiExtensionHostOptions** _(interface)_ - `interface UiExtensionHostOptions`
- **UiExtensionManifest** _(interface)_ - `interface UiExtensionManifest`
- **UiExtensionSlot** _(type)_ - `type UiExtensionSlot = "sidebar" | "main" | "timeline" | "diff" | "workflow" | "status"`
- **UiReloadResult** _(interface)_ - `interface UiReloadResult`
- **UiStatusWidget** _(interface)_ - `interface UiStatusWidget`
- **UiThemeDescriptor** _(interface)_ - `interface UiThemeDescriptor`
- **VerificationOptions** _(interface)_ - `interface VerificationOptions`
- **VerificationRepairTask** _(interface)_ - `interface VerificationRepairTask`
- **VerificationResult** _(interface)_ - `interface VerificationResult`
- **WorkflowContext** _(interface)_ - `interface WorkflowContext`
- **WorkflowEvent** _(type)_ - `type WorkflowEvent`
- **WorkflowResult** _(interface)_ - `interface WorkflowResult`
- **WorkflowRunner** _(class)_ - `class WorkflowRunner`
  Bounded orchestration primitives. The kernel knows no provider, UI, or framework package.
- **WorkflowRunnerOptions** _(interface)_ - `interface WorkflowRunnerOptions`
- **WorkflowStep** _(type)_ - `type WorkflowStep`
- **approvalRequestFromEvent** _(function)_ - `approvalRequestFromEvent: (event: AgentApprovalRequiredEvent, timeoutMs?: ApprovalTimeout) => ApprovalRequest`
  Project a backend approval event into a request. Pass the broker's timeout (`ApprovalManager.timeoutMs`) so `expiresAt` matches when it will actually be denied; the default is the broker's default of 5 minutes.
- **approvalResolvedEvent** _(function)_ - `approvalResolvedEvent: (sessionId: string, seq: number, decision: ApprovalDecision, turnId?: string) => AgentApprovalResolvedEvent`
- **buildSandboxedSpawn** _(function)_ - `buildSandboxedSpawn: (profile: ExtensionSandboxProfile, input: { readonly argv: readonly string[]; readonly cwd: string; readonly modulePath: string; readonly env: Readonly<Record<string, string>>; readonly scratchDir?:…`
  Build the hardened command vector and filtered environment for a sandboxed extension worker.
- **buildSeatbeltProfile** _(function)_ - `buildSeatbeltProfile: (options: MacOsSeatbeltSandboxProfile, cwd: string, scratchDir?: string) => string`
  Generate a restrictive macOS Seatbelt (SBPL) profile for running an extension worker.
- **createCapabilityManifest** _(function)_ - `createCapabilityManifest: (requested: readonly AgentCapability[], trusted?: readonly AgentCapability[], reason?: string) => AgentCapabilityManifest`
- **createCiDeploymentAdapter** _(function)_ - `createCiDeploymentAdapter: () => CiDeploymentAdapter`
- **createLocalProcessDeploymentAdapter** _(function)_ - `createLocalProcessDeploymentAdapter: () => LocalProcessDeploymentAdapter`
- **createNativeGatewayModelPort** _(function)_ - `createNativeGatewayModelPort: (options: NativeGatewayModelPortOptions) => NativeModelPort`
  Adapt the provider-neutral gateway to the native backend without making it the default path.
- **createNifraTools** _(function)_ - `createNifraTools: (options: NifraContextOptions & Pick<VerificationOptions, "command">) => readonly NifraAgentTool[]`
  Optional first-party tool descriptors. The Pi adapter can register these through an extension.
- **createPresetSpec** _(function)_ - `createPresetSpec: (name: AgentPresetName, prompt: string, id?: string) => SubagentSpec`
- **createReplayDeploymentAdapter** _(function)_ - `createReplayDeploymentAdapter: () => ReplayDeploymentAdapter`
- **createVerificationRepairTask** _(function)_ - `createVerificationRepairTask: (result: VerificationResult, cwd: string) => VerificationRepairTask | undefined`
  Turn a failed gate into a bounded, auditable repair task for the agent loop.
- **deniedCapabilities** _(function)_ - `deniedCapabilities: (manifest: AgentCapabilityManifest) => readonly AgentCapability[]`
- **discoverExtensions** _(function)_ - `discoverExtensions: (cwd: string) => Promise<readonly string[]>`
  Discover only project-local extension files; no home-directory or dependency scan is implicit.
- **extensionDescriptor** _(function)_ - `extensionDescriptor: (extension: ExtensionDescriptorSource, options: ExtensionDescriptorOptions) => Promise<CapabilityDescriptor>`
  Project one extension into an `extension` capability descriptor, enforcing the grant. The declared capabilities become the descriptor's required capabilities only after every one is confirmed trusted; an undeclared grant or an escalated capability throws before any descriptor is built. Approval def…
- **extensionDescriptors** _(function)_ - `extensionDescriptors: (extensions: readonly ExtensionDescriptorSource[], options: ExtensionDescriptorOptions) => Promise<readonly CapabilityDescriptor[]>`
  Project a set of extensions under a single trusted allowlist, preserving order.
- **getAgentPreset** _(function)_ - `getAgentPreset: (name: AgentPresetName) => AgentPreset`
- **isSafeReviewDiff** _(function)_ - `isSafeReviewDiff: (value: unknown) => value is string`
  Validate the only repository selector exposed by the host review RPC.
- **isVerificationAvailable** _(function)_ - `isVerificationAvailable: (name: "check" | "assure" | "test", options: Pick<VerificationOptions, "cwd" | "command" | "env">) => boolean`
  Whether a gate's command can be found and run from `cwd`, without running the gate. `test` runs on the Bun this agent runs on, so it is always available unless `command` replaces it.
- **migrateLegacySession** _(function)_ - `migrateLegacySession: (options: MigrateLegacySessionOptions) => Promise<SessionMigrationReport>`
  Read, project, validate, and atomically commit one legacy local session.
- **parseCapabilityManifest** _(function)_ - `parseCapabilityManifest: (value: unknown) => AgentCapabilityManifest`
- **parseSessionEvidenceRecord** _(function)_ - `parseSessionEvidenceRecord: (value: unknown) => SessionEvidenceRecord`
  Parse one evidence record strictly. Payload-bearing or unknown fields are rejected.
- **readBoundedText** _(function)_ - `readBoundedText: (stream: ReadableStream<Uint8Array> | null | undefined | number, maxBytes: number, signal?: AbortSignal) => Promise<BoundedText>`
  Read at most `maxBytes` of `stream`; `signal` stops the read early with what arrived so far.
- **readProjectDiff** _(function)_ - `readProjectDiff: (options: ProjectDiffOptions) => Promise<ProjectDiffResult>`
  Read a bounded, non-interactive git diff for review surfaces. No user-supplied git arguments are accepted.
- **readReplayEvents** _(function)_ - `readReplayEvents: (path: string) => Promise<readonly AgentEvent[]>`
- **runNifraContext** _(function)_ - `runNifraContext: (options: NifraContextOptions) => Promise<NifraContextResult>`
  Project discovery kept outside the framework runtime; it is only spawned when an agent asks for it.
- **runNifraReview** _(function)_ - `runNifraReview: (options: ReviewOptions) => Promise<ReviewExecutionResult>`
  Run `nifra review --json` with the same bounded process discipline as the existing gates.
- **runNifraVerification** _(function)_ - `runNifraVerification: (name: "check" | "assure" | "test", options: VerificationOptions) => Promise<VerificationResult>`
  Run an existing Nifra gate without importing the large framework CLI into the agent runtime. `check` and `assure` are `nifra` commands; `test` is the project's own suite, run with `bun test` by the Bun this agent runs on.
- **stableSessionEventCode** _(function)_ - `stableSessionEventCode: (type: string) => Promise<{ readonly code: string; readonly replaced: boolean; }>`
  Convert a legacy event type into a stable, content-free evidence code. Unknown event names are intentionally not copied to the target: their SHA-256 prefix gives a repeatable grouping key without disclosing an arbitrary source string.
- **validateExtensionModule** _(function)_ - `validateExtensionModule: (path: string) => Promise<void>`
  Parse an extension without activating it. This is a fast syntax gate before staging.

### `@nifrajs/coding-agent/extensions`

- **CodingAgentExtension** _(interface)_ - `interface CodingAgentExtension`
- **ExtensionCommand** _(type)_ - `type ExtensionCommand = ( args: string, context: ExtensionContext, ) => unknown | PromiseLike<unknown>`
- **ExtensionContext** _(interface)_ - `interface ExtensionContext`
- **ExtensionEventHandler** _(type)_ - `type ExtensionEventHandler = ( payload: unknown, context: ExtensionContext, ) => unknown | PromiseLike<unknown>`
- **ExtensionHost** _(class)_ - `class ExtensionHost`
  Transactional TypeScript extension loader for the Nifra-native backend.
- **ExtensionHostOptions** _(interface)_ - `interface ExtensionHostOptions`
- **ExtensionProvider** _(interface)_ - `interface ExtensionProvider`
- **ExtensionReloadResult** _(interface)_ - `interface ExtensionReloadResult`
- **ExtensionSubagent** _(interface)_ - `interface ExtensionSubagent`
- **ExtensionTool** _(interface)_ - `interface ExtensionTool`
- **ExtensionWorkflow** _(type)_ - `type ExtensionWorkflow = ( context: ExtensionContext, ) => WorkflowStep | PromiseLike<WorkflowStep>`
  A workflow factory keeps orchestration lazy and lets every extension fully customize its steps.
- **WorkflowRunOptions** _(interface)_ - `interface WorkflowRunOptions`
- **discoverExtensions** _(function)_ - `discoverExtensions: (cwd: string) => Promise<readonly string[]>`
  Discover only project-local extension files; no home-directory or dependency scan is implicit.
- **validateExtensionModule** _(function)_ - `validateExtensionModule: (path: string) => Promise<void>`
  Parse an extension without activating it. This is a fast syntax gate before staging.

### `@nifrajs/coding-agent/orchestration`

- **Admission** _(type)_ - `type Admission = | { readonly ok: true } | { readonly ok: false; readonly code: AdmissionRejection }`
- **AdmissionRejection** _(type)_ - `type AdmissionRejection = | "kind_not_allowed" | "capability_not_allowed" | "isolation_too_weak" | "approval_downgrade"`
  Stable, content-free reasons the host refuses to admit a capability.
- **ArtifactContext** _(interface)_ - `interface ArtifactContext`
  What a payload is and where it came from, handed to the port at `put` time.
- **ArtifactPort** _(interface)_ - `interface ArtifactPort`
  Caller-owned sink for raw payloads - the ONLY place payload bytes leave transient execution. The public repo ships only a discarding no-op and a disposable in-memory test port. No public implementation persists.
- **ArtifactRef** _(interface)_ - `interface ArtifactRef`
  A content-free pointer to a payload the caller chose to retain out of band.
- **CatalogError** _(class)_ - `class CatalogError`
  Thrown on a catalog construction fault: a key collision across merged catalogs.
- **CatalogStep** _(interface)_ - `interface CatalogStep`
  One catalog handler. `kind` must match the plan node's kind at compile time.
- **ChildVectorTracker** _(class)_ - `class ChildVectorTracker`
  Per-run monotonic child-vector allocator. `open` returns the next strictly increasing vector for a run; `last` reports the high-water mark (`-1` before the first boundary). A vector is never reused, so a decision carrying anything other than its boundary's opened vector is provably stale.
- **CommittedEffect** _(interface)_ - `interface CommittedEffect`
  A side effect must explicitly confirm that its idempotency proof was durably recorded.
- **CompileError** _(class)_ - `class CompileError`
  Thrown when a plan cannot be lowered. `code` is a stable evidence code.
- **CompileOptions** _(interface)_ - `interface CompileOptions`
  Wiring the compiler injects into every node closure.
- **DISPATCH_JOB_NAME** _(const)_ - `DISPATCH_JOB_NAME: "nifra.agent.run-node"`
- **DispatchBoundary** _(type)_ - `type DispatchBoundary = "before-effect" | "effect-started" | "after-effect"`
  `before-effect`: no side effect has happened, so a redelivery may run the effect. `effect-started`: the effect was invoked and may have acted, so a redelivery needs a proof. `after-effect`: it acted.
- **DispatchInspection** _(interface)_ - `interface DispatchInspection`
- **DispatchResultCode** _(type)_ - `type DispatchResultCode = | "accepted" | "stale_lease" | "cancelled" | "terminal" | "invalid_checkpoint" | "idempotency_required"`
- **DispatchState** _(type)_ - `type DispatchState = | "queued" | "leased" | "checkpointed" | "retrying" | "succeeded" | "failed" | "cancelled" | "dead-lettered"`
- **DispatchWriteResult** _(interface)_ - `interface DispatchWriteResult`
- **DurableDispatchAdapter** _(interface)_ - `interface DurableDispatchAdapter<OpaqueContext = unknown>`
  Optional operated-depth handoff. The context is intentionally opaque: the public package does not model tenants, rows, RLS policy text, retention periods, credentials, workers, or fleet topology. A private adapter supplies those controls and still implements the evidence-only store port above.
- **DurableJobsStoreOptions** _(interface)_ - `interface DurableJobsStoreOptions`
- **EVIDENCE_MAX_BYTES** _(const)_ - `EVIDENCE_MAX_BYTES: 4096`
  Hard cap on a single serialized evidence record. A content-free record never approaches this.
- **EffectKeyMaterial** _(interface)_ - `interface EffectKeyMaterial`
  Inputs to the effect-key derivation. `selector` is the step's content-free identity projection.
- **EffectRejectedError** _(class)_ - `class EffectRejectedError`
  Stable pre-effect failure; it may be retried with a new logical attempt.
- **EvidenceCounters** _(interface)_ - `interface EvidenceCounters`
  Terminal tally of a run's evidence stream. Counts only; no payloads.
- **EvidenceStore** _(interface)_ - `interface EvidenceStore`
  A bounded, evidence-only run store. Append is fail-closed; reads are content-free aggregates.
- **FORBIDDEN_CONTENT_KEYS** _(const)_ - `FORBIDDEN_CONTENT_KEYS: readonly string[]`
  Keys that represent raw model, prompt, or tool payload content. Any record carrying one of these is rejected by the strict parsers even if it would otherwise fit the size cap.
- **FileEvidenceStore** _(class)_ - `class FileEvidenceStore`
  A bounded store that also appends each parsed record as one canonical-JSON line to a file, in deterministic append order. The record is normalized (and so a forbidden-content record is rejected) BEFORE the line is written, so the file never receives a payload. The append uses the `a` flag, so each …
- **FileEvidenceStoreOptions** _(interface)_ - `interface FileEvidenceStoreOptions`
- **HostPolicy** _(interface)_ - `interface HostPolicy`
  The authoritative admission policy. Empty allowlists deny everything of that kind.
- **IdempotencyProofStore** _(interface)_ - `interface IdempotencyProofStore`
- **InjectedClock** _(interface)_ - `interface InjectedClock`
- **MAX_DISPATCH_ATTEMPTS** _(const)_ - `MAX_DISPATCH_ATTEMPTS: 16`
- **MAX_DISPATCH_STRING** _(const)_ - `MAX_DISPATCH_STRING: 256`
- **MemoryArtifactPort** _(interface)_ - `interface MemoryArtifactPort`
  A memory port that additionally exposes stored bytes for assertions. Test-only.
- **MemoryEvidenceStore** _(class)_ - `class MemoryEvidenceStore`
  A fully in-memory bounded store. Keeps a window plus aggregates; never the whole stream.
- **MemoryEvidenceStoreOptions** _(interface)_ - `interface MemoryEvidenceStoreOptions`
- **MemoryIdempotencyProofStore** _(class)_ - `class MemoryIdempotencyProofStore`
  Disposable proof reference for tests and one-process local runs.
- **NodeEffectKey** _(interface)_ - `interface NodeEffectKey`
  The stable, content-free identity of one side-effecting node attempt-boundary.
- **OrchestrationHost** _(class)_ - `class OrchestrationHost`
  Owns run lifecycle and evidence projection over the kernel WorkflowRunner.
- **OrchestrationHostOptions** _(interface)_ - `interface OrchestrationHostOptions`
- **OrchestrationLimits** _(interface)_ - `interface OrchestrationLimits`
  Host-owned ceilings. A plan can only tighten, never widen, these.
- **OrchestrationStateError** _(class)_ - `class OrchestrationStateError`
  Thrown on an illegal lifecycle transition or an unknown run. `code` is stable.
- **PolicyError** _(class)_ - `class PolicyError`
  Thrown when the host refuses admission and the caller wants an exception rather than a result.
- **RUN_DISPATCH_VERSION** _(const)_ - `RUN_DISPATCH_VERSION: 1`
- **RUN_PLAN_VERSION** _(const)_ - `RUN_PLAN_VERSION: 1`
  Orchestration contract version. Additive to the session `AGENT_PROTOCOL_VERSION`.
- **RecoveryCrashError** _(class)_ - `class RecoveryCrashError`
  Simulates worker loss at a named boundary; the lease is intentionally left unresolved.
- **RecoveryMachineOptions** _(interface)_ - `interface RecoveryMachineOptions`
- **RecoveryProcessResult** _(interface)_ - `interface RecoveryProcessResult`
- **RunBranchNode** _(interface)_ - `interface RunBranchNode`
  A conditional. `step` names a predicate catalog handler selecting `then` or `otherwise`.
- **RunCheckpoint** _(interface)_ - `interface RunCheckpoint`
  A safe boundary checkpoint. It never contains a result or effect payload.
- **RunContractError** _(class)_ - `class RunContractError`
  Thrown by every parser in orchestration and run-lifecycle on malformed or content-bearing input. Fails closed.
- **RunDispatch** _(interface)_ - `interface RunDispatch`
  A queued node identity. It is safe to persist and safe to show in evidence.
- **RunDispatchEvidence** _(interface)_ - `interface RunDispatchEvidence`
  A terminal or transitional record suitable for a public evidence sink.
- **RunDispatchStore** _(interface)_ - `interface RunDispatchStore`
- **RunEffect** _(type)_ - `type RunEffect = (context: RunEffectContext) => Promise<CommittedEffect> | CommittedEffect`
- **RunEffectContext** _(interface)_ - `interface RunEffectContext`
- **RunEvidence** _(interface)_ - `interface RunEvidence`
  The content-free projection of one run transition. Every field is id/hash/counter/status/timing.
- **RunEvidenceStatus** _(type)_ - `type RunEvidenceStatus = "started" | "completed" | "failed"`
- **RunLeafKind** _(type)_ - `type RunLeafKind = "task" | "verify" | "approve" | "checkpoint" | "handoff" | "subagent"`
  Leaf kinds resolve a StepCatalog handler; structural kinds compose child nodes.
- **RunLeafNode** _(interface)_ - `interface RunLeafNode`
  A leaf plan node. `step` names a handler resolved locally through a StepCatalog.
- **RunLease** _(interface)_ - `interface RunLease`
  A lease with a generation. A completion from any older generation is rejected.
- **RunNode** _(type)_ - `type RunNode = RunLeafNode | RunSequenceNode | RunParallelNode | RunRetryNode | RunBranchNode`
  A serializable, closure-free plan node. Structural kinds nest into a tree.
- **RunNodeKind** _(type)_ - `type RunNodeKind = RunLeafKind | RunStructuralKind`
  Declarative node kinds. Each maps to an existing workflow primitive at compile time.
- **RunParallelNode** _(interface)_ - `interface RunParallelNode`
  A bounded fan-out. Effective concurrency is the lower of this, the host, and the child count.
- **RunPlan** _(interface)_ - `interface RunPlan`
  A serializable, closure-free run plan. Top-level nodes form a DAG; each node may nest a tree.
- **RunRecoveryMachine** _(class)_ - `class RunRecoveryMachine`
  Drives leases through safe checkpoints and terminal transitions. The caller owns the effect and any real idempotency ledger; this class stores only opaque proof keys in the reference adapter.
- **RunResult** _(interface)_ - `interface RunResult`
  Deterministic terminal result. Outcome identity only - no step output, prompt, or payload.
- **RunRetryNode** _(interface)_ - `interface RunRetryNode`
  A bounded retry wrapping a single child node.
- **RunRetryPolicy** _(interface)_ - `interface RunRetryPolicy`
  Bounded retry policy for a leaf node. Attempts map to the kernel's retry step.
- **RunSequenceNode** _(interface)_ - `interface RunSequenceNode`
  An ordered composite. Children run in declaration order.
- **RunState** _(type)_ - `type RunState = "submitted" | "running" | "paused" | "succeeded" | "failed" | "cancelled"`
- **RunStatus** _(interface)_ - `interface RunStatus`
  Content-free progress view of a run.
- **RunStructuralKind** _(type)_ - `type RunStructuralKind = "sequence" | "parallel" | "retry" | "branch"`
- **RunTraceOptions** _(interface)_ - `interface RunTraceOptions`
- **RunTraceResult** _(interface)_ - `interface RunTraceResult`
- **StepCatalog** _(interface)_ - `interface StepCatalog`
  Resolves step names to handlers. Immutable after construction; lookup is deterministic.
- **StepEffectContext** _(interface)_ - `interface StepEffectContext`
  Read-only view handed to a step's pure effect selector. No port, no mutation.
- **StepFailure** _(interface)_ - `interface StepFailure`
  Why one node failed, handed to {@link OrchestrationHostOptions.onStepFailed}.
- **StepRunContext** _(interface)_ - `interface StepRunContext`
  Runtime context handed to a step body. Payloads leave only through {@link StepRunContext.artifact}.
- **SubmitOptions** _(interface)_ - `interface SubmitOptions`
- **TestClock** _(class)_ - `class TestClock`
  A small deterministic clock useful for recovery schedules and tests.
- **admitCapability** _(function)_ - `admitCapability: (policy: HostPolicy, descriptor: CapabilityDescriptor) => Admission`
  Admit a capability descriptor against the host policy. The policy is the floor; the descriptor can only meet or exceed it. Returns the first failing reason, or `{ ok: true }` when every gate passes.
- **assertAdmitted** _(function)_ - `assertAdmitted: (policy: HostPolicy, descriptor: CapabilityDescriptor) => void`
  Admit or throw {@link PolicyError}. Use at the host boundary where a refusal must stop the run.
- **assertEvidenceSize** _(function)_ - `assertEvidenceSize: (evidence: RunEvidence) => void`
  Assert a record serializes within the hard cap. Public reference records are content-free.
- **canonicalJson** _(function)_ - `canonicalJson: (value: unknown) => string`
  The canonical JSON text of `value`. Throws a `TypeError` on a value JSON cannot carry.
- **compileRunPlan** _(function)_ - `compileRunPlan: (source: RunPlan | unknown, options: CompileOptions) => WorkflowStep`
  Compile `source` (a RunPlan or its serialized form) into a single WorkflowStep. The input is always re-parsed through {@link parseRunPlan}, so a malformed or content-bearing plan fails closed.
- **compileRunPlanLayers** _(function)_ - `compileRunPlanLayers: (source: RunPlan | unknown, options: CompileOptions) => readonly WorkflowStep[]`
  Compile `source` into one {@link WorkflowStep} per top-level DAG layer, preserving the same ceilings and lowering as {@link compileRunPlan}. A driver can run the layers in order and hold at a layer boundary (a safe-pause point) without a second scheduler: each layer is still executed by the kernel …
- **createDurableJobsStore** _(function)_ - `createDurableJobsStore: (options?: DurableJobsStoreOptions) => RunDispatchStore & { readonly jobs: JobStore; deadLetters(): readonly RunDispatchEvidence[]; }`
  Create an at-least-once run dispatch store over an existing JobStore.
- **createMemoryRunDispatchStore** _(function)_ - `createMemoryRunDispatchStore: (options?: { readonly now?: () => number; }) => RunDispatchStore & { readonly jobs: JobStore; deadLetters(): readonly RunDispatchEvidence[]; }`
  Disposable local reference adapter; it makes no durability or exactly-once guarantee.
- **createRunDispatch** _(function)_ - `createRunDispatch: (input: Omit<RunDispatch, "version">) => RunDispatch`
  Create a parsed dispatch identity before handing it to any adapter.
- **createStepCatalog** _(function)_ - `createStepCatalog: (entries: Readonly<Record<string, CatalogStep>>) => StepCatalog`
  Build a StepCatalog from a name -> handler map.
- **deriveNodeEffectKey** _(function)_ - `deriveNodeEffectKey: (material: EffectKeyMaterial) => Promise<NodeEffectKey>`
  Derive the stable, content-free key for a node attempt. The returned digest is safe to log and to cross a boundary; two attempts with the same identity converge, distinct identities diverge.
- **deriveRunIdempotencyKey** _(function)_ - `deriveRunIdempotencyKey: (planDigest: string, runId: string, nodeId: string, logicalAttemptBoundary: number) => Promise<string>`
  Stable key for one logical node attempt. Duplicate delivery uses the same boundary number.
- **digestRunPlan** _(function)_ - `digestRunPlan: (plan: RunPlan) => Promise<string>`
  Stable digest of a plan's canonical form. Structural identity that node effect keys hang from.
- **memoryArtifactPort** _(function)_ - `memoryArtifactPort: (options?: { readonly maxBytes?: number; }) => MemoryArtifactPort`
  A disposable in-memory port for tests. Retains payloads up to a small byte budget and throws past it, refusing any load that resembles durable use. NEVER use outside tests - it has no persistence, no tenancy, and no eviction beyond the hard cap.
- **mergeStepCatalogs** _(function)_ - `mergeStepCatalogs: (...catalogs: readonly StepCatalog[]) => StepCatalog`
  Merge catalogs into one. Throws {@link CatalogError} on any duplicate step key (collision).
- **noopArtifactPort** _(function)_ - `noopArtifactPort: () => ArtifactPort`
  Hashes the payload for a content-free {@link ArtifactRef}, then discards the bytes. The default port: public code sees only the digest, size, and coordinates - never the payload.
- **parseArtifactRef** _(function)_ - `parseArtifactRef: (value: unknown) => ArtifactRef`
  Parse a content-free artifact reference. Rejects any non-schema or content key.
- **parseRunCheckpoint** _(function)_ - `parseRunCheckpoint: (value: unknown) => RunCheckpoint`
- **parseRunDispatch** _(function)_ - `parseRunDispatch: (value: unknown) => RunDispatch`
  Parse a dispatch identity and reject content or undeclared fields.
- **parseRunDispatchEvidence** _(function)_ - `parseRunDispatchEvidence: (value: unknown) => RunDispatchEvidence`
- **parseRunEvidence** _(function)_ - `parseRunEvidence: (value: unknown) => RunEvidence`
  Parse a content-free evidence record. Rejects content keys and any record over the size cap.
- **parseRunLease** _(function)_ - `parseRunLease: (value: unknown) => RunLease`
- **parseRunPlan** _(function)_ - `parseRunPlan: (value: unknown) => RunPlan`
  Parse a declarative run plan. Rejects closures, unknown keys, and structural errors.
- **runTrace** _(function)_ - `runTrace: (source: RunPlan | unknown, options: RunTraceOptions) => Promise<RunTraceResult>`
  Run a plan and return its content-free evidence stream plus a deterministic terminal digest.
- **sha256Hex** _(function)_ - `sha256Hex: (input: string | Uint8Array) => Promise<string>`
  SHA-256 of UTF-8 text or a stable copy of bytes, as lowercase hex. Collision-resistant so a digest cannot be forged from content.
- **sha256HexOf** _(function)_ - `sha256HexOf: (text: string) => Promise<string>`
  SHA-256 hex of a UTF-8 string.
- **stepVersion** _(function)_ - `stepVersion: (step: CatalogStep) => number`
  The effective version of a step (defaults to 1).
- **systemClock** _(const)_ - `systemClock: InjectedClock`

### `@nifrajs/coding-agent/registry`

- **CapabilityDescriptor** _(interface)_ - `interface CapabilityDescriptor`
- **ExtensionDescriptorOptions** _(interface)_ - `interface ExtensionDescriptorOptions`
- **ExtensionDescriptorSource** _(interface)_ - `interface ExtensionDescriptorSource`
  The minimal shape an extension exposes for projection: an identity and an explicit capability grant.
- **extensionDescriptor** _(function)_ - `extensionDescriptor: (extension: ExtensionDescriptorSource, options: ExtensionDescriptorOptions) => Promise<CapabilityDescriptor>`
  Project one extension into an `extension` capability descriptor, enforcing the grant. The declared capabilities become the descriptor's required capabilities only after every one is confirmed trusted; an undeclared grant or an escalated capability throws before any descriptor is built. Approval def…
- **extensionDescriptors** _(function)_ - `extensionDescriptors: (extensions: readonly ExtensionDescriptorSource[], options: ExtensionDescriptorOptions) => Promise<readonly CapabilityDescriptor[]>`
  Project a set of extensions under a single trusted allowlist, preserving order.

### `@nifrajs/coding-agent/rpc`

- **CodingAgentRpcServer** _(class)_ - `class CodingAgentRpcServer`
  Minimal loopback RPC surface for the CLI, Workbench, CI clients, and a future mobile companion. Turn output is SSE so clients do not need a WebSocket dependency; every event is still a versioned protocol event from the backend.
- **CodingAgentRpcServerHandle** _(interface)_ - `interface CodingAgentRpcServerHandle`
- **CodingAgentRpcServerOptions** _(interface)_ - `interface CodingAgentRpcServerOptions`

### `@nifrajs/coding-agent/verification`

- **ReviewExecutionErrorCode** _(type)_ - `type ReviewExecutionErrorCode = | "timeout" | "output-truncated" | "invalid-report" | "spawn-failed"`
- **ReviewExecutionResult** _(interface)_ - `interface ReviewExecutionResult`
- **ReviewOptions** _(interface)_ - `interface ReviewOptions`
- **VerificationOptions** _(interface)_ - `interface VerificationOptions`
- **VerificationRepairTask** _(interface)_ - `interface VerificationRepairTask`
- **VerificationResult** _(interface)_ - `interface VerificationResult`
- **createVerificationRepairTask** _(function)_ - `createVerificationRepairTask: (result: VerificationResult, cwd: string) => VerificationRepairTask | undefined`
  Turn a failed gate into a bounded, auditable repair task for the agent loop.
- **isSafeReviewDiff** _(function)_ - `isSafeReviewDiff: (value: unknown) => value is string`
  Validate the only repository selector exposed by the host review RPC.
- **isVerificationAvailable** _(function)_ - `isVerificationAvailable: (name: "check" | "assure" | "test", options: Pick<VerificationOptions, "cwd" | "command" | "env">) => boolean`
  Whether a gate's command can be found and run from `cwd`, without running the gate. `test` runs on the Bun this agent runs on, so it is always available unless `command` replaces it.
- **runNifraReview** _(function)_ - `runNifraReview: (options: ReviewOptions) => Promise<ReviewExecutionResult>`
  Run `nifra review --json` with the same bounded process discipline as the existing gates.
- **runNifraVerification** _(function)_ - `runNifraVerification: (name: "check" | "assure" | "test", options: VerificationOptions) => Promise<VerificationResult>`
  Run an existing Nifra gate without importing the large framework CLI into the agent runtime. `check` and `assure` are `nifra` commands; `test` is the project's own suite, run with `bun test` by the Bun this agent runs on.

## @nifrajs/content

### `@nifrajs/content`

- **BakedCollection** _(interface)_ - `interface BakedCollection<Frontmatter>`
  A content collection baked to plain data - fs-free, so it works at the **edge** (Workers request-time) where `defineCollection`'s `node:fs` reader can't run. Produce one at build/server time with `bakeCollection`, JSON-serialize + ship it in the bundle, then rehydrate with `fromBaked`.
- **BakedCollectionIndex** _(interface)_ - `interface BakedCollectionIndex<Frontmatter extends Record<string, unknown>, By extends ContentFieldKey<Frontmatter>>`
  JSON-safe index data. It contains no functions, Map, Set, filesystem handle, or request data.
- **BakedCollectionJoin** _(interface)_ - `interface BakedCollectionJoin<Left extends Record<string, unknown>, Right extends Record<string, unknown>, On extends SharedKey<Left, Right>, Cardinality extends JoinCardinality>`
  JSON-safe joined rows, ordered by the left index and then the right index.
- **BakedIndexBucket** _(interface)_ - `interface BakedIndexBucket`
  The JSON-safe lookup bucket stored in a baked index.
- **ContentFieldKey** _(type)_ - `type ContentFieldKey<Frontmatter extends Record<string, unknown>> = Extract< keyof Frontmatter, string >`
  A string frontmatter field name accepted by the index APIs.
- **Entry** _(interface)_ - `interface Entry<Frontmatter>`
  A parsed content entry: its slug, validated frontmatter, rendered HTML, and the raw Markdown body.
- **IndexOptions** _(interface)_ - `interface IndexOptions<Frontmatter extends Record<string, unknown>, By extends ContentFieldKey<Frontmatter>>`
- **IndexPage** _(interface)_ - `interface IndexPage<Frontmatter extends Record<string, unknown>>`
  One page from an indexed collection. `nextCursor` is absent on the final page.
- **IndexQueryOptions** _(interface)_ - `interface IndexQueryOptions<Frontmatter extends Record<string, unknown>>`
  A bounded, cursor-based index query. The cursor is opaque and tied to its filter + sort.
- **IndexRange** _(type)_ - `type IndexRange<Value>`
  Range operators are available for string and number fields only.
- **IndexRanges** _(type)_ - `type IndexRanges<Frontmatter extends Record<string, unknown>> = Partial<{ [K in ContentFieldKey<Frontmatter>]: IndexRange<Frontmatter[K]> }>`
  Typed range filters derived from the collection's frontmatter.
- **IndexSort** _(interface)_ - `interface IndexSort<Frontmatter extends Record<string, unknown>>`
  A declared sort order. Ties are always broken by slug, then source order.
- **IndexWhere** _(type)_ - `type IndexWhere<Frontmatter extends Record<string, unknown>> = Partial<{ [K in ContentFieldKey<Frontmatter>]: Frontmatter[K] }>`
  Field-equality filters. Arbitrary predicates are intentionally not part of baked indexes.
- **IndexedCollection** _(interface)_ - `interface IndexedCollection<Frontmatter extends Record<string, unknown>, By extends ContentFieldKey<Frontmatter>>`
  A build-time/runtime index over validated, baked entries.
- **IndexedJoin** _(interface)_ - `interface IndexedJoin<Left extends Record<string, unknown>, Right extends Record<string, unknown>, On extends SharedKey<Left, Right>, Cardinality extends JoinCardinality>`
  A deterministic cross-collection join. No database or network layer is involved.
- **InferSchema** _(type)_ - `type InferSchema<S> = S extends StandardSchemaV1<infer Output> ? Output : never`
  The validated output type of a schema.
- **JoinCardinality** _(type)_ - `type JoinCardinality = "one-to-many" | "one-to-one"`
- **JoinedRow** _(type)_ - `type JoinedRow<Left extends Record<string, unknown>, Right extends Record<string, unknown>, Cardinality extends JoinCardinality> = { readonly left: Entry<Left>; readonly right: Cardinality extends "one-to-one" ? Entry<R…`
- **ParseEntryOptions** _(interface)_ - `interface ParseEntryOptions<S extends StandardSchemaV1>`
- **SharedKey** _(type)_ - `type SharedKey<Left extends Record<string, unknown>, Right extends Record<string, unknown>> = { [K in ContentFieldKey<Left> & ContentFieldKey<Right>]: [Left[K]] extends [Right[K]] ? [Right[K]] extends [Left[K]] ? K : ne…`
  Keys whose frontmatter value types are identical on both sides of a join.
- **StandardSchemaV1** _(interface)_ - `interface StandardSchemaV1<Output = unknown>`
  Minimal [Standard Schema](https://standardschema.dev) shape - lets frontmatter validate against any compliant validator (`@nifrajs/schema`'s `t`, zod, valibot, …) without coupling `@nifrajs/content` to one.
- **StaticCollection** _(interface)_ - `interface StaticCollection<Frontmatter>`
  Read-only collection surface (`all()`/`get()`) - structurally compatible with `defineCollection`'s `Collection`, but with no filesystem access.
- **bakeCollection** _(function)_ - `bakeCollection: <Frontmatter>(collection: { all(): Promise<ReadonlyArray<Entry<Frontmatter>>>; }) => Promise<BakedCollection<Frontmatter>>`
  Bake a collection's entries to serializable data at build/server time. The collection does the filesystem read + validation (via `all()`); this just collects the already-parsed result so it can be JSON-serialized into the edge bundle. Pure - safe to import anywhere.
- **fromBaked** _(function)_ - `fromBaked: <Frontmatter>(baked: BakedCollection<Frontmatter>) => StaticCollection<Frontmatter>`
  Rehydrate a baked collection into a read-only `all()`/`get()` collection - fs-free, edge-safe. The entries were validated when baked (build output, trusted), so they're served as-is. `get` is O(1).
- **fromBakedIndex** _(function)_ - `fromBakedIndex: <Frontmatter extends Record<string, unknown>, By extends ContentFieldKey<Frontmatter>>(baked: BakedCollectionIndex<Frontmatter, By>) => IndexedCollection<Frontmatter, By>`
  Rehydrate a JSON-serialized index at the edge without filesystem access.
- **fromBakedJoin** _(function)_ - `fromBakedJoin: <Left extends Record<string, unknown>, Right extends Record<string, unknown>, On extends SharedKey<Left, Right>, Cardinality extends JoinCardinality>(baked: BakedCollectionJoin<Left, Right, On, Cardinalit…`
  Rehydrate a deterministic join artifact.
- **indexCollection** _(function)_ - `indexCollection: <Frontmatter extends Record<string, unknown>, By extends ContentFieldKey<Frontmatter>>(baked: BakedCollection<Frontmatter>, options: IndexOptions<Frontmatter, By>) => IndexedCollection<Frontmatter, By>`
  Build a deterministic typed index from already validated baked entries.
- **joinCollections** _(function)_ - `joinCollections: { <Left extends Record<string, unknown>, Right extends Record<string, unknown>, LeftBy extends ContentFieldKey<Left>, RightBy extends ContentFieldKey<Right>, On extends SharedKey<Left, Right>>(left: Ind…`
  Join two indexes on a real same-typed frontmatter key. Default cardinality is one-to-many.
- **parseEntry** _(function)_ - `parseEntry: <S extends StandardSchemaV1>(options: ParseEntryOptions<S>) => Promise<Entry<InferSchema<S>>>`
  Parse one content file: split + validate its frontmatter against `schema`, render its Markdown body to HTML. Throws a descriptive error (naming the slug + the issues) when the frontmatter is invalid - surface it at build/load time rather than shipping a malformed entry. Pure + edge-safe.
- **parseFrontmatter** _(function)_ - `parseFrontmatter: (raw: string) => { data: unknown; body: string; }`
  Split a raw content string into its (unvalidated) frontmatter data + the body. No frontmatter block ⇒ `data` is `{}` and `body` is the whole input.

### `@nifrajs/content/fs`

- **Collection** _(interface)_ - `interface Collection<Frontmatter>`
  A typed collection over a content directory.
- **CollectionConfig** _(interface)_ - `interface CollectionConfig<S extends StandardSchemaV1>`
- **defineCollection** _(function)_ - `defineCollection: <S extends StandardSchemaV1>(config: CollectionConfig<S>) => Collection<InferSchema<S>>`
  Define a content collection backed by a directory. `all()` discovers + parses every matching file; `get(slug)` loads one. Frontmatter is validated against `schema`, so entries are fully typed and a malformed file fails loudly. Reads the filesystem - use it at build time (SSG/prerender) or on a long…

### `@nifrajs/content/mdx`

- **MdxPluginOptions** _(interface)_ - `interface MdxPluginOptions`
- **mdxBunPlugin** _(function)_ - `mdxBunPlugin: (options?: MdxPluginOptions) => BunPlugin`
  Build a `Bun.build` plugin that loads `.mdx` files as compiled components. The compiled module's default export is the MDX content component; `.mdx` files may `import` and use components inline and `export const meta = …` like any route module.

## @nifrajs/core

### `@nifrajs/core`

- **AdmissionController** _(interface)_ - `interface AdmissionController`
  A capacity-admission gate. Decides, per request, whether the instance has capacity to run it now - bounding *concurrency*, which rate limits (frequency) and deadlines (duration) do not. Provide an implementation (see `@nifrajs/middleware`'s `createAdmissionController`) as {@link ServerOptions.admis…
- **AdmissionDecision** _(type)_ - `type AdmissionDecision = | { readonly admitted: true; release(): void } | { readonly admitted: false; readonly response: Response }`
  The outcome of a capacity-admission decision. `admitted` requests carry a `release` the server calls exactly once when the response is finalized; a shed request carries a ready `429` Response.
- **AnyServer** _(type)_ - `type AnyServer = Server<any, any, any>`
- **AuthHeaders** _(interface)_ - `interface AuthHeaders`
  The deliberately narrow header surface given to an authentication provider.
- **AuthMaybePromise** _(type)_ - `type AuthMaybePromise<T> = T | Promise<T>`
  A promise-or-value return used by authentication providers.
- **AuthenticationFailure** _(interface)_ - `interface AuthenticationFailure`
- **AuthenticationFailureReason** _(type)_ - `type AuthenticationFailureReason = "unauthenticated" | "forbidden" | "unavailable"`
- **AuthenticationInput** _(interface)_ - `interface AuthenticationInput<Env = unknown>`
  The authentication trust boundary. A stage runs before input validation, so everything here is untrusted: route parameters and the query select an identity policy or carry a credential, and stay unvalidated strings until the route's own validation completes.
- **AuthenticationResult** _(type)_ - `type AuthenticationResult<Principal> = | AuthenticationSuccess<Principal> | AuthenticationFailure`
- **AuthenticationStage** _(interface)_ - `interface AuthenticationStage<Principal = unknown, Env = unknown>`
  A dedicated authentication stage. Stages are captured by route scope at registration time and execute before input validation on required protected routes.
- **AuthenticationSuccess** _(interface)_ - `interface AuthenticationSuccess<Principal>`
- **Context** _(interface)_ - `interface Context<Path extends string = string, S extends RouteSchema = RouteSchema>`
  Handler context. `params` are inferred from the path; `body` and `query` are the validated outputs of their schemas when declared (else `undefined` / raw `URLSearchParams`).
- **ContextPlugin** _(type)_ - `type ContextPlugin<D extends object> = (<R extends Registry, Ctx>( app: Server<R, Ctx>, ) => Server<R, Ctx & D>) & { readonly pluginName?: string }`
  A named plugin built with `defineContextPlugin`: it adds the context `D` to every handler downstream while threading the caller's route registry and existing context UNCHANGED. This is the type `definePlugin` cannot express - `definePlugin` infers its parameter from an untyped `(app) => ...` arrow,…
- **CookieOptions** _(interface)_ - `interface CookieOptions`
  Attributes for a `Set-Cookie`. `expires` is a `Date`; `maxAge` is in **seconds**.
- **CookieSecret** _(type)_ - `type CookieSecret = string | readonly string[]`
  A signing secret, or a rotation list of them. With a list, **the first secret signs** and verification accepts **any** entry - so rotation is: prepend the new secret, keep the old one until every cookie signed by it has expired, then drop it. An empty list throws.
- **DeclaredMountRoute** _(interface)_ - `interface DeclaredMountRoute`
  One route an opaque mount serves, as the app states it.
- **DefinePluginResult** _(type)_ - `type DefinePluginResult<In extends PluginHost, Out extends PluginHost> = ServerTypeUnpinned<In> extends true ? PluginTypeCollapsed : NifraPlugin<In, Out>`
- **DurableObjectNamespaceLike** _(interface)_ - `interface DurableObjectNamespaceLike`
  Structural view of a Cloudflare Durable Object namespace binding - keeps `@cloudflare/workers-types` out of `@nifrajs/core`. The real `DurableObjectNamespace` satisfies it.
- **ExecutionContext** _(interface)_ - `interface ExecutionContext`
  A Cloudflare Workers-style execution context (the `fetch` 3rd arg). Structural - only `waitUntil` is used; declared here so `@nifrajs/core` needs no Workers type dependency.
- **FRAMEWORK_NAME** _(const)_ - `FRAMEWORK_NAME: "Nifra"`
  Shared brand for user-facing errors.
- **FetchApp** _(interface)_ - `interface FetchApp<Env = unknown>`
- **FrameworkError** _(class)_ - `class FrameworkError`
  A framework failure with a stable code for programmatic handling.
- **FrameworkName** _(type)_ - `type FrameworkName = typeof FRAMEWORK_NAME`
  The literal brand used in framework diagnostics.
- **Handler** _(type)_ - `type Handler<Path extends string, S extends RouteSchema = RouteSchema, Ctx = EmptyContext> = (ctx: Context<Path, S> & Ctx) => MaybePromise<ResponseOf<S>>`
- **IdentityPlugin** _(type)_ - `type IdentityPlugin<AddedHookOutput = never> = (<R extends Registry, Ctx, HookOutput>( app: Server<R, Ctx, HookOutput>, ) => Server<R, Ctx, HookOutput | AddedHookOutput>) & { readonly pluginName?: string }`
  A named type-identity plugin built with `defineIdentityPlugin`. It returns the same concrete server type it receives, preserving the caller's typed registry and context across `.use()` while still allowing the plugin to register runtime hooks or handlers.
- **InferInput** _(type)_ - `type InferInput<Schema extends StandardSchemaV1> = NonNullable< Schema["~standard"]["types"] >["input"]`
  Extract the accepted input type.
- **InferOutput** _(type)_ - `type InferOutput<Schema extends StandardSchemaV1> = NonNullable< Schema["~standard"]["types"] >["output"]`
  Extract the validated output type.
- **JoinRoutePath** _(type)_ - `` type JoinRoutePath<Prefix extends string, Path extends string> = Path extends "/" ? Prefix : `${Prefix}${Path}` ``
  Join a group prefix and a route path the way `Server.group` does at runtime: a group's `/` route serves the prefix itself (no trailing slash), every other path is appended verbatim.
- **LambdaEvent** _(type)_ - `type LambdaEvent = LambdaV2Event | LambdaV1Event`
- **LambdaHandler** _(type)_ - `type LambdaHandler = (event: LambdaEvent, context?: unknown) => Promise<LambdaResponse>`
- **LambdaResponse** _(type)_ - `type LambdaResponse = PlatformResponse`
- **LambdaV1Event** _(interface)_ - `interface LambdaV1Event`
- **LambdaV2Event** _(interface)_ - `interface LambdaV2Event`
- **ListenTlsOptions** _(interface)_ - `interface ListenTlsOptions`
  TLS for `listen()`: serve HTTPS from Bun itself, with no proxy in front. `cert` and `key` are PEM, as text or as the file's bytes (`readFileSync("cert.pem")`); `passphrase` unlocks an encrypted key.
- **LogFields** _(type)_ - `type LogFields = Record<string, unknown>`
  Structured, redacting logger. The framework logs through this interface so secrets/PII are scrubbed once, centrally (per the project's logging rule), not at each call site. Bring your own by passing `logger` to `server()`.
- **Logger** _(interface)_ - `interface Logger`
- **METHODS** _(const)_ - `METHODS: readonly ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS", "QUERY"]`
  The standard HTTP methods: the ones the typed registry and the typed client know. Each has a server builder except `QUERY` (RFC 9110's safe, idempotent read with a body), which `method()` registers.
- **McpPromptDescriptor** _(interface)_ - `interface McpPromptDescriptor`
  An app-declared MCP prompt - a reusable prompt template an agent can fetch through `nifra mcp`.
- **McpResourceDescriptor** _(interface)_ - `interface McpResourceDescriptor`
  An app-declared MCP resource - read-only data an agent can fetch through `nifra mcp`.
- **Method** _(type)_ - `type Method = (typeof METHODS)[number]`
  A built-in router method.
- **Middleware** _(type)_ - `type Middleware = WebMiddleware<Context>`
  A bundle of lifecycle hooks applied together via {@link Server.use} - the unit `@nifrajs/middleware` ships (cors, security headers, rate-limit). Every hook is optional and wired to its lifecycle point; the hooks of several bundles run in the order the bundles were applied. Middleware carrying a por…
- **MountFetchOptions** _(interface)_ - `interface MountFetchOptions`
  Options for a legacy fetch-handler mount.
- **MountOptions** _(interface)_ - `interface MountOptions<Env = unknown>`
  Options for a first-class composed mount.
- **MountableApp** _(interface)_ - `interface MountableApp<Env = unknown>`
  A fetch app that may also participate in adapter-owned WebSocket upgrades when mounted.
- **NetlifyEvent** _(interface)_ - `interface NetlifyEvent`
- **NetlifyHandler** _(type)_ - `type NetlifyHandler = (event: NetlifyEvent) => Promise<PlatformResponse>`
- **NifraFeatureVersion** _(type)_ - `type NifraFeatureVersion = FeatureVersionOf<Version>`
- **NifraPlugin** _(type)_ - `type NifraPlugin<In extends PluginHost = AnyServer, Out extends PluginHost = In> = (( app: In, ) => Out) & { readonly pluginName?: string }`
  A nifra **plugin**: a function that augments an app - calling `use`/`derive`/`decorate` and/or registering routes - and returns it. Because `derive`/`decorate` are type-threaded, an **inline** `app.use((a) => a.derive(...).decorate(...))` carries the added context to handlers defined after it (the …
- **NifraWebSocket** _(interface)_ - `interface NifraWebSocket<Data = unknown>`
  The portable socket handed to WS lifecycle callbacks. Each adapter wraps its native socket.
- **NodeRequestContext** _(interface)_ - `interface NodeRequestContext`
  Allocation-light request view used by portable and Node-native header middleware.
- **NodeRequestHook** _(type)_ - `type NodeRequestHook = ( request: NodeRequestContext, platform?: Platform, ) => MaybePromise<Response | undefined>`
  Native equivalent of a paired `onRequest` hook. It may short-circuit, but cannot rewrite a request.
- **NodeResponseBodyHook** _(type)_ - `type NodeResponseBodyHook = ( body: string | Uint8Array, response: NodeResponseContext, req: NodeRequestContext, status: number, ) => MaybePromise<string | Uint8Array | ResponseBodyReplacement | undefined>`
  Native equivalent of a paired `onResponseBody` hook.
- **NodeResponseContext** _(interface)_ - `interface NodeResponseContext`
  Response view used by Node-direct middleware.
- **NodeResponseHook** _(type)_ - `type NodeResponseHook = ( response: NodeResponseContext, req: NodeRequestContext, ) => MaybePromise<void>`
  Native equivalent of a paired `onResponse` hook. It must preserve the Web hook's header semantics.
- **NodeServeOutcome** _(type)_ - `type NodeServeOutcome`
  What {@link Server.resolveNode} returns: either a plain-data render the `@nifrajs/node` adapter writes to the socket directly (`kind: "json"` - status + headers + cookies + a pre-stringified body, **no** undici `Response` built or drained), a marked buffered response body (`kind: "body"` - e.g.
- **OnRequestResult** _(type)_ - `type OnRequestResult = Response | ResponseResult | Request | undefined`
- **OpaqueMountDeclaration** _(interface)_ - `interface OpaqueMountDeclaration`
  An opaque mount's reason plus the routes it serves. Assurance lists those routes as declared, not analyzed: their capabilities are the mount's word, checked against the policy but never proven.
- **Params** _(type)_ - `type Params<Path extends string>`
  The params a handler for `Path` reads. A parameter in a trailing optional run is optional, since the one handler serves the path with and without it: `/users/:id?` → `{ id?: string }`.
- **PlainRender** _(interface)_ - `interface PlainRender`
  A JSON response represented as plain data until the selected adapter writes it.
- **Platform** _(interface)_ - `interface Platform<Env = unknown>`
  Runtime bindings and request lifetime supplied by a platform adapter.
- **PlatformResponse** _(interface)_ - `interface PlatformResponse`
- **PluginTypeCollapsed** _(interface)_ - `interface PluginTypeCollapsed`
  What `definePlugin` returns when its `apply` argument never pinned the input server type - the `definePlugin("x", (app) => ...)` arrow, where `app` falls back to `AnyServer`.
- **PrefixRegistry** _(type)_ - `type PrefixRegistry<Prefix extends string, R extends Registry> = { [Path in keyof R & string as JoinRoutePath<Prefix, Path>]: R[Path] }`
  Re-key a registry under a static path prefix. Route info (params, schemas, responses) is carried unchanged: a prefix is static text, so it adds no params and cannot change any route's contract.
- **Prettify** _(type)_ - `type Prettify<T> = { [K in keyof T]: T[K] } & {}`
  Flattens an intersection into a single object type for readable hovers.
- **PromptArgument** _(interface)_ - `interface PromptArgument`
  One declared argument of an MCP prompt, surfaced in `prompts/list`.
- **PromptMessage** _(interface)_ - `interface PromptMessage`
  A message in an MCP prompt's rendered output (see {@link Server.prompt}).
- **ROUTE_PATTERN_OVERLAP_MAX_STATES** _(const)_ - `ROUTE_PATTERN_OVERLAP_MAX_STATES: 100000`
  Hard budget for the offline route-language intersection. Never use this on the request path.
- **RedactOptions** _(interface)_ - `interface RedactOptions`
  Tunes redaction. Key-name redaction always runs. - `keyParts` - extra case-insensitive key fragments, added to the built-in denylist. - `valuePatterns` - regexes matched against string **values** *and* the log message; each match is replaced with the placeholder. This is the value-scanning hook for…
- **Registry** _(type)_ - `type Registry = Record<string, Record<string, RouteInfo>>`
  The accumulated, type-level map of every route on a Server: path → method → RouteInfo.
- **RequestLocal** _(interface)_ - `interface RequestLocal<T>`
  One request-local slot from {@link requestLocal}.
- **RequestPath** _(type)_ - `type RequestPath<Path extends string> = string extends Path ? string : RoutePaths<Path> extends infer Form extends string ? Form extends unknown ? PathText<Form> : never : never`
  The text of a request a route path serves, as a template: `/users/:id` → `` `/users/${string}` ``, `/files/:name.json` → `` `/files/${string}.json` ``, `/files/*path` → `` `/files/${string}` ``. Literal text is kept, so a value has to carry it. A constraint is not checked - `/users/:id{[0-9]+}` is …
- **ResponseBodyHook** _(type)_ - `type ResponseBodyHook = ( body: string | Uint8Array, headers: ResponseHeadersView, req: NodeRequestContext, status: number, ) => MaybePromise<string | Uint8Array | ResponseBodyReplacement | undefined>`
  A portable post-serialization body hook.
- **ResponseBodyReplacement** _(interface)_ - `interface ResponseBodyReplacement`
  A body hook's structured replacement: new bytes (or `null` to drop the body) and/or a status.
- **ResponseControls** _(interface)_ - `interface ResponseControls`
  Mutable response controls a handler may write to before returning.
- **ResponseFinalization** _(interface)_ - `interface ResponseFinalization`
  The terminal response-pipeline outcome observed after every transforming `onResponse` hook.
- **ResponseHeadersHook** _(type)_ - `type ResponseHeadersHook = ( headers: ResponseHeadersView, req: NodeRequestContext, status: number, ) => MaybePromise<void>`
  A portable header-only response hook.
- **ResponseHeadersView** _(interface)_ - `interface ResponseHeadersView`
  The mutable, case-insensitive header surface a portable {@link ResponseHeadersHook} writes through.
- **ResponseMapFor** _(type)_ - `type ResponseMapFor<S extends RouteSchema, Output> = ResponseMap<S, Output>`
  Public type seam for build-time consumers that need the complete route response map.
- **ResponseResult** _(interface)_ - `interface ResponseResult`
  A renderable response with optional plain data for direct writers.
- **RouteConfigError** _(class)_ - `class RouteConfigError`
  A route that cannot be registered because its declaration conflicts with the route grammar or table.
- **RouteConfigErrorCode** _(type)_ - `type RouteConfigErrorCode`
  Stable codes for boot-time (L2) route configuration failures.
- **RouteDescriptor** _(interface)_ - `interface RouteDescriptor`
  A registered route's public descriptor - method, path, and input schemas. The router trie discards the original patterns, so this flat list is what lets tools (e.g. `toOpenAPI`) enumerate routes after registration.
- **RouteInfo** _(interface)_ - `interface RouteInfo`
  One route's input/output shape as the **client** will consume it. `query`/`body` are `never` when the route declares no schema for them, so the client can detect "this route takes no body" via `[body] extends [never]`. `output` is the handler's raw return type (the client applies `Jsonify` when rea…
- **RouteInfoFor** _(type)_ - `type RouteInfoFor<Path extends string, S extends RouteSchema, Output, HookOutput = never>`
  Build a {@link RouteInfo} from a route's path, schema, and handler output type.
- **RouteMethod** _(type)_ - `type RouteMethod = Method | (string & {})`
  A built-in or application-defined route method.
- **RoutePatternOverlapLimitError** _(class)_ - `class RoutePatternOverlapLimitError`
- **RouteSchema** _(interface)_ - `interface RouteSchema`
  Per-route input schemas. Each is any Standard Schema (zod/valibot/arktype/…).
- **Router** _(class)_ - `class Router<T>`
  Match registered routes by method and encoded path using a segment trie.
- **RouterMatch** _(type)_ - `type RouterMatch<T>`
  A method-specific route match or the reason dispatch must continue.
- **RunningServer** _(interface)_ - `interface RunningServer`
  The handle `listen()` returns - the slice of Bun's server nifra holds and exposes. Declared explicitly (rather than `ReturnType<typeof Bun.serve>`) so the public type surface doesn't leak the ambient `Bun` global into consumers' `.d.ts` resolution.
- **SSEContext** _(interface)_ - `interface SSEContext`
  Minimal context shape `sse` needs - the live request, for its client-disconnect signal.
- **SSEInit** _(interface)_ - `interface SSEInit`
- **SSEMessage** _(interface)_ - `interface SSEMessage`
  One SSE frame. Every field is optional; `data` may be multi-line (emitted as multiple `data:` lines).
- **SSEStream** _(interface)_ - `interface SSEStream`
  The stream handed to the `run` callback.
- **ScheduledController** _(interface)_ - `interface ScheduledController`
  A Cloudflare Workers-style scheduled (cron) controller. Structural - no Workers type dependency.
- **ScheduledHandler** _(type)_ - `type ScheduledHandler<Env = unknown> = ( controller: ScheduledController, context: { readonly env: Env; waitUntil(promise: Promise<unknown>): void }, ) => MaybePromise<void>`
  A nifra cron handler: the platform controller + the same typed `env`/`waitUntil` nifra threads into request handlers. Schedule background work with `waitUntil` so it outlives the trigger.
- **Server** _(class)_ - `class Server<R extends Registry = EmptyRegistry, Ctx = EmptyContext, HookOutput = never>`
- **ServerOptions** _(interface)_ - `interface ServerOptions`
- **StandardIssue** _(interface)_ - `interface StandardIssue`
  A validation issue with an optional path through the input.
- **StandardResult** _(type)_ - `type StandardResult<Output> = StandardSuccess<Output> | StandardFailure`
  Describe a validated value or a collection of issues.
- **StandardSchemaV1** _(interface)_ - `interface StandardSchemaV1<Input = unknown, Output = Input>`
  Standard Schema v1 validator contract (standardschema.dev, MIT).
- **StandardTypes** _(interface)_ - `interface StandardTypes<Input = unknown, Output = Input>`
  Associate schema input and output types.
- **StandardWebSocket** _(interface)_ - `interface StandardWebSocket`
  A server socket provided by the host runtime.
- **StatusResponse** _(interface)_ - `interface StatusResponse<Code extends number = number, Body = unknown>`
  A status-bearing response whose code and body remain visible to TypeScript.
- **ToolAnnotations** _(interface)_ - `interface ToolAnnotations`
  MCP tool safety hints, surfaced in `tools/list`, that tell an agent how risky a `.tool()` call is - so it can decide whether to auto-invoke or confirm first. All optional; an omitted hint means "unknown". Mirrors the MCP spec's tool `annotations`.
- **TopicAdapter** _(interface)_ - `interface TopicAdapter`
  Per-server topic membership and broadcast adapter. The default {@link TopicRegistry} keeps sockets in this process; a custom adapter can bridge those operations to a shared fan-out service. The membership methods are synchronous because socket callbacks are synchronous; `publish` may be asynchronou…
- **TypedSSEStream** _(interface)_ - `interface TypedSSEStream<Event>`
  The stream handed to an `app.sse()` handler: `send` takes the route's TYPED event payload and serializes it (JSON) into the SSE `data:` field - the compile-time half of the `sse` contract.
- **UrlParts** _(interface)_ - `interface UrlParts`
  The encoded path and search string, excluding the fragment.
- **VERSION** _(const)_ - `VERSION: "5.20.0"`
- **ValidationOutcome** _(type)_ - `type ValidationOutcome<Output> = | { readonly ok: true; readonly value: Output } | { readonly ok: false; readonly issues: ReadonlyArray<StandardIssue> }`
  Discriminate validated values from issues.
- **VercelHandler** _(type)_ - `type VercelHandler = (request: Request) => MaybePromise<Response>`
- **Version** _(type)_ - `type Version = typeof VERSION`
- **WebSocketContext** _(interface)_ - `interface WebSocketContext<Env = unknown>`
  The request-context subset the `upgrade()` guard sees - the same lazy accessors a route handler's `c` has (cookies/headers/env are read straight off the upgrade request). Structurally a slice of the core `RawContext`, so the real context object satisfies it.
- **WebSocketData** _(type)_ - `type WebSocketData = NifraWsData`
  A received frame, normalized across runtimes: text → `string`, binary → `Uint8Array`.
- **WebSocketHandler** _(interface)_ - `interface WebSocketHandler<Data = unknown, Env = unknown, Schema extends StandardSchemaV1 | undefined = undefined, Send extends StandardSchemaV1 | undefined = undefined, Extra = unknown>`
  A WebSocket route's lifecycle. All callbacks optional; only `message` is needed for an echo.
- **WebSocketUpgradeOutcome** _(type)_ - `type WebSocketUpgradeOutcome`
  The outcome of `app.resolveWebSocketUpgrade(req)` - for serving adapters: - `pass` - not a WS upgrade for a registered WS route; handle as a normal HTTP request. - `reject` - a WS route matched but `upgrade()` rejected (or the path was malformed); return `response`. - `upgrade` - perform the runtim…
- **authenticated** _(function)_ - `authenticated: <Principal>(principal: Principal) => AuthenticationSuccess<Principal>`
- **beforeHandler** _(function)_ - `beforeHandler: <H extends (context: Context) => unknown>(hook: H) => H`
  Mark a `beforeHandle` hook to run just before the handler: a guard registered after it in the same scope still goes ahead of it, so it only sees requests every guard admitted. A hook that answers from stored state (an idempotency replay) needs this, or it would answer ahead of a later guard.
- **carryRequestLocals** _(function)_ - `carryRequestLocals: (from: Request, to: Request) => void`
  Preserve the request scope when an adapter replaces a request.
- **commonSecretPatterns** _(const)_ - `commonSecretPatterns: readonly RegExp[]`
  A conservative, high-signal set of patterns for {@link RedactOptions.valuePatterns}. Covers bearer tokens, JWTs, emails, and a few well-known key formats (Stripe, GitHub, AWS access-key ids). Chosen to minimize false positives; add your own (e.g. internal id formats) as needed. Every pattern is glo…
- **cookieNamePrefix** _(function)_ - `cookieNamePrefix: (name: string) => "secure" | "host" | undefined`
  RFC 6265bis cookie-name prefix, matched **case-insensitively** the way browsers match it - `__secure-x` triggers the same enforcement as `__Secure-x`. `undefined` for unprefixed names. Writers (set AND delete) must satisfy the prefix contract or the user agent silently discards the whole `Set-Cooki…
- **defineContextPlugin** _(function)_ - `defineContextPlugin: <D extends object>(name: string, apply: <R extends Registry, Ctx>(app: Server<R, Ctx>) => Server<R, Ctx & D>) => ContextPlugin<D>`
  Define a named plugin that **adds typed context and nothing else** - the `derive` case - without collapsing the caller's types. `use` instantiates the generic signature against the concrete receiver, so `R` and `Ctx` come back unchanged with `D` intersected onto the context.
- **defineIdentityPlugin** _(function)_ - `defineIdentityPlugin: <AddedHookOutput = never>(name: string, apply: <S extends AnyServer>(app: S) => S | AnyServer) => IdentityPlugin<AddedHookOutput>`
  Define a type-**identity** plugin: it registers routes/hooks as a side effect but returns the app with its `Registry` + `Context` UNCHANGED. Use this (not `definePlugin`) for any plugin that doesn't add context types - e.g. one mounting an auth handler. It threads the caller's *concrete* server typ…
- **definePlugin** _(function)_ - `definePlugin: <In extends PluginHost = AnyServer, Out extends PluginHost = In, Apply extends (app: In) => Out = (app: In) => Out>(name: string, apply: Apply & ((app: In) => Out)) => Apply extends <Host extends PluginHos…`
- **defineRouterPlugin** _(const)_ - `defineRouterPlugin: <AddedHookOutput = never>(name: string, apply: <S extends AnyServer>(app: S) => S | AnyServer) => IdentityPlugin<AddedHookOutput>`
  Alias of `defineIdentityPlugin` with a name that says what it's FOR: a plugin that **mounts routes/hooks but adds no context type** (an auth router, an audit logger). Use this - not `definePlugin` - for any such plugin, or the typed client silently collapses to `any`. The "identity" in `defineIdent…
- **echoParam** _(function)_ - `echoParam: (path: string) => (context: { readonly params: Readonly<Record<string, string>>; readonly req: Request; }) => Response`
  Answer 200 with the route's final path parameter as plain text, exactly as the request spelled it: percent-escapes are left in, not decoded. Pass the route's own path:
- **hasDuplicateCookie** _(function)_ - `hasDuplicateCookie: (header: string | null | undefined, targetName: string) => boolean`
  True when a raw Cookie header contains the same exact cookie name more than once.
- **isAuthenticatedRequest** _(function)_ - `isAuthenticatedRequest: (request: Request) => boolean`
  Whether `request` passed an authentication stage or was marked with {@link markAuthenticatedRequest}. The server records the request object its response hooks receive, including one an `onRequest` hook replaced.
- **isSameOriginForm** _(function)_ - `isSameOriginForm: (origin: string | null, secFetchSite: string | null, request: { readonly url: string; }) => boolean`
  Check a browser form's origin and Fetch Metadata, including opaque origins.
- **isSameOriginPath** _(function)_ - `isSameOriginPath: (value: string) => boolean`
  Accept absolute paths that stay on the same origin after browser normalization.
- **isSameOriginRequest** _(function)_ - `isSameOriginRequest: (origin: string, request: { readonly url: string; }) => boolean`
  Compare hosts and allow TLS termination by an upstream proxy.
- **jsonLogger** _(function)_ - `jsonLogger: (write?: (line: string) => void, options?: RedactOptions) => Logger`
  The default logger: one redacted JSON object per line. `write` is injectable for tests or alternative sinks (defaults to stderr). `commonSecretPatterns` scrubs values and the log message by default. Pass `valuePatterns` to replace those patterns. Framework keys (`level`, `message`, `time`) always w…
- **markAuthenticatedRequest** _(function)_ - `markAuthenticatedRequest: (request: Request) => void`
  Record that `request` carries a verified credential, so a response-side store keyed without it - a response cache, an idempotency replay - treats the response as personalized whichever header carried the credential. The server records every request an authentication stage accepts; call this from an…
- **parseCookies** _(function)_ - `parseCookies: (header: string | null | undefined) => Record<string, string>`
  Parse a request `Cookie` header into a name→value map (values URL-decoded). Unparseable pairs are skipped rather than throwing - a junk `Cookie` header shouldn't fail the request.
- **pathnameOf** _(function)_ - `pathnameOf: (url: string) => string`
  Extract only the path for routing or logging.
- **redactLogFields** _(function)_ - `redactLogFields: (fields: LogFields, options?: RedactOptions) => LogFields`
  Deep-copy `fields`, replacing values under sensitive keys with the placeholder; cycle-safe. With `options.valuePatterns`, also scans string values for those patterns (opt-in). Without options, this is pure key-name redaction (the long-standing default).
- **rejected** _(function)_ - `rejected: (reason?: AuthenticationFailureReason, response?: Response | ResponseResult) => AuthenticationFailure`
- **replacedRequestOf** _(function)_ - `replacedRequestOf: (request: Request) => Request | undefined`
  The request an `onRequest` hook returned this one in place of, or `undefined` for the request the exchange began with. Response hooks receive the request the route ran with, so a middleware that keyed state on the request its `onRequest` saw walks back from there to find it.
- **requestLocal** _(function)_ - `requestLocal: <T>() => RequestLocal<T>`
  Create a typed slot shared by related request copies.
- **routePatternOverlap** _(function)_ - `routePatternOverlap: (left: string, right: string) => string | undefined`
  Return a deterministic path accepted by both patterns, or `undefined` when their path languages are disjoint. A pattern ending in optional params is every concrete path it serves, so `/users/:id?` overlaps `/users` as well as `/users/me`.
- **routeTemplateOf** _(function)_ - `routeTemplateOf: (app: { routes(): ReadonlyArray<RouteDescriptor>; }) => (method: string, path: string) => string | undefined`
  A request's matched route template (`/users/:id`, never `/users/42`), or `undefined` when no route serves it. The matcher is built on first use: by serving time every route is registered, so `app.routes()` is complete, where building it when a plugin is applied would miss later routes.
- **serializeCookie** _(function)_ - `serializeCookie: (name: string, value: string, options?: CookieOptions) => string`
  Serialize a `Set-Cookie` header value. Pure - applies **no** security defaults (the caller, e.g. `c.set.cookie`, layers `HttpOnly`/`Secure`/`SameSite` on). Throws on an invalid cookie name, a header-injecting `Path`/`Domain`, a non-integer `maxAge`, a `__Secure-`/`__Host-` name whose attributes vio…
- **server** _(function)_ - `server: <Env = unknown>(options?: ServerOptions) => Server<EmptyRegistry, { readonly env: Env; }>`
  Create a new `Server`. Pass an `Env` to type the platform bindings - `server<Env>()` makes `c.env: Env` in every handler + middleware, and types the `env` argument of `app.fetch` / `toFetchHandler`. Omit it and `c.env` is `unknown` (validate/cast before use).
- **sharedResponseCacheBypass** _(const)_ - `sharedResponseCacheBypass: RequestLocal<(request: Request) => boolean>`
  Early request policy for the shared response cache. The ISR cache applies its own route policy.
- **signCookie** _(function)_ - `signCookie: (name: string, value: string, secret: CookieSecret) => Promise<string>`
  Sign a cookie value for the cookie `name` → `value.signature`. The signature covers the name, so a value signed for one cookie does not verify as another that shares the secret. Verify with {@link unsignCookie}; {@link signValue} signatures are not interchangeable with these.
- **signValue** _(function)_ - `signValue: (value: string, secret: CookieSecret) => Promise<string>`
  Append an HMAC-SHA256 signature to a value → `value.signature` (base64url). With a {@link CookieSecret} rotation list, signs with the first secret. The signature covers the value alone; for a cookie use {@link signCookie}, which also covers the cookie name.
- **silentLogger** _(const)_ - `silentLogger: Logger`
  Discards everything - for tests, or when log output is handled elsewhere.
- **staticResponse** _(function)_ - `staticResponse: (init?: ResponseInit) => () => Response`
  Declare a bodyless response with fixed status and headers. Caller-supplied Content-Length and Transfer-Encoding are rejected.
- **status** _(function)_ - `status: { <const Code extends number>(code: Code, body?: undefined, init?: { readonly headers?: Readonly<Record<string, string>>; }): StatusResponse<Code, undefined>; <const Code extends number, const Body>(code: Code, …`
  Return an HTTP result that retains the status literal and body type for the client.
- **toFetchHandler** _(function)_ - `toFetchHandler: <Env = unknown>(app: { fetch(request: Request, platform?: Platform<Env>): MaybePromise<Response>; resolveWebSocketUpgrade?(request: Request, platform?: Platform<Env>): MaybePromise<WebSocketUpgradeOutcom…`
  Forward the platform bindings and installed WebSocket runtime to the shared adapter.
- **toLambdaHandler** _(function)_ - `toLambdaHandler: <Env = unknown>(app: FetchApp<Env>) => LambdaHandler`
  Adapt API Gateway HTTP API (v2) and REST API (v1) events to a Web-standard app.
- **toNetlifyHandler** _(function)_ - `toNetlifyHandler: <Env = unknown>(app: FetchApp<Env>) => NetlifyHandler`
  Adapt a Web-standard app to a Netlify Functions event handler.
- **toVercelHandler** _(function)_ - `toVercelHandler: <Env = unknown>(app: FetchApp<Env>) => VercelHandler`
  Adapt a Web-standard app to a Vercel Edge Function default export.
- **unsignCookie** _(function)_ - `unsignCookie: (name: string, signed: string, secret: CookieSecret) => Promise<string | null>`
  Verify a {@link signCookie} result read from the cookie `name` and return the value, or `null` if the signature is missing, malformed, signed for another name, or doesn't match. Secret rotation and constant-time verification behave as in {@link unsignValue}.
- **unsignValue** _(function)_ - `unsignValue: (signed: string, secret: CookieSecret) => Promise<string | null>`
  Verify a `value.signature` produced by {@link signValue} and return the value, or `null` if the signature is missing, malformed, or doesn't match. Verification is **constant-time** (`crypto.subtle.verify`), so a wrong signature can't be discovered byte-by-byte via timing.
- **urlPartsOf** _(function)_ - `urlPartsOf: (url: string) => UrlParts`
  Split a normalized request URL without constructing a URL object.
- **varyOn** _(function)_ - `varyOn: (value: string | null, names: readonly string[]) => string`
  Add missing Vary fields without changing an existing wildcard.
- **writableResponse** _(function)_ - `writableResponse: (response: Response, request?: Request) => Response`
  Reuse a response only when the current request can safely change its headers.

### `@nifrajs/core/assurance`

- **AppliedInvariantSetup** _(interface)_ - `interface AppliedInvariantSetup`
  One L4 run's options once `invariants.setup` has provisioned its target.
- **AssuranceAttachment** _(type)_ - `type AssuranceAttachment = Omit<AssuranceDeclaration, "scope" | "provenance"> & { readonly scope?: AssuranceScope }`
  Evidence published from OUTSIDE the plugin chain - a deployment shell, a mount site, the call that hands the app to `serve`. `scope` defaults to `global` (retroactive, app-wide) because the shell runs after every route is registered, and `provenance` is always stamped `declared`: nifra did not inst…
- **AssuranceConfig** _(interface)_ - `interface AssuranceConfig`
  Select the policies and evidence used by the assurance checks.
- **AssuranceDeclaration** _(interface)_ - `interface AssuranceDeclaration`
  Metadata installed on a middleware/plugin by {@link withRouteAssurance}.
- **AssuranceEvaluationOptions** _(interface)_ - `interface AssuranceEvaluationOptions`
  Extra inputs an assurance evaluation needs beyond the routes themselves.
- **AssuranceEvidence** _(interface)_ - `interface AssuranceEvidence`
  Reflection-safe proof that a named enforcement module covered a route.
- **AssuranceFinding** _(interface)_ - `interface AssuranceFinding`
  Explain an unmet assurance requirement.
- **AssuranceFindingCode** _(type)_ - `type AssuranceFindingCode = | "no-routes" | "unclassified-route" | "missing-evidence" | "forbidden-evidence" | "classified-no-evidence"`
  Identify the class of an assurance finding.
- **AssurancePolicy** _(interface)_ - `interface AssurancePolicy`
  Group assurance rules and defaults for an application.
- **AssuranceReport** _(interface)_ - `interface AssuranceReport`
  Summarize route coverage and assurance findings.
- **AssuranceRouteSelector** _(interface)_ - `interface AssuranceRouteSelector`
  Select routes by their request and policy metadata.
- **AssuranceRule** _(interface)_ - `interface AssuranceRule`
  Bind an assurance selector to required evidence.
- **AssuranceRulePack** _(interface)_ - `interface AssuranceRulePack`
  Application-supplied verification rules. The CLI validates the executable rule shape at runtime.
- **AssuranceScope** _(type)_ - `type AssuranceScope = "global" | "subsequent" | "plugin"`
  Where enforcement evidence follows Nifra's route-registration semantics.
- **AssuranceSizeBudget** _(interface)_ - `interface AssuranceSizeBudget`
  Bound the size of assurance inputs.
- **AssuredRoute** _(interface)_ - `interface AssuredRoute`
  Pair a route with its matching rule and evidence.
- **ContractAuthContext** _(type)_ - `type ContractAuthContext = "authenticated" | "unauthenticated"`
  Specify the credentials available to a contract case.
- **ContractCaseContext** _(interface)_ - `interface ContractCaseContext`
  Stable context passed to request/rejection hooks. It contains no request payloads or secrets.
- **ContractCaseKind** _(type)_ - `type ContractCaseKind = "input-rejection" | "response-conformance"`
  Distinguish rejected input from response conformance checks.
- **ContractExpectedResponse** _(interface)_ - `interface ContractExpectedResponse`
  Describe the expected response to a contract probe.
- **ContractTarget** _(type)_ - `type ContractTarget = "headers" | "cookies" | "params" | "body" | "query" | "response"`
  Identify the part of a request exercised by a case.
- **ContractWitness** _(interface)_ - `interface ContractWitness`
  A known-good request. Missing body/query values are synthesized from inspectable JSON Schema.
- **IdempotencyWorkload** _(interface)_ - `interface IdempotencyWorkload`
  Describe the expected load on the idempotency store.
- **InvariantExecutor** _(type)_ - `type InvariantExecutor = (request: Request) => Response | Promise<Response>`
  Isolated request executor used by adversarial contract verification.
- **InvariantRunOptions** _(interface)_ - `interface InvariantRunOptions`
  Fixture options handed to the L4 contract runner (`runAdversarialContract` in `@nifrajs/testing`).
- **InvariantSetup** _(type)_ - `type InvariantSetup = () => Promise<InvariantSetupResult | undefined | void>`
  Provisions a throwaway L4 target. Called once per L4 run, before its first case is generated, so the witnesses it returns are known to every case - never on import.
- **InvariantSetupResult** _(interface)_ - `interface InvariantSetupResult`
  What `invariants.setup` provisions for one L4 run.
- **InvariantsConfig** _(type)_ - `type InvariantsConfig = InvariantRunOptions & ( | { readonly executor: InvariantExecutor; readonly setup?: InvariantSetup } | { readonly executor?: InvariantExecutor; readonly setup: InvariantSetup } )`
  L4 configuration: an isolated `executor`, a `setup` that provisions one, or both.
- **NIFRA_ASSURANCE** _(const)_ - `NIFRA_ASSURANCE: Readonly<{ readonly AUTHENTICATED: "nifra.authenticated"; readonly BODY_BOUNDED: "nifra.body-bounded"; readonly CSRF: "nifra.csrf"; readonly DURABLE_COMMAND: "nifra.durable-command"; readonly IDEMPOTENC…`
  Canonical evidence ids emitted by Nifra's official middleware modules.
- **SecurityBaselineLevel** _(type)_ - `type SecurityBaselineLevel = "essential" | "standard" | "strict"`
  Select the minimum evidence required for classified routes.
- **SecurityBaselineOptions** _(interface)_ - `interface SecurityBaselineOptions`
  Tuning for {@link securityBaseline}. Every knob only ever tightens the policy.
- **applyInvariantSetup** _(function)_ - `applyInvariantSetup: (invariants: InvariantsConfig, result: InvariantSetupResult | undefined) => AppliedInvariantSetup`
  Merge what `invariants.setup` returned over the static `invariants`, validating it the way `defineAssuranceConfig` validates the static fields: its executor and prepareRequest replace the static ones, and its witnesses are merged over theirs, a key in both taking the setup's.
- **assure** _(function)_ - `assure: (app: unknown, evidence: AssuranceAttachment | readonly AssuranceAttachment[]) => void`
  Publish enforcement evidence from OUTSIDE the plugin chain - the deployment shell that wraps the app, the mount site, or the call that hands it to `serve`.
- **defineAssuranceConfig** _(function)_ - `defineAssuranceConfig: (config: AssuranceConfig) => AssuranceConfig`
  Identity helper for a `nifra.assurance.ts` default export.
- **defineAssurancePolicy** _(function)_ - `defineAssurancePolicy: (policy: AssurancePolicy) => AssurancePolicy`
  Validate and freeze an ordered assurance policy.
- **evaluateRouteAssurance** _(function)_ - `evaluateRouteAssurance: (source: unknown, policyInput: AssurancePolicy, options?: AssuranceEvaluationOptions) => AssuranceReport`
  Evaluate reflected route evidence against the first matching policy rule, plus every matching baseline rule.
- **matchesAssuranceSelector** _(function)_ - `matchesAssuranceSelector: (route: Pick<ReflectedRoute, "method" | "path" | "tool" | "capabilities" | "classification" | "schema">, selector: AssuranceRouteSelector, definitions?: ReadonlyMap<string, CapabilityDefinition…`
  Test whether a policy selector applies to a reflected route.
- **securityBaseline** _(function)_ - `securityBaseline: (options?: SecurityBaselineOptions) => AssurancePolicy`
  Build ordered assurance rules for the selected level.
- **withRouteAssurance** _(function)_ - `withRouteAssurance: <T extends object>(target: T, declaration: AssuranceDeclaration | readonly AssuranceDeclaration[]) => T`
  Attach enforcement evidence to the middleware/plugin that installs it.

### `@nifrajs/core/binary`

- **AnswerStages** _(interface)_ - `interface AnswerStages`
  What can answer a route: its handler, and each hook whose return value takes the handler's place - a `beforeHandle` that answers first, an `afterHandle` that replaces the answer, an `onError` that answers an error. Each takes the request's context, as a `JsonReplyContext`.
- **AnswerStep** _(interface)_ - `interface AnswerStep`
- **Base64Bytes** _(type)_ - `type Base64Bytes = Uint8Array & { readonly [NIFRA_BASE64]?: true }`
  A `t.bytes()` field: a `Uint8Array` in the handler, a base64 string on the wire and in the client.
- **Base64BytesBrand** _(type)_ - `type Base64BytesBrand = typeof NIFRA_BASE64`
  The key `Jsonify` looks for to tell a {@link Base64Bytes} field from any other `Uint8Array`.
- **BinaryBody** _(type)_ - `type BinaryBody = ArrayBuffer | ArrayBufferView | Blob | ReadableStream<Uint8Array>`
  What can be sent as bytes without being re-encoded on the way out.
- **BinaryResponse** _(type)_ - `type BinaryResponse = Response & { readonly [NIFRA_BYTES]: true }`
  A `Response` a route declared as binary. `Jsonify` maps this to `Blob`.
- **BytesOptions** _(interface)_ - `interface BytesOptions`
  Set the media type, download name, status and headers for a binary response.
- **JsonReplyContext** _(interface)_ - `interface JsonReplyContext`
  The part of a request's context a step reads: the `c.json(...)` reply it made, and its value.
- **NIFRA_BINARY_HEADER** _(const)_ - `NIFRA_BINARY_HEADER: "x-nifra-binary"`
  Runtime marker paired with the type-only brand so clients do not have to guess from media type.
- **RawResponse** _(type)_ - `type RawResponse<T> = Response & { readonly [NIFRA_RAW]: T }`
  A raw response carrying the declared JSON payload type for the client.
- **bytes** _(function)_ - `bytes: (body: BinaryBody, options?: BytesOptions) => BinaryResponse`
  Send bytes with a binary marker the cross-origin client can read.
- **raw** _(function)_ - `raw: <T>(response: Response) => RawResponse<T>`
  Declare the JSON payload type without changing the response.
- **withBase64Bytes** _(function)_ - `withBase64Bytes: <S extends AnswerStages>(stages: S) => S`
  A route's handler and answering hooks, each wrapped so every `Uint8Array` it answers leaves as base64.

### `@nifrajs/core/body-parser`

- **BodyParserInput** _(interface)_ - `interface BodyParserInput`
  What `parse` is told about the body it is decoding.
- **BodyParserOptions** _(interface)_ - `interface BodyParserOptions`
- **bodyParser** _(function)_ - `bodyParser: <Schema extends StandardSchemaV1>(schema: Schema, options: BodyParserOptions) => Schema`
  Opt a route's body schema into media types of your own. Returns a copy of `schema` that also reads a body whose media type is one of `types`, decoded by `parse`; the schema itself is not changed, and JSON and urlencoded bodies still reach it. A schema that already reads another type, such as a form…

### `@nifrajs/core/budget`

- **BudgetClock** _(interface)_ - `interface BudgetClock`
  The only clocks deadline mechanics need. Inject both for deterministic tests.
- **CreateRequestBudgetOptions** _(interface)_ - `interface CreateRequestBudgetOptions`
  Absolute deadline, cancellation signal and clocks for a new request.
- **DeadlineAdmission** _(type)_ - `type DeadlineAdmission`
  The effective request timeout or the rejection returned before dispatch.
- **DeadlineAdmissionOptions** _(interface)_ - `interface DeadlineAdmissionOptions`
  Bounds on local work and on time inherited from an upstream caller.
- **DeadlineExceededError** _(class)_ - `class DeadlineExceededError`
  Signals that the remaining budget cannot cover the requested work.
- **DeadlineHeaderResult** _(type)_ - `type DeadlineHeaderResult = | { readonly ok: true; readonly deadline: number } | { readonly ok: false; readonly reason: "missing" | "malformed" }`
  An absolute deadline or the reason the wire value could not be used.
- **DeadlineHeadersInit** _(type)_ - `type DeadlineHeadersInit = | Headers | Readonly<Record<string, string>> | [string, string][] | undefined`
  DOM-lib-independent subset accepted by the Web `Headers` constructor.
- **NIFRA_DEADLINE_HEADER** _(const)_ - `NIFRA_DEADLINE_HEADER: "x-nifra-deadline"`
  Canonical wire header carrying an absolute Unix epoch deadline in milliseconds.
- **RequestBudget** _(interface)_ - `interface RequestBudget`
  A time budget shared by one request and every downstream hop it initiates.
- **UNBOUNDED_DEADLINE** _(const)_ - `UNBOUNDED_DEADLINE: number`
  Sentinel used only for an unbounded local budget. It is never written to the wire.
- **admitDeadline** _(function)_ - `admitDeadline: (headers: Headers, options?: DeadlineAdmissionOptions) => DeadlineAdmission`
  Apply the local timeout and inbound deadline cap before dispatch.
- **assertBudgetRemaining** _(function)_ - `assertBudgetRemaining: (budget: RequestBudget, requiredMs?: number) => void`
  Fail before starting work that cannot fit inside the remaining time.
- **canAttempt** _(function)_ - `canAttempt: (budget: RequestBudget, estimatedAttemptMs: number, reserveMs?: number) => boolean`
  True only when a new attempt plus a caller-owned reserve can still fit.
- **createRequestBudget** _(function)_ - `createRequestBudget: (options: CreateRequestBudgetOptions) => RequestBudget`
  Translate the absolute deadline once so subsequent wall-clock changes cannot extend the request.
- **createUnboundedRequestBudget** _(function)_ - `createUnboundedRequestBudget: (signal: AbortSignal) => RequestBudget`
  Create a local no-deadline view. Outbound header propagation deliberately omits it.
- **parseDeadlineHeader** _(function)_ - `parseDeadlineHeader: (headers: Headers) => DeadlineHeaderResult`
  Parse the canonical deadline header without trusting or clamping it.
- **withDeadlineHeader** _(function)_ - `withDeadlineHeader: (input: DeadlineHeadersInit, budget: RequestBudget, reserveMs?: number) => Headers`
  Add this budget's absolute deadline to an outbound request.

### `@nifrajs/core/canonical-json`

- **canonicalJson** _(function)_ - `canonicalJson: (value: unknown) => string`
  The canonical JSON text of `value`. Throws a `TypeError` on a value JSON cannot carry.

### `@nifrajs/core/capabilities`

- **AroundCapabilityOptions** _(interface)_ - `interface AroundCapabilityOptions`
  Configure an admission interceptor.
- **AssuredCapabilityRoute** _(interface)_ - `interface AssuredCapabilityRoute`
  Describe declarations and evidence for a checked route.
- **CapabilityAccess** _(type)_ - `type CapabilityAccess = "read" | "write"`
  Distinguish reads from writes in policy matching.
- **CapabilityAdmissionAbortedError** _(class)_ - `class CapabilityAdmissionAbortedError`
  The request was cancelled while capability admission was pending.
- **CapabilityApprovalGate** _(interface)_ - `interface CapabilityApprovalGate`
  Decide whether an effect can proceed.
- **CapabilityApprovalInput** _(interface)_ - `interface CapabilityApprovalInput`
  Identity and metadata used for an approval decision.
- **CapabilityAssuranceReport** _(interface)_ - `interface CapabilityAssuranceReport`
  Summarize capability coverage and gaps across routes.
- **CapabilityDefinition** _(interface)_ - `interface CapabilityDefinition`
  Declare the policy metadata attached to a capability token.
- **CapabilityDeniedError** _(class)_ - `class CapabilityDeniedError`
  A capability admission policy returned without calling `next()`.
- **CapabilityEvidence** _(interface)_ - `interface CapabilityEvidence`
  Token-only effect evidence. `source` is an adapter/module id, never request or business data.
- **CapabilityEvidenceKind** _(type)_ - `type CapabilityEvidenceKind = "static" | "runtime"`
  Identify the origin of capability evidence.
- **CapabilityEvidenceSet** _(interface)_ - `interface CapabilityEvidenceSet`
  Collect evidence for the routes under review.
- **CapabilityExecutionContext** _(interface)_ - `interface CapabilityExecutionContext`
  Context passed to the owned effect callback. Use the signal for cancellation-aware I/O.
- **CapabilityExecutionIdentity** _(interface)_ - `interface CapabilityExecutionIdentity`
  Server-owned identity binding for durable admission. Values are opaque tokens, never payloads.
- **CapabilityExecutionJournal** _(interface)_ - `interface CapabilityExecutionJournal`
  Durable, token-only journal seam. Implementations must fail closed on transition failure.
- **CapabilityExecutionOptions** _(interface)_ - `interface CapabilityExecutionOptions`
  Durable controls consumed by `executeCapability`; none of these fields enter the effect ledger.
- **CapabilityExecutor** _(type)_ - `type CapabilityExecutor<T> = (execution: CapabilityExecutionContext) => T | PromiseLike<T>`
  Execute a capability under its admission and lifecycle hooks.
- **CapabilityFinding** _(interface)_ - `interface CapabilityFinding`
  Explain a capability policy violation.
- **CapabilityFindingCode** _(type)_ - `type CapabilityFindingCode`
  Identify the reason for a capability finding.
- **CapabilityGap** _(interface)_ - `interface CapabilityGap`
  Part of the app that assurance knowingly does not cover: a mount declared `opaque`. Listed so the report states its own boundary; it never fails the report.
- **CapabilityIdempotency** _(type)_ - `type CapabilityIdempotency = "none" | "request" | "durable"`
  Describe the replay guarantee expected of a capability.
- **CapabilityImportRule** _(interface)_ - `interface CapabilityImportRule`
  Associate source imports with required capability declarations.
- **CapabilityInterceptor** _(type)_ - `type CapabilityInterceptor = ( event: CapabilityInterceptorEvent, next: CapabilityInterceptorNext, ) => void | PromiseLike<void>`
  Wrap the continuation of an admission chain.
- **CapabilityInterceptorEvent** _(interface)_ - `interface CapabilityInterceptorEvent`
  Token-only metadata supplied to an asynchronous capability admission interceptor.
- **CapabilityInterceptorNext** _(type)_ - `type CapabilityInterceptorNext = () => Promise<void>`
  Continue to the next admission policy. The owned effect runs only after the full chain admits.
- **CapabilityInterceptorProtocolError** _(class)_ - `class CapabilityInterceptorProtocolError`
  An interceptor called its one-shot `next()` continuation more than once, or after it returned.
- **CapabilityInterceptorTimeoutError** _(class)_ - `class CapabilityInterceptorTimeoutError`
  A capability admission policy exceeded its configured bound.
- **CapabilityJournalTransitionError** _(class)_ - `class CapabilityJournalTransitionError`
  The effect may have committed, but its durable terminal transition could not be recorded.
- **CapabilityOutcomeOptions** _(interface)_ - `interface CapabilityOutcomeOptions`
  Supply outcome metadata for a previously recorded use.
- **CapabilityPolicy** _(interface)_ - `interface CapabilityPolicy`
  Group capability definitions and source rules.
- **CapabilityProvenancePolicy** _(interface)_ - `interface CapabilityProvenancePolicy`
  Specify how missing provenance affects assurance.
- **CapabilityRouteModule** _(interface)_ - `interface CapabilityRouteModule`
  Associate routes with their source modules.
- **CapabilityRouteSelector** _(interface)_ - `interface CapabilityRouteSelector`
  Match routes whose capability declarations are checked together.
- **CapabilitySnapshot** _(interface)_ - `interface CapabilitySnapshot`
  Capture the lockfile representation of a capability report.
- **CapabilitySnapshotRoute** _(interface)_ - `interface CapabilitySnapshotRoute`
  Persist a route's capabilities in deterministic order.
- **CapabilityUseEvent** _(interface)_ - `interface CapabilityUseEvent`
  Describe capability use without recording a concrete request URL.
- **CapabilityZone** _(type)_ - `type CapabilityZone = "domain" | "operational"`
  Distinguish domain operations from operational concerns.
- **EffectLifecycleObserver** _(type)_ - `type EffectLifecycleObserver = (event: EffectLifecycleEvent) => void`
  Observation is fail-open: a broken sink must never change effect behavior.
- **ForbiddenCapabilityImport** _(interface)_ - `interface ForbiddenCapabilityImport`
  Describe an import denied by capability policy.
- **RouteCapabilityEvidence** _(interface)_ - `interface RouteCapabilityEvidence`
  Associate capability observations with one route.
- **UseCapabilityOptions** _(interface)_ - `interface UseCapabilityOptions`
  Optional effect-ledger fields for one `useCapability` beacon. Token-only by design: an adapter names *what* it touched and *how much resource* it used - never the value it read or wrote.
- **attachCapabilityJournal** _(function)_ - `attachCapabilityJournal: (context: object, journal: CapabilityExecutionJournal) => void`
  Framework wiring: put a journal on a request context so every `executeCapability` on that request is journaled without each call site threading it.
- **capabilityJournalOf** _(function)_ - `capabilityJournalOf: (context: object) => CapabilityExecutionJournal | undefined`
  The journal installed for this request, if any.
- **declaredCapabilities** _(function)_ - `declaredCapabilities: (context: object) => readonly string[]`
  Read the route's token-only declaration for admission plugins. This intentionally exposes neither the request nor runtime evidence; it is the stable public seam for private entitlement policy.
- **defineCapabilityPolicy** _(function)_ - `defineCapabilityPolicy: (policy: CapabilityPolicy) => CapabilityPolicy`
  Validate and freeze a capability/provenance policy.
- **evaluateCapabilityAssurance** _(function)_ - `evaluateCapabilityAssurance: (source: unknown, policyInput: CapabilityPolicy, evidenceSet: CapabilityEvidenceSet) => CapabilityAssuranceReport`
  Compare declared route capabilities against coverage-qualified static/runtime evidence.
- **executeCapability** _(function)_ - `executeCapability: <T>(context: object, capability: string, options: CapabilityExecutionOptions, executor: CapabilityExecutor<T>) => Promise<T>`
  Execute one owned effect behind a fail-closed capability boundary.
- **narrowCapabilityContext** _(function)_ - `narrowCapabilityContext: (context: object, allowed: readonly string[]) => object`
  Preserve the request's effect/admission scope while restricting a nested execution's privileges.
- **recordCapabilityOutcome** _(function)_ - `recordCapabilityOutcome: (context: object, capability: string, options: CapabilityOutcomeOptions) => void`
  Record the terminal outcome of an already-admitted capability without debiting admission twice.
- **snapshotCapabilities** _(function)_ - `snapshotCapabilities: (report: CapabilityAssuranceReport) => CapabilitySnapshot`
  Deterministic, PII-free lockfile material.
- **useCapability** _(function)_ - `useCapability: (context: object, capability: string, options?: UseCapabilityOptions) => void`
  Runtime effect beacon for owned adapters.
- **validCapabilityId** _(function)_ - `validCapabilityId: (value: string) => boolean`
  Check the grammar for a capability identifier.

### `@nifrajs/core/causality`

- **CAUSALITY_EXECUTION_HEADER** _(const)_ - `CAUSALITY_EXECUTION_HEADER: "x-nifra-execution-id"`
  Header carrying the execution identifier.
- **CAUSALITY_KIND_HEADER** _(const)_ - `CAUSALITY_KIND_HEADER: "x-nifra-causality-kind"`
  Header carrying the current node category.
- **CAUSALITY_NODE_HEADER** _(const)_ - `CAUSALITY_NODE_HEADER: "x-nifra-causality-id"`
  Header carrying the current node identifier.
- **CAUSALITY_TRACE_HEADER** _(const)_ - `CAUSALITY_TRACE_HEADER: "x-nifra-causality-trace"`
  Header carrying the optional trace and span identifiers.
- **CausalityCapacityError** _(class)_ - `class CausalityCapacityError`
  The graph cannot accept another record within its configured capacity.
- **CausalityConflictError** _(class)_ - `class CausalityConflictError`
  Two incompatible records claim the same node identity.
- **CausalityContext** _(interface)_ - `interface CausalityContext`
  The propagation shape carried across commands/events/jobs.
- **CausalityGraphStore** _(type)_ - `type CausalityGraphStore<Tx = unknown> = CausalityRecorder<Tx> & CausalityReader`
  Combined read and write contract for execution graphs.
- **CausalityKind** _(type)_ - `type CausalityKind = string`
  A node category such as `request`, `command`, `event`, `workflow`, `projection`, or `repair`.
- **CausalityParent** _(interface)_ - `interface CausalityParent`
  One immediate parent edge. Relation is a bounded token (`caused`, `emitted`, `projected`, …).
- **CausalityParseResult** _(type)_ - `type CausalityParseResult = | { readonly success: true; readonly context: CausalityContext } | { readonly success: false; readonly reason: "missing" | "incomplete" | "invalid" | "unknown-field" }`
  A validated context or the reason propagation failed.
- **CausalityReader** _(interface)_ - `interface CausalityReader`
  Read the history of a recorded execution.
- **CausalityRecord** _(interface)_ - `interface CausalityRecord`
  One append-only graph record. It intentionally has no payload or metadata field.
- **CausalityRecordParseResult** _(type)_ - `type CausalityRecordParseResult = | { readonly success: true; readonly record: CausalityRecord } | { readonly success: false; readonly reason: "incomplete" | "invalid" | "unknown-field" }`
  A validated graph record or the reason it was refused.
- **CausalityRecorder** _(interface)_ - `interface CausalityRecorder<Tx = unknown>`
  Append execution graph records within an optional transaction.
- **CausalityRef** _(interface)_ - `interface CausalityRef`
  A bounded identity within one execution graph.
- **CausalityStep** _(interface)_ - `interface CausalityStep`
  A propagation context plus the graph record a durable adapter should append.
- **CausalityTimelineItem** _(interface)_ - `interface CausalityTimelineItem`
  A record with its position in the execution timeline.
- **CausalityTimelinePage** _(interface)_ - `interface CausalityTimelinePage`
  A bounded set of records and an optional continuation cursor.
- **CausalityTrace** _(interface)_ - `interface CausalityTrace`
  Optional OpenTelemetry anchor for the nearest observed ancestor.
- **ContinueCausalityOptions** _(interface)_ - `interface ContinueCausalityOptions`
  Describe the relationship and timing of a subsequent node.
- **MemoryCausalityStoreOptions** _(interface)_ - `interface MemoryCausalityStoreOptions`
  Set limits on the in-memory execution history.
- **StartCausalityOptions** _(interface)_ - `interface StartCausalityOptions`
  Identify a new execution and its optional trace anchor.
- **causalityHeaders** _(function)_ - `causalityHeaders: (context: CausalityContext) => Readonly<Record<string, string>>`
  Serialize the propagation context into bounded HTTP headers.
- **continueCausality** _(function)_ - `continueCausality: (parent: CausalityContext, nodeKind: CausalityKind, id: string, options?: ContinueCausalityOptions) => CausalityStep`
  Continue one execution from a single immediate parent.
- **createMemoryCausalityStore** _(function)_ - `createMemoryCausalityStore: (options?: MemoryCausalityStoreOptions) => CausalityGraphStore`
  Bounded dev/test graph store. Production callers should provide a durable adapter.
- **joinCausality** _(function)_ - `joinCausality: (parents: readonly CausalityContext[], nodeKind: CausalityKind, id: string, options?: ContinueCausalityOptions) => CausalityStep`
  Join several immediate parents. Cross-execution joins fail closed.
- **parseCausalityContext** _(function)_ - `parseCausalityContext: (input: unknown) => CausalityParseResult`
  Parse an untrusted JSON causality context. Unknown fields fail closed so payloads cannot hitchhike.
- **parseCausalityRecord** _(function)_ - `parseCausalityRecord: (input: unknown) => CausalityRecordParseResult`
  Parse an untrusted durable graph record. Unknown fields fail closed at every nesting level.
- **readCausalityHeaders** _(function)_ - `readCausalityHeaders: (headers: Headers) => CausalityParseResult`
  Parse the public header convention without ever throwing on hostile input.
- **startCausality** _(function)_ - `startCausality: (nodeKind: CausalityKind, id: string, options: StartCausalityOptions) => CausalityStep`
  Start a root execution node at an ingress boundary.

### `@nifrajs/core/channel`

- **ChannelCloseReason** _(type)_ - `type ChannelCloseReason = "closed" | "backpressure" | "aborted"`
  Explain why a subscription stopped receiving events.
- **ChannelContract** _(interface)_ - `interface ChannelContract<Name extends string, Message>`
  Bind a channel name to its message type.
- **ChannelEvent** _(interface)_ - `interface ChannelEvent<Message>`
  A message with a sequence position for resuming delivery.
- **ChannelHub** _(interface)_ - `interface ChannelHub`
  Publish and consume messages through named channel contracts.
- **ChannelResumeUnavailableError** _(class)_ - `class ChannelResumeUnavailableError`
  A requested cursor is malformed, belongs to another channel, or fell outside retained history.
- **ChannelSubscribeOptions** _(interface)_ - `interface ChannelSubscribeOptions`
  Configure stream buffering and resumption.
- **ChannelSubscription** _(interface)_ - `interface ChannelSubscription<Message>`
  An asynchronous channel reader with explicit cancellation.
- **MemoryChannelHubOptions** _(interface)_ - `interface MemoryChannelHubOptions`
  Bound the history and fan-out of an in-memory channel.
- **channelReadableStream** _(function)_ - `channelReadableStream: <Message>(subscription: ChannelSubscription<Message>) => ReadableStream<ChannelEvent<Message>>`
  Adapt a channel subscription to a cancellable Web stream for SSE/HTTP adapters.
- **defineChannel** _(function)_ - `defineChannel: <Name extends string, Message>(name: Name) => ChannelContract<Name, Message>`
  Define a typed channel name. Message types are erased; adapters own validation at their boundary.
- **memoryChannelHub** _(function)_ - `memoryChannelHub: (options?: MemoryChannelHubOptions) => ChannelHub`
  A bounded in-memory hub suitable for tests and local development, never for durable fan-out.

### `@nifrajs/core/classification`

- **ClassifiedSchema** _(type)_ - `type ClassifiedSchema<S extends object> = S & { readonly [CLASSIFICATION]: DataClassification }`
  Preserve the validation type while attaching response sensitivity.
- **DATA_CLASSIFICATION_RANK** _(const)_ - `DATA_CLASSIFICATION_RANK: Readonly<Record<DataClassification, number>>`
  Total order over classifications; higher = more sensitive.
- **DataClassification** _(type)_ - `type DataClassification = "public" | "pii" | "secret"`
  Sensitivity of the data a response carries. Ordered `public` < `pii` < `secret`.
- **ResponseClassification** _(interface)_ - `interface ResponseClassification`
  Field paths use JSON Pointer segments; array items use a `*` segment.
- **classificationAtLeast** _(function)_ - `classificationAtLeast: (value: DataClassification, floor: DataClassification) => boolean`
  True when `value` is at least as sensitive as `floor` (e.g. `classificationAtLeast(x, "pii")`).
- **classified** _(function)_ - `classified: <S extends object>(schema: S, classification: DataClassification) => ClassifiedSchema<S>`
  Attach data-classification metadata without changing validation or inferred input/output types. For Nifra/TypeBox carriers the raw JSON Schema node is tagged too, so metadata survives composition through `t.object`, `t.array`, `t.optional`, and unions.
- **isDataClassification** _(function)_ - `isDataClassification: (value: unknown) => value is DataClassification`
  Whether `value` is a known classification token.
- **maxClassification** _(function)_ - `maxClassification: (values: Iterable<DataClassification>) => DataClassification`
  The most sensitive classification among the inputs; `"public"` when none are given.
- **reflectClassification** _(function)_ - `reflectClassification: (schema: unknown) => ResponseClassification | undefined`
  Read field-level metadata from an introspectable response schema. Never invokes its validator.
- **routeClassification** _(function)_ - `routeClassification: (responseSchema: unknown, fallback: DataClassification | undefined) => ResponseClassification | undefined`
  Merge field metadata with an optional route-level sensitivity fallback.

### `@nifrajs/core/contract`

- **ContextForOp** _(type)_ - `type ContextForOp<O extends OperationDef> = Context<O["path"], SchemaForOp<O> & RouteSchema>`
  Infer the same context an inline handler receives.
- **ContractShape** _(type)_ - `type ContractShape = Record<string, OperationDef>`
  A contract: named operations. Names are the handler keys and OpenAPI operationIds.
- **HandlersFor** _(type)_ - `type HandlersFor<C extends ContractShape, Ctx = NonNullable<unknown>> = { [K in keyof C]: (context: ContextForOp<C[K]> & Ctx) => MaybePromise<HandlerReturnForOp<C[K]>> }`
  Require one handler per operation with the host’s accumulated context.
- **OperationDef** _(interface)_ - `interface OperationDef`
  Specify request, response and policy metadata for a named route.
- **RegistryFor** _(type)_ - `type RegistryFor<C extends ContractShape> = { [P in RoutePaths<C[keyof C]["path"]>]: { [K in keyof C as P extends RoutePaths<C[K]["path"]> ? C[K]["method"] : never]: RouteInfoForOp< C[K] > } }`
  Re-key the name-keyed ops into the `path → method → RouteInfo` registry.
- **RegistryFromImpl** _(type)_ - `type RegistryFromImpl<C extends ContractShape, H extends HandlersFor<C, Ctx>, Ctx = NonNullable<unknown>, HookOutput = never>`
  Infer the registry after binding the handlers, preferring declared output schemas.
- **ResponseDef** _(interface)_ - `interface ResponseDef`
  An additional (non-success) response a contract operation can document, e.g. a `404`.
- **defineContract** _(function)_ - `defineContract: <const C extends ContractShape>(contract: C) => C`
  Validate route options and detect collisions across optional path expansions.
- **implement** _(function)_ - `implement: <const C extends ContractShape, H extends HandlersFor<C, Ctx>, R extends Registry = {}, Ctx = {}, HookOutput = never>(contract: C, handlers: H, app?: Server<R, Ctx, HookOutput>) => Server<R & RegistryFromImpl…`
  Register every contract operation against the middleware already installed on the host.

### `@nifrajs/core/cookies`

- **CookieOptions** _(interface)_ - `interface CookieOptions`
  Attributes for a `Set-Cookie`. `expires` is a `Date`; `maxAge` is in **seconds**.
- **CookieSecret** _(type)_ - `type CookieSecret = string | readonly string[]`
  A signing secret, or a rotation list of them. With a list, **the first secret signs** and verification accepts **any** entry - so rotation is: prepend the new secret, keep the old one until every cookie signed by it has expired, then drop it. An empty list throws.
- **cookieNamePrefix** _(function)_ - `cookieNamePrefix: (name: string) => "secure" | "host" | undefined`
  RFC 6265bis cookie-name prefix, matched **case-insensitively** the way browsers match it - `__secure-x` triggers the same enforcement as `__Secure-x`. `undefined` for unprefixed names. Writers (set AND delete) must satisfy the prefix contract or the user agent silently discards the whole `Set-Cooki…
- **hasDuplicateCookie** _(function)_ - `hasDuplicateCookie: (header: string | null | undefined, targetName: string) => boolean`
  True when a raw Cookie header contains the same exact cookie name more than once.
- **parseCookies** _(function)_ - `parseCookies: (header: string | null | undefined) => Record<string, string>`
  Parse a request `Cookie` header into a name→value map (values URL-decoded). Unparseable pairs are skipped rather than throwing - a junk `Cookie` header shouldn't fail the request.
- **serializeCookie** _(function)_ - `serializeCookie: (name: string, value: string, options?: CookieOptions) => string`
  Serialize a `Set-Cookie` header value. Pure - applies **no** security defaults (the caller, e.g. `c.set.cookie`, layers `HttpOnly`/`Secure`/`SameSite` on). Throws on an invalid cookie name, a header-injecting `Path`/`Domain`, a non-integer `maxAge`, a `__Secure-`/`__Host-` name whose attributes vio…
- **signCookie** _(function)_ - `signCookie: (name: string, value: string, secret: CookieSecret) => Promise<string>`
  Sign a cookie value for the cookie `name` → `value.signature`. The signature covers the name, so a value signed for one cookie does not verify as another that shares the secret. Verify with {@link unsignCookie}; {@link signValue} signatures are not interchangeable with these.
- **signValue** _(function)_ - `signValue: (value: string, secret: CookieSecret) => Promise<string>`
  Append an HMAC-SHA256 signature to a value → `value.signature` (base64url). With a {@link CookieSecret} rotation list, signs with the first secret. The signature covers the value alone; for a cookie use {@link signCookie}, which also covers the cookie name.
- **unsignCookie** _(function)_ - `unsignCookie: (name: string, signed: string, secret: CookieSecret) => Promise<string | null>`
  Verify a {@link signCookie} result read from the cookie `name` and return the value, or `null` if the signature is missing, malformed, signed for another name, or doesn't match. Secret rotation and constant-time verification behave as in {@link unsignValue}.
- **unsignValue** _(function)_ - `unsignValue: (signed: string, secret: CookieSecret) => Promise<string | null>`
  Verify a `value.signature` produced by {@link signValue} and return the value, or `null` if the signature is missing, malformed, or doesn't match. Verification is **constant-time** (`crypto.subtle.verify`), so a wrong signature can't be discovered byte-by-byte via timing.

### `@nifrajs/core/data`

- **BoundDataPort** _(interface)_ - `interface BoundDataPort<Contract extends DataContract>`
  A data port bound to one request context; every operation emits capability evidence first.
- **DATA_CAPABILITIES** _(const)_ - `DATA_CAPABILITIES: Readonly<{ readonly read: "db.read"; readonly write: "db.write"; }>`
  Map each access mode to its required capability.
- **DataAccess** _(type)_ - `type DataAccess = keyof typeof DATA_CAPABILITIES`
  A declared operation's access mode.
- **DataCapability** _(type)_ - `type DataCapability = (typeof DATA_CAPABILITIES)[DataAccess]`
  A capability required by a data operation.
- **DataCapabilityBeacon** _(type)_ - `type DataCapabilityBeacon = (context: object, capability: DataCapability) => void`
  Runtime capability beacon used by a request-bound data port.
- **DataContract** _(interface)_ - `interface DataContract<Operations extends DataOperationMap = DataOperationMap>`
  Describe the operations available in one version of an adapter.
- **DataContractSnapshot** _(interface)_ - `interface DataContractSnapshot`
  Serializable operation metadata for comparing adapter versions.
- **DataDrift** _(interface)_ - `interface DataDrift`
  A difference between two contract versions.
- **DataInput** _(type)_ - `type DataInput<Contract extends DataContract, Operation extends keyof Contract["operations"] & string> = Contract["operations"][Operation] extends infer Definition ? InputOf<Definition> : never`
  Infer a declared operation's input.
- **DataOperationMap** _(type)_ - `type DataOperationMap = Readonly<Record<string, DataOperationSpec>>`
  Operation specifications indexed by adapter method name.
- **DataOperationSpec** _(interface)_ - `interface DataOperationSpec`
  Bind an operation's access mode to its input and output types.
- **DataOutput** _(type)_ - `type DataOutput<Contract extends DataContract, Operation extends keyof Contract["operations"] & string> = Contract["operations"][Operation] extends infer Definition ? OutputOf<Definition> : unknown`
  Infer a declared operation's result.
- **DataPort** _(interface)_ - `interface DataPort<Contract extends DataContract>`
  Public factory for wiring a private data adapter into Nifra's capability evidence chain.
- **DataPortOptions** _(interface)_ - `interface DataPortOptions`
  Options for the public request-bound data port wrapper.
- **DataRequest** _(interface)_ - `interface DataRequest<Operation extends string = string, Input = unknown>`
  Carry an operation and its input across the adapter boundary.
- **DataRequestFor** _(type)_ - `type DataRequestFor<Contract extends DataContract, Operation extends keyof Contract["operations"] & string> = { readonly operation: Operation; readonly scope: DataScope; readonly capability: CapabilityOf<Contract["opera…`
  Couple the request input to the selected operation name.
- **DataScope** _(type)_ - `type DataScope = RlsScope`
  Backward-compatible name for the request scope carried by every data operation.
- **RlsScope** _(interface)_ - `interface RlsScope`
  Opaque request-local RLS (or equivalent data-policy) scope passed to an adapter.
- **TypedDataPort** _(interface)_ - `interface TypedDataPort<Contract extends DataContract>`
  Invoke operations with the types of the declared contract.
- **createDataPort** _(function)_ - `createDataPort: <Contract extends DataContract>(contract: Contract, adapter: TypedDataPort<Contract>, options?: DataPortOptions) => DataPort<Contract>`
  Bind a private data adapter to request-local capability evidence.
- **dataScope** _(function)_ - `dataScope: (token: string, digest?: string) => DataScope`
  Backward-compatible constructor for {@link RlsScope}.
- **defineDataContract** _(function)_ - `defineDataContract: <const Operations extends DataOperationMap>(input: { readonly version: string; readonly operations: Operations; }) => DataContract<Operations>`
  Define and freeze a token-only data contract. Input/output types are erased at runtime.
- **diffDataContract** _(function)_ - `diffDataContract: (declared: DataContract, observed: DataContractSnapshot | DataContract) => readonly DataDrift[]`
  Compare a declared contract with an adapter-observed token-only snapshot.
- **rlsScope** _(function)_ - `rlsScope: (token: string, digest?: string) => RlsScope`
  Create a bounded, opaque RLS/equivalent policy scope for a data adapter.
- **snapshotDataContract** _(function)_ - `snapshotDataContract: (contract: DataContract) => DataContractSnapshot`
  Strip a contract to its token-only version/access snapshot for CI or adapter drift checks.

### `@nifrajs/core/diff`

- **DiffSeverity** _(type)_ - `type DiffSeverity = "breaking" | "compatible" | "info"`
  Classify how a route change affects consumers.
- **RouteChange** _(interface)_ - `interface RouteChange`
  Describe a single compatibility finding.
- **RouteSnapshot** _(interface)_ - `interface RouteSnapshot`
  One route in a snapshot - plain JSON, safe to persist as a CI baseline.
- **RouteSnapshotSchema** _(interface)_ - `interface RouteSnapshotSchema`
  Capture each inspectable section of a route contract.
- **RoutesDiff** _(interface)_ - `interface RoutesDiff`
  Collect the changes between two snapshots.
- **SchemaSnapshot** _(interface)_ - `interface SchemaSnapshot`
  One schema position in a snapshot: JSON Schema metadata only, no validator.
- **diffRouteSnapshots** _(function)_ - `diffRouteSnapshots: (before: readonly RouteSnapshot[], after: readonly RouteSnapshot[]) => RoutesDiff`
  Diff two route snapshots (`snapshotRoutes` output, possibly restored from JSON). Every change is classified breaking/compatible/info; `hasBreaking` is the CI-gate bit.
- **snapshotRoutes** _(function)_ - `snapshotRoutes: (source: unknown) => readonly RouteSnapshot[]`
  Snapshot an app's routes (anything `reflectRoutes` accepts) as plain JSON.
- **snapshotRoutesFromEvidence** _(function)_ - `snapshotRoutesFromEvidence: (evidence: ProjectEvidenceSnapshot) => readonly RouteSnapshot[]`
  Snapshot routes from an existing canonical project-evidence pass.

### `@nifrajs/core/durable-adapters`

- **DurableExecutionAdapter** _(interface)_ - `interface DurableExecutionAdapter`
  Bundle effect, approval and saga stores for one backend.
- **DurableExecutionConformanceResult** _(interface)_ - `interface DurableExecutionConformanceResult`
  Report the results of the storage adapter contract checks.
- **DurableObjectExecutionAdapter** _(class)_ - `class DurableObjectExecutionAdapter`
  Expose durable execution stores over object storage.
- **DurableObjectRecordBackend** _(class)_ - `class DurableObjectRecordBackend`
  Store versioned records in a durable object.
- **DurableObjectStorage** _(interface)_ - `interface DurableObjectStorage`
  Supply transactional storage for durable objects.
- **DurableObjectStorageTransaction** _(interface)_ - `interface DurableObjectStorageTransaction`
  Expose the operations used inside a storage transaction.
- **DurableRecordBackend** _(interface)_ - `interface DurableRecordBackend`
  Provide versioned persistence for the durable protocols.
- **DurableRecordKind** _(type)_ - `type DurableRecordKind = "effect" | "approval" | "saga"`
  Partition stored records by execution protocol.
- **MemoryDurableRecordBackend** _(class)_ - `class MemoryDurableRecordBackend`
  Deterministic reference backend for tests and adapter conformance; not for production.
- **PostgresClient** _(interface)_ - `interface PostgresClient`
  Supply the query interface required by the PostgreSQL adapter.
- **PostgresDurableExecutionAdapter** _(class)_ - `class PostgresDurableExecutionAdapter`
  Expose durable execution stores over PostgreSQL.
- **PostgresDurableRecordBackend** _(class)_ - `class PostgresDurableRecordBackend`
  Persist versioned execution records in PostgreSQL.
- **PostgresQueryResult** _(interface)_ - `interface PostgresQueryResult`
  Describe rows returned by a PostgreSQL query.
- **SQLiteClient** _(interface)_ - `interface SQLiteClient`
  Provide the SQLite operations used by the record backend.
- **SQLiteDurableExecutionAdapter** _(class)_ - `class SQLiteDurableExecutionAdapter`
  Expose durable execution stores over SQLite.
- **SQLiteDurableRecordBackend** _(class)_ - `class SQLiteDurableRecordBackend`
  Persist versioned execution records in SQLite.
- **SQLiteRunResult** _(interface)_ - `interface SQLiteRunResult`
  Report changes from a SQLite write.
- **SQLiteStatement** _(interface)_ - `interface SQLiteStatement`
  Expose bound reads and writes on a prepared statement.
- **createDurableExecutionAdapter** _(function)_ - `createDurableExecutionAdapter: (backend: DurableRecordBackend) => DurableExecutionAdapter`
  Adapt a record backend to the durable execution protocols.
- **runDurableExecutionAdapterConformance** _(function)_ - `runDurableExecutionAdapterConformance: (adapter: DurableExecutionAdapter) => Promise<DurableExecutionConformanceResult>`
  Runtime-independent conformance suite reusable by adapter authors and CI.

### `@nifrajs/core/durable-execution`

- **ApprovalBindingError** _(class)_ - `class ApprovalBindingError`
  The decision belongs to a different operation.
- **ApprovalConsumeResult** _(type)_ - `type ApprovalConsumeResult = | { readonly state: "consumed" } | { readonly state: "missing" | "pending" | "denied" | "expired" | "replay" | "binding" | "token" }`
  Report whether an approval could be consumed.
- **ApprovalCoordinator** _(interface)_ - `interface ApprovalCoordinator`
  Issue and redeem single-use approvals.
- **ApprovalCoordinatorOptions** _(interface)_ - `interface ApprovalCoordinatorOptions`
  Configure approval persistence, signing and expiration.
- **ApprovalDeniedError** _(class)_ - `class ApprovalDeniedError`
  The reviewer declined the operation.
- **ApprovalPendingError** _(class)_ - `class ApprovalPendingError`
  The reviewer has yet to decide.
- **ApprovalRecord** _(interface)_ - `interface ApprovalRecord`
  Persist a decision and its consumption status.
- **ApprovalRequiredError** _(class)_ - `class ApprovalRequiredError`
  Execution needs a decision for this approval request.
- **ApprovalState** _(type)_ - `type ApprovalState = "pending" | "approved" | "denied" | "consumed" | "expired"`
  Enumerate persisted approval states.
- **ApprovalStore** _(interface)_ - `interface ApprovalStore`
  Store approval decisions and coordinate consumption.
- **ApprovalTokenExpiredError** _(class)_ - `class ApprovalTokenExpiredError`
  The resume deadline has passed.
- **ApprovalTokenInvalidError** _(class)_ - `class ApprovalTokenInvalidError`
  The resume token could not be verified.
- **ApprovalTokenReplayError** _(class)_ - `class ApprovalTokenReplayError`
  The resume token was already consumed.
- **CapabilityApprovalGate** _(interface)_ - `interface CapabilityApprovalGate`
  Decide whether an effect can proceed.
- **CapabilityExecutionIdentity** _(interface)_ - `interface CapabilityExecutionIdentity`
  Server-owned identity binding for durable admission. Values are opaque tokens, never payloads.
- **CapabilityExecutionJournal** _(interface)_ - `interface CapabilityExecutionJournal`
  Durable, token-only journal seam. Implementations must fail closed on transition failure.
- **DurableEffectJournalOptions** _(interface)_ - `interface DurableEffectJournalOptions`
  Configure persistence and observation of effect transitions.
- **DurableEffectRecord** _(interface)_ - `interface DurableEffectRecord`
  Persist the lifecycle of a single effect.
- **DurableEffectState** _(type)_ - `type DurableEffectState = "admission" | "executing" | "committed" | "failed" | "unknown"`
  Type-only records and transition contracts shared by durable execution domains.
- **DurableEffectStore** _(interface)_ - `interface DurableEffectStore`
  Store effect transitions against their expected versions.
- **DurableEffectTransitionError** _(class)_ - `class DurableEffectTransitionError`
  The store refused the requested effect transition.
- **EffectReconciliationFinding** _(interface)_ - `interface EffectReconciliationFinding`
  Identify an effect requiring recovery.
- **MemoryApprovalStore** _(class)_ - `class MemoryApprovalStore`
  Hold approval decisions in memory for tests.
- **MemoryDurableEffectStore** _(class)_ - `class MemoryDurableEffectStore`
  Keep indexed effect records in memory for tests.
- **MemorySagaStore** _(class)_ - `class MemorySagaStore`
  Keep indexed saga records in memory for tests.
- **ReconciliationPage** _(interface)_ - `interface ReconciliationPage<Finding>`
  Return findings with the next scan position.
- **ReconciliationScanOptions** _(interface)_ - `interface ReconciliationScanOptions<State extends string>`
  Bound a scan by state, time and cursor.
- **ReconciliationScanPage** _(interface)_ - `interface ReconciliationScanPage<Record>`
  Return stored records with an optional continuation.
- **SagaAmbiguityResolution** _(type)_ - `type SagaAmbiguityResolution`
  A provider decision bound to the exact step and effect.
- **SagaAmbiguousStepError** _(class)_ - `class SagaAmbiguousStepError`
  A step requires a provider decision before recovery can proceed.
- **SagaCompensationContext** _(interface)_ - `interface SagaCompensationContext`
  Supply the context needed to compensate a completed step.
- **SagaConcurrencyError** _(class)_ - `class SagaConcurrencyError`
  Another owner holds the lease or won a conditional write.
- **SagaDefinition** _(interface)_ - `interface SagaDefinition<I, C extends Record<string, unknown>>`
  Describe the ordered steps of a durable saga.
- **SagaEngine** _(interface)_ - `interface SagaEngine`
  Run and recover workflows with durable compensation.
- **SagaEngineOptions** _(interface)_ - `interface SagaEngineOptions`
  Configure persistence, time and observation for a saga engine.
- **SagaReconciliationFinding** _(interface)_ - `interface SagaReconciliationFinding`
  Identify a saga requiring recovery or manual review.
- **SagaRecord** _(interface)_ - `interface SagaRecord`
  Persist the state and version of a saga.
- **SagaResolutionError** _(class)_ - `class SagaResolutionError`
  The resolution does not match the recorded step.
- **SagaRunContext** _(interface)_ - `interface SagaRunContext<C extends Record<string, unknown>>`
  Supply the caller context for a saga run.
- **SagaState** _(type)_ - `type SagaState = "running" | "compensating" | "completed" | "compensated" | "manual-review"`
  Enumerate persisted saga states.
- **SagaStepExecutionContext** _(interface)_ - `interface SagaStepExecutionContext`
  Provide execution metadata to a saga step.
- **SagaStepNotCommittedError** _(class)_ - `class SagaStepNotCommittedError`
  Throw this only when a provider conclusively proves that no effect committed.
- **SagaStepRecord** _(interface)_ - `interface SagaStepRecord`
  Record progress and recovery information for a step.
- **SagaStepState** _(type)_ - `type SagaStepState = | "executing" | "committed" | "failed" | "ambiguous" | "compensating" | "compensation-failed" | "compensated"`
  Enumerate the states of a single saga step.
- **SagaStore** _(interface)_ - `interface SagaStore`
  Coordinate versioned updates to durable sagas.
- **createApprovalCoordinator** _(function)_ - `createApprovalCoordinator: (options: ApprovalCoordinatorOptions) => ApprovalCoordinator`
  Bind approvals to their original operation and deadline.
- **createDurableEffectJournal** _(function)_ - `createDurableEffectJournal: (options: DurableEffectJournalOptions) => CapabilityExecutionJournal`
  Record effect admission and outcomes with conditional writes.
- **createSagaEngine** _(function)_ - `createSagaEngine: (options: SagaEngineOptions) => SagaEngine`
  Bind execution and recovery to a durable saga store.
- **defineSaga** _(function)_ - `defineSaga: <I, C extends Record<string, unknown>>(definition: SagaDefinition<I, C>) => SagaDefinition<I, C>`
  Validate and freeze a saga definition.
- **reconcileEffects** _(function)_ - `reconcileEffects: (store: DurableEffectStore, options: { readonly staleBefore: number; readonly observer?: EffectLifecycleObserver; }) => Promise<readonly EffectReconciliationFinding[]>`
  Return findings when all effects fit in one scan.
- **reconcileEffectsPage** _(function)_ - `reconcileEffectsPage: (store: DurableEffectStore, options: { readonly staleBefore: number; readonly observer?: EffectLifecycleObserver; readonly cursor?: string; readonly limit?: number; }) => Promise<ReconciliationPage…`
  Inspect a bounded page of unfinished effects.
- **reconcileSagas** _(function)_ - `reconcileSagas: (store: SagaStore, options: { readonly staleBefore: number; }) => Promise<readonly SagaReconciliationFinding[]>`
  Return all findings when they fit in one scan.
- **reconcileSagasPage** _(function)_ - `reconcileSagasPage: (store: SagaStore, options: { readonly staleBefore: number; readonly cursor?: string; readonly limit?: number; }) => Promise<ReconciliationPage<SagaReconciliationFinding>>`
  Inspect one bounded page for stalled or ambiguous sagas.

### `@nifrajs/core/edge`

- **DurableObjectNamespaceLike** _(interface)_ - `interface DurableObjectNamespaceLike`
  Structural view of a Cloudflare Durable Object namespace binding - keeps `@cloudflare/workers-types` out of `@nifrajs/core`. The real `DurableObjectNamespace` satisfies it.
- **ExecutionContext** _(interface)_ - `interface ExecutionContext`
  A Cloudflare Workers-style execution context (the `fetch` 3rd arg). Structural - only `waitUntil` is used; declared here so `@nifrajs/core` needs no Workers type dependency.
- **ScheduledController** _(interface)_ - `interface ScheduledController`
  A Cloudflare Workers-style scheduled (cron) controller. Structural - no Workers type dependency.
- **ScheduledHandler** _(type)_ - `type ScheduledHandler<Env = unknown> = ( controller: ScheduledController, context: { readonly env: Env; waitUntil(promise: Promise<unknown>): void }, ) => MaybePromise<void>`
  A nifra cron handler: the platform controller + the same typed `env`/`waitUntil` nifra threads into request handlers. Schedule background work with `waitUntil` so it outlives the trigger.
- **toFetchHandler** _(function)_ - `toFetchHandler: <Env = unknown>(app: { fetch(request: Request, platform?: Platform<Env>): MaybePromise<Response>; resolveWebSocketUpgrade?(request: Request, platform?: Platform<Env>): MaybePromise<WebSocketUpgradeOutcom…`
  Forward the platform bindings and installed WebSocket runtime to the shared adapter.

### `@nifrajs/core/edge-kit`

- **CtxSet** _(interface)_ - `interface CtxSet`
  Lazy response fields observed by the renderer.
- **DEFAULT_MAX_BODY_BYTES** _(const)_ - `DEFAULT_MAX_BODY_BYTES: 1000000`
  Default request-body cap shared by the full Server and the compact edge server.
- **EMPTY_RESPONSE_CONTROLS** _(const)_ - `EMPTY_RESPONSE_CONTROLS: CtxSet`
  Frozen controls for requests that never set response overrides.
- **ErrorLogDetail** _(type)_ - `type ErrorLogDetail = "full" | "message" | "none"`
  How much of a thrown error's own text reaches the log sink. Mirrors `Server`'s option.
- **FormOrigins** _(type)_ - `type FormOrigins = ReadonlyArray<string> | ((origin: string) => boolean)`
  Additional origins allowed to post browser forms.
- **FramedBodyArgs** _(type)_ - `type FramedBodyArgs<T>`
  Arguments shared by the synchronous and promise-based framing entrypoints.
- **JsonByteLimitError** _(class)_ - `class JsonByteLimitError`
  A JSON value would exceed the caller's UTF-8 byte budget.
- **MaybePromise** _(type)_ - `type MaybePromise<T> = T | Promise<T>`
  A handler result available immediately or through a promise.
- **NotFoundHandler** _(type)_ - `type NotFoundHandler<Env = unknown> = ( input: NotFoundInput<Env>, ) => MaybePromise<Response | undefined>`
  A handler that may answer a miss or defer to the default 404.
- **NotFoundInput** _(interface)_ - `interface NotFoundInput<Env = unknown>`
  What a {@link NotFoundHandler} is given: the request line and headers of a request no route matched.
- **ProtoPoisoning** _(type)_ - `type ProtoPoisoning = "reject" | "strip" | "ignore"`
  Policy for prototype-sensitive keys in parsed data.
- **QueryValue** _(type)_ - `type QueryValue = string | string[]`
  A single query value or all values of a repeated key.
- **RequestSource** _(interface)_ - `interface RequestSource`
  The request fields read by the shared HTTP lanes, including lazy transport accessors.
- **ResponseResult** _(interface)_ - `interface ResponseResult`
  A renderable response with optional plain data for direct writers.
- **answerNotFound** _(function)_ - `answerNotFound: <T, Env>(handler: NotFoundHandler<Env>, input: NotFoundInput<Env>, wrap: (response: Response | ResponseResult) => T, failed: (error: unknown) => T) => MaybePromise<T>`
  Validate a miss handler's answer and prevent an accidental success status.
- **assertByteLimit** _(function)_ - `assertByteLimit: (value: number, name?: string) => void`
  Security/resource limits must be finite byte counts. Invalid values otherwise make `> maxBytes` comparisons fail open (notably for `NaN`) and can re-enable unbounded buffering.
- **boundedJsonText** _(function)_ - `boundedJsonText: (value: unknown, maxBytes: number) => { readonly text: string; readonly byteLength: number; } | undefined`
  Serialize a value within an exact UTF-8 byte budget.
- **capBodyBytes** _(function)_ - `capBodyBytes: (request: Request, maxBytes: number) => Request`
  Create a stream-capped request while retaining its request-local scope.
- **crossSiteFormRefused** _(const)_ - `crossSiteFormRefused: (source: RequestSource, formOrigins: FormOrigins | undefined) => boolean`
  Check whether an unparsed browser submission would bypass the normal form policy.
- **emitRequestErrorLog** _(function)_ - `emitRequestErrorLog: (logger: Logger, detail: ErrorLogDetail, err: unknown, ctx: { readonly req: { readonly method: string; readonly url: string; }; } | undefined, message?: string) => void`
  Log an unhandled fault with only the detail allowed by the application.
- **jsonResponse** _(function)_ - `jsonResponse: (value: unknown, init?: ResponseInit) => Response`
  `Response.json`, with each `bigint` written as its decimal string, as `jsonText` writes it.
- **notFoundInput** _(function)_ - `notFoundInput: <Env>(source: RequestSource, pathname: string, platform: Platform<Env> | undefined, signal?: AbortSignal) => NotFoundInput<Env>`
- **plainError** _(function)_ - `plainError: (status: number, error: string, headers?: Record<string, string>) => ResponseResult`
  Build the standard failure envelope for either direct or Fetch rendering.
- **plainValidationError** _(function)_ - `plainValidationError: (issues: ReadonlyArray<StandardIssue>) => ResponseResult`
  The shared 422 response result used by every body-validation lane.
- **queryObjectOf** _(function)_ - `queryObjectOf: (search: string) => Record<string, QueryValue>`
  Parse repeated query keys into arrays on a null-prototype record.
- **readBodyFramed** _(function)_ - `readBodyFramed: <T>(source: RequestSource, maxBodyBytes: number, protoPoisoning: ProtoPoisoning, onParsed: (parsed: unknown) => MaybePromise<T>, wrapResponse: (response: Response | ResponseResult) => T, onError: (err: u…`
  Dispatch a request body by media type after enforcing the form origin policy.
- **renderResult** _(function)_ - `renderResult: (result: ResponseResult) => Response`
  Render a framework result without request-specific overrides.
- **resolveErrorLogDetail** _(function)_ - `resolveErrorLogDetail: (detail?: ErrorLogDetail) => ErrorLogDetail`
  Resolve the app's request error log policy, falling back safely when env access is denied.
- **searchOf** _(function)_ - `searchOf: (url: string) => string`
  Return the query portion of a normalized request URL including its leading question mark.
- **toResponse** _(function)_ - `toResponse: (result: HandlerResult, set: CtxSet, tagResponseBody?: ResponseBodyTagOption, statics?: StaticResponseHeaders, request?: Request, unstamped?: boolean) => Response`
  Render a handler value, preserving explicit responses and queued response controls.

### `@nifrajs/core/effect-ledger`

- **EffectLedgerOptions** _(interface)_ - `interface EffectLedgerOptions`
  Server-level effect ledger configuration (see `server({ effectLedger })`).
- **effectLedger** _(function)_ - `effectLedger: (options: EffectLedgerOptions) => IdentityPlugin`
  Enable the per-request effect ledger. Each route that declares `schema.capabilities` gets a bounded, token-only ledger; `useCapability(c, id, …)` appends one entry per effect, and the sink receives the sealed ledger when the response settles (only when it recorded entries). Token-only by constructi…

### `@nifrajs/core/effect-lifecycle`

- **EffectLifecycleEvent** _(interface)_ - `interface EffectLifecycleEvent`
  Token-only lifecycle evidence. There is deliberately no payload, argument, result, error message, request, or context field, so observation adapters cannot accidentally export business data.
- **EffectLifecycleObserver** _(type)_ - `type EffectLifecycleObserver = (event: EffectLifecycleEvent) => void`
  Observation is fail-open: a broken sink must never change effect behavior.
- **EffectLifecyclePhase** _(type)_ - `type EffectLifecyclePhase = "started" | "succeeded" | "failed" | "ambiguous"`
  The transition observed within one execution stage.
- **EffectLifecycleStage** _(type)_ - `type EffectLifecycleStage = "admission" | "execution" | "compensation" | "reconciliation"`
  A bounded, payload-free stage in an effect's lifecycle.
- **EffectTraceParent** _(interface)_ - `interface EffectTraceParent`
  Trace-parent tokens copied structurally from an installed tracing plugin.
- **EmitEffectLifecycleInput** _(interface)_ - `interface EmitEffectLifecycleInput`
  Metadata available when reporting an effect transition.
- **effectTraceParentOf** _(function)_ - `effectTraceParentOf: (context: object) => EffectTraceParent | undefined`
  Read a validated trace parent from an instrumented context.
- **emitEffectLifecycle** _(function)_ - `emitEffectLifecycle: (observers: readonly EffectLifecycleObserver[], input: EmitEffectLifecycleInput) => void`
  Validate, freeze, and fan out one token-only event.

### `@nifrajs/core/effect-scope`

- **EffectEvidenceScope** _(interface)_ - `interface EffectEvidenceScope`
  Track execution evidence across operations in one request.
- **EffectScope** _(interface)_ - `interface EffectScope`
  Run effects and report aggregate evidence for the owning request.
- **EffectScopeEvidence** _(interface)_ - `interface EffectScopeEvidence`
  Summarize whether work began, committed or has an uncertain outcome.
- **EffectScopeOptions** _(interface)_ - `interface EffectScopeOptions`
  Configure cancellation, identifiers and observers shared by related effects.
- **OwnedEffectContext** _(interface)_ - `interface OwnedEffectContext`
  Immutable metadata available throughout one effect attempt.
- **OwnedEffectRunOptions** _(interface)_ - `interface OwnedEffectRunOptions<T>`
  Configure admission and observation for one attempt.
- **OwnedEffectTransitions** _(interface)_ - `interface OwnedEffectTransitions<T>`
  Persist changes in the execution state of an owned effect.
- **createEffectEvidenceScope** _(function)_ - `createEffectEvidenceScope: () => EffectEvidenceScope`
  Lightweight aggregate evidence shared by request idempotency and full owned-effect runners.
- **createEffectScope** _(function)_ - `createEffectScope: (options?: EffectScopeOptions, evidenceScope?: EffectEvidenceScope) => EffectScope`
  Create an isolated owner for external effects and their lifecycle events.

### `@nifrajs/core/evidence`

- **ProjectEvidenceAssurance** _(interface)_ - `interface ProjectEvidenceAssurance`
  Preserve assurance results alongside project evidence.
- **ProjectEvidenceAssuranceRoute** _(interface)_ - `interface ProjectEvidenceAssuranceRoute`
  Capture the assurance decision for a route.
- **ProjectEvidenceCapabilities** _(interface)_ - `interface ProjectEvidenceCapabilities`
  Preserve capability coverage alongside project evidence.
- **ProjectEvidenceCapabilityRoute** _(interface)_ - `interface ProjectEvidenceCapabilityRoute`
  Capture a route's declared and evidenced capabilities.
- **ProjectEvidenceCompositionPart** _(interface)_ - `interface ProjectEvidenceCompositionPart`
  One token-only evidence snapshot in a composed application surface.
- **ProjectEvidenceOptions** _(interface)_ - `interface ProjectEvidenceOptions`
  Select optional reports to include in an evidence snapshot.
- **ProjectEvidenceRoute** _(interface)_ - `interface ProjectEvidenceRoute`
  Capture the contract and metadata of a registered route.
- **ProjectEvidenceSchema** _(interface)_ - `interface ProjectEvidenceSchema`
  Group schema evidence for one route.
- **ProjectEvidenceSchemaPart** _(interface)_ - `interface ProjectEvidenceSchemaPart`
  Describe one serializable schema position.
- **ProjectEvidenceSnapshot** _(interface)_ - `interface ProjectEvidenceSnapshot`
  One deterministic, persistence-safe view of a project's public and trust-relevant facts.
- **ProjectEvidenceSourceLocation** _(interface)_ - `interface ProjectEvidenceSourceLocation`
  Locate the source of a route declaration.
- **composeProjectEvidence** _(function)_ - `composeProjectEvidence: (parts: readonly ProjectEvidenceCompositionPart[]) => ProjectEvidenceSnapshot`
  Compose page and mounted-app evidence into one deterministic snapshot.
- **digestProjectEvidence** _(function)_ - `digestProjectEvidence: (snapshot: ProjectEvidenceSnapshot) => Promise<string>`
  SHA-256 of the canonical snapshot, useful as a cheap freshness/reference token.
- **reflectedRoutesFromEvidence** _(function)_ - `reflectedRoutesFromEvidence: (evidence: ProjectEvidenceSnapshot) => readonly ReflectedRoute[]`
  Adapt the canonical token-only snapshot to the runtime-reflection shape used by projections.
- **serializeProjectEvidence** _(function)_ - `serializeProjectEvidence: (snapshot: ProjectEvidenceSnapshot) => string`
  Stable JSON for logs, MCP, generated artifacts, and snapshot tests.
- **snapshotProjectEvidence** _(function)_ - `snapshotProjectEvidence: (source: unknown, options?: ProjectEvidenceOptions) => ProjectEvidenceSnapshot`
  Build the canonical snapshot from reflection and already-evaluated offline reports.

### `@nifrajs/core/execution-policy`

- **ExecutionFilesystemScope** _(type)_ - `type ExecutionFilesystemScope = "none" | "cwd" | "declared"`
  The filesystem access a child process is expected to have.
- **ExecutionNetworkAccess** _(type)_ - `type ExecutionNetworkAccess = "deny" | "allow"`
  Network access requested by an execution policy.
- **ExecutionPolicy** _(interface)_ - `interface ExecutionPolicy`
  A public, token-only execution policy. It describes a required capability; it is not an isolation mechanism by itself.
- **ExecutionPolicyAdapter** _(interface)_ - `interface ExecutionPolicyAdapter`
  An adapter that can prove whether it satisfies a contract's execution policy.
- **defineExecutionPolicy** _(function)_ - `defineExecutionPolicy: (policy: ExecutionPolicy) => ExecutionPolicy`
  Validate and freeze a capability ceiling and its resource limits.

### `@nifrajs/core/file-type`

- **DETECTABLE_MIME_TYPES** _(const)_ - `DETECTABLE_MIME_TYPES: readonly string[]`
  Every MIME type {@link detectFileType} can return. An allow-list entry outside this set (and outside a `type/*` wildcard that covers one of them) can never match, so check a configured allow-list against it up front instead of rejecting every upload at request time.
- **FILE_TYPE_PREFIX_BYTES** _(const)_ - `FILE_TYPE_PREFIX_BYTES: 32`
  How many leading bytes {@link detectFileType} looks at. Reading this many from the start of a file (`file.slice(0, FILE_TYPE_PREFIX_BYTES)`) is enough for every type it knows: it reaches the first four compatible brands of an ISO-BMFF `ftyp` box, where an AVIF with the generic `mif1` brand says `av…
- **FileType** _(interface)_ - `interface FileType`
  Magic-byte file-type detection - trust the bytes, not the `Content-Type` header (which a client sets freely). Reads only the leading bytes; imports nothing, so it is edge-safe. Covers the common upload types; returns `null` for anything unrecognized (incl. text formats like SVG/CSV that have no mag…
- **detectFileType** _(function)_ - `detectFileType: (bytes: Uint8Array) => FileType | null`
  Detect a file's type from its magic bytes, or `null` if unrecognized.

### `@nifrajs/core/guard-deny`

- **UnauthenticatedResponse** _(interface)_ - `interface UnauthenticatedResponse`
  Override the default response to a missing session.
- **assertUnauthenticated** _(function)_ - `assertUnauthenticated: (options: { readonly redirectTo?: string; readonly unauthenticated?: UnauthenticatedResponse; }, owner: string) => void`
  Validate an error status and reject conflicting redirect settings at registration.
- **unauthenticatedResult** _(function)_ - `unauthenticatedResult: (custom: UnauthenticatedResponse | undefined) => ResponseResult`
  An explicit undefined body suppresses the default error payload.

### `@nifrajs/core/idempotency`

- **DEFAULT_IDEMPOTENCY_HEADER** _(const)_ - `DEFAULT_IDEMPOTENCY_HEADER: "idempotency-key"`
  Canonical request header carrying the client-chosen idempotency key.
- **DEFAULT_IDEMPOTENCY_MAX_RESPONSE_BYTES** _(const)_ - `DEFAULT_IDEMPOTENCY_MAX_RESPONSE_BYTES: 1000000`
  Default maximum response body retained by the standalone idempotency helpers: 1 MB.
- **DEFAULT_IDEMPOTENCY_PENDING_TTL_MS** _(const)_ - `DEFAULT_IDEMPOTENCY_PENDING_TTL_MS: 60000`
  Default lease on a key whose handler is still running, with a store that can renew it: 60 seconds.
- **DEFAULT_IDEMPOTENCY_TTL_MS** _(const)_ - `DEFAULT_IDEMPOTENCY_TTL_MS: 86400000`
  Default retention for a stored idempotent response: 24 hours.
- **IDEMPOTENT_REPLAY_HEADER** _(const)_ - `IDEMPOTENT_REPLAY_HEADER: "x-nifra-idempotent-replay"`
  Header stamped on a replayed response so clients/proxies can tell a replay from a fresh run.
- **IdempotencyAbandonInput** _(interface)_ - `interface IdempotencyAbandonInput`
  Identify the reservation that should be released.
- **IdempotencyBeginInput** _(interface)_ - `interface IdempotencyBeginInput`
  Identify the request and its reservation window.
- **IdempotencyBeginResult** _(type)_ - `type IdempotencyBeginResult`
  Outcome of reserving a key.
- **IdempotencyCompletionInput** _(interface)_ - `interface IdempotencyCompletionInput`
  Commit a response to an owned reservation.
- **IdempotencyEntryKey** _(interface)_ - `interface IdempotencyEntryKey`
  Namespaces isolate the same client key across tenants/subjects without putting identity in a header.
- **IdempotencyRenewInput** _(interface)_ - `interface IdempotencyRenewInput`
  Identify a pending lease and its renewal window.
- **IdempotencyResponseTooLargeError** _(class)_ - `class IdempotencyResponseTooLargeError`
  The stored response cannot fit the configured replay budget.
- **IdempotencyScope** _(type)_ - `type IdempotencyScope = "request" | "durable"`
  Whether a route's idempotency is satisfied by an in-process store or a durable (cross-restart) one.
- **IdempotencyStore** _(interface)_ - `interface IdempotencyStore`
  Storage seam for idempotent responses.
- **MemoryIdempotencyStore** _(class)_ - `class MemoryIdempotencyStore`
  In-process idempotency store.
- **MemoryIdempotencyStoreOptions** _(interface)_ - `interface MemoryIdempotencyStoreOptions`
  Bounds and clock settings for in-process request reservations.
- **StoredResponse** _(interface)_ - `interface StoredResponse`
  A serialized response held by a store. `body` is base64 so binary payloads round-trip intact.
- **canonicalizeIdempotencyBody** _(function)_ - `canonicalizeIdempotencyBody: (body: Uint8Array, contentType: string | null) => Uint8Array`
  Canonicalize JSON bodies so whitespace/property-order retries bind to the same semantic request.
- **computeIdempotencyFingerprint** _(function)_ - `computeIdempotencyFingerprint: (method: string, path: string, body: Uint8Array, contentType?: string) => Promise<string>`
  SHA-256 fingerprint binding a key to one request: method, path (+ query), and the raw body bytes. A collision-resistant hash matters - a weak hash would let a crafted body replay another's response.
- **createMemoryIdempotencyStore** _(function)_ - `createMemoryIdempotencyStore: (options?: MemoryIdempotencyStoreOptions) => MemoryIdempotencyStore`
  Convenience factory mirroring the other core primitives' `create*` style.
- **responseFromStored** _(function)_ - `responseFromStored: (stored: StoredResponse, options?: { readonly maxBytes?: number; }) => Response`
  Rebuild a live response from storage, stamping the replay marker header. Unless a bound is supplied, stored bodies larger than {@link DEFAULT_IDEMPOTENCY_MAX_RESPONSE_BYTES} are rejected.
- **serializeResponse** _(function)_ - `serializeResponse: (response: Response, options?: { readonly maxBytes?: number; }) => Promise<StoredResponse>`
  Buffer a response into a storable form.
- **validIdempotencyKey** _(function)_ - `validIdempotencyKey: (key: string) => boolean`
  A key must be a non-empty, bounded, control-char-free token. Fail closed on anything else.
- **validIdempotencyNamespace** _(function)_ - `validIdempotencyNamespace: (namespace: string) => boolean`
  Namespace values are server-resolved, bounded opaque tokens (normally a tenant/subject hash).

### `@nifrajs/core/idempotency-plugin`

- **IdempotencyPluginOptions** _(interface)_ - `interface IdempotencyPluginOptions`
  Enable request idempotency. Routes that declare `schema.idempotency` get the dedupe lane: a repeat `Idempotency-Key` rechecks the current route prerequisites (authentication, validation and policy hooks) before replaying the stored response. The handler, effect ledger and stored response transforma…
- **idempotency** _(function)_ - `idempotency: (options?: IdempotencyPluginOptions) => IdentityPlugin`
- **markIdempotencySafeToRetry** _(function)_ - `markIdempotencySafeToRetry: (context: object) => void`
  Opt a concrete 5xx response into releasing its idempotency reservation, but only while the request-local effect scope still proves that no owned effect began.

### `@nifrajs/core/idle-timeout`

- **withIdleTimeout** _(function)_ - `withIdleTimeout: <T>(c: Pick<Context, "signal">, seconds: number, work: () => MaybePromise<T>) => MaybePromise<T>`
  Run `work` with the idle timeout of the request's connection set to `seconds` (`0` turns it off), then put back the listener's.

### `@nifrajs/core/ledger`

- **CreateRequestLedgerOptions** _(interface)_ - `interface CreateRequestLedgerOptions`
  Configure the route identity, capacity and optional digest chain.
- **DEFAULT_MAX_ENTRIES** _(const)_ - `DEFAULT_MAX_ENTRIES: 1000`
  Per-request entry bound. Generous for real handlers, small enough to stop a runaway loop.
- **EffectChain** _(interface)_ - `interface EffectChain`
  Tamper-evidence over the route identity, declarations, and sealed entries.
- **EffectCost** _(type)_ - `type EffectCost = Readonly<Record<string, number>>`
  Dimensionless resource counters (`{ ms: 12, calls: 1, bytes: 512 }`). Counters carry *how much resource* an effect consumed; mapping counters to money/pricing is deliberately out of scope here.
- **EffectEntry** _(interface)_ - `interface EffectEntry`
  One recorded effect. Frozen; token-only by construction (no payload field exists).
- **EffectEntryInput** _(interface)_ - `interface EffectEntryInput`
  Caller-supplied fields for one entry. Everything else (`seq`, `at`) is assigned by the ledger.
- **EffectLedgerOptions** _(interface)_ - `interface EffectLedgerOptions`
  Server-level effect ledger configuration (see `server({ effectLedger })`).
- **EffectLedgerOverflowError** _(class)_ - `class EffectLedgerOverflowError`
  Thrown by `append` when the per-request entry bound is exceeded. Fails the request closed.
- **EffectLedgerSealedError** _(class)_ - `class EffectLedgerSealedError`
  Thrown by `append` after `seal()` - e.g. an effect attempted while streaming a response body.
- **EffectMetadata** _(interface)_ - `interface EffectMetadata`
  Token-only caller metadata shared by an effect intent and outcome.
- **EffectPhase** _(type)_ - `type EffectPhase = "intent" | "committed" | "failed" | "compensated"`
  Lifecycle phase of one effect. `intent` precedes execution; the rest describe its outcome.
- **LedgerSink** _(type)_ - `type LedgerSink = (ledger: SealedEffectLedger) => void | Promise<void>`
  Receives each sealed ledger once per request (only when it has entries). Implementations must not assume a payload: the ledger is token-only. A durable/tenant-scoped sink lives behind this seam.
- **MAX_COST_AXES** _(const)_ - `MAX_COST_AXES: 8`
  Most cost axes one entry may carry.
- **MIN_DIGEST_KEY_BYTES** _(const)_ - `MIN_DIGEST_KEY_BYTES: 16`
  Minimum digest key material. A short key would make the keyed digest brute-forceable.
- **MemoryLedgerSink** _(interface)_ - `interface MemoryLedgerSink`
  A local sink with a readable history of sealed requests.
- **MemoryLedgerSinkOptions** _(interface)_ - `interface MemoryLedgerSinkOptions`
  Bound the number of sealed ledgers retained in memory.
- **RequestLedger** _(interface)_ - `interface RequestLedger`
  Per-request ledger. `append` is synchronous (hot-path safe); `seal` is idempotent and async.
- **SealedEffectLedger** _(interface)_ - `interface SealedEffectLedger`
  The immutable result of sealing a request's ledger. Token-only; safe to hand to any sink.
- **attachEffectLedger** _(function)_ - `attachEffectLedger: (context: object, ledger: RequestLedger) => void`
  Framework wiring: attach a per-request ledger to a handler context. Not for application code.
- **computeEffectDigest** _(function)_ - `computeEffectDigest: (key: Uint8Array | CryptoKey, payload: Uint8Array) => Promise<string>`
  Keyed HMAC-SHA-256 digest (hex) of an effect payload, for replay/reconciliation matching without storing the payload.
- **createMemoryLedgerSink** _(function)_ - `createMemoryLedgerSink: (options?: MemoryLedgerSinkOptions) => MemoryLedgerSink`
  Bounded in-memory sink for tests and local development. Token-only, like every sink.
- **createRequestLedger** _(function)_ - `createRequestLedger: (options: CreateRequestLedgerOptions) => RequestLedger`
  Create a bounded per-request ledger. The server wires one per capability-declaring route.
- **effectLedgerOf** _(function)_ - `effectLedgerOf: (context: object) => RequestLedger | undefined`
  The request's effect ledger, when the server enabled one for this route. Read-only access.
- **normalizeEffectMetadata** _(function)_ - `normalizeEffectMetadata: (input: EffectMetadata) => EffectMetadata`
  Validate, copy, and freeze token-only effect metadata before it reaches a ledger or policy hook.
- **randomEffectDigestKey** _(function)_ - `randomEffectDigestKey: () => Uint8Array`
  Fresh random digest key (32 bytes). Per-process by default - persist one externally to correlate across restarts.

### `@nifrajs/core/logger`

- **LogFields** _(type)_ - `type LogFields = Record<string, unknown>`
  Structured, redacting logger. The framework logs through this interface so secrets/PII are scrubbed once, centrally (per the project's logging rule), not at each call site. Bring your own by passing `logger` to `server()`.
- **Logger** _(interface)_ - `interface Logger`
- **RedactOptions** _(interface)_ - `interface RedactOptions`
  Tunes redaction. Key-name redaction always runs. - `keyParts` - extra case-insensitive key fragments, added to the built-in denylist. - `valuePatterns` - regexes matched against string **values** *and* the log message; each match is replaced with the placeholder. This is the value-scanning hook for…
- **commonSecretPatterns** _(const)_ - `commonSecretPatterns: readonly RegExp[]`
  A conservative, high-signal set of patterns for {@link RedactOptions.valuePatterns}. Covers bearer tokens, JWTs, emails, and a few well-known key formats (Stripe, GitHub, AWS access-key ids). Chosen to minimize false positives; add your own (e.g. internal id formats) as needed. Every pattern is glo…
- **jsonLogger** _(function)_ - `jsonLogger: (write?: (line: string) => void, options?: RedactOptions) => Logger`
  The default logger: one redacted JSON object per line. `write` is injectable for tests or alternative sinks (defaults to stderr). `commonSecretPatterns` scrubs values and the log message by default. Pass `valuePatterns` to replace those patterns. Framework keys (`level`, `message`, `time`) always w…
- **redactLogFields** _(function)_ - `redactLogFields: (fields: LogFields, options?: RedactOptions) => LogFields`
  Deep-copy `fields`, replacing values under sensitive keys with the placeholder; cycle-safe. With `options.valuePatterns`, also scans string values for those patterns (opt-in). Without options, this is pure key-name redaction (the long-standing default).
- **silentLogger** _(const)_ - `silentLogger: Logger`
  Discards everything - for tests, or when log output is handled elsewhere.

### `@nifrajs/core/manifest`

- **BuildNifraManifestInput** _(interface)_ - `interface BuildNifraManifestInput`
  Provide route and policy evidence for manifest construction.
- **NifraManifest** _(interface)_ - `interface NifraManifest`
  Bind the ordered route inventory to a content hash.
- **NifraManifestAssurance** _(interface)_ - `interface NifraManifestAssurance`
  Record the rule and evidence for a manifest route.
- **NifraManifestCapabilities** _(interface)_ - `interface NifraManifestCapabilities`
  Record declared, evidenced and unproven capabilities.
- **NifraManifestChange** _(interface)_ - `interface NifraManifestChange`
  Describe one difference between route manifests.
- **NifraManifestDiff** _(interface)_ - `interface NifraManifestDiff`
  Summarize compatibility changes across two manifests.
- **NifraManifestRoute** _(interface)_ - `interface NifraManifestRoute`
  Combine a route contract with its policy metadata.
- **NifraManifestSignature** _(interface)_ - `interface NifraManifestSignature`
  Identify the signature and key used to authenticate a manifest.
- **NifraManifestSigner** _(interface)_ - `interface NifraManifestSigner`
  Supply signing or verification material for a manifest.
- **buildNifraManifest** _(function)_ - `buildNifraManifest: (input: BuildNifraManifestInput) => Promise<NifraManifest>`
  Build one fail-closed, deterministic manifest from already-evaluated assurance reports.
- **canonicalManifest** _(function)_ - `canonicalManifest: (manifest: Pick<NifraManifest, "manifestVersion" | "routes">) => string`
  Canonical bytes are stable across runtime, object-key order, and route registration order.
- **diffNifraManifests** _(function)_ - `diffNifraManifests: (before: NifraManifest, after: NifraManifest) => NifraManifestDiff`
  Contract changes reuse the route-diff engine; governance changes fail closed on expanded risk.
- **parseNifraManifest** _(function)_ - `parseNifraManifest: (content: string, source?: string) => Promise<NifraManifest>`
  Parse and hash-verify an emitted manifest before it is trusted by diff/codegen tooling.
- **parseNifraManifestSignature** _(function)_ - `parseNifraManifestSignature: (content: string, source?: string) => NifraManifestSignature`
  Parse the detached sidecar before selecting its operator-controlled public key.
- **serializeNifraManifest** _(function)_ - `serializeNifraManifest: (manifest: NifraManifest) => string`
  Byte-stable artifact serialization (including `contentHash`).
- **serializeNifraManifestSignature** _(function)_ - `serializeNifraManifestSignature: (signature: NifraManifestSignature) => string`
  Byte-stable serialization for the detached signature sidecar.
- **signNifraManifest** _(function)_ - `signNifraManifest: (manifest: NifraManifest, signer: NifraManifestSigner) => Promise<NifraManifestSignature>`
  Sign without handling private keys: the operator-supplied signer may call KMS/HSM/local WebCrypto.
- **verifyNifraManifestSignature** _(function)_ - `verifyNifraManifestSignature: (manifest: NifraManifest, signature: NifraManifestSignature, publicKey: CryptoKey) => Promise<boolean>`
  Verify the hash first, then the detached Ed25519 signature. Malformed/tampered input returns false.

### `@nifrajs/core/mcp`

- **mcp** _(function)_ - `mcp: () => IdentityPlugin`
  Enable MCP declarations on a server: `.use(mcp())` turns on `.tool()`, `.resource()`, and `.prompt()`. Applying it twice is a no-op (named plugin dedupe).

### `@nifrajs/core/methods`

- **MethodRoutesPlugin** _(interface)_ - `interface MethodRoutesPlugin<M extends string, Path extends string, S extends RouteSchema, Output, Ctx>`
  What `all()` and `method()` from `@nifrajs/core/methods` return: a plugin for `app.use()` that registers one handler under the methods `M` of `Path`. It is opaque - apply it with `use`, which reads the route's types from it and adds them to the app's registry.
- **all** _(function)_ - `all: { <Path extends string, S extends RouteSchema, H extends Handler<Path, S, Ctx>, Ctx = {}>(path: Path, schema: S, handler: H): MethodRoutesPlugin<Method, Path, S, OutputOf<H>, Ctx>; <Path extends string, H extends H…`
  Register one handler under every standard method: `app.use(all(path, handler))`.
- **isRegistrableMethod** _(function)_ - `isRegistrableMethod: (method: string) => boolean`
  Check the route method grammar and exclude methods reserved by the transport.
- **method** _(function)_ - `method: { <const M extends string, Path extends string, S extends RouteSchema, H extends Handler<Path, S, Ctx>, Ctx = {}>(name: M | readonly M[], path: Path, schema: S, handler: H): MethodRoutesPlugin<M, Path, S, Output…`
  Register one handler under the method, or the methods, you name: `app.use(method("PROPFIND", path, handler))`.

### `@nifrajs/core/mount`

- **BackendEvidenceProvider** _(type)_ - `type BackendEvidenceProvider = () => | ProjectEvidenceSnapshot | Promise<ProjectEvidenceSnapshot>`
- **BackendMount** _(interface)_ - `interface BackendMount<Env = unknown>`
- **BackendMountHandler** _(type)_ - `type BackendMountHandler<Env = unknown> = ( request: Request, platform?: Platform<Env>, ) => Response | Promise<Response>`
- **BackendPlatformBinder** _(type)_ - `type BackendPlatformBinder<Env = unknown> = (platform: Platform<Env>) => unknown`
- **BackendWebSocketMountHandler** _(type)_ - `type BackendWebSocketMountHandler<Env = unknown> = ( request: Request, platform?: Platform<Env>, ) => WebSocketUpgradeOutcome | Promise<WebSocketUpgradeOutcome>`
- **BackendWebSocketRuntimeProvider** _(type)_ - `type BackendWebSocketRuntimeProvider = () => unknown`
- **NIFRA_BACKEND_BIND_PLATFORM** _(const)_ - `NIFRA_BACKEND_BIND_PLATFORM: typeof NIFRA_BACKEND_BIND_PLATFORM`
  Bind platform fields to an in-process client without forwarding request headers.
- **NIFRA_BACKEND_EVIDENCE** _(const)_ - `NIFRA_BACKEND_EVIDENCE: typeof NIFRA_BACKEND_EVIDENCE`
  Optional offline assurance/evidence seam for composed applications.
- **NIFRA_BACKEND_MOUNT** _(const)_ - `NIFRA_BACKEND_MOUNT: typeof NIFRA_BACKEND_MOUNT`
  Global symbol so independently bundled copies of core/client/web still agree on the mount seam.
- **NIFRA_BACKEND_WS_MOUNT** _(const)_ - `NIFRA_BACKEND_WS_MOUNT: typeof NIFRA_BACKEND_WS_MOUNT`
  Optional symbol-keyed upgrade seam carried by an in-process client mount.
- **NIFRA_BACKEND_WS_RUNTIME** _(const)_ - `NIFRA_BACKEND_WS_RUNTIME: typeof NIFRA_BACKEND_WS_RUNTIME`
  Internal runtime-provider seam used when an in-process WebSocket backend is mounted in Bun.
- **NIFRA_PLATFORM_CLIENT_IP_DERIVED** _(const)_ - `NIFRA_PLATFORM_CLIENT_IP_DERIVED: typeof NIFRA_PLATFORM_CLIENT_IP_DERIVED`
  Mark a platform address that was derived from the request's forwarding chain.
- **hasResidentBody** _(function)_ - `hasResidentBody: (response: Response) => boolean`
  Whether {@link markResidentBody} recorded `response`. Another copy of this module did not.
- **markResidentBody** _(function)_ - `markResidentBody: (response: Response) => Response`
  Mark a response whose complete body was serialized in memory.
- **preRouteMountPaths** _(function)_ - `preRouteMountPaths: (app: unknown) => readonly string[]`
  List mounts that intercept a path before route matching.
- **recordResidentBodies** _(function)_ - `recordResidentBodies: () => void`
  Called by an in-process client: nothing else reads the record, so until then it can be skipped.
- **residentBodiesRecorded** _(const)_ - `residentBodiesRecorded: boolean`
  Set once an in-process client exists, so the leanest response lane records its bodies too.

### `@nifrajs/core/multipart`

- **MultipartLimits** _(interface)_ - `interface MultipartLimits`
  Per-route bounds on a multipart body. The total size is the route's `bodyLimit`.
- **MultipartValue** _(type)_ - `type MultipartValue = string | File | Array<string | File>`
  A value of the record handed to the schema: one part, or every part that shared the name.
- **multipartBody** _(function)_ - `multipartBody: <Schema extends StandardSchemaV1>(schema: Schema, limits?: MultipartLimits) => Schema`
  Opt a route's body schema into `multipart/form-data`. Returns a copy of `schema` that also reads multipart bodies; the schema itself is not changed, and JSON and urlencoded bodies still reach it. Opting in a schema that already was replaces its limits, and a schema that reads another media type thr…

### `@nifrajs/core/node-direct`

- **NodeServeOutcome** _(type)_ - `type NodeServeOutcome`
  What {@link Server.resolveNode} returns: either a plain-data render the `@nifrajs/node` adapter writes to the socket directly (`kind: "json"` - status + headers + cookies + a pre-stringified body, **no** undici `Response` built or drained), a marked buffered response body (`kind: "body"` - e.g.
- **nodeDirect** _(function)_ - `nodeDirect: () => IdentityPlugin`
  Enable `app.resolveNode()` for direct callers. Applying it twice is a no-op (named plugin dedupe).

### `@nifrajs/core/not-found`

- **NotFoundHandler** _(type)_ - `type NotFoundHandler<Env = unknown> = ( input: NotFoundInput<Env>, ) => MaybePromise<Response | undefined>`
  A handler that may answer a miss or defer to the default 404.
- **NotFoundInput** _(interface)_ - `interface NotFoundInput<Env = unknown>`
  What a {@link NotFoundHandler} is given: the request line and headers of a request no route matched.
- **notFound** _(function)_ - `notFound: <Env = unknown>(handler: NotFoundHandler<Env>) => IdentityPlugin`
  Answer requests no route matched with a handler of your own: `app.use(notFound(handler))`.

### `@nifrajs/core/pattern`

- **CompiledRoutePattern** _(interface)_ - `interface CompiledRoutePattern`
  Frozen route grammar and ordered capture names shared by matching and path generation.
- **FilledRoutePath** _(type)_ - `type FilledRoutePath = | { readonly ok: true; readonly path: string } | { readonly ok: false; readonly missing: readonly string[]; readonly invalid: readonly string[] }`
  Encoded path or the names of missing and invalid arguments.
- **MixedPart** _(type)_ - `type MixedPart = | { readonly t: "lit"; readonly v: string } | { readonly t: "param"; readonly name: string; readonly c?: ParamConstraint | undefined }`
  One literal or constrained capture in a mixed segment.
- **MixedSegmentShape** _(type)_ - `type MixedSegmentShape = readonly string[]`
  Ordered literals and capture positions used by the mixed-segment scanner.
- **ParamConstraint** _(interface)_ - `interface ParamConstraint`
  Validated character bounds or a finite list of allowed values.
- **RoutePatternMatch** _(type)_ - `type RoutePatternMatch = | { readonly matched: true; readonly params: Record<string, string> } | { readonly matched: false; readonly reason: "not-found" | "malformed" }`
  Decoded captures or the reason a standalone match failed.
- **RoutePatternSegment** _(type)_ - `type RoutePatternSegment`
  One static, mixed, parameter or wildcard segment of a compiled path.
- **browserPathSegment** _(function)_ - `browserPathSegment: (value: string) => string`
  Apply the browser's path spelling to a single segment.
- **compareMixedPartsSpecificity** _(function)_ - `compareMixedPartsSpecificity: (left: readonly MixedPart[], right: readonly MixedPart[]) => number`
  Rank mixed segments by literal weight and constraint specificity.
- **compareRoutePatternSpecificity** _(function)_ - `compareRoutePatternSpecificity: (left: CompiledRoutePattern, right: CompiledRoutePattern) => number`
  Core precedence: static > mixed > param > wildcard at the first differing segment, independent of registration order.
- **compileRoutePattern** _(function)_ - `compileRoutePattern: (path: string) => CompiledRoutePattern`
  Parse and validate Nifra's strict route grammar once. Trailing slashes remain significant.
- **constrainedParts** _(function)_ - `constrainedParts: (parts: readonly MixedPart[]) => readonly MixedPart[] | undefined`
  Return the parts that need a constraint check after capture.
- **decodePathSegment** _(function)_ - `decodePathSegment: (raw: string) => string | undefined`
  Decode a single path segment, returning undefined for malformed escapes.
- **decodeRouteParams** _(function)_ - `decodeRouteParams: (raw: Record<string, string>) => Record<string, string> | null`
  Decode router captures under one rule. Plain values take the zero-allocation path; malformed escapes return `null`, allowing HTTP to emit 400 while client navigation declines the match.
- **encodePathSegment** _(function)_ - `encodePathSegment: (value: string) => string`
  Encode a parameter as a single path segment and reject dot segments.
- **expandOptionalParams** _(function)_ - `expandOptionalParams: (pattern: string) => readonly string[]`
  Expand trailing optional parameters into concrete patterns before registration.
- **fillRoutePath** _(function)_ - `fillRoutePath: (pattern: string | CompiledRoutePattern, params: Readonly<Record<string, string | undefined>>) => FilledRoutePath`
  Encode route parameters and report values that cannot round-trip through the pattern.
- **isSameOriginPath** _(function)_ - `isSameOriginPath: (value: string) => boolean`
  Accept absolute paths that stay on the same origin after browser normalization.
- **matchMixedSegment** _(function)_ - `matchMixedSegment: (shape: MixedSegmentShape, segment: string, out: string[], checked?: readonly MixedPart[]) => boolean`
  Capture one mixed segment without compiling user-supplied regular expressions.
- **matchRoutePattern** _(function)_ - `matchRoutePattern: (compiled: CompiledRoutePattern, pathname: string) => RoutePatternMatch`
  Match one compiled pattern and return decoded captures. The caller decides cross-pattern order.
- **mixedSegmentShape** _(function)_ - `mixedSegmentShape: (parts: readonly MixedPart[]) => MixedSegmentShape`
  Lay a mixed segment's parts out as a {@link MixedSegmentShape}. Done once, at registration.
- **mixedSegmentSource** _(function)_ - `mixedSegmentSource: (parts: readonly MixedPart[]) => string`
  Build an escaped matcher source that also identifies equivalent mixed shapes.
- **paramConstraint** _(function)_ - `paramConstraint: (text: string) => ParamConstraint | undefined`
  Parse a fixed constraint grammar without compiling arbitrary regular expressions.
- **sortRoutesBySpecificity** _(function)_ - `sortRoutesBySpecificity: <T extends { readonly pattern: CompiledRoutePattern; }>(routes: T[]) => T[]`
  Order routes in place using the trie's precedence rules.

### `@nifrajs/core/range`

- **ByteRange** _(interface)_ - `interface ByteRange`
  A closed interval of byte offsets.
- **ByteRangeResult** _(type)_ - `type ByteRangeResult = | { readonly kind: "none" } | { readonly kind: "unsatisfiable" } | { readonly kind: "satisfiable"; readonly ranges: readonly ByteRange[] }`
  Distinguish an ignored range header from a satisfiable or unsatisfiable request.
- **parseByteRange** _(function)_ - `parseByteRange: (value: string | null, size: number) => ByteRangeResult`
  Parse an HTTP `Range: bytes=...` header against a known representation size.

### `@nifrajs/core/reconciliation-worker`

- **MemoryReconciliationLeaseStore** _(class)_ - `class MemoryReconciliationLeaseStore`
  Coordinate leases in one process for tests.
- **ReconciliationLease** _(interface)_ - `interface ReconciliationLease`
  Identify a lease and its last durable checkpoint.
- **ReconciliationLeaseStore** _(interface)_ - `interface ReconciliationLeaseStore`
  Coordinate exclusive scans and persist their progress.
- **ReconciliationWorkerEvent** _(type)_ - `type ReconciliationWorkerEvent`
  Describe a worker transition without including record payloads.
- **ReconciliationWorkerOptions** _(interface)_ - `interface ReconciliationWorkerOptions<Finding>`
  Configure a leased scan and its finding handler.
- **ReconciliationWorkerResult** _(interface)_ - `interface ReconciliationWorkerResult`
  Report progress for this worker invocation.
- **runEffectReconciliationWorker** _(function)_ - `runEffectReconciliationWorker: (store: DurableEffectStore, options: SpecializedWorkerOptions<EffectReconciliationFinding>) => Promise<ReconciliationWorkerResult>`
  Run a leased scan of durable effects.
- **runReconciliationWorker** _(function)_ - `runReconciliationWorker: <Finding>(options: ReconciliationWorkerOptions<Finding>) => Promise<ReconciliationWorkerResult>`
  Checkpoint a page only after its findings have been handled.
- **runSagaReconciliationWorker** _(function)_ - `runSagaReconciliationWorker: (store: SagaStore, options: SpecializedWorkerOptions<SagaReconciliationFinding>) => Promise<ReconciliationWorkerResult>`
  Run a leased scan of durable sagas.

### `@nifrajs/core/reflection`

- **HookKind** _(type)_ - `type HookKind`
  Where each registered hook came from, for `reflectHooks` (`nifra routes --hooks`). Development-only: every write sits behind the inline `process.env.NODE_ENV !== "production"` guard at its call site in `server.ts`, so a production define folds the writes away and this module drops out of the bundle…
- **JsonSchema** _(type)_ - `type JsonSchema = boolean | Readonly<Record<string, unknown>>`
  JSON Schema permits either a schema object or the boolean schemas `true` and `false`.
- **ReflectedHook** _(interface)_ - `interface ReflectedHook`
  One hook that runs for a route or an unmatched path: what it is, who added it, and where.
- **ReflectedHookReport** _(interface)_ - `interface ReflectedHookReport`
  Collect route and unmatched hooks with their origin coverage.
- **ReflectedMergeAuthGap** _(type)_ - `type ReflectedMergeAuthGap = MergeAuthGapTag`
  A `merge()` that authenticates none of its routes under a parent that authenticates its own.
- **ReflectedMount** _(interface)_ - `interface ReflectedMount`
  A mounted child (`mount()`, `mountFetch()`) whose routes route reflection cannot see.
- **ReflectedMountRoute** _(interface)_ - `interface ReflectedMountRoute`
  A route an opaque mount declares, normalized: method upper-cased, capabilities deduplicated.
- **ReflectedRoute** _(interface)_ - `interface ReflectedRoute`
  Capture the method, path and metadata exposed by a route.
- **ReflectedRouteHooks** _(interface)_ - `interface ReflectedRouteHooks`
  List hooks in execution order for one route.
- **ReflectedRouteSchema** _(interface)_ - `interface ReflectedRouteSchema`
  Describe the schemas available for a registered route.
- **ReflectedSchemaField** _(interface)_ - `interface ReflectedSchemaField`
  One top-level property of an introspectable object schema.
- **ReflectedUnmatchedHooks** _(interface)_ - `interface ReflectedUnmatchedHooks`
  The hooks a path under `prefix` that no route matches still runs - its 404s and 405s.
- **SchemaReflection** _(interface)_ - `interface SchemaReflection`
  Validation and introspection capabilities discovered for one schema-like value.
- **SchemaSide** _(type)_ - `type SchemaSide = "input" | "output"`
  Which side of a schema to describe: the value a request sends, or the value a response carries.
- **declaredHeaderNames** _(function)_ - `declaredHeaderNames: (schema: object) => readonly string[] | undefined`
  The names a closed header schema declares, or `undefined` when it is open or lists no names. Every client sends headers no route declares (`host`, `user-agent`, `accept`), so a closed schema fed the whole record would refuse all real traffic; it is fed the names it declares instead, which is also h…
- **reflectHooks** _(function)_ - `reflectHooks: (source: unknown) => ReflectedHookReport`
  Every hook that actually runs for each route, and for each prefix's unmatched paths, with the plugin that registered it and where: the app, a `group()`, a `merge()`d server, or a `mount()`ed one.
- **reflectMergeAuthGaps** _(function)_ - `reflectMergeAuthGaps: (source: unknown) => readonly ReflectedMergeAuthGap[]`
  Every `merge()` in the app, its merged servers included, whose server authenticates none of its routes while the parent's order-scoped auth - an `authenticate()` stage, or `authenticated` evidence scoped to subsequent routes - covers the parent's own: that auth never runs for a merged route.
- **reflectMounts** _(function)_ - `reflectMounts: (source: unknown) => readonly ReflectedMount[]`
  The mounts on an app that route reflection cannot see into, sorted by path.
- **reflectRouteSites** _(function)_ - `reflectRouteSites: (source: unknown) => ReadonlyMap<string, string>`
  Where each route was registered: `METHOD /path` (`WS` for a socket) mapped to the `file:line:col` of the call outside nifra's core that registered it, through every `group()` and `merge()`.
- **reflectRoutes** _(function)_ - `reflectRoutes: (source: unknown) => readonly ReflectedRoute[]`
  Safely enumerate and normalize route descriptors from an app or descriptor array, and a server's WebSocket routes under the pseudo-method `"WS"`.
- **reflectSchema** _(function)_ - `reflectSchema: (value: unknown, side?: SchemaSide) => SchemaReflection`
  Reflect a Standard Schema, Nifra/TypeBox schema carrier, or raw JSON Schema.

### `@nifrajs/core/replay`

- **CompatibleReplayFile** _(type)_ - `type CompatibleReplayFile = ReplayFile | LegacyContractReplayFile | LegacyFailureReplayFile`
  Accept current replay metadata or a legacy recording.
- **LegacyContractReplayFile** _(interface)_ - `interface LegacyContractReplayFile`
  Existing adversarial contract replay metadata. Kept as a compatibility envelope.
- **LegacyFailureReplayFile** _(interface)_ - `interface LegacyFailureReplayFile`
  Existing deterministic failure-lab replay metadata. Kept as a compatibility envelope.
- **ReplayFile** _(interface)_ - `interface ReplayFile`
  Versioned, token-only replay metadata shared by verification tools.
- **defineReplayFile** _(function)_ - `defineReplayFile: (input: Omit<ReplayFile, "version">) => ReplayFile`
  Validate the identity and digest of a recording.
- **parseCompatibleReplayFile** _(function)_ - `parseCompatibleReplayFile: (value: unknown) => CompatibleReplayFile`
  Parse the unified format while preserving the two pre-existing token-only replay shapes.
- **parseReplayFile** _(function)_ - `parseReplayFile: (value: unknown) => ReplayFile`
  Validate version one metadata without accepting legacy shapes.

### `@nifrajs/core/response-contract`

- **ResponseContractDefinition** _(interface)_ - `interface ResponseContractDefinition`
  Success and status-specific error schemas captured by one route at registration time.
- **ResponseContractMode** _(type)_ - `type ResponseContractMode = "warn" | "enforce"`
  How hard a declared `response` schema is held.
- **ResponseContractOptions** _(interface)_ - `interface ResponseContractOptions`
- **ResponseContractOutcome** _(type)_ - `type ResponseContractOutcome`
  The outcome of checking one handler result against its declared response schema.
- **ResponseContractReport** _(interface)_ - `interface ResponseContractReport`
  One response the contract reported on, passed to {@link ResponseContractOptions.onReport}.
- **ResponseContractRuntime** _(interface)_ - `interface ResponseContractRuntime`
  What the server holds when the plugin is installed. The kernel calls `check` through this object and never imports the implementation, so an app that does not install the plugin does not carry it.
- **checkResponseContract** _(function)_ - `checkResponseContract: (schema: StandardSchemaV1, result: unknown, mode: "warn" | "enforce", options?: ResponseContractOptions) => ResponseContractOutcome | Promise<ResponseContractOutcome>`
  Check one result against the route's declared response schema.
- **checkRouteResponseContract** _(function)_ - `checkRouteResponseContract: (definition: ResponseContractDefinition, result: unknown, mode: "warn" | "enforce", jsonReply?: { readonly body: unknown; }, options?: ResponseContractOptions) => ResponseContractOutcome | Pr…`
  Check a route's success or status-specific error payload. Plain `status()` results retain their status while enforcement replaces only the body with the validator's output. A `c.json(...)` reply is held to the contract through the value it was built from (`jsonReply`). Any other raw `Response` rema…
- **responseContract** _(function)_ - `responseContract: (mode?: ResponseContractMode, options?: ResponseContractOptions) => IdentityPlugin`
  Hold every route's declared `response` schema to what the handler actually returned.

### `@nifrajs/core/response-observer`

- **NodeResponseBodyHook** _(type)_ - `type NodeResponseBodyHook = ( body: string | Uint8Array, response: NodeResponseContext, req: NodeRequestContext, status: number, ) => MaybePromise<string | Uint8Array | ResponseBodyReplacement | undefined>`
  Native equivalent of a paired `onResponseBody` hook.
- **RenderBodyHook** _(type)_ - `type RenderBodyHook = ( body: string, headers: RenderHeadersView, req: NodeRequestContext, status: number, ) => Uint8Array | undefined`
  A synchronous fast path for a body hook, run when the framework renders a returned value.
- **RenderHeadersView** _(type)_ - `type RenderHeadersView = Pick<ResponseHeadersView, "get" | "has" | "set" | "delete">`
  The header view a {@link RenderBodyHook} gets: no `append`, as the headers are one plain record.
- **RepeatedPrefix** _(interface)_ - `interface RepeatedPrefix`
  What {@link markRepeatedPrefix} recorded for a chunk.
- **ResponseBodyHook** _(type)_ - `type ResponseBodyHook = ( body: string | Uint8Array, headers: ResponseHeadersView, req: NodeRequestContext, status: number, ) => MaybePromise<string | Uint8Array | ResponseBodyReplacement | undefined>`
  A portable post-serialization body hook.
- **ResponseHeadersHook** _(type)_ - `type ResponseHeadersHook = ( headers: ResponseHeadersView, req: NodeRequestContext, status: number, ) => MaybePromise<void>`
  A portable header-only response hook.
- **ResponseObserverMethods** _(interface)_ - `interface ResponseObserverMethods`
- **ResponseObserverPlugin** _(type)_ - `type ResponseObserverPlugin = (<S extends AnyServer>( app: S, ) => ResponseObserverServer<S>) & { readonly pluginName?: string }`
  A plugin that enables response header, body, and raw-response observation methods.
- **ResponseObserverRuntime** _(interface)_ - `interface ResponseObserverRuntime`
- **ResponseObserverServer** _(type)_ - `type ResponseObserverServer<S extends AnyServer> = S & import("@nifrajs/kit/response-observer").ResponseObserverMethods`
  A server shape with the opt-in response observation methods installed.
- **markRepeatedPrefix** _(function)_ - `markRepeatedPrefix: (chunk: Uint8Array, source: Uint8Array, length: number) => void`
  Record that `chunk` starts with the first `length` bytes of `source`: bytes its producer sends again in later responses and never changes, such as a cached page shell. A response observer that transforms streamed bodies may keep its work on those bytes, keyed by `source`, and reuse it. It must chec…
- **repeatedPrefixOf** _(const)_ - `repeatedPrefixOf: (chunk: Uint8Array) => RepeatedPrefix | undefined`
  The repeated prefix {@link markRepeatedPrefix} recorded for `chunk`, if any.
- **responseObserver** _(function)_ - `responseObserver: () => ResponseObserverPlugin`
  Enable the response observation methods on a server.
- **withResponseObserver** _(function)_ - `withResponseObserver: <T extends object>(middleware: T) => T`
  Attach the opt-in observer runtime to a middleware bundle that uses response observation.

### `@nifrajs/core/router`

- **EMPTY_PARAMS** _(const)_ - `EMPTY_PARAMS: Record<string, string>`
  Shared immutable result for routes without captures.
- **METHODS** _(const)_ - `METHODS: readonly ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS", "QUERY"]`
  The standard HTTP methods: the ones the typed registry and the typed client know. Each has a server builder except `QUERY` (RFC 9110's safe, idempotent read with a body), which `method()` registers.
- **Method** _(type)_ - `type Method = (typeof METHODS)[number]`
  A built-in router method.
- **RouteMethod** _(type)_ - `type RouteMethod = Method | (string & {})`
  A built-in or application-defined route method.
- **Router** _(class)_ - `class Router<T>`
  Match registered routes by method and encoded path using a segment trie.
- **RouterMatch** _(type)_ - `type RouterMatch<T>`
  A method-specific route match or the reason dispatch must continue.
- **isRegistrableMethod** _(function)_ - `isRegistrableMethod: (method: string) => boolean`
  Check the route method grammar and exclude methods reserved by the transport.

### `@nifrajs/core/schema`

- **InferInput** _(type)_ - `type InferInput<Schema extends StandardSchemaV1> = NonNullable< Schema["~standard"]["types"] >["input"]`
  Extract the accepted input type.
- **InferOutput** _(type)_ - `type InferOutput<Schema extends StandardSchemaV1> = NonNullable< Schema["~standard"]["types"] >["output"]`
  Extract the validated output type.
- **StandardFailure** _(interface)_ - `interface StandardFailure`
  Carry the validation issues.
- **StandardIssue** _(interface)_ - `interface StandardIssue`
  A validation issue with an optional path through the input.
- **StandardPathSegment** _(interface)_ - `interface StandardPathSegment`
  Identify a property on the validation path.
- **StandardResult** _(type)_ - `type StandardResult<Output> = StandardSuccess<Output> | StandardFailure`
  Describe a validated value or a collection of issues.
- **StandardSchemaProps** _(interface)_ - `interface StandardSchemaProps<Input = unknown, Output = Input>`
  Expose vendor metadata and validation for a schema.
- **StandardSchemaV1** _(interface)_ - `interface StandardSchemaV1<Input = unknown, Output = Input>`
  Standard Schema v1 validator contract (standardschema.dev, MIT).
- **StandardSuccess** _(interface)_ - `interface StandardSuccess<Output>`
  Carry the validated output.
- **StandardTypes** _(interface)_ - `interface StandardTypes<Input = unknown, Output = Input>`
  Associate schema input and output types.
- **ValidationOutcome** _(type)_ - `type ValidationOutcome<Output> = | { readonly ok: true; readonly value: Output } | { readonly ok: false; readonly issues: ReadonlyArray<StandardIssue> }`
  Discriminate validated values from issues.
- **formatStandardIssues** _(function)_ - `formatStandardIssues: (issues: ReadonlyArray<StandardIssue>) => string`
  Format Standard Schema issues consistently across server and client contract diagnostics.
- **validateStandard** _(function)_ - `validateStandard: <Schema extends StandardSchemaV1>(schema: Schema, value: unknown) => ValidationOutcome<InferOutput<Schema>> | Promise<ValidationOutcome<InferOutput<Schema>>>`
  Run a Standard Schema and normalize the result. Sync validators stay sync; async validators are awaited.

### `@nifrajs/core/seo`

- **RobotsOptions** _(interface)_ - `interface RobotsOptions`
  Configure crawler rules and sitemap locations.
- **RobotsRule** _(interface)_ - `interface RobotsRule`
  Access directives scoped to one or more crawlers.
- **SitemapChangeFreq** _(type)_ - `type SitemapChangeFreq = | "always" | "hourly" | "daily" | "weekly" | "monthly" | "yearly" | "never"`
  A change frequency recognized by the sitemap protocol.
- **SitemapEntry** _(interface)_ - `interface SitemapEntry`
  A URL and its optional indexing hints.
- **SitemapOptions** _(interface)_ - `interface SitemapOptions`
  Provide a base URL for relative sitemap entries.
- **robots** _(function)_ - `robots: (options: RobotsOptions) => string`
  Build a `robots.txt` body from grouped rules plus optional `Sitemap:`/`Host:` lines.
- **sitemap** _(function)_ - `sitemap: (entries: readonly SitemapEntry[], options?: SitemapOptions) => string`
  Build a `<urlset>` sitemap XML document from `entries`. Throws on out-of-spec input (dev-time data).

### `@nifrajs/core/serve-static`

- **HashedFiles** _(type)_ - `type HashedFiles = Iterable<string> | readonly RegExp[] | ((pathname: string) => boolean)`
  Which files {@link ServeStaticOptions.hashedFiles} names: paths, patterns, or a predicate.
- **IMMUTABLE** _(const)_ - `IMMUTABLE: "public, max-age=31536000, immutable"`
  `cache-control` for a content-hashed file: its name changes with its bytes.
- **ONE_DAY** _(const)_ - `ONE_DAY: "public, max-age=86400"`
  `cache-control` for a file that keeps its name across deploys, as a build's `public/` files do.
- **ServeStaticOptions** _(interface)_ - `interface ServeStaticOptions`
  One directory `serveStatic()` serves under a URL prefix: the same options on Bun (`@nifrajs/core/serve-static`), `@nifrajs/node` and `@nifrajs/deno`. Each runtime reads the files with its own fastest file API; which request a mount takes, and how it answers, is decided here.
- **serveStatic** _(function)_ - `serveStatic: (mounts: ServeStaticOptions | readonly ServeStaticOptions[]) => (request: Request) => Promise<Response | undefined> | undefined`
  Serve GET and HEAD requests from the first matching file mount.

### `@nifrajs/core/server`

- **AdmissionController** _(interface)_ - `interface AdmissionController`
  A capacity-admission gate. Decides, per request, whether the instance has capacity to run it now - bounding *concurrency*, which rate limits (frequency) and deadlines (duration) do not. Provide an implementation (see `@nifrajs/middleware`'s `createAdmissionController`) as {@link ServerOptions.admis…
- **AdmissionDecision** _(type)_ - `type AdmissionDecision = | { readonly admitted: true; release(): void } | { readonly admitted: false; readonly response: Response }`
  The outcome of a capacity-admission decision. `admitted` requests carry a `release` the server calls exactly once when the response is finalized; a shed request carries a ready `429` Response.
- **AnyServer** _(type)_ - `type AnyServer = Server<any, any, any>`
- **AuthHeaders** _(interface)_ - `interface AuthHeaders`
  The deliberately narrow header surface given to an authentication provider.
- **AuthMaybePromise** _(type)_ - `type AuthMaybePromise<T> = T | Promise<T>`
  A promise-or-value return used by authentication providers.
- **AuthenticationFailure** _(interface)_ - `interface AuthenticationFailure`
- **AuthenticationFailureReason** _(type)_ - `type AuthenticationFailureReason = "unauthenticated" | "forbidden" | "unavailable"`
- **AuthenticationInput** _(interface)_ - `interface AuthenticationInput<Env = unknown>`
  The authentication trust boundary. A stage runs before input validation, so everything here is untrusted: route parameters and the query select an identity policy or carry a credential, and stay unvalidated strings until the route's own validation completes.
- **AuthenticationResult** _(type)_ - `type AuthenticationResult<Principal> = | AuthenticationSuccess<Principal> | AuthenticationFailure`
- **AuthenticationStage** _(interface)_ - `interface AuthenticationStage<Principal = unknown, Env = unknown>`
  A dedicated authentication stage. Stages are captured by route scope at registration time and execute before input validation on required protected routes.
- **AuthenticationSuccess** _(interface)_ - `interface AuthenticationSuccess<Principal>`
- **Context** _(interface)_ - `interface Context<Path extends string = string, S extends RouteSchema = RouteSchema>`
  Handler context. `params` are inferred from the path; `body` and `query` are the validated outputs of their schemas when declared (else `undefined` / raw `URLSearchParams`).
- **ContextPlugin** _(type)_ - `type ContextPlugin<D extends object> = (<R extends Registry, Ctx>( app: Server<R, Ctx>, ) => Server<R, Ctx & D>) & { readonly pluginName?: string }`
  A named plugin built with `defineContextPlugin`: it adds the context `D` to every handler downstream while threading the caller's route registry and existing context UNCHANGED. This is the type `definePlugin` cannot express - `definePlugin` infers its parameter from an untyped `(app) => ...` arrow,…
- **CookieOptions** _(interface)_ - `interface CookieOptions`
  Attributes for a `Set-Cookie`. `expires` is a `Date`; `maxAge` is in **seconds**.
- **CookieSecret** _(type)_ - `type CookieSecret = string | readonly string[]`
  A signing secret, or a rotation list of them. With a list, **the first secret signs** and verification accepts **any** entry - so rotation is: prepend the new secret, keep the old one until every cookie signed by it has expired, then drop it. An empty list throws.
- **DeclaredMountRoute** _(interface)_ - `interface DeclaredMountRoute`
  One route an opaque mount serves, as the app states it.
- **DefinePluginResult** _(type)_ - `type DefinePluginResult<In extends PluginHost, Out extends PluginHost> = ServerTypeUnpinned<In> extends true ? PluginTypeCollapsed : NifraPlugin<In, Out>`
- **DurableObjectNamespaceLike** _(interface)_ - `interface DurableObjectNamespaceLike`
  Structural view of a Cloudflare Durable Object namespace binding - keeps `@cloudflare/workers-types` out of `@nifrajs/core`. The real `DurableObjectNamespace` satisfies it.
- **ExecutionContext** _(interface)_ - `interface ExecutionContext`
  A Cloudflare Workers-style execution context (the `fetch` 3rd arg). Structural - only `waitUntil` is used; declared here so `@nifrajs/core` needs no Workers type dependency.
- **FRAMEWORK_NAME** _(const)_ - `FRAMEWORK_NAME: "Nifra"`
  Shared brand for user-facing errors.
- **FetchApp** _(interface)_ - `interface FetchApp<Env = unknown>`
- **FrameworkError** _(class)_ - `class FrameworkError`
  A framework failure with a stable code for programmatic handling.
- **FrameworkName** _(type)_ - `type FrameworkName = typeof FRAMEWORK_NAME`
  The literal brand used in framework diagnostics.
- **Handler** _(type)_ - `type Handler<Path extends string, S extends RouteSchema = RouteSchema, Ctx = EmptyContext> = (ctx: Context<Path, S> & Ctx) => MaybePromise<ResponseOf<S>>`
- **IdentityPlugin** _(type)_ - `type IdentityPlugin<AddedHookOutput = never> = (<R extends Registry, Ctx, HookOutput>( app: Server<R, Ctx, HookOutput>, ) => Server<R, Ctx, HookOutput | AddedHookOutput>) & { readonly pluginName?: string }`
  A named type-identity plugin built with `defineIdentityPlugin`. It returns the same concrete server type it receives, preserving the caller's typed registry and context across `.use()` while still allowing the plugin to register runtime hooks or handlers.
- **InferInput** _(type)_ - `type InferInput<Schema extends StandardSchemaV1> = NonNullable< Schema["~standard"]["types"] >["input"]`
  Extract the accepted input type.
- **InferOutput** _(type)_ - `type InferOutput<Schema extends StandardSchemaV1> = NonNullable< Schema["~standard"]["types"] >["output"]`
  Extract the validated output type.
- **JoinRoutePath** _(type)_ - `` type JoinRoutePath<Prefix extends string, Path extends string> = Path extends "/" ? Prefix : `${Prefix}${Path}` ``
  Join a group prefix and a route path the way `Server.group` does at runtime: a group's `/` route serves the prefix itself (no trailing slash), every other path is appended verbatim.
- **LambdaEvent** _(type)_ - `type LambdaEvent = LambdaV2Event | LambdaV1Event`
- **LambdaHandler** _(type)_ - `type LambdaHandler = (event: LambdaEvent, context?: unknown) => Promise<LambdaResponse>`
- **LambdaResponse** _(type)_ - `type LambdaResponse = PlatformResponse`
- **LambdaV1Event** _(interface)_ - `interface LambdaV1Event`
- **LambdaV2Event** _(interface)_ - `interface LambdaV2Event`
- **ListenTlsOptions** _(interface)_ - `interface ListenTlsOptions`
  TLS for `listen()`: serve HTTPS from Bun itself, with no proxy in front. `cert` and `key` are PEM, as text or as the file's bytes (`readFileSync("cert.pem")`); `passphrase` unlocks an encrypted key.
- **LogFields** _(type)_ - `type LogFields = Record<string, unknown>`
  Structured, redacting logger. The framework logs through this interface so secrets/PII are scrubbed once, centrally (per the project's logging rule), not at each call site. Bring your own by passing `logger` to `server()`.
- **Logger** _(interface)_ - `interface Logger`
- **METHODS** _(const)_ - `METHODS: readonly ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS", "QUERY"]`
  The standard HTTP methods: the ones the typed registry and the typed client know. Each has a server builder except `QUERY` (RFC 9110's safe, idempotent read with a body), which `method()` registers.
- **McpPromptDescriptor** _(interface)_ - `interface McpPromptDescriptor`
  An app-declared MCP prompt - a reusable prompt template an agent can fetch through `nifra mcp`.
- **McpResourceDescriptor** _(interface)_ - `interface McpResourceDescriptor`
  An app-declared MCP resource - read-only data an agent can fetch through `nifra mcp`.
- **Method** _(type)_ - `type Method = (typeof METHODS)[number]`
  A built-in router method.
- **Middleware** _(type)_ - `type Middleware = WebMiddleware<Context>`
  A bundle of lifecycle hooks applied together via {@link Server.use} - the unit `@nifrajs/middleware` ships (cors, security headers, rate-limit). Every hook is optional and wired to its lifecycle point; the hooks of several bundles run in the order the bundles were applied. Middleware carrying a por…
- **MountFetchOptions** _(interface)_ - `interface MountFetchOptions`
  Options for a legacy fetch-handler mount.
- **MountOptions** _(interface)_ - `interface MountOptions<Env = unknown>`
  Options for a first-class composed mount.
- **MountableApp** _(interface)_ - `interface MountableApp<Env = unknown>`
  A fetch app that may also participate in adapter-owned WebSocket upgrades when mounted.
- **NetlifyEvent** _(interface)_ - `interface NetlifyEvent`
- **NetlifyHandler** _(type)_ - `type NetlifyHandler = (event: NetlifyEvent) => Promise<PlatformResponse>`
- **NifraFeatureVersion** _(type)_ - `type NifraFeatureVersion = FeatureVersionOf<Version>`
- **NifraPlugin** _(type)_ - `type NifraPlugin<In extends PluginHost = AnyServer, Out extends PluginHost = In> = (( app: In, ) => Out) & { readonly pluginName?: string }`
  A nifra **plugin**: a function that augments an app - calling `use`/`derive`/`decorate` and/or registering routes - and returns it. Because `derive`/`decorate` are type-threaded, an **inline** `app.use((a) => a.derive(...).decorate(...))` carries the added context to handlers defined after it (the …
- **NifraWebSocket** _(interface)_ - `interface NifraWebSocket<Data = unknown>`
  The portable socket handed to WS lifecycle callbacks. Each adapter wraps its native socket.
- **NodeRequestContext** _(interface)_ - `interface NodeRequestContext`
  Allocation-light request view used by portable and Node-native header middleware.
- **NodeRequestHook** _(type)_ - `type NodeRequestHook = ( request: NodeRequestContext, platform?: Platform, ) => MaybePromise<Response | undefined>`
  Native equivalent of a paired `onRequest` hook. It may short-circuit, but cannot rewrite a request.
- **NodeResponseContext** _(interface)_ - `interface NodeResponseContext`
  Response view used by Node-direct middleware.
- **NodeResponseHook** _(type)_ - `type NodeResponseHook = ( response: NodeResponseContext, req: NodeRequestContext, ) => MaybePromise<void>`
  Native equivalent of a paired `onResponse` hook. It must preserve the Web hook's header semantics.
- **NodeServeOutcome** _(type)_ - `type NodeServeOutcome`
  What {@link Server.resolveNode} returns: either a plain-data render the `@nifrajs/node` adapter writes to the socket directly (`kind: "json"` - status + headers + cookies + a pre-stringified body, **no** undici `Response` built or drained), a marked buffered response body (`kind: "body"` - e.g.
- **OnRequestResult** _(type)_ - `type OnRequestResult = Response | ResponseResult | Request | undefined`
- **OpaqueMountDeclaration** _(interface)_ - `interface OpaqueMountDeclaration`
  An opaque mount's reason plus the routes it serves. Assurance lists those routes as declared, not analyzed: their capabilities are the mount's word, checked against the policy but never proven.
- **Params** _(type)_ - `type Params<Path extends string>`
  The params a handler for `Path` reads. A parameter in a trailing optional run is optional, since the one handler serves the path with and without it: `/users/:id?` → `{ id?: string }`.
- **PlainRender** _(interface)_ - `interface PlainRender`
  A JSON response represented as plain data until the selected adapter writes it.
- **Platform** _(interface)_ - `interface Platform<Env = unknown>`
  Runtime bindings and request lifetime supplied by a platform adapter.
- **PlatformResponse** _(interface)_ - `interface PlatformResponse`
- **PluginTypeCollapsed** _(interface)_ - `interface PluginTypeCollapsed`
  What `definePlugin` returns when its `apply` argument never pinned the input server type - the `definePlugin("x", (app) => ...)` arrow, where `app` falls back to `AnyServer`.
- **PrefixRegistry** _(type)_ - `type PrefixRegistry<Prefix extends string, R extends Registry> = { [Path in keyof R & string as JoinRoutePath<Prefix, Path>]: R[Path] }`
  Re-key a registry under a static path prefix. Route info (params, schemas, responses) is carried unchanged: a prefix is static text, so it adds no params and cannot change any route's contract.
- **Prettify** _(type)_ - `type Prettify<T> = { [K in keyof T]: T[K] } & {}`
  Flattens an intersection into a single object type for readable hovers.
- **PromptArgument** _(interface)_ - `interface PromptArgument`
  One declared argument of an MCP prompt, surfaced in `prompts/list`.
- **PromptMessage** _(interface)_ - `interface PromptMessage`
  A message in an MCP prompt's rendered output (see {@link Server.prompt}).
- **ROUTE_PATTERN_OVERLAP_MAX_STATES** _(const)_ - `ROUTE_PATTERN_OVERLAP_MAX_STATES: 100000`
  Hard budget for the offline route-language intersection. Never use this on the request path.
- **RedactOptions** _(interface)_ - `interface RedactOptions`
  Tunes redaction. Key-name redaction always runs. - `keyParts` - extra case-insensitive key fragments, added to the built-in denylist. - `valuePatterns` - regexes matched against string **values** *and* the log message; each match is replaced with the placeholder. This is the value-scanning hook for…
- **Registry** _(type)_ - `type Registry = Record<string, Record<string, RouteInfo>>`
  The accumulated, type-level map of every route on a Server: path → method → RouteInfo.
- **RequestLocal** _(interface)_ - `interface RequestLocal<T>`
  One request-local slot from {@link requestLocal}.
- **RequestPath** _(type)_ - `type RequestPath<Path extends string> = string extends Path ? string : RoutePaths<Path> extends infer Form extends string ? Form extends unknown ? PathText<Form> : never : never`
  The text of a request a route path serves, as a template: `/users/:id` → `` `/users/${string}` ``, `/files/:name.json` → `` `/files/${string}.json` ``, `/files/*path` → `` `/files/${string}` ``. Literal text is kept, so a value has to carry it. A constraint is not checked - `/users/:id{[0-9]+}` is …
- **ResponseBodyHook** _(type)_ - `type ResponseBodyHook = ( body: string | Uint8Array, headers: ResponseHeadersView, req: NodeRequestContext, status: number, ) => MaybePromise<string | Uint8Array | ResponseBodyReplacement | undefined>`
  A portable post-serialization body hook.
- **ResponseBodyReplacement** _(interface)_ - `interface ResponseBodyReplacement`
  A body hook's structured replacement: new bytes (or `null` to drop the body) and/or a status.
- **ResponseControls** _(interface)_ - `interface ResponseControls`
  Mutable response controls a handler may write to before returning.
- **ResponseFinalization** _(interface)_ - `interface ResponseFinalization`
  The terminal response-pipeline outcome observed after every transforming `onResponse` hook.
- **ResponseHeadersHook** _(type)_ - `type ResponseHeadersHook = ( headers: ResponseHeadersView, req: NodeRequestContext, status: number, ) => MaybePromise<void>`
  A portable header-only response hook.
- **ResponseHeadersView** _(interface)_ - `interface ResponseHeadersView`
  The mutable, case-insensitive header surface a portable {@link ResponseHeadersHook} writes through.
- **ResponseMapFor** _(type)_ - `type ResponseMapFor<S extends RouteSchema, Output> = ResponseMap<S, Output>`
  Public type seam for build-time consumers that need the complete route response map.
- **ResponseResult** _(interface)_ - `interface ResponseResult`
  A renderable response with optional plain data for direct writers.
- **RouteConfigError** _(class)_ - `class RouteConfigError`
  A route that cannot be registered because its declaration conflicts with the route grammar or table.
- **RouteConfigErrorCode** _(type)_ - `type RouteConfigErrorCode`
  Stable codes for boot-time (L2) route configuration failures.
- **RouteDescriptor** _(interface)_ - `interface RouteDescriptor`
  A registered route's public descriptor - method, path, and input schemas. The router trie discards the original patterns, so this flat list is what lets tools (e.g. `toOpenAPI`) enumerate routes after registration.
- **RouteInfo** _(interface)_ - `interface RouteInfo`
  One route's input/output shape as the **client** will consume it. `query`/`body` are `never` when the route declares no schema for them, so the client can detect "this route takes no body" via `[body] extends [never]`. `output` is the handler's raw return type (the client applies `Jsonify` when rea…
- **RouteInfoFor** _(type)_ - `type RouteInfoFor<Path extends string, S extends RouteSchema, Output, HookOutput = never>`
  Build a {@link RouteInfo} from a route's path, schema, and handler output type.
- **RouteMethod** _(type)_ - `type RouteMethod = Method | (string & {})`
  A built-in or application-defined route method.
- **RoutePatternOverlapLimitError** _(class)_ - `class RoutePatternOverlapLimitError`
- **RouteSchema** _(interface)_ - `interface RouteSchema`
  Per-route input schemas. Each is any Standard Schema (zod/valibot/arktype/…).
- **Router** _(class)_ - `class Router<T>`
  Match registered routes by method and encoded path using a segment trie.
- **RouterMatch** _(type)_ - `type RouterMatch<T>`
  A method-specific route match or the reason dispatch must continue.
- **RunningServer** _(interface)_ - `interface RunningServer`
  The handle `listen()` returns - the slice of Bun's server nifra holds and exposes. Declared explicitly (rather than `ReturnType<typeof Bun.serve>`) so the public type surface doesn't leak the ambient `Bun` global into consumers' `.d.ts` resolution.
- **SSEContext** _(interface)_ - `interface SSEContext`
  Minimal context shape `sse` needs - the live request, for its client-disconnect signal.
- **SSEInit** _(interface)_ - `interface SSEInit`
- **SSEMessage** _(interface)_ - `interface SSEMessage`
  One SSE frame. Every field is optional; `data` may be multi-line (emitted as multiple `data:` lines).
- **SSEStream** _(interface)_ - `interface SSEStream`
  The stream handed to the `run` callback.
- **ScheduledController** _(interface)_ - `interface ScheduledController`
  A Cloudflare Workers-style scheduled (cron) controller. Structural - no Workers type dependency.
- **ScheduledHandler** _(type)_ - `type ScheduledHandler<Env = unknown> = ( controller: ScheduledController, context: { readonly env: Env; waitUntil(promise: Promise<unknown>): void }, ) => MaybePromise<void>`
  A nifra cron handler: the platform controller + the same typed `env`/`waitUntil` nifra threads into request handlers. Schedule background work with `waitUntil` so it outlives the trigger.
- **Server** _(class)_ - `class Server<R extends Registry = EmptyRegistry, Ctx = EmptyContext, HookOutput = never>`
- **ServerOptions** _(interface)_ - `interface ServerOptions`
- **StandardIssue** _(interface)_ - `interface StandardIssue`
  A validation issue with an optional path through the input.
- **StandardResult** _(type)_ - `type StandardResult<Output> = StandardSuccess<Output> | StandardFailure`
  Describe a validated value or a collection of issues.
- **StandardSchemaV1** _(interface)_ - `interface StandardSchemaV1<Input = unknown, Output = Input>`
  Standard Schema v1 validator contract (standardschema.dev, MIT).
- **StandardTypes** _(interface)_ - `interface StandardTypes<Input = unknown, Output = Input>`
  Associate schema input and output types.
- **StandardWebSocket** _(interface)_ - `interface StandardWebSocket`
  A server socket provided by the host runtime.
- **StatusResponse** _(interface)_ - `interface StatusResponse<Code extends number = number, Body = unknown>`
  A status-bearing response whose code and body remain visible to TypeScript.
- **ToolAnnotations** _(interface)_ - `interface ToolAnnotations`
  MCP tool safety hints, surfaced in `tools/list`, that tell an agent how risky a `.tool()` call is - so it can decide whether to auto-invoke or confirm first. All optional; an omitted hint means "unknown". Mirrors the MCP spec's tool `annotations`.
- **TopicAdapter** _(interface)_ - `interface TopicAdapter`
  Per-server topic membership and broadcast adapter. The default {@link TopicRegistry} keeps sockets in this process; a custom adapter can bridge those operations to a shared fan-out service. The membership methods are synchronous because socket callbacks are synchronous; `publish` may be asynchronou…
- **TypedSSEStream** _(interface)_ - `interface TypedSSEStream<Event>`
  The stream handed to an `app.sse()` handler: `send` takes the route's TYPED event payload and serializes it (JSON) into the SSE `data:` field - the compile-time half of the `sse` contract.
- **UrlParts** _(interface)_ - `interface UrlParts`
  The encoded path and search string, excluding the fragment.
- **ValidationOutcome** _(type)_ - `type ValidationOutcome<Output> = | { readonly ok: true; readonly value: Output } | { readonly ok: false; readonly issues: ReadonlyArray<StandardIssue> }`
  Discriminate validated values from issues.
- **VercelHandler** _(type)_ - `type VercelHandler = (request: Request) => MaybePromise<Response>`
- **WebSocketContext** _(interface)_ - `interface WebSocketContext<Env = unknown>`
  The request-context subset the `upgrade()` guard sees - the same lazy accessors a route handler's `c` has (cookies/headers/env are read straight off the upgrade request). Structurally a slice of the core `RawContext`, so the real context object satisfies it.
- **WebSocketData** _(type)_ - `type WebSocketData = NifraWsData`
  A received frame, normalized across runtimes: text → `string`, binary → `Uint8Array`.
- **WebSocketHandler** _(interface)_ - `interface WebSocketHandler<Data = unknown, Env = unknown, Schema extends StandardSchemaV1 | undefined = undefined, Send extends StandardSchemaV1 | undefined = undefined, Extra = unknown>`
  A WebSocket route's lifecycle. All callbacks optional; only `message` is needed for an echo.
- **WebSocketUpgradeOutcome** _(type)_ - `type WebSocketUpgradeOutcome`
  The outcome of `app.resolveWebSocketUpgrade(req)` - for serving adapters: - `pass` - not a WS upgrade for a registered WS route; handle as a normal HTTP request. - `reject` - a WS route matched but `upgrade()` rejected (or the path was malformed); return `response`. - `upgrade` - perform the runtim…
- **authenticated** _(function)_ - `authenticated: <Principal>(principal: Principal) => AuthenticationSuccess<Principal>`
- **beforeHandler** _(function)_ - `beforeHandler: <H extends (context: Context) => unknown>(hook: H) => H`
  Mark a `beforeHandle` hook to run just before the handler: a guard registered after it in the same scope still goes ahead of it, so it only sees requests every guard admitted. A hook that answers from stored state (an idempotency replay) needs this, or it would answer ahead of a later guard.
- **carryRequestLocals** _(function)_ - `carryRequestLocals: (from: Request, to: Request) => void`
  Preserve the request scope when an adapter replaces a request.
- **commonSecretPatterns** _(const)_ - `commonSecretPatterns: readonly RegExp[]`
  A conservative, high-signal set of patterns for {@link RedactOptions.valuePatterns}. Covers bearer tokens, JWTs, emails, and a few well-known key formats (Stripe, GitHub, AWS access-key ids). Chosen to minimize false positives; add your own (e.g. internal id formats) as needed. Every pattern is glo…
- **cookieNamePrefix** _(function)_ - `cookieNamePrefix: (name: string) => "secure" | "host" | undefined`
  RFC 6265bis cookie-name prefix, matched **case-insensitively** the way browsers match it - `__secure-x` triggers the same enforcement as `__Secure-x`. `undefined` for unprefixed names. Writers (set AND delete) must satisfy the prefix contract or the user agent silently discards the whole `Set-Cooki…
- **defineContextPlugin** _(function)_ - `defineContextPlugin: <D extends object>(name: string, apply: <R extends Registry, Ctx>(app: Server<R, Ctx>) => Server<R, Ctx & D>) => ContextPlugin<D>`
  Define a named plugin that **adds typed context and nothing else** - the `derive` case - without collapsing the caller's types. `use` instantiates the generic signature against the concrete receiver, so `R` and `Ctx` come back unchanged with `D` intersected onto the context.
- **defineIdentityPlugin** _(function)_ - `defineIdentityPlugin: <AddedHookOutput = never>(name: string, apply: <S extends AnyServer>(app: S) => S | AnyServer) => IdentityPlugin<AddedHookOutput>`
  Define a type-**identity** plugin: it registers routes/hooks as a side effect but returns the app with its `Registry` + `Context` UNCHANGED. Use this (not `definePlugin`) for any plugin that doesn't add context types - e.g. one mounting an auth handler. It threads the caller's *concrete* server typ…
- **definePlugin** _(function)_ - `definePlugin: <In extends PluginHost = AnyServer, Out extends PluginHost = In, Apply extends (app: In) => Out = (app: In) => Out>(name: string, apply: Apply & ((app: In) => Out)) => Apply extends <Host extends PluginHos…`
- **defineRouterPlugin** _(const)_ - `defineRouterPlugin: <AddedHookOutput = never>(name: string, apply: <S extends AnyServer>(app: S) => S | AnyServer) => IdentityPlugin<AddedHookOutput>`
  Alias of `defineIdentityPlugin` with a name that says what it's FOR: a plugin that **mounts routes/hooks but adds no context type** (an auth router, an audit logger). Use this - not `definePlugin` - for any such plugin, or the typed client silently collapses to `any`. The "identity" in `defineIdent…
- **echoParam** _(function)_ - `echoParam: (path: string) => (context: { readonly params: Readonly<Record<string, string>>; readonly req: Request; }) => Response`
  Answer 200 with the route's final path parameter as plain text, exactly as the request spelled it: percent-escapes are left in, not decoded. Pass the route's own path:
- **hasDuplicateCookie** _(function)_ - `hasDuplicateCookie: (header: string | null | undefined, targetName: string) => boolean`
  True when a raw Cookie header contains the same exact cookie name more than once.
- **isAuthenticatedRequest** _(function)_ - `isAuthenticatedRequest: (request: Request) => boolean`
  Whether `request` passed an authentication stage or was marked with {@link markAuthenticatedRequest}. The server records the request object its response hooks receive, including one an `onRequest` hook replaced.
- **isSameOriginForm** _(function)_ - `isSameOriginForm: (origin: string | null, secFetchSite: string | null, request: { readonly url: string; }) => boolean`
  Check a browser form's origin and Fetch Metadata, including opaque origins.
- **isSameOriginPath** _(function)_ - `isSameOriginPath: (value: string) => boolean`
  Accept absolute paths that stay on the same origin after browser normalization.
- **isSameOriginRequest** _(function)_ - `isSameOriginRequest: (origin: string, request: { readonly url: string; }) => boolean`
  Compare hosts and allow TLS termination by an upstream proxy.
- **jsonLogger** _(function)_ - `jsonLogger: (write?: (line: string) => void, options?: RedactOptions) => Logger`
  The default logger: one redacted JSON object per line. `write` is injectable for tests or alternative sinks (defaults to stderr). `commonSecretPatterns` scrubs values and the log message by default. Pass `valuePatterns` to replace those patterns. Framework keys (`level`, `message`, `time`) always w…
- **markAuthenticatedRequest** _(function)_ - `markAuthenticatedRequest: (request: Request) => void`
  Record that `request` carries a verified credential, so a response-side store keyed without it - a response cache, an idempotency replay - treats the response as personalized whichever header carried the credential. The server records every request an authentication stage accepts; call this from an…
- **parseCookies** _(function)_ - `parseCookies: (header: string | null | undefined) => Record<string, string>`
  Parse a request `Cookie` header into a name→value map (values URL-decoded). Unparseable pairs are skipped rather than throwing - a junk `Cookie` header shouldn't fail the request.
- **pathnameOf** _(function)_ - `pathnameOf: (url: string) => string`
  Extract only the path for routing or logging.
- **redactLogFields** _(function)_ - `redactLogFields: (fields: LogFields, options?: RedactOptions) => LogFields`
  Deep-copy `fields`, replacing values under sensitive keys with the placeholder; cycle-safe. With `options.valuePatterns`, also scans string values for those patterns (opt-in). Without options, this is pure key-name redaction (the long-standing default).
- **rejected** _(function)_ - `rejected: (reason?: AuthenticationFailureReason, response?: Response | ResponseResult) => AuthenticationFailure`
- **replacedRequestOf** _(function)_ - `replacedRequestOf: (request: Request) => Request | undefined`
  The request an `onRequest` hook returned this one in place of, or `undefined` for the request the exchange began with. Response hooks receive the request the route ran with, so a middleware that keyed state on the request its `onRequest` saw walks back from there to find it.
- **requestLocal** _(function)_ - `requestLocal: <T>() => RequestLocal<T>`
  Create a typed slot shared by related request copies.
- **routePatternOverlap** _(function)_ - `routePatternOverlap: (left: string, right: string) => string | undefined`
  Return a deterministic path accepted by both patterns, or `undefined` when their path languages are disjoint. A pattern ending in optional params is every concrete path it serves, so `/users/:id?` overlaps `/users` as well as `/users/me`.
- **routeTemplateOf** _(function)_ - `routeTemplateOf: (app: { routes(): ReadonlyArray<RouteDescriptor>; }) => (method: string, path: string) => string | undefined`
  A request's matched route template (`/users/:id`, never `/users/42`), or `undefined` when no route serves it. The matcher is built on first use: by serving time every route is registered, so `app.routes()` is complete, where building it when a plugin is applied would miss later routes.
- **serializeCookie** _(function)_ - `serializeCookie: (name: string, value: string, options?: CookieOptions) => string`
  Serialize a `Set-Cookie` header value. Pure - applies **no** security defaults (the caller, e.g. `c.set.cookie`, layers `HttpOnly`/`Secure`/`SameSite` on). Throws on an invalid cookie name, a header-injecting `Path`/`Domain`, a non-integer `maxAge`, a `__Secure-`/`__Host-` name whose attributes vio…
- **server** _(function)_ - `server: <Env = unknown>(options?: ServerOptions) => Server<EmptyRegistry, { readonly env: Env; }>`
  Create a new `Server`. Pass an `Env` to type the platform bindings - `server<Env>()` makes `c.env: Env` in every handler + middleware, and types the `env` argument of `app.fetch` / `toFetchHandler`. Omit it and `c.env` is `unknown` (validate/cast before use).
- **sharedResponseCacheBypass** _(const)_ - `sharedResponseCacheBypass: RequestLocal<(request: Request) => boolean>`
  Early request policy for the shared response cache. The ISR cache applies its own route policy.
- **signCookie** _(function)_ - `signCookie: (name: string, value: string, secret: CookieSecret) => Promise<string>`
  Sign a cookie value for the cookie `name` → `value.signature`. The signature covers the name, so a value signed for one cookie does not verify as another that shares the secret. Verify with {@link unsignCookie}; {@link signValue} signatures are not interchangeable with these.
- **signValue** _(function)_ - `signValue: (value: string, secret: CookieSecret) => Promise<string>`
  Append an HMAC-SHA256 signature to a value → `value.signature` (base64url). With a {@link CookieSecret} rotation list, signs with the first secret. The signature covers the value alone; for a cookie use {@link signCookie}, which also covers the cookie name.
- **silentLogger** _(const)_ - `silentLogger: Logger`
  Discards everything - for tests, or when log output is handled elsewhere.
- **staticResponse** _(function)_ - `staticResponse: (init?: ResponseInit) => () => Response`
  Declare a bodyless response with fixed status and headers. Caller-supplied Content-Length and Transfer-Encoding are rejected.
- **status** _(function)_ - `status: { <const Code extends number>(code: Code, body?: undefined, init?: { readonly headers?: Readonly<Record<string, string>>; }): StatusResponse<Code, undefined>; <const Code extends number, const Body>(code: Code, …`
  Return an HTTP result that retains the status literal and body type for the client.
- **toFetchHandler** _(function)_ - `toFetchHandler: <Env = unknown>(app: { fetch(request: Request, platform?: Platform<Env>): MaybePromise<Response>; resolveWebSocketUpgrade?(request: Request, platform?: Platform<Env>): MaybePromise<WebSocketUpgradeOutcom…`
  Forward the platform bindings and installed WebSocket runtime to the shared adapter.
- **toLambdaHandler** _(function)_ - `toLambdaHandler: <Env = unknown>(app: FetchApp<Env>) => LambdaHandler`
  Adapt API Gateway HTTP API (v2) and REST API (v1) events to a Web-standard app.
- **toNetlifyHandler** _(function)_ - `toNetlifyHandler: <Env = unknown>(app: FetchApp<Env>) => NetlifyHandler`
  Adapt a Web-standard app to a Netlify Functions event handler.
- **toVercelHandler** _(function)_ - `toVercelHandler: <Env = unknown>(app: FetchApp<Env>) => VercelHandler`
  Adapt a Web-standard app to a Vercel Edge Function default export.
- **unsignCookie** _(function)_ - `unsignCookie: (name: string, signed: string, secret: CookieSecret) => Promise<string | null>`
  Verify a {@link signCookie} result read from the cookie `name` and return the value, or `null` if the signature is missing, malformed, signed for another name, or doesn't match. Secret rotation and constant-time verification behave as in {@link unsignValue}.
- **unsignValue** _(function)_ - `unsignValue: (signed: string, secret: CookieSecret) => Promise<string | null>`
  Verify a `value.signature` produced by {@link signValue} and return the value, or `null` if the signature is missing, malformed, or doesn't match. Verification is **constant-time** (`crypto.subtle.verify`), so a wrong signature can't be discovered byte-by-byte via timing.
- **urlPartsOf** _(function)_ - `urlPartsOf: (url: string) => UrlParts`
  Split a normalized request URL without constructing a URL object.
- **varyOn** _(function)_ - `varyOn: (value: string | null, names: readonly string[]) => string`
  Add missing Vary fields without changing an existing wildcard.
- **writableResponse** _(function)_ - `writableResponse: (response: Response, request?: Request) => Response`
  Reuse a response only when the current request can safely change its headers.

### `@nifrajs/core/single-copy`

- **IDENTITY_SENSITIVE_PACKAGES** _(const)_ - `IDENTITY_SENSITIVE_PACKAGES: readonly string[]`
  Packages whose duplication is a defect rather than a waste.
- **SINGLE_COPY_ACTIVE** _(const)_ - `SINGLE_COPY_ACTIVE: typeof SINGLE_COPY_ACTIVE`
  Set once the runtime plugin is installed, so a checker can tell "one copy" from "deduplicated".
- **SINGLE_COPY_REGISTER_SPECIFIER** _(const)_ - `SINGLE_COPY_REGISTER_SPECIFIER: "@nifrajs/core/single-copy/register"`
  The public specifier a `bunfig.toml` preload must name to arm the runtime.
- **SINGLE_COPY_STRICT_ENV** _(const)_ - `SINGLE_COPY_STRICT_ENV: "NIFRA_SINGLE_COPY_STRICT"`
  Environment switch for strict mode when the declaration does not set it: `1` or `true`.
- **SingleCopyOptions** _(interface)_ - `interface SingleCopyOptions`
  Configure the application root and package selection.
- **SingleCopyPlan** _(interface)_ - `interface SingleCopyPlan`
  Redirections and unresolved copies for one application.
- **SingleCopyPlugin** _(interface)_ - `interface SingleCopyPlugin`
  A resolver plugin usable during builds or at runtime.
- **SingleCopyRedirect** _(interface)_ - `interface SingleCopyRedirect`
  One foreign copy that will be redirected into the app's copy.
- **SingleCopyRegistration** _(interface)_ - `interface SingleCopyRegistration`
  Which unbundled phases have the resolver preloaded. Bundled phases never need it - nifra's build injects the plugin itself.
- **SingleCopySkip** _(interface)_ - `interface SingleCopySkip`
  A foreign copy left alone, and why - never silently dropped.
- **SingleCopySkipReason** _(type)_ - `type SingleCopySkipReason = "version-skew" | "no-counterpart"`
  Explain why an installed package cannot be redirected.
- **matchesSingleCopyDeclaration** _(const)_ - `matchesSingleCopyDeclaration: (declared: readonly string[], name: string) => boolean`
  Match a package name against a declaration entry: an exact name, or a `@scope/*` prefix.
- **planSingleCopy** _(function)_ - `planSingleCopy: (options?: SingleCopyOptions) => SingleCopyPlan`
  Work out which foreign copies exist and which of them may be redirected.
- **readSingleCopyDeclaration** _(function)_ - `readSingleCopyDeclaration: (cwd: string) => readonly string[] | undefined`
  The declaration, read from `package.json` - deliberately NOT from `nifra.config.ts`.
- **readSingleCopyRegistration** _(function)_ - `readSingleCopyRegistration: (cwd: string) => SingleCopyRegistration`
  Read the runtime proof out of `bunfig.toml`.
- **readSingleCopyStrict** _(function)_ - `readSingleCopyStrict: (cwd: string) => boolean`
  Whether the declaration's object form asks for strict mode (`"strict": true`).
- **registerSingleCopy** _(function)_ - `registerSingleCopy: (options?: SingleCopyOptions) => SingleCopyPlan`
  Install the resolver once for the current application.
- **singleCopyPackageNames** _(function)_ - `singleCopyPackageNames: (cwd: string) => readonly string[]`
  The installed package names the app's declaration covers: each exact name, and each package installed under a declared `@scope/*`.
- **singleCopyPlugin** _(function)_ - `singleCopyPlugin: (options?: SingleCopyOptions) => SingleCopyPlugin`
  Resolve declared dependencies from the application root during builds or at runtime.

### `@nifrajs/core/single-copy/register`

_No named exports (side-effect entrypoint)._

### `@nifrajs/core/sse`

- **SSEContext** _(interface)_ - `interface SSEContext`
  Minimal context shape `sse` needs - the live request, for its client-disconnect signal.
- **SSEInit** _(interface)_ - `interface SSEInit`
- **SSEMessage** _(interface)_ - `interface SSEMessage`
  One SSE frame. Every field is optional; `data` may be multi-line (emitted as multiple `data:` lines).
- **SSEStream** _(interface)_ - `interface SSEStream`
  The stream handed to the `run` callback.
- **TypedSSEStream** _(interface)_ - `interface TypedSSEStream<Event>`
  The stream handed to an `app.sse()` handler: `send` takes the route's TYPED event payload and serializes it (JSON) into the SSE `data:` field - the compile-time half of the `sse` contract.
- **sse** _(function)_ - `sse: (c: SSEContext, run: (stream: SSEStream) => void | Promise<void>, init?: SSEInit) => Response`
- **streaming** _(function)_ - `streaming: () => IdentityPlugin`
  Enable `.sse()` streaming routes: `.use(streaming())` installs the SSE runtime. Without it, an `.sse()` route is a registration error, so the ReadableStream framing stays out of non-SSE bundles. The `sse()` / `typedSSEStream()` helpers ship from this same subpath for use inside handlers.
- **typedSSEStream** _(function)_ - `typedSSEStream: <Event>(stream: SSEStream) => TypedSSEStream<Event>`
  Wrap a raw {@link SSEStream} in the typed, JSON-serializing surface `app.sse()` hands out.

### `@nifrajs/core/static-file`

- **CONTENT_SNAPSHOT_MAX** _(const)_ - `CONTENT_SNAPSHOT_MAX: number`
  Static HTTP readers tag only a whole, bounded snapshot; streamed inodes can change after hashing.
- **CONTENT_TAG_MAX** _(const)_ - `CONTENT_TAG_MAX: number`
  Largest file tagged by its content.
- **CONTENT_TYPES** _(const)_ - `CONTENT_TYPES: Readonly<Record<string, string>>`
  Media types shared across Bun, Node and Deno static file handlers.
- **ContentHash** _(interface)_ - `interface ContentHash`
  What node:crypto's `createHash` returns; Bun, Node and Deno all provide it.
- **ContentTagOptions** _(interface)_ - `interface ContentTagOptions`
  Supply the clock and file access used to derive representation tags.
- **ContentTags** _(interface)_ - `interface ContentTags`
  Entity tags from file bytes, consistent across instances and runtimes.
- **FileVersion** _(interface)_ - `interface FileVersion`
  The stat fields that tell one version of a file from another on one host: node:fs `Stats` as it is, or Deno's `FileInfo` with its dates as epoch milliseconds and a field it lacks as `NaN`.
- **HashedFiles** _(type)_ - `type HashedFiles = Iterable<string> | readonly RegExp[] | ((pathname: string) => boolean)`
  Which files {@link ServeStaticOptions.hashedFiles} names: paths, patterns, or a predicate.
- **IMMUTABLE** _(const)_ - `IMMUTABLE: "public, max-age=31536000, immutable"`
  `cache-control` for a content-hashed file: its name changes with its bytes.
- **ONE_DAY** _(const)_ - `ONE_DAY: "public, max-age=86400"`
  `cache-control` for a file that keeps its name across deploys, as a build's `public/` files do.
- **ReadAt** _(type)_ - `type ReadAt = (bytes: Uint8Array, position: number) => Promise<number>`
  Reads into `bytes` from byte `position` of a file, resolving to the count read (0 at its end).
- **ServeStaticOptions** _(interface)_ - `interface ServeStaticOptions`
  One directory `serveStatic()` serves under a URL prefix: the same options on Bun (`@nifrajs/core/serve-static`), `@nifrajs/node` and `@nifrajs/deno`. Each runtime reads the files with its own fastest file API; which request a mount takes, and how it answers, is decided here.
- **StaticEncoding** _(type)_ - `type StaticEncoding = "br" | "gzip"`
  A compressed representation available alongside a static file.
- **StaticFileAccess** _(interface)_ - `interface StaticFileAccess`
  How a reader reaches the opened, pinned file for {@link planStatic}.
- **StaticMatch** _(type)_ - `type StaticMatch = | "pass" | { readonly status: 400 | 403 | 404 } | { readonly rel: string; readonly immutable: boolean }`
  What a mount does with a request path: `"pass"` to the next mount and then the app, a status to answer with, or the decoded path relative to the mount's directory (no leading slash, no `.` or `..` segment, no backslash or NUL) to read.
- **StaticMount** _(interface)_ - `interface StaticMount`
  A {@link ServeStaticOptions} checked once, with its directory resolved by the runtime's reader.
- **StaticPlan** _(type)_ - `type StaticPlan`
  What a reader sends for a file a mount took: a header-only answer, or `length` bytes from `start`. When tagging it called `readWhole`, the body comes from those same bytes.
- **StaticRequest** _(interface)_ - `interface StaticRequest`
  A request's part of a static answer: its method and its headers by lowercase name.
- **contentTags** _(function)_ - `contentTags: (createHash: (algorithm: "sha256") => ContentHash, options?: ContentTagOptions) => ContentTags`
  Tags from `createHash` - node:crypto's, which every runtime nifra serves files on provides.
- **contentTypeOf** _(function)_ - `contentTypeOf: (path: string) => string`
  The media type for a file path or name by its extension, case-insensitively.
- **ifRangeAllowsPartial** _(function)_ - `ifRangeAllowsPartial: (ifRange: string | null, etag: string | undefined, lastModified: number | undefined) => boolean`
  Whether `If-Range` (the header, or `null`) lets a range request be answered partially; otherwise the whole file is the conformant answer, not a fallback.
- **isHiddenPath** _(function)_ - `isHiddenPath: (rel: string) => boolean`
  Whether a relative path crosses a dot-segment other than `.well-known` (RFC 8615, public by definition).
- **isNotModified** _(function)_ - `isNotModified: (ifNoneMatch: string | null, ifModifiedSince: string | null, etag: string | undefined, lastModified: number | undefined) => boolean`
  Whether the client's copy is current, so the answer is a bodyless 304.
- **lastModifiedOf** _(function)_ - `lastModifiedOf: (version: FileVersion) => number | undefined`
  The time a file can be dated by in Last-Modified, or `undefined`: its mtime, only while that is the time of its own last change.
- **matchStatic** _(function)_ - `matchStatic: (mount: StaticMount, path: string, host: () => string) => StaticMatch`
  Match `path` (the URL path as sent, without the query) against `mount`, without touching the filesystem. `host` names the request's host, read only when the mount has an `allow`.
- **planStatic** _(function)_ - `planStatic: (mount: StaticMount, immutable: boolean, request: StaticRequest, file: StaticFileAccess, encoding?: StaticEncoding | null) => Promise<StaticPlan>`
  The answer for an opened file, the one sequence every runtime's reader runs: the mount's headers (a caller's own `cache-control`, `last-modified` or `etag` kept), a strong tag from the snapshot served for a file up to {@link CONTENT_SNAPSHOT_MAX} bytes, a `304` for a current copy, then one byte ran…
- **staticCacheControl** _(function)_ - `staticCacheControl: (mount: StaticMount, immutable: boolean) => string | undefined`
  The `cache-control` a file a mount serves carries, or `undefined` for its validators alone.
- **staticEncoding** _(function)_ - `staticEncoding: (mount: StaticMount, path: string, immutable: boolean, header: (name: string) => string | null) => StaticEncoding | null | undefined`
  Undefined for a plain file, null for the identity variant of a negotiated file.
- **staticEncodingSuffix** _(const)_ - `staticEncodingSuffix: (encoding: StaticEncoding) => string`
  Return the filename suffix for a precompressed asset.
- **staticMountOf** _(function)_ - `staticMountOf: (options: ServeStaticOptions, root: string) => StaticMount`
  Check `options` once, with `root` the absolute path its runtime resolved `options.dir` to.
- **staticMountsOf** _(function)_ - `staticMountsOf: (mounts: ServeStaticOptions | readonly ServeStaticOptions[], rootOf: (dir: string | URL) => string) => readonly StaticMount[]`
  One mount or several, as `serveStatic()` takes them, each checked by {@link staticMountOf}.
- **streamedLastModifiedOf** _(function)_ - `streamedLastModifiedOf: (version: FileVersion, now?: number) => number | undefined`
  {@link lastModifiedOf} for a body streamed after its stat, where a write can still reach the bytes sent.

### `@nifrajs/core/tool-catalog`

- **ToolCatalogEntry** _(interface)_ - `interface ToolCatalogEntry`
  A read-only, transport-neutral view of a tool contract.
- **toCatalogEntry** _(function)_ - `toCatalogEntry: <Input, Output>(tool: ToolContract<Input, Output>) => ToolCatalogEntry`
  Build the single descriptive projection shared by agent, MCP, and test adapters.

### `@nifrajs/core/tool-cli`

- **CliToolContract** _(type)_ - `type CliToolContract = ToolContract<any, any>`
  A heterogeneous tool list. Each contract still validates its own input at execution.
- **TOOL_CLI_EXIT** _(const)_ - `TOOL_CLI_EXIT: Readonly<{ ok: 0; failed: 1; usage: 2; refused: 3; }>`
  Process exit codes `runToolCli` resolves to.
- **ToolCliOptions** _(interface)_ - `interface ToolCliOptions`
  Configure command naming, streams and JSON input limits.
- **ToolCliStreams** _(interface)_ - `interface ToolCliStreams`
  Where the CLI writes. `process.stdout` / `process.stderr` / `process.stdin` satisfy it.
- **runToolCli** _(function)_ - `runToolCli: (tools: readonly CliToolContract[], argv: readonly string[], options: ToolCliOptions) => Promise<number>`
  Run one command line against `tools`. Resolves to the exit code; it never throws for anything a user typed. `argv` excludes the runtime and script (`process.argv.slice(2)`).

### `@nifrajs/core/tool-contract`

- **CreateToolBudgetOptions** _(interface)_ - `interface CreateToolBudgetOptions`
  Set counter limits and optional initial consumption.
- **DEFAULT_TOOL_MAX_BYTES** _(const)_ - `DEFAULT_TOOL_MAX_BYTES: 1048576`
  Default transport body cap for {@link createToolHttpHandler}: 1 MiB.
- **MemoryToolIdempotencyStore** _(class)_ - `class MemoryToolIdempotencyStore`
  Track pending and completed reservations within one process.
- **MemoryToolIdempotencyStoreOptions** _(interface)_ - `interface MemoryToolIdempotencyStoreOptions`
  Bound retention and capacity for in-memory reservations.
- **ToolAdapter** _(interface)_ - `interface ToolAdapter`
  Call a tool through a transport-neutral interface.
- **ToolAdapterResult** _(type)_ - `type ToolAdapterResult<Output = unknown>`
  Describe an adapter outcome and its evidence.
- **ToolAnnotations** _(interface)_ - `interface ToolAnnotations`
  Provide descriptive hints for tool catalogs.
- **ToolApproval** _(type)_ - `type ToolApproval = | { readonly granted: true; readonly level?: number } | { readonly granted: false; readonly reason?: string }`
  Record the caller’s approval decision.
- **ToolApprovalPolicy** _(type)_ - `type ToolApprovalPolicy = | { readonly kind: "none" } | { readonly kind: "required" } | { readonly kind: "threshold"; readonly level: number }`
  Specify when execution requires an explicit decision.
- **ToolBudget** _(interface)_ - `interface ToolBudget`
  Consume dimensionless resource counters within configured limits.
- **ToolCallOptions** _(interface)_ - `interface ToolCallOptions`
  Supply caller authority, resource limits and execution context.
- **ToolCallResult** _(type)_ - `type ToolCallResult<Output>`
  Return the outcome and evidence of a tool call.
- **ToolConformanceResult** _(interface)_ - `interface ToolConformanceResult`
  List the adapter checks that completed successfully.
- **ToolContract** _(interface)_ - `interface ToolContract<Input = unknown, Output = unknown>`
  Bind a typed executor to its validated contract.
- **ToolContractOptions** _(interface)_ - `interface ToolContractOptions<Input, Output, InputSchema extends StandardSchemaV1, OutputSchema extends StandardSchemaV1>`
  Describe a tool and its input and output validators.
- **ToolError** _(interface)_ - `interface ToolError`
  Describe a failed tool call with a stable code and stage.
- **ToolEvidence** _(interface)_ - `interface ToolEvidence`
  Record a stage outcome without its payload.
- **ToolEvidenceOutcome** _(type)_ - `type ToolEvidenceOutcome = | "passed" | "denied" | "failed" | "skipped" | "committed" | "dry-run"`
  Describe the result of a single stage.
- **ToolEvidenceStage** _(type)_ - `type ToolEvidenceStage = | "input" | "capability" | "policy" | "approval" | "idempotency" | "budget" | "execution" | "output"`
  Identify the check or operation that emitted evidence.
- **ToolExecutionContext** _(interface)_ - `interface ToolExecutionContext`
  Expose the admitted execution and its remaining resources.
- **ToolHttpOptions** _(interface)_ - `interface ToolHttpOptions`
  Configure transport limits for a standalone tool handler.
- **ToolIdempotencyBeginInput** _(interface)_ - `interface ToolIdempotencyBeginInput`
  Identify a reservation and its optional pending lease.
- **ToolIdempotencyBeginResult** _(type)_ - `type ToolIdempotencyBeginResult = | { readonly state: "new"; readonly reservation: string } | { readonly state: "duplicate" } | { readonly state: "in-flight" } | { readonly state: "capacity" }`
  Report whether the caller acquired a reservation.
- **ToolIdempotencyPolicy** _(interface)_ - `interface ToolIdempotencyPolicy<Input = unknown>`
  Derive a reservation key from validated input.
- **ToolIdempotencyStore** _(interface)_ - `interface ToolIdempotencyStore`
  Reserve tool calls without storing arguments or results.
- **ToolSensitivity** _(type)_ - `type ToolSensitivity = "public" | "internal" | "sensitive" | "secret"`
  Classify the data handled by a tool.
- **createToolBudget** _(function)_ - `createToolBudget: (options: CreateToolBudgetOptions) => ToolBudget`
  Create a budget that checks all counters before charging any.
- **createToolHttpHandler** _(function)_ - `createToolHttpHandler: <Input, Output>(tool: ToolContract<Input, Output>, options?: ToolHttpOptions) => (request: Request) => Promise<Response>`
  Mount one contract behind a Web-standard handler. The handler accepts one JSON request body. A body carrying a poisoned key (own `__proto__`, or `constructor.prototype`) is rejected with the same `input_invalid` result as malformed JSON. The body is capped at {@link ToolHttpOptions.maxBytes} (1 MiB…
- **defineTool** _(function)_ - `defineTool: <InputSchema extends StandardSchemaV1, OutputSchema extends StandardSchemaV1>(options: ToolContractOptions<InferOutput<InputSchema>, InferOutput<OutputSchema>, InputSchema, OutputSchema>) => ToolContract<Inf…`
  Validate a tool definition before exposing it to adapters.
- **executeTool** _(function)_ - `executeTool: <Input, Output>(tool: ToolContract<Input, Output>, input: unknown, options?: ToolCallOptions) => Promise<ToolCallResult<Output>>`
  Check admission and validate both sides of a tool execution.
- **runToolContractConformance** _(function)_ - `runToolContractConformance: (adapter: ToolAdapter, options: { readonly input: unknown; readonly capability: string; readonly approval: ToolApproval; readonly dryRun: ToolCallOptions; }) => Promise<ToolConformanceResult>`
  Shared conformance assertions for adapters. It intentionally checks only public, token-only behavior.
- **toolHttpResult** _(function)_ - `toolHttpResult: <Output>(result: ToolCallResult<Output>) => Response`
  Translate a tool outcome into its HTTP response.
- **toolInputJsonSchema** _(function)_ - `toolInputJsonSchema: <Input, Output>(tool: ToolContract<Input, Output>) => Record<string, unknown>`
  Project the input schema for tool discovery.

### `@nifrajs/core/transport-codec`

- **TransportCodec** _(interface)_ - `interface TransportCodec`
  Bind a versioned media type to its text representation.
- **TransportCodecError** _(class)_ - `class TransportCodecError`
  Report malformed, unsupported or oversized transport data.
- **TransportCodecRegistry** _(interface)_ - `interface TransportCodecRegistry`
  Select codecs by media type or versioned identity.
- **TransportDecodeOptions** _(interface)_ - `interface TransportDecodeOptions`
  Configure the byte budget applied before decoding.
- **assertTransportTextBounded** _(function)_ - `assertTransportTextBounded: (text: string, options: TransportDecodeOptions) => void`
  Enforce the transport byte cap on already-read text - the same limit (and the same error) the streaming reader applies during a bounded read.
- **createTransportCodecRegistry** _(function)_ - `createTransportCodecRegistry: (codecs: readonly TransportCodec[], fallback?: TransportCodec) => TransportCodecRegistry`
  Construct a registry with an explicit fallback.
- **decodeTransportFrame** _(function)_ - `decodeTransportFrame: (frame: string, registry?: TransportCodecRegistry, options?: TransportDecodeOptions) => unknown`
  Check the frame and payload bounds before decoding the message.
- **decodeTransportResponse** _(function)_ - `decodeTransportResponse: (response: Response, registry?: TransportCodecRegistry, options?: TransportDecodeOptions) => Promise<unknown>`
  Decode an HTTP response under the selected byte budget.
- **decodeTransportText** _(function)_ - `decodeTransportText: (text: string, contentType: string | null, registry?: TransportCodecRegistry, options?: TransportDecodeOptions) => unknown`
  Decode an ALREADY-READ transport body.
- **defaultTransportCodecs** _(const)_ - `defaultTransportCodecs: TransportCodecRegistry`
  Registry used when callers do not opt into additional codecs.
- **encodeTransportFrame** _(function)_ - `encodeTransportFrame: (value: unknown, codec?: TransportCodec) => string`
  Wrap an encoded message with its codec identity.
- **encodeTransportResponse** _(function)_ - `encodeTransportResponse: (value: unknown, codec?: TransportCodec, init?: ResponseInit) => Response`
  Encode an HTTP response and declare how clients select the representation.
- **plainJsonCodec** _(const)_ - `plainJsonCodec: TransportCodec`
  Encode ordinary JSON values without transport metadata.
- **readBoundedBytes** _(function)_ - `readBoundedBytes: (response: Response, options: TransportDecodeOptions) => Promise<Uint8Array>`
  Read a response body into memory, refusing to exceed `maxBytes`.
- **takeBoundedResidentText** _(function)_ - `takeBoundedResidentText: (response: Response, options: TransportDecodeOptions) => string | undefined`
  Consume an unread, framework-owned string without converting it through a byte stream.

### `@nifrajs/core/transport-codec-rich`

- **RichWireCodecOptions** _(interface)_ - `interface RichWireCodecOptions`
  Set reconstruction limits for rich wire values.
- **richWireCodec** _(function)_ - `richWireCodec: (options?: RichWireCodecOptions) => TransportCodec`
  Create an opt-in codec that preserves rich values and object identity.

### `@nifrajs/core/transport-plugin`

- **transportCodecs** _(function)_ - `transportCodecs: (registry: TransportCodecRegistry, options?: TransportCodecsOptions) => IdentityPlugin`

### `@nifrajs/core/webhook`

- **SignatureEncoding** _(type)_ - `type SignatureEncoding = "hex" | "base64" | "base64url"`
- **VerifyWebhookOptions** _(interface)_ - `interface VerifyWebhookOptions`
- **WebhookFailureReason** _(type)_ - `type WebhookFailureReason = | "missing_signature" | "invalid_signature" | "timestamp_out_of_tolerance" | "malformed_signature" | "payload_too_large" | "invalid_content_length" | "invalid_body"`
- **WebhookProvider** _(type)_ - `type WebhookProvider = "stripe" | "github" | "generic"`
- **WebhookResult** _(type)_ - `type WebhookResult = | { readonly ok: true; readonly payload: string } | { readonly ok: false; readonly reason: WebhookFailureReason }`
  Verified ⇒ the raw `payload` text (parse it with your schema). Rejected ⇒ a stable `reason`.
- **verifyWebhook** _(function)_ - `verifyWebhook: (req: Request, secret: string | readonly string[], options?: VerifyWebhookOptions) => Promise<WebhookResult>`
  Verify a webhook request's signature and return its raw payload. Reads `req.body` (bounded), so the body is consumed - parse the returned `payload`, don't re-read the request.

### `@nifrajs/core/wire`

- **DEFAULT_WIRE_DECODE_LIMITS** _(const)_ - `DEFAULT_WIRE_DECODE_LIMITS: Readonly<Required<WireDecodeLimits>>`
  Resource ceilings used when callers omit decode limits.
- **Wire** _(interface)_ - `interface Wire`
  The JSON-safe encoded form produced by {@link encode} and consumed by {@link decode}.
- **WireDecodeError** _(class)_ - `class WireDecodeError`
  Thrown by {@link decode} for a wire value carrying an unknown tag, a bad index, or malformed shape.
- **WireDecodeLimits** _(interface)_ - `interface WireDecodeLimits`
  Resource limits applied while reconstructing transport-controlled wire data.
- **WireEncodeError** _(class)_ - `class WireEncodeError`
  Thrown by {@link encode} for a value it will not encode (a function or a symbol).
- **decode** _(function)_ - `decode: (wire: Wire, limits?: WireDecodeLimits) => unknown`
  Reconstruct the original value from a {@link Wire} form produced by {@link encode}.
- **encode** _(function)_ - `encode: (value: unknown) => Wire`
  Encode any supported value into a JSON-safe {@link Wire} form.
- **parse** _(function)_ - `parse: (text: string, limits?: WireDecodeLimits) => unknown`
  `JSON.parse` + `decode` in one call - the rich-type equivalent of `JSON.parse`.
- **stringify** _(function)_ - `stringify: (value: unknown) => string`
  `encode` + `JSON.stringify` in one call - the rich-type equivalent of `JSON.stringify`.

### `@nifrajs/core/ws`

- **NifraWebSocket** _(interface)_ - `interface NifraWebSocket<Data = unknown>`
  The portable socket handed to WS lifecycle callbacks. Each adapter wraps its native socket.
- **StandardWebSocket** _(interface)_ - `interface StandardWebSocket`
  A server socket provided by the host runtime.
- **TopicAdapter** _(interface)_ - `interface TopicAdapter`
  Per-server topic membership and broadcast adapter. The default {@link TopicRegistry} keeps sockets in this process; a custom adapter can bridge those operations to a shared fan-out service. The membership methods are synchronous because socket callbacks are synchronous; `publish` may be asynchronou…
- **TopicRegistry** _(class)_ - `class TopicRegistry`
  In-process pub/sub for `ws.subscribe(topic)` + `app.publish(topic, data)`. **Single-instance only** - topics live in this process's memory, so a multi-instance deploy (multiple servers behind a load balancer) needs a {@link TopicAdapter} backed by a shared fan-out. The same registry instance is sha…
- **WebSocketContext** _(interface)_ - `interface WebSocketContext<Env = unknown>`
  The request-context subset the `upgrade()` guard sees - the same lazy accessors a route handler's `c` has (cookies/headers/env are read straight off the upgrade request). Structurally a slice of the core `RawContext`, so the real context object satisfies it.
- **WebSocketData** _(type)_ - `type WebSocketData = NifraWsData`
  A received frame, normalized across runtimes: text → `string`, binary → `Uint8Array`.
- **WebSocketHandler** _(interface)_ - `interface WebSocketHandler<Data = unknown, Env = unknown, Schema extends StandardSchemaV1 | undefined = undefined, Send extends StandardSchemaV1 | undefined = undefined, Extra = unknown>`
  A WebSocket route's lifecycle. All callbacks optional; only `message` is needed for an echo.
- **WebSocketUpgradeOutcome** _(type)_ - `type WebSocketUpgradeOutcome`
  The outcome of `app.resolveWebSocketUpgrade(req)` - for serving adapters: - `pass` - not a WS upgrade for a registered WS route; handle as a normal HTTP request. - `reject` - a WS route matched but `upgrade()` rejected (or the path was malformed); return `response`. - `upgrade` - perform the runtim…
- **attachWebSocket** _(function)_ - `attachWebSocket: <Data = unknown, Env = unknown, Schema extends StandardSchemaV1 | undefined = undefined, Send extends StandardSchemaV1 | undefined = undefined>(socket: StandardWebSocket, handler: WebSocketHandler<Data,…`
  Wire a standard server-side `WebSocket` to a nifra {@link WebSocketHandler}, returning the portable {@link NifraWebSocket}. Shared by the Deno and Workers bridges. `openNow` fires `open` immediately (Workers, where the socket is already open after `accept()`); otherwise `open` waits for the socket'…
- **websocket** _(function)_ - `websocket: () => IdentityPlugin`
  Enable WebSocket routes on a server: `.use(websocket())` turns on `app.ws()`. Applying it twice is a no-op (named plugin dedupe).
- **wrapWebSocketMessageValidation** _(function)_ - `wrapWebSocketMessageValidation: (handler: WebSocketHandler, protoPoisoning?: ProtoPoisoning) => WebSocketHandler`

## @nifrajs/cron

- **CronError** _(class)_ - `class CronError`
  Thrown on a malformed cron expression - loud at registration, never at fire time.
- **CronFields** _(interface)_ - `interface CronFields`
  A parsed expression: one allowed-values Set per field, + whether dom/dow were restricted (for the standard OR rule). A field led by a star, a star-step included, is not restricted.
- **CronHandler** _(type)_ - `type CronHandler = () => void | Promise<void>`
- **Scheduler** _(interface)_ - `interface Scheduler`
- **SchedulerOptions** _(interface)_ - `interface SchedulerOptions`
- **createScheduler** _(function)_ - `createScheduler: (options?: SchedulerOptions) => Scheduler`
  Create an in-process cron scheduler.
- **matches** _(function)_ - `matches: (fields: CronFields, date: Date) => boolean`
  Does `date` (in its LOCAL time - cron is local-time by convention) match the fields, to the minute? Day-of-month and day-of-week follow the standard OR rule: when BOTH are restricted, a match on EITHER is a match; otherwise both must match (a bare `*` matches every day).
- **nextRun** _(function)_ - `nextRun: (fields: CronFields, from: Date) => Date | null`
  The next instant at/after `from` (exclusive of the current minute's already-started second) that matches. Steps minute-by-minute with a safety cap (~5 years) so a never-matching expression returns `null` instead of looping forever.
- **parseCron** _(function)_ - `parseCron: (expression: string) => CronFields`
  Parse a 5-field cron expression (or a `@macro`) into matchable {@link CronFields}.

## @nifrajs/deno

- **DenoServer** _(interface)_ - `interface DenoServer`
- **DenoStopOptions** _(interface)_ - `interface DenoStopOptions`
  How `stop()` winds the server down; the same shape as nifra's Bun `stop()` takes.
- **FetchHandler** _(interface)_ - `interface FetchHandler`
  Anything exposing a Web `fetch` handler - a nifra `app`, for instance.
- **HashedFiles** _(type)_ - `type HashedFiles = Iterable<string> | readonly RegExp[] | ((pathname: string) => boolean)`
  Which files {@link ServeStaticOptions.hashedFiles} names: paths, patterns, or a predicate.
- **ServeOptions** _(interface)_ - `interface ServeOptions`
- **ServeStaticOptions** _(interface)_ - `interface ServeStaticOptions`
  One directory `serveStatic()` serves under a URL prefix: the same options on Bun (`@nifrajs/core/serve-static`), `@nifrajs/node` and `@nifrajs/deno`. Each runtime reads the files with its own fastest file API; which request a mount takes, and how it answers, is decided here.
- **serve** _(function)_ - `serve: (app: FetchHandler, options: ServeOptions) => Promise<DenoServer>`
  Serve a Web-`fetch` app on Deno. Returns once bound, so `port` is the real one (matters for `port: 0`).
- **serveStatic** _(function)_ - `serveStatic: (mounts: ServeStaticOptions | readonly ServeStaticOptions[]) => (request: Request) => Promise<Response | undefined> | undefined`
  The `static` handler for files on disk: each mount serves a directory under a URL prefix, and the first mount whose prefix (and `files`, when set) takes a GET or HEAD path answers it. A request no mount takes returns `undefined` synchronously and reaches the app. The same mounts work with Bun's `@n…

## @nifrajs/deploy-fly

- **FlyOptions** _(interface)_ - `interface FlyOptions`
  The options a project passes; only `app` is required.
- **flyAdapter** _(const)_ - `flyAdapter: DeploymentTargetAdapter`

## @nifrajs/devtools

### `@nifrajs/devtools`

- **DevToolsClientOptions** _(interface)_ - `interface DevToolsClientOptions`
- **DevToolsEvent** _(interface)_ - `interface DevToolsEvent`
- **DevToolsOptions** _(interface)_ - `interface DevToolsOptions`
- **DevToolsQuery** _(interface)_ - `interface DevToolsQuery`
  Query for a DevTools state snapshot: an optional `path` prefix and a most-recent-`limit`.
- **devtools** _(function)_ - `devtools: (options?: DevToolsOptions | undefined) => import("@nifrajs/core").IdentityPlugin<never>`
- **devtoolsClientScript** _(function)_ - `devtoolsClientScript: (options?: DevToolsClientOptions) => string`
  Returns a self-contained JavaScript string that creates a floating DevTools overlay in the browser. Inject via `<script>` tag in dev mode.
- **filterDevToolsEvents** _(function)_ - `filterDevToolsEvents: (events: readonly DevToolsEvent[], query?: DevToolsQuery) => DevToolsEvent[]`
  Filter a DevTools event buffer for a snapshot query - by `path` prefix and/or the most recent `limit`. Pure, so the `/state` endpoint and its tests (and the `nifra_inspect` MCP tool that reads that endpoint) share ONE definition of what a query returns.

### `@nifrajs/devtools/client`

- **devtoolsClientScript** _(function)_ - `devtoolsClientScript: (options?: DevToolsClientOptions) => string`
  Returns a self-contained JavaScript string that creates a floating DevTools overlay in the browser. Inject via `<script>` tag in dev mode.

## @nifrajs/e2e

### `@nifrajs/e2e`

- **ActDecision** _(type)_ - `type ActDecision`
- **ActOptions** _(interface)_ - `interface ActOptions`
- **ActRequest** _(interface)_ - `interface ActRequest`
- **ActResult** _(interface)_ - `interface ActResult`
- **ActionRecord** _(interface)_ - `interface ActionRecord`
  One thing the agent tried inside a goal, and whether the page took it.
- **Agent** _(interface)_ - `interface Agent`
- **AgentReport** _(interface)_ - `interface AgentReport`
  What the replay cache did for this session, and how many model calls it still took.
- **CacheEntry** _(interface)_ - `interface CacheEntry`
- **CacheMode** _(type)_ - `type CacheMode = "read-write" | "read-only" | "strict" | "off"`
  `read-write` replays and records; `read-only` replays and hands off but never writes or deletes (CI); `strict` replays only, and a missing or stale recording fails; `off` ignores the cache.
- **CacheOptions** _(interface)_ - `interface CacheOptions`
- **CacheStore** _(interface)_ - `interface CacheStore`
- **Clock** _(interface)_ - `interface Clock`
- **E2EError** _(class)_ - `class E2EError`
- **E2EErrorCode** _(type)_ - `type E2EErrorCode`
- **E2EModel** _(interface)_ - `interface E2EModel`
  The seam to a model. Answer an `act` request with a decision (`{ kind: "tap", target }`, `fill`, `press`, `goto`, `done` or `fail`), an `assert` or `waitFor` with `{ pass, reason }`, and an `extract` with `{ value }`. The answer is unknown until the runner has parsed it. Nothing here names a vendor…
- **E2EOptions** _(interface)_ - `interface E2EOptions`
- **E2ESession** _(interface)_ - `interface E2ESession<App>`
- **ElementAction** _(type)_ - `type ElementAction = | { readonly kind: "tap" } | { readonly kind: "fill"; readonly value: string } | { readonly kind: "press"; readonly key: string }`
- **ElementState** _(interface)_ - `interface ElementState`
- **Engine** _(interface)_ - `interface Engine`
  What a browser or device must offer. `act` waits up to `timeout` ms for exactly one actionable match, then performs the action; it throws `LOCATOR_NOT_FOUND` or `LOCATOR_AMBIGUOUS` otherwise. `resolve` never waits and never throws on zero matches.
- **EngineFactory** _(type)_ - `type EngineFactory = (init: EngineInit) => Promise<Engine>`
- **EngineInit** _(interface)_ - `interface EngineInit`
- **ExtractOptions** _(interface)_ - `interface ExtractOptions<S extends StandardSchemaV1>`
- **ExtractRequest** _(interface)_ - `interface ExtractRequest`
- **HandOff** _(interface)_ - `interface HandOff`
  A recorded run that stopped partway: its actions are already done, so do not redo them.
- **HydrationMode** _(type)_ - `type HydrationMode = "auto" | "off"`
  `auto` waits for nifra's `data-nifra-hydrated` marker only on pages that load a module script.
- **JudgeRequest** _(interface)_ - `interface JudgeRequest`
- **Locator** _(class)_ - `class Locator`
- **LocatorContext** _(interface)_ - `interface LocatorContext`
- **LocatorMatchers** _(interface)_ - `interface LocatorMatchers`
- **MatcherOptions** _(interface)_ - `interface MatcherOptions`
- **ModelRequest** _(type)_ - `type ModelRequest = ActRequest | JudgeRequest | ExtractRequest`
- **OpenArgs** _(type)_ - `type OpenArgs<P extends string>`
  A route with `:params` must be given them; one without takes only an optional query.
- **OpenOptions** _(interface)_ - `interface OpenOptions<P extends string>`
- **Param** _(type)_ - `type Param = string | number | boolean | Secret | Unique`
- **Params** _(type)_ - `type Params = Readonly<Record<string, Param>>`
- **PathParams** _(type)_ - ``type PathParams<P extends string> = P extends `${string}:${infer Rest}` ? Rest extends `${infer Name}/${infer Tail}` ? Name | PathParams<`/${Tail}`> : Rest : never``
  The `:name` segments of a route path.
- **PerformedDecision** _(type)_ - `type PerformedDecision = Exclude<ActDecision, { kind: "done" } | { kind: "fail" }>`
- **RecordedAction** _(type)_ - `type RecordedAction`
  One action as it was taken. A fill's value and a goto's path keep their `{name}` placeholders.
- **RoleOptions** _(interface)_ - `interface RoleOptions`
- **Screen** _(class)_ - `class Screen`
  The page root: every chain starts here.
- **Secret** _(class)_ - `class Secret`
  A value a step may use but the model must never read: it is typed into the page by name, and `String(secret)`, `JSON.stringify(secret)` and template literals all print the name only.
- **Selector** _(type)_ - `type Selector = readonly Step[]`
- **Step** _(type)_ - `type Step`
  One link of a locator chain; the first finds from the page, each later one searches inside the matches so far.
- **StepOptions** _(interface)_ - `interface StepOptions`
- **StopReason** _(type)_ - `type StopReason = | "target-not-found" | "ambiguous" | "end-mismatch" | "action-uncertain" | "route-mismatch"`
  Why a replay stopped short of finishing the recorded actions.
- **Target** _(interface)_ - `interface Target`
  Which control a step means: exactly one of `role`, `label`, `text`, `testId`.
- **TextOptions** _(interface)_ - `interface TextOptions`
- **Unique** _(class)_ - `class Unique`
  Run-varying data (a generated email, a timestamp). The model and the page get the value; the replay cache keys on the fact that it varies, so a new value does not miss, and re-types the new value.
- **UrlMatchers** _(interface)_ - `interface UrlMatchers`
- **UrlSource** _(interface)_ - `interface UrlSource`
  Anything with a current URL; `E2ESession` is one.
- **Verdict** _(interface)_ - `interface Verdict`
- **WaitForOptions** _(interface)_ - `interface WaitForOptions`
- **e2e** _(function)_ - `e2e: <App extends E2EApp>(app: App, options?: E2EOptions) => Promise<E2ESession<App>>`
  Serve `app` on an ephemeral port and drive it from a browser. The session is `AsyncDisposable`: `await using t = await e2e(app)` closes the browser and the server at scope exit.
- **expect** _(function)_ - `expect: { (subject: Locator): LocatorMatchers; (subject: UrlSource): UrlMatchers; }`
- **fileCacheStore** _(function)_ - `fileCacheStore: (dir: string) => CacheStore`
  Entries as files under `dir`, one JSON per key: small, diffable and meant to be committed.
- **formatReport** _(function)_ - `formatReport: (report: AgentReport) => string`
- **memoryCacheStore** _(function)_ - `memoryCacheStore: () => CacheStore & { readonly entries: Map<string, CacheEntry>; }`
  Entries in memory, for tests of code built on this package.
- **unique** _(function)_ - `unique: (value: string | number) => Unique`

### `@nifrajs/e2e/fake`

- **FakeEngineOptions** _(interface)_ - `interface FakeEngineOptions`
- **FakeLogEntry** _(interface)_ - `interface FakeLogEntry`
- **FakeNode** _(interface)_ - `interface FakeNode`
  A node of the in-memory page tree the fake engine matches locators against.
- **fakeEngine** _(function)_ - `fakeEngine: (options: FakeEngineOptions) => { factory: EngineFactory; log: FakeLogEntry[]; }`
  An in-memory engine for tests of code built on `@nifrajs/e2e`: no browser, same locator semantics (case-insensitive substring unless `exact`). It does not wait; an `act` on a missing element throws at once.

### `@nifrajs/e2e/playwright`

- **PlaywrightEngineOptions** _(interface)_ - `interface PlaywrightEngineOptions`
- **PwBrowser** _(interface)_ - `interface PwBrowser`
- **PwContext** _(interface)_ - `interface PwContext`
- **PwFinder** _(interface)_ - `interface PwFinder`
  The slice of Playwright this engine calls, so the package carries no Playwright types and tests can stand in for it.
- **PwLocator** _(interface)_ - `interface PwLocator`
- **PwPage** _(interface)_ - `interface PwPage`
- **PwProblem** _(interface)_ - `interface PwProblem`
- **playwrightEngine** _(function)_ - `playwrightEngine: (options?: PlaywrightEngineOptions) => EngineFactory`
  A browser engine over Playwright (`playwright` is an optional peer, loaded on first use).

## @nifrajs/edge

### `@nifrajs/edge`

- **EdgeContext** _(type)_ - `type EdgeContext<Path extends string = string, Body = unknown, Env = unknown> = BaseEdgeContext<Path, Body, Env>`
  The request handed to a route. Compact by design: return a value (rendered as JSON) or a `Response` for full control. Reach for `@nifrajs/edge/full` when you need middleware or hooks.
- **EdgeHandler** _(type)_ - `type EdgeHandler<Path extends string = string, Body = unknown, Env = unknown> = ( c: EdgeContext<Path, Body, Env>, ) => unknown | Promise<unknown>`
  A route handler: returns a value (rendered as JSON), a `Response`, or a promise of either. A thrown `Response` is sent as-is; any other throw becomes a `500`.
- **EdgeNotFound** _(type)_ - `type EdgeNotFound = (( request: Request, pathname: string, ) => Response | Promise<Response>) & { readonly [EDGE_NOT_FOUND]: true }`
  What {@link notFound} builds for `EdgeOptions.notFound`. Opaque: only `notFound()` makes one.
- **EdgeOptions** _(interface)_ - `interface EdgeOptions`
  Construction-time options. The defaults mirror `@nifrajs/core`'s `ServerOptions`.
- **EdgeServer** _(class)_ - `class EdgeServer<Env = unknown>`
  A compact fetch-handler server using the shared `@nifrajs/kit` router and bounded body lane.
- **Method** _(type)_ - `type Method = (typeof METHODS)[number]`
  A built-in router method.
- **NotFoundHandler** _(type)_ - `type NotFoundHandler<Env = unknown> = ( input: NotFoundInput<Env>, ) => MaybePromise<Response | undefined>`
  A handler that may answer a miss or defer to the default 404.
- **NotFoundInput** _(interface)_ - `interface NotFoundInput<Env = unknown>`
  What a {@link NotFoundHandler} is given: the request line and headers of a request no route matched.
- **Params** _(type)_ - `type Params<Path extends string>`
  The params a handler for `Path` reads. A parameter in a trailing optional run is optional, since the one handler serves the path with and without it: `/users/:id?` → `{ id?: string }`.
- **Platform** _(interface)_ - `interface Platform<Env = unknown>`
  Runtime bindings and request lifetime supplied by a platform adapter.
- **QueryValue** _(type)_ - `type QueryValue = string | string[]`
  A single query value or all values of a repeated key.
- **StandardSchemaV1** _(interface)_ - `interface StandardSchemaV1<Input = unknown, Output = Input>`
  Standard Schema v1 validator contract (standardschema.dev, MIT).
- **notFound** _(function)_ - `notFound: (handler: NotFoundHandler) => EdgeNotFound`
  Answer requests no route matched with a handler of your own: `server({ notFound: notFound(handler) })`.
- **server** _(function)_ - `server: <Env = unknown>(options?: EdgeOptions) => EdgeServer<Env>`
  Create a compact edge server.
- **toFetchHandler** _(function)_ - `toFetchHandler: <Env = unknown, Handler = unknown, Topics = unknown>(app: { fetch(request: Request, platform?: Platform<Env>): MaybePromise<Response>; resolveWebSocketUpgrade?(request: Request, platform?: Platform<Env>)…`
  Adapt a nifra app to an edge "ExportedHandler" - use it as a Cloudflare Workers (or any `fetch(request, env, ctx)` runtime) default export. It threads `env` + `ctx.waitUntil` into the nifra Context, so handlers read `c.env` and schedule background work via `c.waitUntil`:

### `@nifrajs/edge/full`

- **EdgeContext** _(type)_ - `type EdgeContext<Path extends string = string, Body = unknown, Env = unknown> = BaseEdgeContext<Path, Body, Env> & FullEdgeExtras`
  The request handed to a route or lifecycle hook on `@nifrajs/edge/full`.
- **EdgeHandler** _(type)_ - `type EdgeHandler<Path extends string = string, Body = unknown, Env = unknown> = ( c: EdgeContext<Path, Body, Env>, ) => unknown | Promise<unknown>`
  A route handler: returns a value (rendered as JSON), a `Response`, or a promise of either. A thrown `Response` is sent as-is; any other throw becomes a `500`.
- **EdgeMiddleware** _(type)_ - `type EdgeMiddleware = WebMiddleware<EdgeContext>`
  A middleware bundle compatible with `EdgeServer.use()`.
- **EdgeNotFound** _(type)_ - `type EdgeNotFound = (( request: Request, pathname: string, ) => Response | Promise<Response>) & { readonly [EDGE_NOT_FOUND]: true }`
  What {@link notFound} builds for `EdgeOptions.notFound`. Opaque: only `notFound()` makes one.
- **EdgeOptions** _(interface)_ - `interface EdgeOptions`
  Construction-time options. The defaults mirror `@nifrajs/core`'s `ServerOptions`.
- **EdgeResponseSet** _(interface)_ - `interface EdgeResponseSet`
  Mutable per-request response controls (`c.set.status`, `c.set.headers`).
- **EdgeRouteDescriptor** _(interface)_ - `interface EdgeRouteDescriptor`
  A registered route descriptor exposed by {@link EdgeServer.routes}.
- **EdgeServer** _(class)_ - `class EdgeServer<Env = unknown>`
  A middleware-capable fetch server using the shared `@nifrajs/kit` router, body boundary, response observer, and lifecycle hooks.
- **ErrorLogDetail** _(type)_ - `type ErrorLogDetail = "full" | "message" | "none"`
  How much of a thrown error's own text reaches the log sink. Mirrors `Server`'s option.
- **Logger** _(interface)_ - `interface Logger`
  The error sink consumed by request error logging.
- **Method** _(type)_ - `type Method = (typeof METHODS)[number]`
  A built-in router method.
- **NotFoundHandler** _(type)_ - `type NotFoundHandler<Env = unknown> = ( input: NotFoundInput<Env>, ) => MaybePromise<Response | undefined>`
  A handler that may answer a miss or defer to the default 404.
- **NotFoundInput** _(interface)_ - `interface NotFoundInput<Env = unknown>`
  What a {@link NotFoundHandler} is given: the request line and headers of a request no route matched.
- **Params** _(type)_ - `type Params<Path extends string>`
  The params a handler for `Path` reads. A parameter in a trailing optional run is optional, since the one handler serves the path with and without it: `/users/:id?` → `{ id?: string }`.
- **Platform** _(interface)_ - `interface Platform<Env = unknown>`
  Runtime bindings and request lifetime supplied by a platform adapter.
- **QueryValue** _(type)_ - `type QueryValue = string | string[]`
  A single query value or all values of a repeated key.
- **ResponseFinalization** _(interface)_ - `interface ResponseFinalization`
  The terminal response-pipeline outcome observed after every transforming `onResponse` hook.
- **StandardSchemaV1** _(interface)_ - `interface StandardSchemaV1<Input = unknown, Output = Input>`
  Standard Schema v1 validator contract (standardschema.dev, MIT).
- **notFound** _(function)_ - `notFound: (handler: NotFoundHandler) => EdgeNotFound`
  Answer requests no route matched with a handler of your own: `server({ notFound: notFound(handler) })`.
- **server** _(function)_ - `server: <Env = unknown>(options?: EdgeOptions) => EdgeServer<Env>`
  Create a middleware-capable edge server.
- **toFetchHandler** _(function)_ - `toFetchHandler: <Env = unknown, Handler = unknown, Topics = unknown>(app: { fetch(request: Request, platform?: Platform<Env>): MaybePromise<Response>; resolveWebSocketUpgrade?(request: Request, platform?: Platform<Env>)…`
  Adapt a nifra app to an edge "ExportedHandler" - use it as a Cloudflare Workers (or any `fetch(request, env, ctx)` runtime) default export. It threads `env` + `ctx.waitUntil` into the nifra Context, so handlers read `c.env` and schedule background work via `c.waitUntil`:

### `@nifrajs/edge/inputs`

- **inputs** _(function)_ - `inputs: <const S extends Schemas, Path extends string, Body, Env, Out extends Reply<S>>(schemas: S, handler: CheckedHandler<S, Path, Body, Env, Out>) => (ctx: EdgeContext<Path, Body, Env>) => Promise<S extends { respons…`
  Compile declared input readers once. Body validation stays on the route's bounded body lane.

## @nifrajs/env

- **DefineEnvOptions** _(interface)_ - `interface DefineEnvOptions`
- **EnvResult** _(type)_ - `type EnvResult<S extends EnvShape> = { readonly [K in keyof S]: InferOutput<S[K]> }`
  The frozen, validated result - each key typed by its schema's output.
- **EnvShape** _(type)_ - `type EnvShape = Record<string, StandardSchemaV1>`
  A schema per variable name.
- **InferOutput** _(type)_ - `type InferOutput<S extends StandardSchemaV1> = NonNullable<S["~standard"]["types"]>["output"]`
  Extract a Standard Schema's validated output type.
- **StandardResult** _(type)_ - `type StandardResult<Output> = | { readonly value: Output; readonly issues?: undefined } | { readonly issues: ReadonlyArray<StandardIssue> }`
- **StandardSchemaV1** _(interface)_ - `interface StandardSchemaV1<Output = unknown>`
- **boolean** _(function)_ - `boolean: (opts?: Base<boolean>) => StandardSchemaV1<boolean>`
  A boolean: `true`/`1`/`yes`/`on` → true; `false`/`0`/`no`/`off` → false (case-insensitive). Set but empty is `default` when there is one, else false.
- **defineEnv** _(function)_ - `defineEnv: <S extends EnvShape>(shape: S, options?: DefineEnvOptions) => EnvResult<S>`
  Validate the environment against a schema and return a **frozen, typed** object - or throw at startup listing **every** problem at once (not just the first), so a misconfigured deploy fails loud and immediately instead of erroring on the first request that touches a bad var. This is the boot-time h…
- **enumValue** _(function)_ - `enumValue: <const V extends readonly [string, ...string[]]>(values: V, opts?: Base<V[number]>) => StandardSchemaV1<V[number]>`
  One of a fixed set of string values.
- **env** _(const)_ - `env: { string: (opts?: Base<string> & Optional) => StandardSchemaV1<string | undefined>; number: (opts?: Base<number> & Optional) => StandardSchemaV1<number | undefined>; port: (opts?: Base<number>) => StandardSchemaV1<…`
  The coercing env validators, grouped - `env.string()`, `env.port()`, `env.enum([...])`, …
- **number** _(function)_ - `number: (opts?: Base<number> & Optional) => StandardSchemaV1<number | undefined>`
  A finite number, coerced from its decimal string (`42`, `-3.5`; not `0x10` or `1e3`).
- **port** _(function)_ - `port: (opts?: Base<number>) => StandardSchemaV1<number>`
  A TCP port: an integer in 1-65535.
- **string** _(function)_ - `string: (opts?: Base<string> & Optional) => StandardSchemaV1<string | undefined>`
  A required (or defaulted/optional) non-empty string.
- **url** _(function)_ - `url: (opts?: Base<string> & Optional) => StandardSchemaV1<string | undefined>`
  A valid absolute URL (parses with the WHATWG `URL`). Returns the normalized href string.

## @nifrajs/events

- **EventContract** _(interface)_ - `interface EventContract<Schema extends StandardSchemaV1 = StandardSchemaV1>`
- **EventContractError** _(class)_ - `class EventContractError`
  Thrown by {@link EventContract.create} when the payload fails the contract schema.
- **EventEnvelope** _(interface)_ - `interface EventEnvelope<Payload = unknown>`
  The portable wire shape: identity + versioned type + timestamp + validated payload.
- **EventParseResult** _(type)_ - `type EventParseResult<Payload> = | { readonly success: true; readonly envelope: EventEnvelope<Payload> } | { readonly success: false; readonly issues: readonly StandardIssue[] }`
- **EventRegistry** _(interface)_ - `interface EventRegistry`
- **RegistryParseResult** _(type)_ - `type RegistryParseResult`
- **createEventRegistry** _(function)_ - `createEventRegistry: (contracts: readonly EventContract[]) => EventRegistry`
  Build a registry from a set of contracts. Throws on a duplicate `type@version`.
- **defineEventContract** _(function)_ - `defineEventContract: <Schema extends StandardSchemaV1>(spec: { type: string; version: number; payload: Schema; }) => EventContract<Schema>`
  Define a portable, versioned event contract.

## @nifrajs/graphql

### `@nifrajs/graphql`

- **GraphqlContextBuilder** _(type)_ - `type GraphqlContextBuilder<Context = unknown, Env = unknown> = ( input: GraphqlContextInput<Env>, ) => Context | Promise<Context>`
  Build the resolver `contextValue` for one operation. Sync or async; a throw is reported as a GraphQL error envelope rather than crashing the transport. Omit it and resolvers get `contextValue: {}`.
- **GraphqlContextInput** _(interface)_ - `interface GraphqlContextInput<Env = unknown>`
  What the builder is handed. `request` is always present; `nifra` is the route context when known.
- **GraphqlHttpOptions** _(interface)_ - `interface GraphqlHttpOptions<Context = unknown, Env = unknown>`
- **GraphqlPubSub** _(interface)_ - `interface GraphqlPubSub<Event = unknown>`
  The subscription source shape a resolver's `subscribe` consumes. Swap the impl for a durable bus.
- **GraphqlPubSubOptions** _(interface)_ - `interface GraphqlPubSubOptions`
- **GraphqlPubSubOverflowError** _(class)_ - `class GraphqlPubSubOverflowError`
- **GraphqlWsOptions** _(interface)_ - `interface GraphqlWsOptions<Context extends Record<string, unknown> = Record<string, unknown>>`
- **MountGraphqlOptions** _(interface)_ - `interface MountGraphqlOptions<Context = unknown, Env = unknown>`
- **NifraContextLike** _(interface)_ - `interface NifraContextLike<Env = unknown>`
  The subset of a nifra route context this package surfaces to a resolver-context builder. Structural, so the real `c` satisfies it without a nominal import. Kept to the non-body accessors a resolver legitimately needs; the raw body belongs to the GraphQL executor, not the builder.
- **buildContext** _(function)_ - `buildContext: <Context, Env>(builder: GraphqlContextBuilder<Context, Env> | undefined, input: GraphqlContextInput<Env>) => Promise<Context>`
  Resolve a context builder to a concrete value, defaulting to an empty object.
- **createPubSub** _(function)_ - `createPubSub: <Event = unknown>(options?: GraphqlPubSubOptions) => GraphqlPubSub<Event>`
  Create an in-memory {@link GraphqlPubSub} with finite subscriber queues.
- **graphqlWebSocket** _(function)_ - `graphqlWebSocket: <Context extends Record<string, unknown> = Record<string, unknown>>(options: GraphqlWsOptions<Context>) => WebSocketHandler<GraphqlWsConnection>`
  Build a nifra {@link WebSocketHandler} that terminates the `graphql-transport-ws` protocol. Register it on a route enabled with `.use(websocket())`:
- **mountGraphql** _(function)_ - `mountGraphql: <Context = unknown, Env = unknown>(app: MountableApp<Env>, options: MountGraphqlOptions<Context, Env>) => void`
  Mount a GraphQL endpoint. Wires `POST` (and `GET`, unless disabled) on `path`, injecting the nifra route context into your resolver context, and - when `subscriptions` is set - a `graphql-ws` WebSocket on the same path.
- **respondGraphql** _(function)_ - `respondGraphql: <Context = unknown, Env = unknown>(request: Request, options: GraphqlHttpOptions<Context, Env>) => Promise<Response>`
  Handle one GraphQL HTTP request. Never throws - a malformed request becomes a GraphQL error envelope. Mount it directly (`app.all('/graphql', (c) => respondGraphql(c.req, { schema }))`) or via {@link mountGraphql}, which also wires the nifra context in.

### `@nifrajs/graphql/http`

- **GraphqlHttpOptions** _(interface)_ - `interface GraphqlHttpOptions<Context = unknown, Env = unknown>`
- **respondGraphql** _(function)_ - `respondGraphql: <Context = unknown, Env = unknown>(request: Request, options: GraphqlHttpOptions<Context, Env>) => Promise<Response>`
  Handle one GraphQL HTTP request. Never throws - a malformed request becomes a GraphQL error envelope. Mount it directly (`app.all('/graphql', (c) => respondGraphql(c.req, { schema }))`) or via {@link mountGraphql}, which also wires the nifra context in.

### `@nifrajs/graphql/ws`

- **GraphqlWsOptions** _(interface)_ - `interface GraphqlWsOptions<Context extends Record<string, unknown> = Record<string, unknown>>`
- **graphqlWebSocket** _(function)_ - `graphqlWebSocket: <Context extends Record<string, unknown> = Record<string, unknown>>(options: GraphqlWsOptions<Context>) => WebSocketHandler<GraphqlWsConnection>`
  Build a nifra {@link WebSocketHandler} that terminates the `graphql-transport-ws` protocol. Register it on a route enabled with `.use(websocket())`:

## @nifrajs/i18n

### `@nifrajs/i18n`

- **Formatter** _(interface)_ - `interface Formatter<M extends object = RegisteredMessages>`
- **FormatterOptions** _(interface)_ - `interface FormatterOptions<M extends object = RegisteredMessages>`
- **Locale** _(type)_ - `type Locale = string`
  Locale negotiation - pick the best supported locale for a request, from (in priority order) an explicit query parameter, then a cookie, then the `Accept-Language` header (quality-ranked, with a base-tag fallback so `fr-CA` matches a supported `fr`). Pure + runtime-agnostic. The result is always a m…
- **LocaleCookieOptions** _(interface)_ - `interface LocaleCookieOptions`
- **LocaleInfo** _(interface)_ - `interface LocaleInfo<K extends string = string>`
  One locale with every field resolved.
- **LocaleParts** _(interface)_ - `interface LocaleParts`
  The slice of a request the negotiation reads. Pass a `Request`, or this structural shape where no `Request` object exists (e.g. inside an `onResponseHeaders` hook, which sees only `url` + `header`). `query`/`url` are consulted only when `queryParam` is configured; an already-parsed `query` is prefe…
- **LocaleSource** _(type)_ - `type LocaleSource = "query" | "cookie" | "header" | "default"`
  Which source produced the locale, in priority order.
- **LocaleSpec** _(interface)_ - `interface LocaleSpec`
  How one locale is declared. Every field has a default derived from the URL segment.
- **Locales** _(interface)_ - `interface Locales<K extends string = string, D extends K = K>`
  The registry {@link defineLocales} returns. `D` is the default locale's key.
- **LocalesConfig** _(interface)_ - `interface LocalesConfig<K extends string, D extends K = K>`
  What {@link defineLocales} takes.
- **MessageAt** _(type)_ - `type MessageAt<M, P extends string>`
  The type of the value at dotted key `P` in `M`, resolved the way the formatter looks it up: the whole key first, then segment by segment.
- **MessageKey** _(type)_ - `type MessageKey<M> = string extends keyof M ? string : LeafPaths<M, 10>`
  The dotted keys of `M` whose value is a message, which is what `t()` takes. `string` for an untyped catalog.
- **MessagePath** _(type)_ - `type MessagePath<M> = string extends keyof M ? string : AllPaths<M, 10>`
  Every dotted key of `M`, blocks and lists included, which is what `get()` takes.
- **MessageTree** _(interface)_ - `interface MessageTree`
  A message catalog: ICU strings, lists and nested blocks, keyed by name.
- **MessageValue** _(type)_ - `type MessageValue = string | readonly MessageValue[] | MessageTree`
  One catalog value: an ICU message, a list (FAQ items), or a nested block of either.
- **Messages** _(type)_ - `type Messages = Record<string, string>`
  A flat catalog of ICU strings. Any {@link MessageTree} is accepted where a catalog is taken.
- **NegotiateOptions** _(interface)_ - `interface NegotiateOptions`
- **PartialMessages** _(type)_ - `type PartialMessages<M> = string extends keyof M ? M : { readonly [K in keyof M]?: PartialValue<M[K]> }`
  Another locale's catalog for `M`: every key optional at every level, and any string where `M` has one. A key it lacks falls back through the formatter's `fallback` catalogs.
- **Register** _(interface)_ - `interface Register`
  The app's catalog type, declared once so every `t()` key is checked. Empty by default (keys are plain strings). Augment it with the default locale's catalog:
- **RegisteredMessages** _(type)_ - `type RegisteredMessages = Register extends { readonly messages: infer M extends object } ? M : MessageTree`
  The catalog type {@link Register} declares, or {@link MessageTree} when it declares none.
- **ResolvedLocale** _(interface)_ - `interface ResolvedLocale`
- **Translation** _(type)_ - `type Translation = CatalogFor<RegisteredMessages>`
  Any locale's catalog for the {@link Register}ed type ({@link MessageTree} when none is declared).
- **createFormatter** _(function)_ - `createFormatter: <M extends object = MessageTree>(locale: string, messages: NoInfer<CatalogFor<M>>, options?: NoInfer<FormatterOptions<M>>) => Formatter<M>`
  Build (or reuse) a {@link Formatter} bound to a locale + its message catalog. Cheap to call per request/render - instances are cached per `(messages, locale, options)`, and parsed ASTs + `Intl.*` are memoized. The catalog is the app's (import a JSON file); this only negotiates (see `negotiateLocale…
- **defineLocales** _(function)_ - `defineLocales: <const K extends string, const D extends K>(config: LocalesConfig<K, D>) => Locales<K, D>`
  Declare the app's locales once.
- **localeCookie** _(function)_ - `localeCookie: (name: string, locale: string, options?: LocaleCookieOptions) => string`
  The `document.cookie` string that remembers `locale` under the detector's cookie `name`: `Path=/; SameSite=Lax`, a one-year `Max-Age` by default, and `Secure` for a `__Secure-`/`__Host-` name. Not `HttpOnly`, like the detector's, so the switcher can write it. The value only ever selects one of the …
- **localeDirection** _(function)_ - `localeDirection: (tag: string) => "ltr" | "rtl"`
  The writing direction of a BCP-47 tag: an explicit script subtag decides (`pa-Arab` is rtl, `sd-Deva` ltr), then the language (`ur`, `ar`, `he`, ...), then the script the runtime's likely- subtags data gives for a rarer language. `ltr` when none of those says rtl, including for a tag the runtime ca…
- **negotiateLocale** _(function)_ - `negotiateLocale: (request: Request | LocaleParts, options: NegotiateOptions) => Locale`
  Negotiate the request's locale. Order: a valid {@link NegotiateOptions.queryParam} value → a valid {@link NegotiateOptions.cookie} value → `Accept-Language` (each `q`-ranked tag, exact then base-subtag) → `defaultLocale`. {@link resolveLocale} additionally reports the winning source.
- **resolveLocale** _(function)_ - `resolveLocale: (request: Request | LocaleParts, options: NegotiateOptions) => ResolvedLocale`
  Negotiate the request's locale and report which source chose it. Order: a valid {@link NegotiateOptions.queryParam} value → a valid {@link NegotiateOptions.cookie} value → `Accept-Language` (each `q`-ranked tag, exact then base-subtag) → `defaultLocale`.

### `@nifrajs/i18n/check`

- **CatalogCheckCode** _(type)_ - `type CatalogCheckCode`
- **CatalogCheckOptions** _(interface)_ - `interface CatalogCheckOptions<K extends string = string>`
- **CatalogCheckResult** _(interface)_ - `interface CatalogCheckResult`
- **CatalogCheckSeverity** _(type)_ - `type CatalogCheckSeverity = "error" | "warning" | "info"`
- **CatalogFinding** _(interface)_ - `interface CatalogFinding`
- **CatalogRule** _(type)_ - `type CatalogRule = ( context: CatalogRuleContext, ) => CatalogRuleFinding | readonly CatalogRuleFinding[] | undefined`
  An app's own check, run on every message of every locale.
- **CatalogRuleContext** _(interface)_ - `interface CatalogRuleContext`
  What a {@link CatalogRule} is given: one message of one locale.
- **CatalogRuleFinding** _(interface)_ - `interface CatalogRuleFinding`
  A finding a {@link CatalogRule} returns.
- **CopyTableEntry** _(interface)_ - `interface CopyTableEntry`
  A copy table, as {@link tablesToCatalogs} takes it: its id and its values by locale key.
- **LocaleCoverage** _(interface)_ - `interface LocaleCoverage`
- **TableCatalogs** _(interface)_ - `interface TableCatalogs`
  Copy tables as one catalog per locale, for {@link checkCatalogs}.
- **checkCatalogs** _(function)_ - `checkCatalogs: <K extends string>(options: CatalogCheckOptions<K>) => CatalogCheckResult`
  Check every locale's catalog in `locales` against the default locale's.
- **tablesToCatalogs** _(function)_ - `tablesToCatalogs: (tables: Iterable<CopyTableEntry>, locales?: Locales) => TableCatalogs`
  Transpose copy tables (`@nifrajs/i18n/copy`) into per-locale catalogs, so every check here runs on copy written next to the code as it does on a catalog per locale. Pure.

### `@nifrajs/i18n/copy`

- **COPY_CHUNKS_GLOBAL** _(const)_ - `COPY_CHUNKS_GLOBAL: "__NIFRA_COPY__"`
  Locale key -> chunk URL, from the server's page handover in a production client build.
- **Copy** _(interface)_ - `interface Copy<K extends string = string, D extends K = K>`
  The copy function {@link defineCopy} returns.
- **CopyEntries** _(type)_ - `type CopyEntries<K extends string, D extends K, V> = { readonly [P in D]: V } & { readonly [P in Exclude<K, D>]?: NoInfer<CopyShape<V>> }`
  What a table takes: the default locale's value, and the other declared locales' values, each optional and shaped like the default's. An undeclared locale key is a type error.
- **CopyMissing** _(interface)_ - `interface CopyMissing<K extends string = string>`
  A locale a table had no value for, reported to {@link CopyOptions.onMissing}.
- **CopyOptions** _(interface)_ - `interface CopyOptions<K extends string = string>`
- **CopyShape** _(type)_ - `type CopyShape<V> = V extends string ? string : V extends readonly unknown[] ? { readonly [I in keyof V]: CopyShape<V[I]> } : { readonly [P in keyof V]: CopyShape<V[P]> }`
  The shape every locale's value must have, given the default locale's value `V`: the same lists (of the same length) and blocks (with the same keys), with any message where `V` has one.
- **CopyTable** _(interface)_ - `interface CopyTable<V = CopyValue>`
  A table {@link Copy} made. Opaque: read it with {@link Copy.pick} or {@link Copy.format}.
- **CopyValue** _(type)_ - `type CopyValue = string | readonly CopyValue[] | { readonly [key: string]: CopyValue }`
  A copy value: a message, a list, or a nested block of either. Never a function: a message that takes values is an ICU message read with {@link Copy.format}.
- **copyRef** _(function)_ - `copyRef: (id: string) => CopyTable`
  The table id a production client build emits in place of a table's values. Build output only: apps write {@link Copy} calls.
- **defineCopy** _(function)_ - `defineCopy: <K extends string, D extends K>(locales: Locales<K, D>, options?: CopyOptions<K>) => Copy<K, D>`
  Bind copy tables to a locale registry.

### `@nifrajs/i18n/detector`

- **LocaleContext** _(interface)_ - `interface LocaleContext`
  Context added by {@link localeDetector}.
- **LocaleDetectorOptions** _(interface)_ - `interface LocaleDetectorOptions`
- **localeDetector** _(function)_ - `localeDetector: (options: LocaleDetectorOptions) => import("@nifrajs/core").ContextPlugin<LocaleContext>`
  Detect the request's locale and expose it as `c.locale` / `c.localeSource`.

### `@nifrajs/i18n/extract`

- **CopyChunk** _(interface)_ - `interface CopyChunk`
  One locale's chunk of a client build: values by chunk id, and for each table that had no value of its own, its readable id and the locale whose value it carries.
- **CopyDefinition** _(interface)_ - `interface CopyDefinition`
- **CopyDefinitionRef** _(interface)_ - `interface CopyDefinitionRef`
  A `defineCopy` definition: the module and binding it is declared with.
- **CopyScanner** _(interface)_ - `interface CopyScanner`
- **CopySourceHost** _(interface)_ - `interface CopySourceHost`
  Where the scanner reads source. Paths are absolute, `/`-separated.
- **CopyTableSite** _(interface)_ - `interface CopyTableSite`
  One table: a call of a copy function.
- **SplitTable** _(interface)_ - `interface SplitTable`
  A table a client build split, with the registry its definition reads.
- **copyChunkId** _(function)_ - `copyChunkId: (id: string) => string`
  A short, stable id for a table in a client build's chunks: 40 bits of FNV-1a over its readable id, in base 36. The build and the chunks it writes must agree, so both call this.
- **copyChunks** _(function)_ - `copyChunks: (tables: Iterable<SplitTable>) => Map<string, CopyChunk>`
  The chunk each locale of a client build loads: every table's value in that locale, or, where it has none, the value `locales.chain()` falls back to, so a page needs no other locale's chunk.
- **createCopyScanner** _(function)_ - `createCopyScanner: (ts: typeof TS, host: CopySourceHost) => CopyScanner`
  Scan a project's copy tables. Modules are parsed once each, on first use.

### `@nifrajs/i18n/rich`

- **RichChunks** _(type)_ - `type RichChunks<R> = readonly (string | R)[]`
  A tag's content, or a whole rich message: text, and whatever the tag handlers returned, in order. Adjacent text is merged.
- **RichRenderer** _(interface)_ - `interface RichRenderer<N>`
  How a framework turns rich chunks into one node: {@link renderRich} uses it for every tag's content and for the whole message.
- **RichTags** _(type)_ - `type RichTags<R> = Readonly<Record<string, (chunks: RichChunks<R>) => R>>`
  Handlers by tag name. Only own properties count, so `<constructor>` is never `Object.prototype`'s.
- **renderRich** _(function)_ - `renderRich: <N, M extends object = import("./format.ts").MessageTree>(renderer: RichRenderer<N>, formatter: Formatter<M>, key: MessageKey<M>, tags?: Readonly<Record<string, (content: N) => N>>, vars?: Readonly<Record<st…`
  {@link rich} for a UI framework: each handler receives its tag's content as one node (`renderer.join`) and the result is one node, with `<br/>` rendered by `renderer.lineBreak` unless `tags.br` is given. The adapters' `rich()` is this with their own renderer.
- **rich** _(function)_ - `rich: <R, M extends object = import("./format.ts").MessageTree>(formatter: Formatter<M>, key: MessageKey<M>, tags: RichTags<R>, vars?: Readonly<Record<string, unknown>>) => (string | R)[]`
  The message at `key` as rich chunks: text, and what `tags` returned for each tag in it. Resolution, `fallback` catalogs, `onMissing` and number formatting are the formatter's, as for `t()`; a key no catalog has returns `[key]`.

### `@nifrajs/i18n/routing`

- **Alternates** _(interface)_ - `interface Alternates`
  A page's canonical URL and the alternates that point at it from each language.
- **AlternatesOptions** _(interface)_ - `interface AlternatesOptions<K extends string = string>`
- **HreflangLink** _(interface)_ - `interface HreflangLink`
  One `hreflang` alternate: a URL plus the tag search engines match on.
- **I18nRoutingOptions** _(interface)_ - `interface I18nRoutingOptions<K extends string = string>`
- **LocalizeOptions** _(interface)_ - `interface LocalizeOptions`
- **LocalizedRouter** _(interface)_ - `interface LocalizedRouter<K extends string = string>`
- **SegmentMatch** _(type)_ - `type SegmentMatch<K extends string = string> = | { readonly kind: "ok"; readonly locale: K } | { readonly kind: "not-found" } | { readonly kind: "redirect"; readonly location: string }`
  What a `[lang]` segment value means for the request.
- **UnlocalizedPath** _(interface)_ - `interface UnlocalizedPath<K extends string = string>`
  A canonical pathname with its locale prefix removed (or not, when it carries none).
- **defineI18nRouting** _(function)_ - `defineI18nRouting: <K extends string>(locales: Locales<K>, options?: I18nRoutingOptions<K>) => LocalizedRouter<K>`
  Bind the app's locale-prefixed URL scheme to a {@link Locales} registry.

## @nifrajs/image

### `@nifrajs/image`

- **CloudflareLoaderOptions** _(interface)_ - `interface CloudflareLoaderOptions`
- **HtmlImageAttrs** _(interface)_ - `interface HtmlImageAttrs`
  Plain lowercase HTML `<img>` attributes (`srcset`/`fetchpriority`, not React's camelCase).
- **ImageFormat** _(type)_ - `type ImageFormat = "png" | "jpeg" | "gif" | "webp"`
  Read an image's intrinsic dimensions from its file **header**, in pure JS - no decode, no codec, no dependency. Supports PNG, JPEG, GIF, and WebP (VP8/VP8L/VP8X). Used to give `<Image>` CLS-safe `width`/`height` (build-time tooling can pre-read them into a manifest). A JPEG's are the size it is dis…
- **ImageInfo** _(interface)_ - `interface ImageInfo`
- **ImageInputProps** _(type)_ - `type ImageInputProps = ImageProps | StaticImageProps`
- **ImageLoader** _(type)_ - `type ImageLoader = (args: { src: string; width: number; quality?: number }) => string`
  Builds a variant URL for `src` at a target pixel `width` (and optional `quality`).
- **ImagePresentationProps** _(interface)_ - `interface ImagePresentationProps`
- **ImageProps** _(interface)_ - `interface ImageProps`
  String URLs retain the original, extendable props contract.
- **OgImageOptions** _(interface)_ - `interface OgImageOptions`
- **OgImageRasterized** _(interface)_ - `interface OgImageRasterized`
- **OgImageRasterizer** _(type)_ - `type OgImageRasterizer = (svg: string) => OgImageRasterized | Promise<OgImageRasterized>`
- **PngRenderer** _(type)_ - `type PngRenderer = (svg: string) => Uint8Array | Promise<Uint8Array>`
  A dependency-free shape implemented by SVG→PNG codecs such as Resvg, Satori, or a WASM backend.
- **ResolvedImage** _(interface)_ - `interface ResolvedImage`
- **ResvgConstructor** _(type)_ - `type ResvgConstructor = new (svg: string) => ResvgRenderer`
- **ResvgRenderer** _(interface)_ - `interface ResvgRenderer`
- **SelfHostedLoaderOptions** _(interface)_ - `interface SelfHostedLoaderOptions`
- **SignImageUrlOptions** _(interface)_ - `interface SignImageUrlOptions`
- **StaticImageData** _(interface)_ - `interface StaticImageData`
  Intrinsic display dimensions (including EXIF orientation), plus optional prebuilt variants.
- **StaticImageProps** _(interface)_ - `interface StaticImageProps`
- **StaticImageVariant** _(interface)_ - `interface StaticImageVariant`
  Browser-safe output of an `?image` import. No filesystem or codec enters the client.
- **cloudflareLoader** _(function)_ - `cloudflareLoader: (options?: CloudflareLoaderOptions) => ImageLoader`
  Cloudflare Images loader - builds `/cdn-cgi/image/<options>/<source>` URLs that the Cloudflare edge resizes on the fly (also emits `format=auto` for webp/avif negotiation). Works on Cloudflare Pages / Workers with Images enabled.
- **createPngRasterizer** _(function)_ - `createPngRasterizer: (render: PngRenderer) => OgImageRasterizer`
  Adapt an injected SVG→PNG renderer to `ogImageResponse`.
- **createResvgRasterizer** _(function)_ - `createResvgRasterizer: (Resvg: ResvgConstructor) => OgImageRasterizer`
  Reference adapter for Resvg-compatible constructors, without making the optional codec a dependency.
- **identityLoader** _(const)_ - `identityLoader: ImageLoader`
  Default loader: return the source unchanged (no transform). Use when there's no image CDN - you still get CLS-safe sizing + lazy loading, just no responsive variants.
- **imageDimensions** _(function)_ - `imageDimensions: (bytes: Uint8Array) => ImageInfo | null`
  Parse intrinsic dimensions + format from image header bytes, or `null` if unrecognized/too short.
- **ogImageResponse** _(function)_ - `ogImageResponse: (options: OgImageOptions, request?: Request) => Promise<Response>`
  Build a cacheable OG image response. GET and HEAD are supported; conditional requests short-circuit rasterization, so a crawler revalidation never repeats expensive codec work. The ETag still names the bytes a rasterizer produced: a revalidation is answered from the tag this process last sent for t…
- **readImageDimensions** _(function)_ - `readImageDimensions: (source: { arrayBuffer(): Promise<ArrayBuffer>; stream?: () => ReadableStream<Uint8Array>; }, maxBytes?: number) => Promise<ImageInfo | null>`
  Read just the leading bytes of an image file (via the platform `Bun.file`/`fetch` blob) and parse its dimensions. Build-time tooling: pre-read dimensions into a manifest so `<Image>` is CLS-safe without hardcoding sizes. Reads at most `maxBytes` (default 64 KB - enough for any header).
- **renderOgImage** _(function)_ - `renderOgImage: (options: OgImageOptions) => string`
  Render a bounded, deterministic SVG suitable for an `og:image` endpoint.
- **resolveImage** _(function)_ - `resolveImage: (props: ImageInputProps, loader?: ImageLoader) => ResolvedImage`
  Resolve a URL or imported asset into CLS-safe attributes. Explicit dimensions override imported metadata; supplying just one scales the other to preserve the source's aspect ratio. Prebuilt variants need no runtime loader. An explicit CDN loader takes precedence over those variants.
- **selfHostedLoader** _(function)_ - `selfHostedLoader: (options: SelfHostedLoaderOptions) => ImageLoader`
  Loader for nifra's **self-hosted** resize endpoint (`createImageHandler` from `@nifrajs/image/server`, backed by `Bun.Image`/sharp/WASM). Builds `<endpoint>?src=…&w=…[&q=…][&s=…]` (the endpoint negotiates the output format). Pure + dependency-free. For runtimes without a native codec, pair the endp…
- **signImageUrl** _(function)_ - `signImageUrl: (endpoint: string, image: { src: string; width: number; quality?: number; }, options: SignImageUrlOptions) => string`
  Mint a **signed** self-hosted image URL on the server - for cases the (stable) `selfHostedLoader` doesn't cover, chiefly **time-limited** access (`expiresIn`) to private images. Server-only (it holds the secret). Pair with a passthrough loader, or use the signed string as a plain `src`.
- **toHtmlAttrs** _(function)_ - `toHtmlAttrs: (resolved: ResolvedImage) => HtmlImageAttrs`
  Map a {@link ResolvedImage} to plain lowercase HTML `<img>` attribute names - `srcset` (not React's `srcSet`), `fetchpriority` (not `fetchPriority`) - dropping unset optionals. For the adapters that spread attributes straight onto a host element (Solid / Vue / Svelte / Preact); React consumes `Reso…

### `@nifrajs/image/backends`

- **CONTENT_TYPE** _(const)_ - `CONTENT_TYPE: Record<OutputFormat, string>`
- **DecodedImage** _(interface)_ - `interface DecodedImage`
  A decoded image: RGBA pixels + dimensions - the lingua franca of WASM codecs (jSquash, Photon, …).
- **ImageBackend** _(interface)_ - `interface ImageBackend`
  The codec seam. The handler owns all request-level security (validation, SSRF, byte/pixel caps, concurrency, caching); a backend only decodes/resizes/encodes. Backends MUST translate codec failures into {@link ImageProcessingError} so the handler can map them to stable HTTP statuses.
- **ImageProbe** _(interface)_ - `interface ImageProbe`
  Header-only probe of a source image: intrinsic dimensions + decoded format. Must be cheap (no full decode) - it gates the decompression-bomb and no-upscale checks before the expensive resize.
- **ImageProcessingError** _(class)_ - `class ImageProcessingError`
  Normalized, backend-agnostic processing failure. Lets the handler map codec errors to HTTP status without coupling to any one codec's error codes.
- **OutputFormat** _(type)_ - `type OutputFormat = "webp" | "jpeg" | "png"`
  Output formats nifra's endpoint can emit. AVIF is intentionally excluded - `Bun.Image` reports `ERR_IMAGE_FORMAT_UNSUPPORTED` for AVIF encode on common platforms, so offering it would 500.
- **ResizeInput** _(interface)_ - `interface ResizeInput`
- **ResizeOutput** _(interface)_ - `interface ResizeOutput`
- **SharpLike** _(type)_ - `type SharpLike = (input: Uint8Array) => SharpInstance`
  The slice of a [sharp](https://sharp.pixelplumbing.com) instance this backend uses. Declared structurally so `@nifrajs/image` has no dependency on sharp - pass your own `sharp` import.
- **WasmImageCodecs** _(interface)_ - `interface WasmImageCodecs`
  Pluggable WASM codec set - decode/resize/encode. Declared structurally so `@nifrajs/image` depends on no WASM library; wire your own (jSquash is the common pure-WASM, edge-safe choice). The handler probes dimensions from the source header (bomb-safe), so `decode` runs only inside `transform`.
- **bunImageBackend** _(function)_ - `bunImageBackend: () => ImageBackend`
  {@link ImageBackend} backed by `Bun.Image` (libjpeg-turbo / libspng / libwebp, decoded off the main thread). Requires the Bun runtime. The default backend of `createImageHandler`.
- **sharpImageBackend** _(function)_ - `sharpImageBackend: (sharp: SharpLike) => ImageBackend`
  {@link ImageBackend} backed by [sharp](https://sharp.pixelplumbing.com) (libvips) for Node servers. Pass your `sharp` import - `@nifrajs/image` never imports it, so it stays dependency-free and you control the version:
- **wasmImageBackend** _(function)_ - `wasmImageBackend: (codecs: WasmImageCodecs) => ImageBackend`
  {@link ImageBackend} backed by injected WASM codecs - the only backend that runs on the **edge** (Workers / Vercel-Edge / Deno-Deploy), where neither `Bun.Image` nor sharp exists. `probe` reads the source header via nifra's dependency-free reader (so decompression bombs are rejected before any deco…

### `@nifrajs/image/build`

- **ImageAssets** _(interface)_ - `interface ImageAssets`
- **ImageBuildAsset** _(interface)_ - `interface ImageBuildAsset`
  The structural asset hook consumed by Nifra's build pipelines. Paths are relative to /assets/.
- **ImageBuildOptions** _(interface)_ - `interface ImageBuildOptions`
- **createImageAssets** _(function)_ - `createImageAssets: (options?: ImageBuildOptions) => ImageAssets`
  Shared builder for client/SSR imports. Processing results depend on bytes, never absolute paths.

### `@nifrajs/image/og`

- **OgImageOptions** _(interface)_ - `interface OgImageOptions`
- **OgImageRasterized** _(interface)_ - `interface OgImageRasterized`
- **OgImageRasterizer** _(type)_ - `type OgImageRasterizer = (svg: string) => OgImageRasterized | Promise<OgImageRasterized>`
- **ogImageResponse** _(function)_ - `ogImageResponse: (options: OgImageOptions, request?: Request) => Promise<Response>`
  Build a cacheable OG image response. GET and HEAD are supported; conditional requests short-circuit rasterization, so a crawler revalidation never repeats expensive codec work. The ETag still names the bytes a rasterizer produced: a revalidation is answered from the tag this process last sent for t…
- **renderOgImage** _(function)_ - `renderOgImage: (options: OgImageOptions) => string`
  Render a bounded, deterministic SVG suitable for an `og:image` endpoint.

### `@nifrajs/image/og-png`

- **PngRenderer** _(type)_ - `type PngRenderer = (svg: string) => Uint8Array | Promise<Uint8Array>`
  A dependency-free shape implemented by SVG→PNG codecs such as Resvg, Satori, or a WASM backend.
- **ResvgConstructor** _(type)_ - `type ResvgConstructor = new (svg: string) => ResvgRenderer`
- **ResvgRenderer** _(interface)_ - `interface ResvgRenderer`
- **createPngRasterizer** _(function)_ - `createPngRasterizer: (render: PngRenderer) => OgImageRasterizer`
  Adapt an injected SVG→PNG renderer to `ogImageResponse`.
- **createResvgRasterizer** _(function)_ - `createResvgRasterizer: (Resvg: ResvgConstructor) => OgImageRasterizer`
  Reference adapter for Resvg-compatible constructors, without making the optional codec a dependency.

### `@nifrajs/image/plugins`

- **ImageAssetPlugin** _(interface)_ - `interface ImageAssetPlugin`
- **ImageBunPlugin** _(interface)_ - `interface ImageBunPlugin`
  Structural Bun hooks keep the shared plugin entry usable without Bun's ambient types.
- **ImageVitePlugin** _(interface)_ - `interface ImageVitePlugin`
  Structural Vite plugin type: the image package does not depend on Vite at runtime.
- **imageBunPlugin** _(function)_ - `imageBunPlugin: (options?: ImageBuildOptions) => ImageBunPlugin`
  Install in both clientPlugins and serverPlugins; no codec is loaded unless explicitly supplied.
- **imageVitePlugin** _(function)_ - `imageVitePlugin: (options?: ImageBuildOptions) => ImageVitePlugin`
  Use in vitePlugins for both development and production; the dev middleware serves hashed bytes.

### `@nifrajs/image/server`

- **CONTENT_TYPE** _(const)_ - `CONTENT_TYPE: Record<OutputFormat, string>`
- **DecodedImage** _(interface)_ - `interface DecodedImage`
  A decoded image: RGBA pixels + dimensions - the lingua franca of WASM codecs (jSquash, Photon, …).
- **ImageBackend** _(interface)_ - `interface ImageBackend`
  The codec seam. The handler owns all request-level security (validation, SSRF, byte/pixel caps, concurrency, caching); a backend only decodes/resizes/encodes. Backends MUST translate codec failures into {@link ImageProcessingError} so the handler can map them to stable HTTP statuses.
- **ImageHandlerOptions** _(interface)_ - `interface ImageHandlerOptions`
- **ImageProbe** _(interface)_ - `interface ImageProbe`
  Header-only probe of a source image: intrinsic dimensions + decoded format. Must be cheap (no full decode) - it gates the decompression-bomb and no-upscale checks before the expensive resize.
- **ImageProcessingError** _(class)_ - `class ImageProcessingError`
  Normalized, backend-agnostic processing failure. Lets the handler map codec errors to HTTP status without coupling to any one codec's error codes.
- **OutputFormat** _(type)_ - `type OutputFormat = "webp" | "jpeg" | "png"`
  Output formats nifra's endpoint can emit. AVIF is intentionally excluded - `Bun.Image` reports `ERR_IMAGE_FORMAT_UNSUPPORTED` for AVIF encode on common platforms, so offering it would 500.
- **ResizeInput** _(interface)_ - `interface ResizeInput`
- **ResizeOutput** _(interface)_ - `interface ResizeOutput`
- **SharpLike** _(type)_ - `type SharpLike = (input: Uint8Array) => SharpInstance`
  The slice of a [sharp](https://sharp.pixelplumbing.com) instance this backend uses. Declared structurally so `@nifrajs/image` has no dependency on sharp - pass your own `sharp` import.
- **WasmImageCodecs** _(interface)_ - `interface WasmImageCodecs`
  Pluggable WASM codec set - decode/resize/encode. Declared structurally so `@nifrajs/image` depends on no WASM library; wire your own (jSquash is the common pure-WASM, edge-safe choice). The handler probes dimensions from the source header (bomb-safe), so `decode` runs only inside `transform`.
- **bunImageBackend** _(function)_ - `bunImageBackend: () => ImageBackend`
  {@link ImageBackend} backed by `Bun.Image` (libjpeg-turbo / libspng / libwebp, decoded off the main thread). Requires the Bun runtime. The default backend of `createImageHandler`.
- **createImageHandler** _(function)_ - `createImageHandler: (options?: ImageHandlerOptions) => (req: Request) => Promise<Response>`
  Build the resize request handler. Mount its return value at the `selfHostedLoader` endpoint:
- **sharpImageBackend** _(function)_ - `sharpImageBackend: (sharp: SharpLike) => ImageBackend`
  {@link ImageBackend} backed by [sharp](https://sharp.pixelplumbing.com) (libvips) for Node servers. Pass your `sharp` import - `@nifrajs/image` never imports it, so it stays dependency-free and you control the version:
- **wasmImageBackend** _(function)_ - `wasmImageBackend: (codecs: WasmImageCodecs) => ImageBackend`
  {@link ImageBackend} backed by injected WASM codecs - the only backend that runs on the **edge** (Workers / Vercel-Edge / Deno-Deploy), where neither `Bun.Image` nor sharp exists. `probe` reads the source header via nifra's dependency-free reader (so decompression bombs are rejected before any deco…

## @nifrajs/island-trigger

- **IslandStrategy** _(type)_ - `type IslandStrategy = | "load" | "idle" | "visible" | "interaction" | { readonly media: string }`
  When an island's enhancer runs. `interaction` waits for the first hover, press, focus or click on the island's own element. A click mounts during capture on the host. Listeners attached during mount can receive the click at a descendant target or in the host's non-capture phase. An object strategy …
- **MAX_MEDIA_QUERY_LENGTH** _(const)_ - `MAX_MEDIA_QUERY_LENGTH: 256`
  The maximum media-query length accepted from an HTML data attribute.
- **TriggerOptions** _(interface)_ - `interface TriggerOptions`
- **scheduleTrigger** _(function)_ - `scheduleTrigger: (strategy: IslandStrategy, run: () => void, options?: TriggerOptions) => () => void`
  Schedule an island trigger and return a disposer. Every successful trigger is one-shot: a late media/visibility/idle event cannot run an enhancer twice. Invalid media strategies remain inert, which keeps malformed untrusted HTML fail-closed while leaving its server-rendered content usable.

## @nifrajs/jobs

- **Backoff** _(type)_ - `type Backoff = (attempt: number) => number`
  ms to wait before the next attempt, given the number of attempts already made (1-based).
- **CapabilityBeacon** _(type)_ - `type CapabilityBeacon = (context: object, capability: string) => void`
  `useCapability` from `@nifrajs/core/capabilities`, taken as a parameter rather than imported so this package keeps its zero dependencies. Wiring it is one line where the queue is created.
- **DeadLetterRecord** _(interface)_ - `interface DeadLetterRecord`
  The store-side shape this projects. Structural so durable adapters need no jobs import.
- **DeadLetterView** _(interface)_ - `interface DeadLetterView`
  What leaves the server: identity plus a grouping key. Never the error text.
- **EnqueueOptions** _(interface)_ - `interface EnqueueOptions`
- **ExponentialOptions** _(interface)_ - `interface ExponentialOptions`
- **JobContext** _(interface)_ - `interface JobContext`
  What a handler receives alongside the payload: identity + which attempt this is (1-based).
- **JobCounts** _(interface)_ - `interface JobCounts`
- **JobDefinition** _(interface)_ - `interface JobDefinition<Payload>`
  A job definition registered on a queue.
- **JobEnqueueInfo** _(interface)_ - `interface JobEnqueueInfo`
  What `instrument.enqueue` sees.
- **JobError** _(class)_ - `class JobError`
  Thrown for a misuse of the queue API (duplicate/unknown job name).
- **JobHandle** _(interface)_ - `interface JobHandle<Payload>`
  A typed handle to enqueue a defined job.
- **JobHandler** _(type)_ - `type JobHandler<Payload> = (payload: Payload, ctx: JobContext) => void | Promise<void>`
  A job processor. A throw/rejection routes to `onError` and triggers retry/dead-letter - never crashes the worker.
- **JobRunInfo** _(interface)_ - `interface JobRunInfo`
  What `instrument.run` sees for one attempt.
- **JobRunOutcome** _(type)_ - `type JobRunOutcome = "completed" | "retried" | "dead-lettered"`
  How an attempt ended: removed, rescheduled, or moved to the dead-letter set.
- **JobStore** _(interface)_ - `interface JobStore`
  Persistence + leasing for the queue. The default {@link MemoryJobStore} is single-process (dev / a single long-running server); implement this over Redis/Postgres/etc. for durability or multiple workers. All methods may be sync or async - the queue awaits them.
- **JobTimeoutError** _(class)_ - `class JobTimeoutError`
  What an attempt that outran its job's `timeoutMs` fails with; the attempt's `ctx.signal` aborts with it.
- **JobTraceContext** _(interface)_ - `interface JobTraceContext`
  The trace an instrumented attempt runs in. It has the shape of `c.trace` from `@nifrajs/otel`, so `cache.for(ctx)` and a nested `job.for(ctx).enqueue()` inside the handler stay in the same trace.
- **JobValidationError** _(class)_ - `class JobValidationError`
  Thrown by `enqueue` when the payload fails the job's `input` schema (validation at the trust boundary).
- **MemoryJobStore** _(class)_ - `class MemoryJobStore`
  Construct an in-memory job store. `idFor` is injectable for deterministic tests.
- **Queue** _(interface)_ - `interface Queue`
- **QueueHealth** _(interface)_ - `interface QueueHealth`
  Queue health counters. A straight passthrough of `JobStore.counts()` - counters are safe.
- **QueueInstrument** _(interface)_ - `interface QueueInstrument`
  Around-hooks for tracing (or timing) the queue - the seam `jobTracing()` from `@nifrajs/otel/jobs` plugs into. Each hook calls `next` once and returns what it resolves to. A hook that throws, or never calls `next`, cannot change behavior: the work still runs, uninstrumented.
- **QueueOptions** _(interface)_ - `interface QueueOptions`
- **RetryPolicy** _(interface)_ - `interface RetryPolicy`
- **StandardResult** _(type)_ - `type StandardResult<Output> = | { readonly value: Output; readonly issues?: undefined } | { readonly issues: ReadonlyArray<{ readonly message: string }> }`
  The validate-result half of the Standard Schema spec.
- **StandardSchemaV1** _(interface)_ - `interface StandardSchemaV1<Output = unknown>`
  A minimal structural view of a Standard Schema validator (v1). `t.object(...)` satisfies it.
- **StoredJob** _(interface)_ - `interface StoredJob`
  A job as handed back by {@link JobStore.lease}. `attempt` is the count of PRIOR attempts (0 the first time).
- **Worker** _(interface)_ - `interface Worker`
- **WorkerOptions** _(interface)_ - `interface WorkerOptions`
- **createQueue** _(function)_ - `createQueue: (options?: QueueOptions) => Queue`
  Create a job queue. Define jobs, enqueue payloads, and `start()` a worker (or `drain()` once).
- **exponentialBackoff** _(function)_ - `exponentialBackoff: (options?: ExponentialOptions) => Backoff`
  Exponential backoff: `baseMs * 2^(attempt-1)`, capped at `maxMs`, with optional jitter.
- **fixedBackoff** _(const)_ - `fixedBackoff: (ms: number) => Backoff`
  Fixed delay before every retry.
- **noBackoff** _(const)_ - `noBackoff: Backoff`
  No delay - retry immediately.
- **toDeadLetterView** _(function)_ - `toDeadLetterView: (records: readonly DeadLetterRecord[]) => readonly DeadLetterView[]`
  Project dead-letter records to content-free views. Throws on malformed input, never partial.
- **toQueueHealth** _(function)_ - `toQueueHealth: (counts: { readonly pending: number; readonly active: number; readonly dead: number; }) => QueueHealth`
  Project store counts to a health snapshot. Non-negative integers only; anything else throws.

## @nifrajs/kit

### `@nifrajs/kit`

- **CtxSet** _(interface)_ - `interface CtxSet`
  Lazy response fields observed by the renderer.
- **MaybePromise** _(type)_ - `type MaybePromise<T> = T | Promise<T>`
  A handler result available immediately or through a promise.
- **Platform** _(interface)_ - `interface Platform<Env = unknown>`
  Runtime bindings and request lifetime supplied by a platform adapter.
- **PluginHost** _(interface)_ - `interface PluginHost`
  A request handler that a plugin can wrap while retaining its concrete host type.
- **RawContext** _(interface)_ - `interface RawContext`
  Context access used when finalizing a response without forcing the lazy set.
- **RequestSource** _(interface)_ - `interface RequestSource`
  The request fields read by the shared HTTP lanes, including lazy transport accessors.

### `@nifrajs/kit/assurance`

- **AssuranceAttachment** _(type)_ - `type AssuranceAttachment = Omit<AssuranceDeclaration, "scope" | "provenance"> & { readonly scope?: AssuranceScope }`
  Evidence published from OUTSIDE the plugin chain - a deployment shell, a mount site, the call that hands the app to `serve`. `scope` defaults to `global` (retroactive, app-wide) because the shell runs after every route is registered, and `provenance` is always stamped `declared`: nifra did not inst…
- **AssuranceDeclaration** _(interface)_ - `interface AssuranceDeclaration`
  Metadata installed on a middleware/plugin by {@link withRouteAssurance}.
- **AssuranceEvidence** _(interface)_ - `interface AssuranceEvidence`
  Reflection-safe proof that a named enforcement module covered a route.
- **AssuranceScope** _(type)_ - `type AssuranceScope = "global" | "subsequent" | "plugin"`
  Where enforcement evidence follows Nifra's route-registration semantics.
- **NIFRA_ASSURANCE** _(const)_ - `NIFRA_ASSURANCE: Readonly<{ readonly AUTHENTICATED: "nifra.authenticated"; readonly BODY_BOUNDED: "nifra.body-bounded"; readonly CSRF: "nifra.csrf"; readonly DURABLE_COMMAND: "nifra.durable-command"; readonly IDEMPOTENC…`
  Canonical evidence ids emitted by Nifra's official middleware modules.
- **NIFRA_ASSURANCE_IDS** _(const)_ - `NIFRA_ASSURANCE_IDS: Readonly<{ readonly AUTHENTICATED: "nifra.authenticated"; readonly BODY_BOUNDED: "nifra.body-bounded"; readonly CSRF: "nifra.csrf"; readonly DURABLE_COMMAND: "nifra.durable-command"; readonly IDEMPO…`
  Key assurance evidence shared by route consumers.
- **assuranceDeclarationsOf** _(function)_ - `assuranceDeclarationsOf: (value: object) => readonly AssuranceDeclaration[]`
  Read the declarations attached to a target.
- **assuranceEvidenceFor** _(function)_ - `assuranceEvidenceFor: (declarationsToApply: readonly AssuranceDeclaration[], method: string, path: string) => readonly AssuranceEvidence[]`
  Collect evidence applicable to a route.
- **declarationApplies** _(function)_ - `declarationApplies: (declaration: AssuranceDeclaration, method: string, path: string) => boolean`
  Test a declaration against a route.
- **evidenceProvenance** _(function)_ - `evidenceProvenance: (value: AssuranceEvidence) => "runtime" | "declared"`
  Resolve the source of an assurance claim.
- **evidenceWithProvenance** _(function)_ - `evidenceWithProvenance: (id: string, source: string, provenance: "runtime" | "declared") => AssuranceEvidence`
  Create evidence with provenance stored non-enumerably so existing route descriptors remain byte-compatible while strict assurance policies can reject author-only assertions.
- **normalizeAssuranceDeclarations** _(function)_ - `normalizeAssuranceDeclarations: (declaration: AssuranceDeclaration | readonly AssuranceDeclaration[]) => readonly AssuranceDeclaration[]`
  Validate and freeze declarations, one or many.
- **routeGlob** _(function)_ - `routeGlob: (pattern: string) => RegExp`
  Compile an absolute route glob. `*` is one segment; `**` is zero or more segments.
- **validEvidence** _(function)_ - `validEvidence: (value: unknown) => value is AssuranceEvidence`
  Recognize a well-formed assurance evidence record.
- **validEvidenceId** _(function)_ - `validEvidenceId: (value: string) => boolean`
  Check the accepted evidence identifier syntax.
- **validMethod** _(function)_ - `validMethod: (value: string) => value is Method`
  Check whether a method can appear in a route selector.
- **withRouteAssurance** _(function)_ - `withRouteAssurance: <T extends object>(target: T, declaration: AssuranceDeclaration | readonly AssuranceDeclaration[]) => T`
  Attach enforcement evidence to the middleware/plugin that installs it.

### `@nifrajs/kit/auth`

- **AuthHeaders** _(interface)_ - `interface AuthHeaders`
  The deliberately narrow header surface given to an authentication provider.
- **AuthMaybePromise** _(type)_ - `type AuthMaybePromise<T> = T | Promise<T>`
  A promise-or-value return used by authentication providers.
- **AuthenticationFailure** _(interface)_ - `interface AuthenticationFailure`
- **AuthenticationFailureReason** _(type)_ - `type AuthenticationFailureReason = "unauthenticated" | "forbidden" | "unavailable"`
- **AuthenticationInput** _(interface)_ - `interface AuthenticationInput<Env = unknown>`
  The authentication trust boundary. A stage runs before input validation, so everything here is untrusted: route parameters and the query select an identity policy or carry a credential, and stay unvalidated strings until the route's own validation completes.
- **AuthenticationResult** _(type)_ - `type AuthenticationResult<Principal> = | AuthenticationSuccess<Principal> | AuthenticationFailure`
- **AuthenticationStage** _(interface)_ - `interface AuthenticationStage<Principal = unknown, Env = unknown>`
  A dedicated authentication stage. Stages are captured by route scope at registration time and execute before input validation on required protected routes.
- **AuthenticationSuccess** _(interface)_ - `interface AuthenticationSuccess<Principal>`
- **authenticated** _(function)_ - `authenticated: <Principal>(principal: Principal) => AuthenticationSuccess<Principal>`
- **isAuthenticatedRequest** _(function)_ - `isAuthenticatedRequest: (request: Request) => boolean`
  Whether `request` passed an authentication stage or was marked with {@link markAuthenticatedRequest}. The server records the request object its response hooks receive, including one an `onRequest` hook replaced.
- **markAuthenticatedRequest** _(function)_ - `markAuthenticatedRequest: (request: Request) => void`
  Record that `request` carries a verified credential, so a response-side store keyed without it - a response cache, an idempotency replay - treats the response as personalized whichever header carried the credential. The server records every request an authentication stage accepts; call this from an…
- **rejected** _(function)_ - `rejected: (reason?: AuthenticationFailureReason, response?: Response | ResponseResult) => AuthenticationFailure`

### `@nifrajs/kit/budget`

- **BudgetClock** _(interface)_ - `interface BudgetClock`
  The only clocks deadline mechanics need. Inject both for deterministic tests.
- **CreateRequestBudgetOptions** _(interface)_ - `interface CreateRequestBudgetOptions`
  Absolute deadline, cancellation signal and clocks for a new request.
- **DeadlineAdmission** _(type)_ - `type DeadlineAdmission`
  The effective request timeout or the rejection returned before dispatch.
- **DeadlineAdmissionOptions** _(interface)_ - `interface DeadlineAdmissionOptions`
  Bounds on local work and on time inherited from an upstream caller.
- **DeadlineExceededError** _(class)_ - `class DeadlineExceededError`
  Signals that the remaining budget cannot cover the requested work.
- **DeadlineHeaderResult** _(type)_ - `type DeadlineHeaderResult = | { readonly ok: true; readonly deadline: number } | { readonly ok: false; readonly reason: "missing" | "malformed" }`
  An absolute deadline or the reason the wire value could not be used.
- **DeadlineHeadersInit** _(type)_ - `type DeadlineHeadersInit = | Headers | Readonly<Record<string, string>> | [string, string][] | undefined`
  DOM-lib-independent subset accepted by the Web `Headers` constructor.
- **NIFRA_DEADLINE_HEADER** _(const)_ - `NIFRA_DEADLINE_HEADER: "x-nifra-deadline"`
  Canonical wire header carrying an absolute Unix epoch deadline in milliseconds.
- **RequestBudget** _(interface)_ - `interface RequestBudget`
  A time budget shared by one request and every downstream hop it initiates.
- **UNBOUNDED_DEADLINE** _(const)_ - `UNBOUNDED_DEADLINE: number`
  Sentinel used only for an unbounded local budget. It is never written to the wire.
- **admitDeadline** _(function)_ - `admitDeadline: (headers: Headers, options?: DeadlineAdmissionOptions) => DeadlineAdmission`
  Apply the local timeout and inbound deadline cap before dispatch.
- **assertBudgetRemaining** _(function)_ - `assertBudgetRemaining: (budget: RequestBudget, requiredMs?: number) => void`
  Fail before starting work that cannot fit inside the remaining time.
- **canAttempt** _(function)_ - `canAttempt: (budget: RequestBudget, estimatedAttemptMs: number, reserveMs?: number) => boolean`
  True only when a new attempt plus a caller-owned reserve can still fit.
- **createRequestBudget** _(function)_ - `createRequestBudget: (options: CreateRequestBudgetOptions) => RequestBudget`
  Translate the absolute deadline once so subsequent wall-clock changes cannot extend the request.
- **createUnboundedRequestBudget** _(function)_ - `createUnboundedRequestBudget: (signal: AbortSignal) => RequestBudget`
  Create a local no-deadline view. Outbound header propagation deliberately omits it.
- **parseDeadlineHeader** _(function)_ - `parseDeadlineHeader: (headers: Headers) => DeadlineHeaderResult`
  Parse the canonical deadline header without trusting or clamping it.
- **withDeadlineHeader** _(function)_ - `withDeadlineHeader: (input: DeadlineHeadersInit, budget: RequestBudget, reserveMs?: number) => Headers`
  Add this budget's absolute deadline to an outbound request.

### `@nifrajs/kit/edge-kit`

- **CtxSet** _(interface)_ - `interface CtxSet`
  Lazy response fields observed by the renderer.
- **DEFAULT_MAX_BODY_BYTES** _(const)_ - `DEFAULT_MAX_BODY_BYTES: 1000000`
  Default request-body cap shared by the full Server and the compact edge server.
- **EMPTY_RESPONSE_CONTROLS** _(const)_ - `EMPTY_RESPONSE_CONTROLS: CtxSet`
  Frozen controls for requests that never set response overrides.
- **ErrorLogDetail** _(type)_ - `type ErrorLogDetail = "full" | "message" | "none"`
  How much of a thrown error's own text reaches the log sink. Mirrors `Server`'s option.
- **FormOrigins** _(type)_ - `type FormOrigins = ReadonlyArray<string> | ((origin: string) => boolean)`
  Additional origins allowed to post browser forms.
- **FramedBodyArgs** _(type)_ - `type FramedBodyArgs<T>`
  Arguments shared by the synchronous and promise-based framing entrypoints.
- **JsonByteLimitError** _(class)_ - `class JsonByteLimitError`
  A JSON value would exceed the caller's UTF-8 byte budget.
- **MaybePromise** _(type)_ - `type MaybePromise<T> = T | Promise<T>`
  A handler result available immediately or through a promise.
- **NotFoundHandler** _(type)_ - `type NotFoundHandler<Env = unknown> = ( input: NotFoundInput<Env>, ) => MaybePromise<Response | undefined>`
  A handler that may answer a miss or defer to the default 404.
- **NotFoundInput** _(interface)_ - `interface NotFoundInput<Env = unknown>`
  What a {@link NotFoundHandler} is given: the request line and headers of a request no route matched.
- **ProtoPoisoning** _(type)_ - `type ProtoPoisoning = "reject" | "strip" | "ignore"`
  Policy for prototype-sensitive keys in parsed data.
- **QueryValue** _(type)_ - `type QueryValue = string | string[]`
  A single query value or all values of a repeated key.
- **RequestSource** _(interface)_ - `interface RequestSource`
  The request fields read by the shared HTTP lanes, including lazy transport accessors.
- **ResponseBodyOwner** _(interface)_ - `interface ResponseBodyOwner`
  What an app's body-tier hooks tag their payloads with: the owner a framework body is attributed to, which also holds the app's render-time fast path while its first response hook offers one.
- **ResponseResult** _(interface)_ - `interface ResponseResult`
  A renderable response with optional plain data for direct writers.
- **StaticResponseHeaders** _(interface)_ - `interface StaticResponseHeaders`
  The per-server shapes built once from a validated static record.
- **answerNotFound** _(function)_ - `answerNotFound: <T, Env>(handler: NotFoundHandler<Env>, input: NotFoundInput<Env>, wrap: (response: Response | ResponseResult) => T, failed: (error: unknown) => T) => MaybePromise<T>`
  Validate a miss handler's answer and prevent an accidental success status.
- **applyStaticResponseHeaders** _(function)_ - `applyStaticResponseHeaders: (response: Response, statics: StaticResponseHeaders, request?: Request) => Response`
  Fill missing headers while respecting response ownership.
- **assertByteLimit** _(function)_ - `assertByteLimit: (value: number, name?: string) => void`
  Security/resource limits must be finite byte counts. Invalid values otherwise make `> maxBytes` comparisons fail open (notably for `NaN`) and can re-enable unbounded buffering.
- **boundedJsonText** _(function)_ - `boundedJsonText: (value: unknown, maxBytes: number) => { readonly text: string; readonly byteLength: number; } | undefined`
  Serialize a value within an exact UTF-8 byte budget.
- **buildStaticResponseHeaders** _(function)_ - `buildStaticResponseHeaders: (record: Readonly<Record<string, string>>, inherited?: Readonly<Record<string, string>>) => StaticResponseHeaders`
  Prepare reusable response initializers from validated header defaults.
- **capBodyBytes** _(function)_ - `capBodyBytes: (request: Request, maxBytes: number) => Request`
  Create a stream-capped request while retaining its request-local scope.
- **crossSiteFormRefused** _(const)_ - `crossSiteFormRefused: (source: RequestSource, formOrigins: FormOrigins | undefined) => boolean`
  Check whether an unparsed browser submission would bypass the normal form policy.
- **emitRequestErrorLog** _(function)_ - `emitRequestErrorLog: (logger: Logger, detail: ErrorLogDetail, err: unknown, ctx: { readonly req: { readonly method: string; readonly url: string; }; } | undefined, message?: string) => void`
  Log an unhandled fault with only the detail allowed by the application.
- **guardsBodylessForm** _(const)_ - `guardsBodylessForm: (method: string, hasBodySchema: boolean) => boolean`
  Identify methods that need an origin check even without a body schema.
- **isResponseResult** _(function)_ - `isResponseResult: (value: unknown) => value is ResponseResult`
  Check the shared marker and callable renderer before dispatch.
- **jsonResponse** _(function)_ - `jsonResponse: (value: unknown, init?: ResponseInit) => Response`
  `Response.json`, with each `bigint` written as its decimal string, as `jsonText` writes it.
- **normalizeStaticResponseHeaders** _(function)_ - `normalizeStaticResponseHeaders: (record: Readonly<Record<string, string>>) => Record<string, string>`
  Validate server-wide response header names and values before serving requests.
- **notFoundInput** _(function)_ - `notFoundInput: <Env>(source: RequestSource, pathname: string, platform: Platform<Env> | undefined, signal?: AbortSignal) => NotFoundInput<Env>`
- **plainError** _(function)_ - `plainError: (status: number, error: string, headers?: Record<string, string>) => ResponseResult`
  Build the standard failure envelope for either direct or Fetch rendering.
- **plainValidationError** _(function)_ - `plainValidationError: (issues: ReadonlyArray<StandardIssue>) => ResponseResult`
  The shared 422 response result used by every body-validation lane.
- **queryObjectOf** _(function)_ - `queryObjectOf: (search: string) => Record<string, QueryValue>`
  Parse repeated query keys into arrays on a null-prototype record.
- **readBodyFramed** _(function)_ - `readBodyFramed: <T>(source: RequestSource, maxBodyBytes: number, protoPoisoning: ProtoPoisoning, onParsed: (parsed: unknown) => MaybePromise<T>, wrapResponse: (response: Response | ResponseResult) => T, onError: (err: u…`
  Dispatch a request body by media type after enforcing the form origin policy.
- **readBodyFramedNow** _(function)_ - `readBodyFramedNow: <T>(source: FramedBodyArgs<T>[0], maxBodyBytes: FramedBodyArgs<T>[1], protoPoisoning: FramedBodyArgs<T>[2], onParsed: FramedBodyArgs<T>[3], wrapResponse: FramedBodyArgs<T>[4], onError: FramedBodyArgs<…`
  {@link readBodyFramed} that answers synchronously when the source already holds its body. Positional parameters on purpose: a rest tuple costs an array walk on every request with a body.
- **recordResidentTexts** _(function)_ - `recordResidentTexts: () => void`
  From now on, keep the string of each `c.text()` response for the body tier.
- **renderResult** _(function)_ - `renderResult: (result: ResponseResult) => Response`
  Render a framework result without request-specific overrides.
- **resolveErrorLogDetail** _(function)_ - `resolveErrorLogDetail: (detail?: ErrorLogDetail) => ErrorLogDetail`
  Resolve the app's request error log policy, falling back safely when env access is denied.
- **searchOf** _(function)_ - `searchOf: (url: string) => string`
  Return the query portion of a normalized request URL including its leading question mark.
- **toResponse** _(function)_ - `toResponse: (result: HandlerResult, set: CtxSet, tagResponseBody?: ResponseBodyTagOption, statics?: StaticResponseHeaders, request?: Request, unstamped?: boolean) => Response`
  Render a handler value, preserving explicit responses and queued response controls.

### `@nifrajs/kit/errors`

- **FrameworkError** _(class)_ - `class FrameworkError`
  A framework failure with a stable code for programmatic handling.
- **RouteConfigError** _(class)_ - `class RouteConfigError`
  A route that cannot be registered because its declaration conflicts with the route grammar or table.
- **RouteConfigErrorCode** _(type)_ - `type RouteConfigErrorCode`
  Stable codes for boot-time (L2) route configuration failures.

### `@nifrajs/kit/mount`

- **NIFRA_BACKEND_BIND_PLATFORM** _(const)_ - `NIFRA_BACKEND_BIND_PLATFORM: typeof NIFRA_BACKEND_BIND_PLATFORM`
  Bind platform fields to an in-process client without forwarding request headers.
- **NIFRA_BACKEND_EVIDENCE** _(const)_ - `NIFRA_BACKEND_EVIDENCE: typeof NIFRA_BACKEND_EVIDENCE`
  Optional offline assurance/evidence seam for composed applications.
- **NIFRA_BACKEND_MOUNT** _(const)_ - `NIFRA_BACKEND_MOUNT: typeof NIFRA_BACKEND_MOUNT`
  Global symbol so independently bundled copies of core/client/web still agree on the mount seam.
- **NIFRA_BACKEND_WS_MOUNT** _(const)_ - `NIFRA_BACKEND_WS_MOUNT: typeof NIFRA_BACKEND_WS_MOUNT`
  Optional symbol-keyed upgrade seam carried by an in-process client mount.
- **NIFRA_BACKEND_WS_RUNTIME** _(const)_ - `NIFRA_BACKEND_WS_RUNTIME: typeof NIFRA_BACKEND_WS_RUNTIME`
  Internal runtime-provider seam used when an in-process WebSocket backend is mounted in Bun.
- **NIFRA_PLATFORM_CLIENT_IP_DERIVED** _(const)_ - `NIFRA_PLATFORM_CLIENT_IP_DERIVED: typeof NIFRA_PLATFORM_CLIENT_IP_DERIVED`
  Mark a platform address that was derived from the request's forwarding chain.
- **hasResidentBody** _(function)_ - `hasResidentBody: (response: Response) => boolean`
  Whether {@link markResidentBody} recorded `response`. Another copy of this module did not.
- **markResidentBody** _(function)_ - `markResidentBody: (response: Response) => Response`
  Mark a response whose complete body was serialized in memory.
- **preRouteMountPaths** _(function)_ - `preRouteMountPaths: (app: unknown) => readonly string[]`
  List mounts that intercept a path before route matching.
- **recordResidentBodies** _(function)_ - `recordResidentBodies: () => void`
  Called by an in-process client: nothing else reads the record, so until then it can be skipped.
- **residentBodiesRecorded** _(const)_ - `residentBodiesRecorded: boolean`
  Set once an in-process client exists, so the leanest response lane records its bodies too.

### `@nifrajs/kit/pattern`

- **COMPILED_ROUTE_PATTERN** _(const)_ - `COMPILED_ROUTE_PATTERN: typeof COMPILED_ROUTE_PATTERN`
  Private brand for validated, compiled patterns.
- **CompiledRoutePattern** _(interface)_ - `interface CompiledRoutePattern`
  Frozen route grammar and ordered capture names shared by matching and path generation.
- **FilledRoutePath** _(type)_ - `type FilledRoutePath = | { readonly ok: true; readonly path: string } | { readonly ok: false; readonly missing: readonly string[]; readonly invalid: readonly string[] }`
  Encoded path or the names of missing and invalid arguments.
- **MixedPart** _(type)_ - `type MixedPart = | { readonly t: "lit"; readonly v: string } | { readonly t: "param"; readonly name: string; readonly c?: ParamConstraint | undefined }`
  One literal or constrained capture in a mixed segment.
- **MixedSegmentShape** _(type)_ - `type MixedSegmentShape = readonly string[]`
  Ordered literals and capture positions used by the mixed-segment scanner.
- **PARAM_NAME** _(const)_ - `PARAM_NAME: RegExp`
  Grammar for a single named capture.
- **ParamConstraint** _(interface)_ - `interface ParamConstraint`
  Validated character bounds or a finite list of allowed values.
- **RESERVED_PARAM_NAMES** _(const)_ - `RESERVED_PARAM_NAMES: Set<string>`
  Prototype names that cannot safely become route parameter keys.
- **RoutePatternMatch** _(type)_ - `type RoutePatternMatch = | { readonly matched: true; readonly params: Record<string, string> } | { readonly matched: false; readonly reason: "not-found" | "malformed" }`
  Decoded captures or the reason a standalone match failed.
- **RoutePatternSegment** _(type)_ - `type RoutePatternSegment`
  One static, mixed, parameter or wildcard segment of a compiled path.
- **browserPathSegment** _(function)_ - `browserPathSegment: (value: string) => string`
  Apply the browser's path spelling to a single segment.
- **compareMixedPartsSpecificity** _(function)_ - `compareMixedPartsSpecificity: (left: readonly MixedPart[], right: readonly MixedPart[]) => number`
  Rank mixed segments by literal weight and constraint specificity.
- **compareRoutePatternSpecificity** _(function)_ - `compareRoutePatternSpecificity: (left: CompiledRoutePattern, right: CompiledRoutePattern) => number`
  Core precedence: static > mixed > param > wildcard at the first differing segment, independent of registration order.
- **compileRoutePattern** _(function)_ - `compileRoutePattern: (path: string) => CompiledRoutePattern`
  Parse and validate Nifra's strict route grammar once. Trailing slashes remain significant.
- **constrainedParts** _(function)_ - `constrainedParts: (parts: readonly MixedPart[]) => readonly MixedPart[] | undefined`
  Return the parts that need a constraint check after capture.
- **decodePathSegment** _(function)_ - `decodePathSegment: (raw: string) => string | undefined`
  Decode a single path segment, returning undefined for malformed escapes.
- **decodeRouteParams** _(function)_ - `decodeRouteParams: (raw: Record<string, string>) => Record<string, string> | null`
  Decode router captures under one rule. Plain values take the zero-allocation path; malformed escapes return `null`, allowing HTTP to emit 400 while client navigation declines the match.
- **encodePathSegment** _(function)_ - `encodePathSegment: (value: string) => string`
  Encode a parameter as a single path segment and reject dot segments.
- **escapeRegex** _(function)_ - `escapeRegex: (value: string) => string`
  Quote literal path text for the standalone route matcher.
- **expandOptionalParams** _(function)_ - `expandOptionalParams: (pattern: string) => readonly string[]`
  Expand trailing optional parameters into concrete patterns before registration.
- **fillRoutePath** _(function)_ - `fillRoutePath: (pattern: string | CompiledRoutePattern, params: Readonly<Record<string, string | undefined>>) => FilledRoutePath`
  Encode route parameters and report values that cannot round-trip through the pattern.
- **isSameOriginPath** _(function)_ - `isSameOriginPath: (value: string) => boolean`
  Accept absolute paths that stay on the same origin after browser normalization.
- **matchMixedSegment** _(function)_ - `matchMixedSegment: (shape: MixedSegmentShape, segment: string, out: string[], checked?: readonly MixedPart[]) => boolean`
  Capture one mixed segment without compiling user-supplied regular expressions.
- **matchRoutePattern** _(function)_ - `matchRoutePattern: (compiled: CompiledRoutePattern, pathname: string) => RoutePatternMatch`
  Match one compiled pattern and return decoded captures. The caller decides cross-pattern order.
- **mixedSegmentShape** _(function)_ - `mixedSegmentShape: (parts: readonly MixedPart[]) => MixedSegmentShape`
  Lay a mixed segment's parts out as a {@link MixedSegmentShape}. Done once, at registration.
- **mixedSegmentSource** _(function)_ - `mixedSegmentSource: (parts: readonly MixedPart[]) => string`
  Build an escaped matcher source that also identifies equivalent mixed shapes.
- **paramConstraint** _(function)_ - `paramConstraint: (text: string) => ParamConstraint | undefined`
  Parse a fixed constraint grammar without compiling arbitrary regular expressions.
- **paramNameHint** _(function)_ - `paramNameHint: (name: string) => string`
  Explain why a parameter identifier cannot be registered.
- **satisfies** _(function)_ - `satisfies: (constraint: ParamConstraint | undefined, value: string) => boolean`
  Check a raw path capture against its optional constraint.
- **sortRoutesBySpecificity** _(function)_ - `sortRoutesBySpecificity: <T extends { readonly pattern: CompiledRoutePattern; }>(routes: T[]) => T[]`
  Order routes in place using the trie's precedence rules.
- **splitMixed** _(function)_ - `splitMixed: (value: string) => MixedPart[] | undefined`
  Separate literal text and named captures within a mixed segment.
- **validParamName** _(function)_ - `validParamName: (name: string) => boolean`
  Accept a parameter identifier only if its name is safe to store.

### `@nifrajs/kit/response-observer`

- **INSTALL_RESPONSE_OBSERVER** _(const)_ - `INSTALL_RESPONSE_OBSERVER: typeof INSTALL_RESPONSE_OBSERVER`
  Install the response-observer adapters on a server.
- **NodeRequestContext** _(interface)_ - `interface NodeRequestContext`
  Allocation-light request view used by portable and Node-native header middleware.
- **NodeRequestHook** _(type)_ - `type NodeRequestHook = ( request: NodeRequestContext, platform?: Platform, ) => MaybePromise<Response | undefined>`
  Native equivalent of a paired `onRequest` hook. It may short-circuit, but cannot rewrite a request.
- **NodeResponseBodyHook** _(type)_ - `type NodeResponseBodyHook = ( body: string | Uint8Array, response: NodeResponseContext, req: NodeRequestContext, status: number, ) => MaybePromise<string | Uint8Array | ResponseBodyReplacement | undefined>`
  Native equivalent of a paired `onResponseBody` hook.
- **NodeResponseContext** _(interface)_ - `interface NodeResponseContext`
  Response view used by Node-direct middleware.
- **NodeResponseHook** _(type)_ - `type NodeResponseHook = ( response: NodeResponseContext, req: NodeRequestContext, ) => MaybePromise<void>`
  Native equivalent of a paired `onResponse` hook. It must preserve the Web hook's header semantics.
- **RENDER_RETRY_AFTER** _(const)_ - `RENDER_RETRY_AFTER: 100000`
- **RenderBodyHook** _(type)_ - `type RenderBodyHook = ( body: string, headers: RenderHeadersView, req: NodeRequestContext, status: number, ) => Uint8Array | undefined`
  A synchronous fast path for a body hook, run when the framework renders a returned value.
- **RenderHeadersView** _(type)_ - `type RenderHeadersView = Pick<ResponseHeadersView, "get" | "has" | "set" | "delete">`
  The header view a {@link RenderBodyHook} gets: no `append`, as the headers are one plain record.
- **RepeatedPrefix** _(interface)_ - `interface RepeatedPrefix`
  What {@link markRepeatedPrefix} recorded for a chunk.
- **ResponseBodyHook** _(type)_ - `type ResponseBodyHook = ( body: string | Uint8Array, headers: ResponseHeadersView, req: NodeRequestContext, status: number, ) => MaybePromise<string | Uint8Array | ResponseBodyReplacement | undefined>`
  A portable post-serialization body hook.
- **ResponseBodyReplacement** _(interface)_ - `interface ResponseBodyReplacement`
  A body hook's structured replacement: new bytes (or `null` to drop the body) and/or a status.
- **ResponseHeadersHook** _(type)_ - `type ResponseHeadersHook = ( headers: ResponseHeadersView, req: NodeRequestContext, status: number, ) => MaybePromise<void>`
  A portable header-only response hook.
- **ResponseHeadersView** _(interface)_ - `interface ResponseHeadersView`
  The mutable, case-insensitive header surface a portable {@link ResponseHeadersHook} writes through.
- **ResponseObserverHost** _(interface)_ - `interface ResponseObserverHost`
- **ResponseObserverMethods** _(interface)_ - `interface ResponseObserverMethods`
- **ResponseObserverRuntime** _(interface)_ - `interface ResponseObserverRuntime`
- **applyBodyReplacement** _(function)_ - `applyBodyReplacement: (response: NodeResponseContext, replaced: string | Uint8Array | ResponseBodyReplacement | undefined) => void`
  Apply a body hook's return to the native response outcome.
- **createResponseObserverRuntime** _(function)_ - `createResponseObserverRuntime: () => ResponseObserverRuntime`
- **isBodylessStatus** _(function)_ - `isBodylessStatus: (status: number) => boolean`
- **markRepeatedPrefix** _(function)_ - `markRepeatedPrefix: (chunk: Uint8Array, source: Uint8Array, length: number) => void`
  Record that `chunk` starts with the first `length` bytes of `source`: bytes its producer sends again in later responses and never changes, such as a cached page shell. A response observer that transforms streamed bodies may keep its work on those bytes, keyed by `source`, and reuse it. It must chec…
- **recordHeadersView** _(function)_ - `recordHeadersView: (target: NodeResponseContext) => ResponseHeadersView`
- **repeatedPrefixOf** _(const)_ - `repeatedPrefixOf: (chunk: Uint8Array) => RepeatedPrefix | undefined`
  The repeated prefix {@link markRepeatedPrefix} recorded for `chunk`, if any.
- **withReplacedBody** _(function)_ - `withReplacedBody: (response: Response, replaced: string | Uint8Array | ResponseBodyReplacement | undefined) => Response`
  Swap a tagged Response's body for a hook's replacement, re-tagging so later body hooks and the Node fallback's direct writer see the new bytes. Explicit lengths are dropped so framing is re-derived.
- **withResponseObserver** _(function)_ - `withResponseObserver: <T extends object>(middleware: T) => T`
  Attach the opt-in observer runtime to a middleware bundle that uses response observation.

### `@nifrajs/kit/router`

- **DYNAMIC_MATCH_CACHE_CHARS** _(const)_ - `DYNAMIC_MATCH_CACHE_CHARS: number`
  Total character budget for dynamic cache keys.
- **DYNAMIC_MATCH_CACHE_MAX** _(const)_ - `DYNAMIC_MATCH_CACHE_MAX: 2048`
  Maximum number of admitted dynamic path matches per router.
- **DYNAMIC_MATCH_PENDING_CHARS** _(const)_ - `DYNAMIC_MATCH_PENDING_CHARS: 512`
  Longest path eligible for dynamic cache admission.
- **DYNAMIC_MATCH_PENDING_MAX** _(const)_ - `DYNAMIC_MATCH_PENDING_MAX: 256`
  Maximum number of distinct paths awaiting a repeat hit.
- **DynamicMatchCacheEntry** _(interface)_ - `interface DynamicMatchCacheEntry<T>`
  Terminal and raw captures reusable for one dynamic path.
- **DynamicMatchCacheState** _(interface)_ - `interface DynamicMatchCacheState<T>`
  Per-router admission window and bounded cache for repeated path matches.
- **EMPTY_PARAMS** _(const)_ - `EMPTY_PARAMS: Record<string, string>`
  Shared immutable result for routes without captures.
- **METHODS** _(const)_ - `METHODS: readonly ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS", "QUERY"]`
  The standard HTTP methods: the ones the typed registry and the typed client know. Each has a server builder except `QUERY` (RFC 9110's safe, idempotent read with a body), which `method()` registers.
- **Method** _(type)_ - `type Method = (typeof METHODS)[number]`
  A built-in router method.
- **RouteMethod** _(type)_ - `type RouteMethod = Method | (string & {})`
  A built-in or application-defined route method.
- **RouteNode** _(interface)_ - `interface RouteNode<T>`
  One trie position with separate branches for each segment kind.
- **Router** _(class)_ - `class Router<T>`
  Match registered routes by method and encoded path using a segment trie.
- **RouterMatch** _(type)_ - `type RouterMatch<T>`
  A method-specific route match or the reason dispatch must continue.
- **SLASH** _(const)_ - `SLASH: 47`
  ASCII path separator used during trie traversal.
- **Terminal** _(interface)_ - `interface Terminal<T>`
  Registered method handlers sharing one path and capture order.
- **buildParams** _(function)_ - `buildParams: (names: readonly string[], values: readonly string[]) => Record<string, string>`
  Pair captured values with a terminal's ordered names.
- **createNode** _(function)_ - `createNode: <T>() => RouteNode<T>`
  Allocate an empty trie position.
- **isRegistrableMethod** _(function)_ - `isRegistrableMethod: (method: string) => boolean`
  Check the route method grammar and exclude methods reserved by the transport.
- **matchNode** _(function)_ - `matchNode: <T>(node: RouteNode<T>, path: string, start: number, len: number, paramValues: string[]) => Terminal<T> | undefined`
  Descend a route trie with backtracking in segment specificity order.
- **resolve** _(function)_ - `resolve: <T>(terminal: Terminal<T>, method: string, params: Record<string, string>) => RouterMatch<T>`
  Resolve a method against the handlers registered at a terminal.
- **sameNames** _(function)_ - `sameNames: (a: readonly string[], b: readonly string[]) => boolean`
  Check that two handlers sharing a terminal agree on parameter names and order.

### `@nifrajs/kit/types`

- **CtxSet** _(interface)_ - `interface CtxSet`
  Lazy response fields observed by the renderer.
- **Logger** _(interface)_ - `interface Logger`
  The error sink consumed by request error logging.
- **MaybePromise** _(type)_ - `type MaybePromise<T> = T | Promise<T>`
  A handler result available immediately or through a promise.
- **Platform** _(interface)_ - `interface Platform<Env = unknown>`
  Runtime bindings and request lifetime supplied by a platform adapter.
- **PluginHost** _(interface)_ - `interface PluginHost`
  A request handler that a plugin can wrap while retaining its concrete host type.
- **RawContext** _(interface)_ - `interface RawContext`
  Context access used when finalizing a response without forcing the lazy set.
- **RequestSource** _(interface)_ - `interface RequestSource`
  The request fields read by the shared HTTP lanes, including lazy transport accessors.
- **StandardIssue** _(interface)_ - `interface StandardIssue`
  A validation issue with an optional path through the input.

### `@nifrajs/kit/web-hooks`

- **BUN_NATIVE_REQUEST_SAFE** _(const)_ - `BUN_NATIVE_REQUEST_SAFE: typeof BUN_NATIVE_REQUEST_SAFE`
  Marks an `onRequest` middleware as safe to skip on Bun's native route table.
- **OnRequestResult** _(type)_ - `type OnRequestResult = Response | ResponseResult | Request | undefined`
  Allowed return values of an `onRequest` hook.
- **RawOnRequest** _(type)_ - `type RawOnRequest = (req: Request, platform?: Platform) => MaybePromise<OnRequestResult>`
- **RawOnResponse** _(type)_ - `type RawOnResponse = (response: Response, req: Request) => MaybePromise<Response>`
- **RawOnResponseFinalized** _(type)_ - `type RawOnResponseFinalized = ( outcome: ResponseFinalization, req: Request, ) => MaybePromise<void>`
- **ResponseFinalization** _(interface)_ - `interface ResponseFinalization`
  The terminal response-pipeline outcome observed after every transforming `onResponse` hook.
- **TRUSTED_ORIGINS** _(const)_ - `TRUSTED_ORIGINS: typeof TRUSTED_ORIGINS`
  Read by `use()`: origins a middleware trusts, merged into the server's `formOrigins`.
- **WebMiddleware** _(interface)_ - `interface WebMiddleware<Ctx = unknown>`
  A portable bundle of lifecycle hooks applied together via `.use()`. Parameterized over `Ctx` so both `core` (`Context`) and `edge` (`EdgeContext`) share one shape.
- **WebResponseHookHost** _(interface)_ - `interface WebResponseHookHost`
  Narrow structural host required by the shared Web response-hook pipeline.
- **applyOnResponse** _(function)_ - `applyOnResponse: (state: WebResponseHookHost, response: Response, req: Request) => MaybePromise<Response>`
  Thread the response through each global `onResponse` hook. Stays SYNCHRONOUS until a hook actually returns a Promise.
- **applyOnResponseAndFinalize** _(function)_ - `applyOnResponseAndFinalize: (state: WebResponseHookHost, response: Response, req: Request) => MaybePromise<Response>`
- **completeResponseFinalization** _(function)_ - `completeResponseFinalization: (state: WebResponseHookHost, outcome: ResponseFinalization, req: Request) => MaybePromise<Response>`
- **continueOnResponse** _(function)_ - `continueOnResponse: (state: WebResponseHookHost, response: Response, nextIndex: number, req: Request, handed: Response) => Promise<Response>`
  Async tail of `applyOnResponse`: runs the remaining hooks once one has gone async.
- **failResponseFinalization** _(function)_ - `failResponseFinalization: (state: WebResponseHookHost, response: Response, error: unknown, req: Request) => Promise<never>`
- **notifyResponseFinalized** _(function)_ - `notifyResponseFinalized: (state: WebResponseHookHost, outcome: ResponseFinalization, req: Request) => MaybePromise<void>`
  Notify terminal observers in order while isolating both sync and async failures.

## @nifrajs/mcp

### `@nifrajs/mcp`

- **CreateMcpServerOptions** _(interface)_ - `interface CreateMcpServerOptions`
- **DefineMcpToolOptions** _(interface)_ - `interface DefineMcpToolOptions<S extends StandardSchemaV1 = UntypedArgs>`
- **DefineMcpWidgetOptions** _(interface)_ - `interface DefineMcpWidgetOptions`
- **InferOutput** _(type)_ - `type InferOutput<Schema extends StandardSchemaV1> = NonNullable< Schema["~standard"]["types"] >["output"]`
  The validated (post-transform) type of a Standard Schema.
- **JsonRpcNotification** _(interface)_ - `interface JsonRpcNotification`
- **JsonRpcRequest** _(interface)_ - `interface JsonRpcRequest`
- **JsonRpcResponse** _(type)_ - `type JsonRpcResponse = | { jsonrpc: "2.0"; id: JsonRpcId; result: unknown } | { jsonrpc: "2.0"; id: JsonRpcId; error: { code: number; message: string; data?: unknown } }`
- **MCP_ERROR** _(const)_ - `MCP_ERROR: { readonly HEADER_MISMATCH: -32020; readonly UNSUPPORTED_VERSION: -32022; readonly UNAUTHORIZED: -32001; }`
  MCP-reserved JSON-RPC error codes (2026-07-28 error-code policy carves out -32020..-32099 for the spec).
- **MODERN_PROTOCOL_VERSION** _(const)_ - `MODERN_PROTOCOL_VERSION: "2026-07-28"`
  The stateless per-request revision (2026-07-28+). A request carrying its version in `_meta` (`io.modelcontextprotocol/protocolVersion`) is served in modern mode; an `initialize` request stays legacy. This server is dual-era: `handleRpc` answers both on the same dispatch, per request.
- **McpAppBridge** _(interface)_ - `interface McpAppBridge`
  The author-facing global injected into a widget. Kept minimal and stable.
- **McpContentBlock** _(interface)_ - `interface McpContentBlock`
  A single content block in a tool result. Today only text - the model-facing representation.
- **McpHttpOptions** _(interface)_ - `interface McpHttpOptions`
- **McpPrompt** _(interface)_ - `interface McpPrompt`
- **McpPromptMessage** _(interface)_ - `interface McpPromptMessage`
- **McpProtocolOptions** _(interface)_ - `interface McpProtocolOptions`
- **McpProtocolState** _(interface)_ - `interface McpProtocolState`
- **McpResource** _(interface)_ - `interface McpResource`
- **McpServer** _(interface)_ - `interface McpServer`
- **McpServerFeatures** _(interface)_ - `interface McpServerFeatures`
- **McpTool** _(interface)_ - `interface McpTool`
- **McpToolAnnotations** _(interface)_ - `interface McpToolAnnotations`
  MCP tool safety hints (`readOnlyHint`/`destructiveHint`/…) surfaced in `tools/list`, per the MCP spec.
- **McpToolContext** _(interface)_ - `interface McpToolContext`
- **McpToolHandlerResult** _(type)_ - `type McpToolHandlerResult`
  The ergonomic result an MCP-tool handler may return (coerced to the protocol's {@link McpToolResult}).
- **McpToolResult** _(interface)_ - `interface McpToolResult`
  The rich result a tool handler may return instead of a bare string (MCP Apps). `content` is the model-facing text (also shown by text-only hosts); `structuredContent` is the data a linked `ui://` widget renders and is deliberately NOT added to the model's context; `_meta` carries the `ui.resourceUr…
- **McpUiIntent** _(type)_ - `type McpUiIntent = | "table" | "list" | "cards" | "form" | "metric" | "detail" | "chart" | (string & {})`
  A render-intent hint for GENERATIVE hosts: how to present the result's `structuredContent` when the host renders its OWN themed UI rather than an iframe widget. The host maps the intent to a component in its design system (a shadcn/Tailwind table, form, metric card, …). Open union - pick a known ta…
- **McpWidget** _(interface)_ - `interface McpWidget`
  A widget: the resource to register on the server, its `ui://` URI, and the `_meta` link for its tool.
- **PROTOCOL_VERSION** _(const)_ - `PROTOCOL_VERSION: "2025-06-18"`
  The protocol revision this server advertises by default. A handshake-era version - the HTTP transport still uses `initialize`; current clients reach it through their backward-compatibility fallback. `initialize` echoes the client's own requested version instead when it's one this server also speaks…
- **StandardIssue** _(interface)_ - `interface StandardIssue`
- **StandardResult** _(type)_ - `type StandardResult<Output> = | { readonly value: Output; readonly issues?: undefined } | { readonly issues: ReadonlyArray<StandardIssue> }`
- **StandardSchemaV1** _(interface)_ - `interface StandardSchemaV1<Input = unknown, Output = Input>`
  The Standard Schema v1 interface (https://standardschema.dev), vendored as types + a tiny runtime so any compliant validator - nifra's `t`, zod, valibot, arktype, … - can type and validate tool arguments without coupling this package to a validator. The spec is MIT-licensed and explicitly designed …
- **UI_EXTENSION_KEY** _(const)_ - `UI_EXTENSION_KEY: "io.modelcontextprotocol/ui"`
  The `capabilities.extensions` key advertising UI support in the `initialize` result (SEP-1865).
- **UI_MIME** _(const)_ - `UI_MIME: "text/html;profile=mcp-app"`
  The MIME type a UI resource MUST use so a host recognizes it as an MCP App widget (SEP-1865).
- **bridgeScript** _(function)_ - `bridgeScript: () => string`
  The bridge source, as a string for inlining in a `<script>`. Self-contained, no imports.
- **createMcpProtocolState** _(function)_ - `createMcpProtocolState: () => McpProtocolState`
- **createMcpServer** _(function)_ - `createMcpServer: (opts: CreateMcpServerOptions) => McpServer`
- **defineMcpTool** _(function)_ - `defineMcpTool: <S extends StandardSchemaV1 = UntypedArgs>(opts: DefineMcpToolOptions<S>) => McpTool`
- **defineMcpWidget** _(function)_ - `defineMcpWidget: (opts: DefineMcpWidgetOptions) => McpWidget`
- **handleRpc** _(function)_ - `handleRpc: (message: JsonRpcRequest, tools: readonly McpTool[], serverInfo: { name: string; version: string; }, features?: McpServerFeatures, options?: McpProtocolOptions) => Promise<JsonRpcResponse | null>`
  Dispatch one JSON-RPC message against the given tools. Returns the response, or `null` for a notification (no reply). Tool errors are reported in-band (`isError`) so the agent can react to them.
- **isJsonRpcRequest** _(function)_ - `isJsonRpcRequest: (value: unknown) => value is JsonRpcRequest`
  Validate a JSON-RPC request/notification before any transport or method-specific access.
- **isJsonRpcResponse** _(function)_ - `isJsonRpcResponse: (value: unknown) => value is JsonRpcResponse`
  Validate a JSON-RPC response received by a transport-side client hook. Responses are not accepted by {@link handleRpc}; this guard exists for the stdio roots/list answer, which is the one server- initiated request response the CLI consumes itself.
- **modernVersionOf** _(function)_ - `modernVersionOf: (params: Record<string, unknown> | undefined) => string | undefined`
  The protocol version a modern (2026-07-28+) request declares in `_meta`, or `undefined` for a legacy request. Its presence is what puts the dispatch in modern mode for that one request.
- **respondMcpHttp** _(function)_ - `respondMcpHttp: (request: Request, tools: McpTool[], serverInfo: { name: string; version: string; }, options?: McpHttpOptions) => Promise<Response>`
  Handle one MCP request over HTTP against the given `tools`/`features`. POST a JSON-RPC body → a JSON-RPC response, or an SSE stream carrying progress notifications and the final response when the client accepts `text/event-stream`; GET → a health page or a keep-alive SSE stream that closes after fi…
- **rpcError** _(const)_ - `rpcError: (id: JsonRpcId, code: number, message: string, data?: unknown) => JsonRpcResponse`
- **rpcResult** _(const)_ - `rpcResult: (id: JsonRpcId, value: unknown) => JsonRpcResponse`
- **uiResourceMeta** _(function)_ - `uiResourceMeta: (uri: string) => Record<string, unknown>`
  The MCP Apps `_meta.ui.resourceUri` link.
- **widgetDocument** _(function)_ - `widgetDocument: (opts: DefineMcpWidgetOptions) => string`
  Assemble the full self-contained widget document (bridge inlined in `<head>` so body scripts can use `mcpApp` immediately).

### `@nifrajs/mcp/agent-descriptor`

- **CapabilityDescriptor** _(interface)_ - `interface CapabilityDescriptor`
- **IsolationClass** _(type)_ - `type IsolationClass = "inherit" | "process" | "sandbox"`
  Isolation the host must provide to invoke the capability.
- **McpDescriptorOptions** _(interface)_ - `interface McpDescriptorOptions`
- **mcpToolDescriptor** _(function)_ - `mcpToolDescriptor: <Input, Output>(tool: ToolContract<Input, Output>, options?: McpDescriptorOptions) => Promise<CapabilityDescriptor>`
  Project one MCP-facing tool contract into a `mcp-tool` capability descriptor. The digest is taken over the tool's own input schema, so it matches the core tool descriptor for the same contract.
- **mcpToolDescriptors** _(function)_ - `mcpToolDescriptors: <Input, Output>(tools: readonly ToolContract<Input, Output>[], options?: McpDescriptorOptions) => Promise<readonly CapabilityDescriptor[]>`
  Project a set of MCP tool contracts, preserving order. Compose the result into a snapshot to dedupe.

### `@nifrajs/mcp/http`

- **McpHttpOptions** _(interface)_ - `interface McpHttpOptions`
- **respondMcpHttp** _(function)_ - `respondMcpHttp: (request: Request, tools: McpTool[], serverInfo: { name: string; version: string; }, options?: McpHttpOptions) => Promise<Response>`
  Handle one MCP request over HTTP against the given `tools`/`features`. POST a JSON-RPC body → a JSON-RPC response, or an SSE stream carrying progress notifications and the final response when the client accepts `text/event-stream`; GET → a health page or a keep-alive SSE stream that closes after fi…

### `@nifrajs/mcp/protocol`

- **JsonRpcNotification** _(interface)_ - `interface JsonRpcNotification`
- **JsonRpcRequest** _(interface)_ - `interface JsonRpcRequest`
- **JsonRpcResponse** _(type)_ - `type JsonRpcResponse = | { jsonrpc: "2.0"; id: JsonRpcId; result: unknown } | { jsonrpc: "2.0"; id: JsonRpcId; error: { code: number; message: string; data?: unknown } }`
- **MCP_ERROR** _(const)_ - `MCP_ERROR: { readonly HEADER_MISMATCH: -32020; readonly UNSUPPORTED_VERSION: -32022; readonly UNAUTHORIZED: -32001; }`
  MCP-reserved JSON-RPC error codes (2026-07-28 error-code policy carves out -32020..-32099 for the spec).
- **MODERN_PROTOCOL_VERSION** _(const)_ - `MODERN_PROTOCOL_VERSION: "2026-07-28"`
  The stateless per-request revision (2026-07-28+). A request carrying its version in `_meta` (`io.modelcontextprotocol/protocolVersion`) is served in modern mode; an `initialize` request stays legacy. This server is dual-era: `handleRpc` answers both on the same dispatch, per request.
- **McpContentBlock** _(interface)_ - `interface McpContentBlock`
  A single content block in a tool result. Today only text - the model-facing representation.
- **McpPrompt** _(interface)_ - `interface McpPrompt`
- **McpPromptMessage** _(interface)_ - `interface McpPromptMessage`
- **McpProtocolOptions** _(interface)_ - `interface McpProtocolOptions`
- **McpProtocolState** _(interface)_ - `interface McpProtocolState`
- **McpResource** _(interface)_ - `interface McpResource`
- **McpServerFeatures** _(interface)_ - `interface McpServerFeatures`
- **McpTool** _(interface)_ - `interface McpTool`
- **McpToolAnnotations** _(interface)_ - `interface McpToolAnnotations`
  MCP tool safety hints (`readOnlyHint`/`destructiveHint`/…) surfaced in `tools/list`, per the MCP spec.
- **McpToolContext** _(interface)_ - `interface McpToolContext`
- **McpToolResult** _(interface)_ - `interface McpToolResult`
  The rich result a tool handler may return instead of a bare string (MCP Apps). `content` is the model-facing text (also shown by text-only hosts); `structuredContent` is the data a linked `ui://` widget renders and is deliberately NOT added to the model's context; `_meta` carries the `ui.resourceUr…
- **PROTOCOL_VERSION** _(const)_ - `PROTOCOL_VERSION: "2025-06-18"`
  The protocol revision this server advertises by default. A handshake-era version - the HTTP transport still uses `initialize`; current clients reach it through their backward-compatibility fallback. `initialize` echoes the client's own requested version instead when it's one this server also speaks…
- **UI_EXTENSION_KEY** _(const)_ - `UI_EXTENSION_KEY: "io.modelcontextprotocol/ui"`
  The `capabilities.extensions` key advertising UI support in the `initialize` result (SEP-1865).
- **UI_MIME** _(const)_ - `UI_MIME: "text/html;profile=mcp-app"`
  The MIME type a UI resource MUST use so a host recognizes it as an MCP App widget (SEP-1865).
- **createMcpProtocolState** _(function)_ - `createMcpProtocolState: () => McpProtocolState`
- **handleRpc** _(function)_ - `handleRpc: (message: JsonRpcRequest, tools: readonly McpTool[], serverInfo: { name: string; version: string; }, features?: McpServerFeatures, options?: McpProtocolOptions) => Promise<JsonRpcResponse | null>`
  Dispatch one JSON-RPC message against the given tools. Returns the response, or `null` for a notification (no reply). Tool errors are reported in-band (`isError`) so the agent can react to them.
- **isJsonRpcRequest** _(function)_ - `isJsonRpcRequest: (value: unknown) => value is JsonRpcRequest`
  Validate a JSON-RPC request/notification before any transport or method-specific access.
- **isJsonRpcResponse** _(function)_ - `isJsonRpcResponse: (value: unknown) => value is JsonRpcResponse`
  Validate a JSON-RPC response received by a transport-side client hook. Responses are not accepted by {@link handleRpc}; this guard exists for the stdio roots/list answer, which is the one server- initiated request response the CLI consumes itself.
- **modernVersionOf** _(function)_ - `modernVersionOf: (params: Record<string, unknown> | undefined) => string | undefined`
  The protocol version a modern (2026-07-28+) request declares in `_meta`, or `undefined` for a legacy request. Its presence is what puts the dispatch in modern mode for that one request.
- **rpcError** _(const)_ - `rpcError: (id: JsonRpcId, code: number, message: string, data?: unknown) => JsonRpcResponse`
- **rpcResult** _(const)_ - `rpcResult: (id: JsonRpcId, value: unknown) => JsonRpcResponse`

### `@nifrajs/mcp/react`

- **BundleReactWidgetOptions** _(interface)_ - `interface BundleReactWidgetOptions`
- **ReactWidgetOptions** _(interface)_ - `interface ReactWidgetOptions`
- **bundleReactWidget** _(function)_ - `bundleReactWidget: (opts: BundleReactWidgetOptions) => Promise<string>`
  Bundle a React component into a widget body: the mount point and one inline script that renders the component on every pushed `structuredContent`. Pass it to `defineMcpWidget({ html })`, which adds the document shell and the bridge. Run it at build time and ship the result as a file when the server…
- **reactWidget** _(function)_ - `reactWidget: (opts: ReactWidgetOptions) => Promise<McpWidget>`
  Build a {@link McpWidget} from a React component. Async - it bundles the component at definition time (a one-time cost at server start); pass the result to `createMcpServer({ widgets })` / a tool's `widget`.

### `@nifrajs/mcp/stdio`

- **MAX_STDIO_MESSAGE_BYTES** _(const)_ - `MAX_STDIO_MESSAGE_BYTES: number`
  Default cap on one message, in either direction, in UTF-8 bytes.
- **ServeStdioOptions** _(interface)_ - `interface ServeStdioOptions`
- **StdioConnection** _(interface)_ - `interface StdioConnection`
- **StdioMessage** _(type)_ - `type StdioMessage = JsonRpcRequest | JsonRpcResponse | JsonRpcNotification`
  Anything one side of the connection may send.
- **StdioOutput** _(interface)_ - `interface StdioOutput`
  Where encoded lines go. `process.stdout` satisfies it.
- **StdioTransportOptions** _(interface)_ - `interface StdioTransportOptions`
- **runStdioTransport** _(function)_ - `runStdioTransport: (options: StdioTransportOptions) => Promise<void>`
  Read newline-delimited JSON-RPC messages from `input` until it ends, dispatching each, then wait for every dispatched request to settle. Resolves once all responses are written.
- **serveStdio** _(function)_ - `serveStdio: (server: McpServer, options?: ServeStdioOptions) => Promise<void>`
  Serve `server`'s tools, resources and prompts over stdio until the input ends. One process is one session: request cancellation (`notifications/cancelled`) and progress notifications work as they do over HTTP.

### `@nifrajs/mcp/tool-contract`

- **McpToolContractOptions** _(interface)_ - `interface McpToolContractOptions`
- **ToolCallOptions** _(interface)_ - `interface ToolCallOptions`
  Supply caller authority, resource limits and execution context.
- **ToolContract** _(interface)_ - `interface ToolContract<Input = unknown, Output = unknown>`
  Bind a typed executor to its validated contract.
- **toMcpTool** _(function)_ - `toMcpTool: <Input, Output>(tool: ToolContract<Input, Output>, options?: McpToolContractOptions) => McpTool`
  Adapt a contract to MCP without creating a second validation or enforcement path.

## @nifrajs/mcp-db

### `@nifrajs/mcp-db`

- **McpDbAuthorizeContext** _(interface)_ - `interface McpDbAuthorizeContext`
  Context forwarded to `authorize` - the inbound HTTP Request carrying the `run_query` call.
- **McpDbConfigError** _(class)_ - `class McpDbConfigError`
- **RunQueryOptions** _(interface)_ - `interface RunQueryOptions`
- **ServeDatabaseAsMcpOptions** _(interface)_ - `interface ServeDatabaseAsMcpOptions`
- **SqliteDatabaseLike** _(interface)_ - `interface SqliteDatabaseLike`
  The structural slice of `bun:sqlite`'s `Database` this package needs.
- **serveDatabaseAsMcp** _(function)_ - `serveDatabaseAsMcp: (db: SqliteDatabaseLike, options: ServeDatabaseAsMcpOptions) => McpServer`
  Serve `db` as a mountable MCP server (`mcp.fetch` at `POST /mcp`). See module docs for the security model. Throws {@link McpDbConfigError} on any unsafe configuration - always at construction (boot), never at request time.

### `@nifrajs/mcp-db/engine`

- **DbPlan** _(interface)_ - `interface DbPlan`
  A plan for a statement, as the engine reports it.
- **DbRedaction** _(interface)_ - `interface DbRedaction`
  What keeps secrets out of a result: which columns to mask, and how to scrub text.
- **DbRefusal** _(interface)_ - `interface DbRefusal`
  A refused or failed call: what happened, the fix, and its anchor under `https://nifra.dev/docs/`.
- **DbRefusalCode** _(type)_ - `type DbRefusalCode`
  Every reason a database call is refused or fails, as a stable code.
- **DbRows** _(interface)_ - `interface DbRows`
  Rows ready to leave the process: capped, masked and JSON-safe.
- **DbSchemaColumn** _(interface)_ - `interface DbSchemaColumn`
  A column in {@link DbSchemaTable}.
- **DbSchemaForeignKey** _(interface)_ - `interface DbSchemaForeignKey`
  A foreign key in {@link DbSchemaTable}.
- **DbSchemaIndex** _(interface)_ - `interface DbSchemaIndex`
  An index in {@link DbSchemaTable}.
- **DbSchemaReport** _(interface)_ - `interface DbSchemaReport`
  The exposed schema, built only from catalog queries the engine writes itself.
- **DbSchemaTable** _(interface)_ - `interface DbSchemaTable`
  One exposed table or view.
- **REDACTED_CELL** _(const)_ - `REDACTED_CELL: "[redacted]"`
  The value a masked cell carries.
- **ShapeRowsOptions** _(interface)_ - `interface ShapeRowsOptions`
  Options for {@link shapeRows}.
- **SqliteDatabaseLike** _(interface)_ - `interface SqliteDatabaseLike`
  The structural slice of `bun:sqlite`'s `Database` this package needs.
- **SqliteGate** _(type)_ - `type SqliteGate = | { readonly ok: true; readonly query: string } | { readonly ok: false; readonly reason: "empty" | "multiple" | "not-read" | "unexposed"; readonly text: string; readonly relation?: string }`
  The outcome of {@link gateSqliteStatement}. A refusal's `text` is the message `run_query` returns.
- **SqliteQueryOptions** _(interface)_ - `interface SqliteQueryOptions`
  Options for {@link querySqlite} and {@link explainSqlite}.
- **SqliteSchemaOptions** _(interface)_ - `interface SqliteSchemaOptions`
  Options for {@link readSqliteSchema}.
- **boundedSqliteQuery** _(function)_ - `boundedSqliteQuery: (query: string, maxRows: number) => string`
  Wrap a gated query so SQLite materializes at most one row beyond `maxRows`.
- **countSqliteQuery** _(function)_ - `countSqliteQuery: (query: string) => string`
  Wrap a gated query to count its rows (re-executes it).
- **dbRefusal** _(function)_ - `dbRefusal: (code: DbRefusalCode, message: string) => DbRefusal`
  Build a {@link DbRefusal} for `code` with its fix and docs anchor.
- **explainSqlite** _(function)_ - `explainSqlite: (db: Pick<Database, "prepare">, sql: string, options: Pick<SqliteQueryOptions, "exclude" | "maxResultBytes">) => DbPlan | DbRefusal`
  `EXPLAIN QUERY PLAN` for one statement, after the same gates as {@link querySqlite}.
- **fitToBytes** _(function)_ - `fitToBytes: <T>(count: number, build: (shown: number) => T, maxBytes: number) => { readonly value: T; readonly serialized: string; readonly shown: number; } | undefined`
  Serialize `build(shown)` for the largest `shown <= count` (halving from `count`) whose JSON fits `maxBytes`. `undefined` when even `build(0)` does not fit.
- **gateSqliteStatement** _(function)_ - `gateSqliteStatement: (input: string, exposed: (relation: string) => boolean) => SqliteGate`
  Gate one statement before SQLite sees it: non-empty, a single statement, SELECT/WITH only, and every relation it names after `FROM`/`JOIN`/`IN` exposed. Returns the statement without its terminator, ready to wrap. The compiled program ({@link unexposedProgramRelation}) remains the authority on the …
- **isDbRefusal** _(function)_ - `isDbRefusal: (value: unknown) => value is DbRefusal`
  True for a value {@link dbRefusal} built.
- **openReadOnlySqlite** _(function)_ - `openReadOnlySqlite: (file: string) => Promise<Database>`
  Open a SQLite file read-only: the `readonly` flag plus `PRAGMA query_only = ON`.
- **querySqlite** _(function)_ - `querySqlite: (db: Pick<Database, "prepare">, sql: string, options: SqliteQueryOptions) => DbRows | DbRefusal`
  Run one read-only query: the statement gates, the check that every table its bytecode opens is exposed (every table and view minus `exclude`), the refusal of any column `redaction.column` masks that the bytecode reads in any form, then at most `maxRows + 1` rows through {@link shapeRows}. Synchrono…
- **readSqliteSchema** _(function)_ - `readSqliteSchema: (db: Pick<Database, "prepare">, options?: SqliteSchemaOptions) => DbSchemaReport | DbRefusal`
  Describe the exposed tables and views from SQLite's own catalog (`sqlite_master` and the `pragma_*` table functions, each bound by parameter): columns, primary key, foreign keys, indexes, and a row count per table.
- **resolveSqliteFile** _(function)_ - `resolveSqliteFile: (root: string, file: string, allowFiles?: readonly string[]) => string | DbRefusal`
  Resolve a database file against the project root. The file must exist and its real path (symlinks followed) must sit inside the root's real path, unless `allowFiles` names it.
- **shapeRows** _(function)_ - `shapeRows: (columns: readonly string[], rows: readonly (readonly unknown[])[], options: ShapeRowsOptions) => DbRows`
  Cap, mask and normalize rows fetched as arrays (at most `maxRows + 1`, so truncation is known without counting). The byte cap halves the row count until the JSON fits.
- **sqliteRelations** _(function)_ - `sqliteRelations: (db: Pick<Database, "prepare">, exclude?: readonly string[]) => { readonly all: ReadonlySet<string>; readonly exposed: ReadonlySet<string>; }`
  The tables and views of a SQLite database, lowercased: all of them, and those not excluded.
- **toJsonCell** _(function)_ - `toJsonCell: (value: unknown, redaction?: DbRedaction, depth?: number) => unknown`
  One database value as JSON: bytes become `<n bytes>`, a bigint outside the safe range a string, a date an ISO string, a non-finite number a string. Strings go through `redaction.text`, and a key inside a JSON value that `redaction.column` matches is masked.
- **unexposedPlanRelation** _(function)_ - `unexposedPlanRelation: (planRows: readonly { readonly detail?: unknown; }[], exposed: (relation: string) => boolean) => string | undefined`
  The first relation an `EXPLAIN QUERY PLAN` result scans or searches that `exposed` rejects, as the plan spells it, or `undefined` when every scanned relation is exposed. The plan names a scan by its alias (`FROM habits h` plans as `SCAN h`, `users AS habits` as `SCAN habits`), so it cannot decide o…

### `@nifrajs/mcp-db/postgres`

- **ConnectPostgresOptions** _(interface)_ - `interface ConnectPostgresOptions`
  Options for {@link connectPostgres}.
- **PgConnection** _(interface)_ - `interface PgConnection`
  One connection reserved from the pool (`Bun.SQL`'s `ReservedSQL`, structurally).
- **PgQuery** _(interface)_ - `interface PgQuery`
  A pending query: awaitable for object rows, or `.values()` for array rows (checked by readers).
- **PostgresClient** _(interface)_ - `interface PostgresClient`
  A Postgres client (`Bun.SQL`, structurally): the engine reserves one connection per call.
- **PostgresQueryOptions** _(interface)_ - `interface PostgresQueryOptions`
  Options for {@link queryPostgres}.
- **PostgresRoleReport** _(interface)_ - `interface PostgresRoleReport`
  What the role gate and extension gate read about the connected role.
- **PostgresRoleSql** _(interface)_ - `interface PostgresRoleSql`
  The SQL that creates a read-only role for this database, for the developer to run themselves.
- **PostgresRoleSqlOptions** _(interface)_ - `interface PostgresRoleSqlOptions`
  Options for {@link postgresRoleSql}.
- **PostgresSchemaOptions** _(interface)_ - `interface PostgresSchemaOptions`
  Options for {@link readPostgresSchema}.
- **PostgresScope** _(interface)_ - `interface PostgresScope`
  Which relations a query may read.
- **PostgresTarget** _(interface)_ - `interface PostgresTarget`
  Where to connect, parsed from a `postgres://` URL.
- **connectPostgres** _(function)_ - `connectPostgres: (target: PostgresTarget, options: ConnectPostgresOptions) => PostgresClient | DbRefusal`
  Open a one-connection `Bun.SQL` client for `target` after the host gate. Every session starts read-only with `standard_conforming_strings` on (the statement tokenizer reads strings that way).
- **explainPostgres** _(function)_ - `explainPostgres: (client: PostgresClient, sql: string, options: PostgresQueryOptions & { readonly analyze?: boolean; }) => Promise<DbPlan | DbRefusal>`
  `EXPLAIN (FORMAT JSON)` for one query, after the same layers as {@link queryPostgres}.
- **inspectPostgresRole** _(function)_ - `inspectPostgresRole: (client: PostgresClient, options: { readonly timeoutMs: number; }) => Promise<PostgresRoleReport | DbRefusal>`
  Read the connected role's privileges, in a read-only transaction.
- **isLocalPostgresHost** _(function)_ - `isLocalPostgresHost: (host: string) => boolean`
  True for `localhost`, `*.localhost`, 127.0.0.0/8 and `::1` (also as an IPv4-mapped address).
- **lintPostgresStatement** _(function)_ - `lintPostgresStatement: (sql: string) => DbRefusal | undefined`
  Refuse what the tokenizer layer refuses before connecting: a non-query, several statements, a row lock, text it cannot read safely. Functions are checked against the catalog once connected.
- **parsePostgresUrl** _(function)_ - `parsePostgresUrl: (url: string) => PostgresTarget | DbRefusal`
  Parse a `postgres://` (or `postgresql://`) URL. Only the host, port, user, password, database and `sslmode` are read - any other parameter (`options=-c ...` included) is ignored, so a URL cannot switch off the read-only session settings.
- **postgresHostRefusal** _(function)_ - `postgresHostRefusal: (target: PostgresTarget, allowHosts?: readonly string[]) => DbRefusal | undefined`
  Refuse a TCP host that is neither local nor named in `allowHosts`.
- **postgresRoleRefusal** _(function)_ - `postgresRoleRefusal: (report: PostgresRoleReport, options?: { readonly allowExtensions?: readonly string[]; }) => DbRefusal | undefined`
  The role gate and the extension gate, as one decision over a {@link PostgresRoleReport}.
- **postgresRoleSql** _(function)_ - `postgresRoleSql: (client: PostgresClient, options: PostgresRoleSqlOptions) => Promise<PostgresRoleSql | DbRefusal>`
  Write the SQL for a login role that can read the allowed schemas and nothing the declaration hides: `USAGE` on each allowed schema, `SELECT` on its tables plus default privileges, then a `REVOKE` for each excluded table, its partitions and children, and each view or materialized view that reads hid…
- **queryPostgres** _(function)_ - `queryPostgres: (client: PostgresClient, sql: string, options: PostgresQueryOptions) => Promise<DbRows | DbRefusal>`
  Run one read-only query through every layer and return capped rows. A column `redaction.column` masks is one the role may not read (the grant gate), and is refused wherever the plan uses it (selected under any alias, inside an expression, in a filter, or within a whole row); a matching result name …
- **readPostgresSchema** _(function)_ - `readPostgresSchema: (client: PostgresClient, options: PostgresSchemaOptions) => Promise<DbSchemaReport | DbRefusal>`
  Describe the readable tables and views in the allowed schemas from `pg_catalog`, with queries this module writes (no caller SQL runs), so it works on any role: columns, primary keys, foreign keys, indexes and the planner's row estimate.

## @nifrajs/middleware

### `@nifrajs/middleware`

- **AdmissionControllerHandle** _(interface)_ - `interface AdmissionControllerHandle`
- **AdmissionEvidence** _(interface)_ - `interface AdmissionEvidence`
  Pure capacity evidence handed to the policy hook. The mechanics never invent tenant concepts.
- **AdmissionOptions** _(interface)_ - `interface AdmissionOptions`
- **AdmissionPolicy** _(type)_ - `type AdmissionPolicy = ( req: Request, evidence: AdmissionEvidence, ) => { decision: "admit" | "shed"; retryAfterSec?: number } | undefined`
  Application-supplied admission policy. Return a decision to override the default mechanics for this request, or `undefined` to defer to them. `admit` may draw from reserved headroom above `maxInFlight`; `shed` forces rejection.
- **AdmissionSnapshot** _(interface)_ - `interface AdmissionSnapshot`
- **ApiKeyStaticOptions** _(interface)_ - `interface ApiKeyStaticOptions`
- **ApiKeyVerifyOptions** _(interface)_ - `interface ApiKeyVerifyOptions<P>`
- **AuthPlugin** _(type)_ - `type AuthPlugin<P> = IdentityPlugin & { principal(request: Request): P | null; requirePrincipal(request: Request): P }`
  A token-auth plugin (`bearer` / `apiKey`). Apply it with `app.use(auth)` - it rejects unauthorized requests to **routes defined after it** with `401` (unless `optional`). Read the verified principal inside a handler/loader via {@link AuthPlugin.principal} (nullable) or {@link AuthPlugin.requirePrin…
- **BasicAuthPlugin** _(type)_ - `type BasicAuthPlugin<P> = IdentityPlugin & { principal(request: Request): P | null; requirePrincipal(request: Request): P }`
- **BasicAuthStaticOptions** _(interface)_ - `interface BasicAuthStaticOptions<P = string>`
- **BasicAuthVerifyOptions** _(interface)_ - `interface BasicAuthVerifyOptions<P>`
- **BearerOptions** _(interface)_ - `interface BearerOptions<P>`
- **BodyLimitOptions** _(interface)_ - `interface BodyLimitOptions`
- **ByteRange** _(interface)_ - `interface ByteRange`
  A closed interval of byte offsets.
- **ByteRangeResult** _(type)_ - `type ByteRangeResult = | { readonly kind: "none" } | { readonly kind: "unsatisfiable" } | { readonly kind: "satisfiable"; readonly ranges: readonly ByteRange[] }`
  Distinguish an ignored range header from a satisfiable or unsatisfiable request.
- **CacheControlOptions** _(interface)_ - `interface CacheControlOptions`
- **CacheOptions** _(interface)_ - `interface CacheOptions`
- **CachedResponse** _(interface)_ - `interface CachedResponse`
- **Composable** _(type)_ - `type Composable = Middleware | IdentityPlugin`
- **CompressionOptions** _(interface)_ - `interface CompressionOptions`
- **ConditionalResponseOptions** _(interface)_ - `interface ConditionalResponseOptions`
- **ContentPreference** _(interface)_ - `interface ContentPreference`
- **CorsOptions** _(interface)_ - `interface CorsOptions`
- **CsrfOptions** _(interface)_ - `interface CsrfOptions`
- **DurableCommandOptions** _(interface)_ - `interface DurableCommandOptions`
- **ETagOptions** _(interface)_ - `interface ETagOptions`
- **HealthcheckOptions** _(interface)_ - `interface HealthcheckOptions`
- **IdempotencyClaim** _(type)_ - `type IdempotencyClaim = | { readonly state: "new"; readonly reservation: string } | { readonly state: "in_flight" } | { readonly state: "replay"; readonly record: IdempotencyRecord }`
- **IdempotencyOptions** _(interface)_ - `interface IdempotencyOptions`
- **IdempotencyRecord** _(interface)_ - `interface IdempotencyRecord`
  A captured response, replayed verbatim on a retry. Body is base64 (binary-safe + JSON-serializable).
- **IdempotencyStore** _(interface)_ - `interface IdempotencyStore`
  Store backing the idempotency guarantee. Production deploys MUST use a shared store so the key holds across instances; `begin` MUST be **atomic** (e.g. Redis `SET key NX PX lockTtlMs`) or two concurrent retries can both see `"new"`. {@link MemoryIdempotencyStore} is for dev / single-instance only.
- **IpMatcher** _(type)_ - `type IpMatcher = string | ((ip: string, request: Request) => MaybePromise<boolean>)`
- **IpRestrictionOptions** _(interface)_ - `interface IpRestrictionOptions`
- **JwkKey** _(interface)_ - `interface JwkKey`
- **JwksOptions** _(interface)_ - `interface JwksOptions`
- **JwtAlgorithm** _(type)_ - `type JwtAlgorithm = "HS256" | "HS384" | "HS512" | "RS256" | "RS384" | "RS512"`
- **JwtClaims** _(interface)_ - `interface JwtClaims`
- **JwtHeader** _(interface)_ - `interface JwtHeader`
- **JwtKeyResolver** _(type)_ - `type JwtKeyResolver = ( header: JwtHeader, claims: JwtClaims, ) => MaybePromise<JwtVerificationKey | null | undefined>`
- **JwtOptions** _(interface)_ - `interface JwtOptions`
- **JwtPlugin** _(type)_ - `type JwtPlugin<C extends JwtClaims = JwtClaims> = IdentityPlugin & { claims(request: Request): C | null; requireClaims(request: Request): C }`
- **JwtVerificationKey** _(type)_ - `type JwtVerificationKey = string | Uint8Array | CryptoKey | JwkKey`
- **LanguageMatch** _(interface)_ - `interface LanguageMatch`
- **LanguageOptions** _(interface)_ - `interface LanguageOptions<L extends readonly string[]>`
- **LoggerOptions** _(interface)_ - `interface LoggerOptions`
- **LoopDelayHistogram** _(interface)_ - `interface LoopDelayHistogram`
  The slice of a `perf_hooks` event-loop-delay histogram the sampler needs.
- **LoopDelayMonitor** _(type)_ - `type LoopDelayMonitor = (resolutionMs: number) => LoopDelayHistogram | undefined`
  Acquires a loop-delay histogram for a resolution, or `undefined` when the runtime has none. This is an optional test/runtime seam; the default sampler is a portable timer-drift monitor.
- **MemoryIdempotencyStore** _(class)_ - `class MemoryIdempotencyStore`
  In-process store. Refuses to run in production unless explicitly allowed (per-instance ⇒ no cross-instance dedupe).
- **MemoryIdempotencyStoreOptions** _(interface)_ - `interface MemoryIdempotencyStoreOptions`
- **MemoryResponseCache** _(class)_ - `class MemoryResponseCache`
- **MemoryResponseCacheOptions** _(interface)_ - `interface MemoryResponseCacheOptions`
- **MemoryStore** _(class)_ - `class MemoryStore`
  In-process fixed-window store. Refuses to run in production unless explicitly allowed.
- **MemoryStoreOptions** _(interface)_ - `interface MemoryStoreOptions`
- **MethodOverrideOptions** _(interface)_ - `interface MethodOverrideOptions`
- **MultipartBody** _(type)_ - `type MultipartBody = | string | Uint8Array | ArrayBuffer | ArrayBufferView | Blob | ReadableStream<Uint8Array>`
- **MultipartHeadersInit** _(type)_ - `type MultipartHeadersInit = | Headers | Readonly<Record<string, string>> | ReadonlyArray<readonly [string, string]>`
- **MultipartPart** _(interface)_ - `interface MultipartPart`
- **MultipartResponseOptions** _(interface)_ - `interface MultipartResponseOptions`
- **OpenApiInfo** _(interface)_ - `interface OpenApiInfo`
- **OpenApiOptions** _(interface)_ - `interface OpenApiOptions`
- **OpenApiServer** _(interface)_ - `interface OpenApiServer`
- **OpenApiTag** _(interface)_ - `interface OpenApiTag`
- **OpenApiUiOptions** _(interface)_ - `interface OpenApiUiOptions`
  Scalar API-reference UI options.
- **PoweredByOptions** _(interface)_ - `interface PoweredByOptions`
- **PrettyJsonOptions** _(interface)_ - `interface PrettyJsonOptions`
- **ProblemDetailsOptions** _(interface)_ - `interface ProblemDetailsOptions`
- **RangeResponseOptions** _(interface)_ - `interface RangeResponseOptions`
- **RateLimitOptions** _(interface)_ - `interface RateLimitOptions`
- **RateLimitResult** _(interface)_ - `interface RateLimitResult`
- **RateLimitStore** _(interface)_ - `interface RateLimitStore`
  Counter backend. Production deploys MUST use a shared store (Redis, etc.) so the limit holds across instances - that's a user dependency, not ours, hence the interface. {@link MemoryStore} is for dev / single-instance only.
- **RateLimitTier** _(interface)_ - `interface RateLimitTier`
  One bucket of a {@link rateLimitTiers} limiter: the requests at a `prefix` or below it.
- **RateLimitTiersOptions** _(interface)_ - `interface RateLimitTiersOptions`
- **RateLimiter** _(interface)_ - `interface RateLimiter`
  A rate-limit {@link Middleware} that can name the counter a request is charged to.
- **ReadinessCheck** _(type)_ - `type ReadinessCheck = (signal: AbortSignal) => MaybePromise<boolean>`
  One readiness check: resolve `true` when the dependency can serve. A `false`, a throw and a timeout all fail it. `signal` aborts at the check's timeout, so a ping can cancel its own I/O instead of leaving a connection half-used.
- **ReadinessCheckOptions** _(interface)_ - `interface ReadinessCheckOptions`
- **ReadinessCheckResult** _(interface)_ - `interface ReadinessCheckResult`
- **ReadinessCheckStatus** _(type)_ - `type ReadinessCheckStatus = "pass" | "fail" | "timeout"`
- **ReadinessReport** _(interface)_ - `interface ReadinessReport`
- **RequestIdOptions** _(interface)_ - `interface RequestIdOptions`
- **RequestLogFields** _(interface)_ - `interface RequestLogFields`
  Structured fields logged per request.
- **ResponseCacheStore** _(interface)_ - `interface ResponseCacheStore`
- **RouteLike** _(interface)_ - `interface RouteLike`
  A registered route as seen by {@link buildOpenApiDocument} - structurally a `@nifrajs/core` `RouteDescriptor` (so `app.routes()` is passed straight through).
- **SecurityHeadersOptions** _(interface)_ - `interface SecurityHeadersOptions`
- **SecurityRequirement** _(type)_ - `type SecurityRequirement = Readonly<Record<string, readonly string[]>>`
  A security requirement: scheme name → required scopes (`[]` = no scopes).
- **ShedReason** _(type)_ - `type ShedReason = "inflight" | "loop-lag" | "queue-timeout" | "policy" | "cancelled"`
  Adaptive capacity admission. Rate limiting bounds request *frequency* and `@nifrajs/core/budget` bounds request *duration*; neither stops a healthy instance from accepting more *concurrent* work than it can finish. This gate admits on live capacity evidence - in-flight count + event-loop lag - brie…
- **TimingControls** _(interface)_ - `interface TimingControls`
- **TimingMetric** _(interface)_ - `interface TimingMetric`
- **TimingOptions** _(interface)_ - `interface TimingOptions`
- **TrailingSlashOptions** _(interface)_ - `interface TrailingSlashOptions`
- **VerifiedJwt** _(interface)_ - `interface VerifiedJwt<C extends JwtClaims = JwtClaims>`
- **VerifyJwtOptions** _(interface)_ - `interface VerifyJwtOptions`
- **VerifyJwtResult** _(type)_ - `type VerifyJwtResult<C extends JwtClaims = JwtClaims> = | { readonly ok: true; readonly data: VerifiedJwt<C> } | { readonly ok: false; readonly error: Error }`
- **apiKey** _(function)_ - `apiKey: { (options: ApiKeyStaticOptions): AuthPlugin<string>; <P>(options: ApiKeyVerifyOptions<P>): AuthPlugin<P>; }`
  API-key authentication via a header (default `x-api-key`). Two forms: - `apiKey({ keys })` - a fixed key set, compared in **constant time**; the matched key is the principal. - `apiKey({ verify })` - custom (e.g. DB-backed) verification returning a typed principal.
- **appendTrailingSlash** _(function)_ - `appendTrailingSlash: (options?: TrailingSlashOptions) => import("@nifrajs/core").IdentityPlugin<never>`
  Append a trailing slash to non-root paths. By default it skips file-looking paths such as `/app.css`, which keeps static assets and extensionful API routes stable.
- **basicAuth** _(function)_ - `basicAuth: { (options: BasicAuthStaticOptions): BasicAuthPlugin<string>; <P>(options: BasicAuthStaticOptions<P>): BasicAuthPlugin<P>; <P>(options: BasicAuthVerifyOptions<P>): BasicAuthPlugin<P>; }`
  HTTP Basic authentication. Prefer short-lived Basic Auth for internal tools and staging gates, not public user login. Static credentials are compared in constant time after SHA-256 hashing; the callback form is available for external stores.
- **bearer** _(function)_ - `bearer: <P>(options: BearerOptions<P>) => AuthPlugin<P>`
  `Authorization: Bearer <token>` authentication. Parses the header, runs `verify`, and rejects with `401` (+ `WWW-Authenticate: Bearer`) when the token is missing/invalid (unless `optional`). The verified principal is read via the returned instance - see {@link AuthPlugin}.
- **bodyLimit** _(function)_ - `bodyLimit: (options: BodyLimitOptions) => Middleware`
  Enforce a raw byte cap for request bodies before routing. This middleware is intentionally Content-Length based: reading a cloned Web body is not transparent on every runtime. Lengthless bodies fail closed by default; use route-level `c.boundedBody()` / schema validation for endpoints that intentio…
- **buildOpenApiDocument** _(function)_ - `buildOpenApiDocument: (routes: readonly RouteLike[], options?: OpenApiOptions) => Record<string, unknown>`
- **cache** _(function)_ - `cache: (options: CacheOptions) => Middleware`
  Full response cache for small, cacheable responses. Use a shared `store` in production. The middleware honors `Cache-Control` by default, avoids `Set-Cookie`, caps stored bytes, emits `Age`, and keeps `Vary` headers aligned with the cache key. A body with a pending read when the zero-delay capture …
- **cacheControl** _(function)_ - `cacheControl: (value: string | ((request: Request) => string | undefined), options?: CacheControlOptions) => import("@nifrajs/core").IdentityPlugin<never>`
  Set a `Cache-Control` header on matching responses. `value` is either a fixed directive string or a function of the request (return `undefined` to leave a response untouched - e.g. cache by path). Defaults to `GET`/`HEAD` + 2xx, and never clobbers a `Cache-Control` the handler set itself.
- **combine** _(function)_ - `combine: (...items: readonly Composable[]) => IdentityPlugin`
  Compose middleware/plugins into one reusable bundle. Individual named plugins still dedupe.
- **compression** _(function)_ - `compression: (options?: CompressionOptions) => import("@nifrajs/core").IdentityPlugin<never>`
  Transparently **gzip** responses when the client sends `Accept-Encoding: gzip` and the body is a compressible type larger than `threshold`. Uses the Web-standard `CompressionStream`, so it runs on every nifra runtime including the edge; gzip is the one encoding `CompressionStream` guarantees everyw…
- **conditionalResponse** _(function)_ - `conditionalResponse: (request: Request, response: Response, options?: ConditionalResponseOptions) => Response`
  Apply validators to a response and produce a standards-compliant 304 when it is fresh.
- **cors** _(function)_ - `cors: (options?: CorsOptions) => Middleware`
  CORS as a {@link Middleware}. Preflight (`OPTIONS` + `Access-Control-Request-Method`) short-circuits to `204` via `onRequest`; the origin/credentials headers are added in `onResponse`, so they also land on errors, 404s, and the preflight itself.
- **createAdmissionController** _(function)_ - `createAdmissionController: (options: AdmissionOptions) => AdmissionControllerHandle`
  Build a capacity-admission controller. Pass the returned handle as the server's `admission` option.
- **createCsrfToken** _(function)_ - `createCsrfToken: (secret: CsrfSecret, nonce?: string) => Promise<string>`
- **createEventLoopLagSampler** _(function)_ - `createEventLoopLagSampler: (resolutionMs?: number, monitor?: LoopDelayMonitor) => EventLoopLagSampler`
  Event-loop-lag sampler. By default it measures timer drift using only Web/JS runtime primitives, so it works under Node ESM, Bun, Deno, and workers without a hidden CommonJS `require` fallback. An injected histogram remains available for deterministic tests or a runtime-native monitor. A read retur…
- **csrf** _(function)_ - `csrf: (options: CsrfOptions) => Middleware`
  Signed double-submit CSRF protection. A protected request must carry the same signed token in a cookie and in a header (or, for a plain HTML form, the {@link CsrfOptions.field} form field), and must come from an allowed Origin/Referer unless `checkOrigin:false` is set.
- **durableCommand** _(function)_ - `durableCommand: (options: DurableCommandOptions) => IdentityPlugin`
  Journal every capability effect on the routes below it, and declare the evidence that says so.
- **etag** _(function)_ - `etag: (options?: ETagOptions) => import("@nifrajs/core").IdentityPlugin<never>`
  A {@link defineRouterPlugin} plugin that adds a content-hash `ETag` to `GET` `200` responses and returns **`304 Not Modified`** when the client's `If-None-Match` matches - saving bandwidth on unchanged responses. Built on the portable `onResponseBody` tier: the hook receives the final framework-ser…
- **healthcheck** _(function)_ - `healthcheck: (options?: HealthcheckOptions) => IdentityPlugin`
  Register **liveness** (`/health`) and **readiness** (`/ready`) endpoints. Liveness is a flat `200` (the process is serving). Readiness runs every check concurrently, each under its own timeout, and answers a {@link ReadinessReport}: `200` while every required check passes, `503` otherwise. Both are…
- **idempotency** _(function)_ - `idempotency: (options: IdempotencyOptions) => IdentityPlugin`
  Idempotency-key middleware. Apply with `app.use(idempotency({ store }))`.
- **ipRestriction** _(function)_ - `ipRestriction: (options: IpRestrictionOptions) => Middleware`
  IP allow/deny middleware. It fails closed when no trustworthy client IP can be derived. By default the caller is the server-resolved `platform.clientIp` (socket peer, or the app's `clientIp` trust declaration); `clientIp`, `trustedProxies`, or a trusted single-IP `header` override it. Unconfigured …
- **jwk** _(function)_ - `jwk: (key: JwtVerificationKey) => JwtKeyResolver`
- **jwks** _(function)_ - `jwks: (options: JwksOptions) => JwtKeyResolver`
- **jwt** _(function)_ - `jwt: <C extends JwtClaims = JwtClaims>(options: JwtOptions) => JwtPlugin<C>`
- **language** _(function)_ - `language: <const L extends readonly string[]>(options: LanguageOptions<L>) => ContextPlugin<{ language: L[number]; languageMatch: LanguageMatch; }>`
  Derives `c.language` from `Accept-Language` and emits `Content-Language` by default.
- **logger** _(function)_ - `logger: (options?: LoggerOptions) => IdentityPlugin`
  A {@link defineIdentityPlugin} plugin that logs one structured line per request - method, route, status, and duration - via `onRequest`/`onResponse` (so it covers 404s and errors too). The query string is never logged. The start time is paired to the request through a `WeakMap` (no per-request allo…
- **methodOverride** _(function)_ - `methodOverride: (options?: MethodOverrideOptions) => import("@nifrajs/core").IdentityPlugin<never>`
  HTTP method override for clients that can only send `POST`. The middleware rewrites the request before routing, so handlers, validation, and response hooks all see the overridden method.
- **multipartResponse** _(function)_ - `multipartResponse: (parts: Iterable<MultipartPart> | AsyncIterable<MultipartPart>, options?: MultipartResponseOptions) => Response`
  Stream a multipart response without buffering the parts. The part headers and bodies are emitted as supplied; this helper deliberately does not persist, inspect, or serialize payloads.
- **namedCombine** _(function)_ - `namedCombine: (name: string, ...items: readonly Composable[]) => IdentityPlugin`
  Compose middleware/plugins into one idempotent named bundle.
- **negotiateContentType** _(function)_ - `negotiateContentType: (accept: string | null | Headers | Request, offered: readonly string[]) => string | undefined`
  Select the best offered media type for an `Accept` header. The returned string is the original offered value, so parameters such as `profile` are preserved. An absent/empty header accepts the first offer; an explicit `q=0` or no matching offer returns `undefined`.
- **openapi** _(function)_ - `openapi: (options?: OpenApiOptions) => IdentityPlugin`
  Serve an OpenAPI 3.1 document (a structural subset - see {@link buildOpenApiDocument}) at `options.path` (default `/openapi.json`), generated from the app's registered routes. Generation is **lazy + memoized**: it reads `app.routes()` on the first request, by which point every route is registered -…
- **parseAcceptHeader** _(function)_ - `parseAcceptHeader: (value: string | null) => readonly ContentPreference[]`
  Parse an `Accept` header, preserving quality and wildcard specificity.
- **parseByteRange** _(function)_ - `parseByteRange: (value: string | null, size: number) => ByteRangeResult`
  Parse an HTTP `Range: bytes=...` header against a known representation size.
- **pickLanguage** _(function)_ - `pickLanguage: <const L extends readonly string[]>(header: string | null, supported: L, defaultLanguage: L[number]) => LanguageMatch`
  Pick the best supported language for an `Accept-Language` header. Exact tags win, then compatible base-language matches, then `*`, then the configured default.
- **poweredBy** _(function)_ - `poweredBy: (options?: PoweredByOptions) => Middleware`
  Opt-in `X-Powered-By` style header. Nifra does not emit this by default; use it only when you want a public framework/product marker.
- **prettyJson** _(function)_ - `prettyJson: (options?: PrettyJsonOptions) => import("@nifrajs/core").IdentityPlugin<never>`
  Pretty-print JSON responses for debugging and developer-facing APIs. It only touches JSON content, skips encoded responses, caps inspection size, and leaves invalid JSON untouched, as well as a document nested deeply enough that its indented form would outgrow it many times over.
- **problemDetails** _(function)_ - `problemDetails: (options?: ProblemDetailsOptions) => import("@nifrajs/core").IdentityPlugin<never>`
  Opt-in RFC 9457 formatting for Nifra's structured error envelope.
- **rangeResponse** _(function)_ - `rangeResponse: (request: Request, body: string | ArrayBuffer | ArrayBufferView | Uint8Array, options?: RangeResponseOptions) => Response`
  Create a standards-shaped byte representation response with Range, If-Range, and conditional validator handling. The input is already caller-owned memory; this helper does not read or retain external state. Multiple ranges use `multipart/byteranges` and adjacent ranges are coalesced.
- **rateLimit** _(function)_ - `rateLimit: (options: RateLimitOptions) => RateLimiter`
  Rate limiting as a {@link Middleware}. Runs in `onRequest` (before routing, so it also covers 404s); over the limit → `429` + `Retry-After`. Every response carries `RateLimit-Limit/Remaining/Reset` (added in `onResponse`, keyed off the request).
- **rateLimitTiers** _(function)_ - `rateLimitTiers: (options: RateLimitTiersOptions) => RateLimiter`
  Rate limiting in tiers under one app-wide floor, as a single {@link Middleware}. Every request is charged to at most one bucket: the tier owning the longest prefix that is the request's path or an ancestor of it, across every tier's prefixes, else the `floor`, else none when there is no floor. Tier…
- **requestId** _(function)_ - `requestId: (options?: RequestIdOptions) => ContextPlugin<{ requestId: string; }>`
  A {@link defineContextPlugin} plugin that gives every request a stable id: it reuses an inbound `x-request-id` (or generates one), exposes it on the handler context as **`c.requestId`** (typed, threaded by `derive`), and echoes it on EVERY response leaving the app - handler-returned raw `Response`s…
- **responseCache** _(const)_ - `responseCache: (options: CacheOptions) => Middleware`
- **securityHeaders** _(function)_ - `securityHeaders: (options?: SecurityHeadersOptions) => Middleware`
  A safe-by-default set of response security headers, covering errors and 404s too: `X-Content-Type-Options: nosniff`, `X-Frame-Options`, and `Referrer-Policy` always; `Strict-Transport-Security` and `Content-Security-Policy` only when configured (both are environment-/app-specific).
- **timing** _(function)_ - `timing: (options?: TimingOptions) => ContextPlugin<{ timing: TimingControls; }>`
  Adds a `Server-Timing` response header and typed `c.timing` controls for custom metrics. Put request-rewriting middleware (for example `methodOverride`) before `timing()` so timing is attached to the final routed request.
- **trimTrailingSlash** _(function)_ - `trimTrailingSlash: (options?: TrailingSlashOptions) => import("@nifrajs/core").IdentityPlugin<never>`
  Remove trailing slashes from non-root paths. Redirect mode is the production default because it canonicalizes URLs for clients and caches; rewrite mode is available for compatibility migrations.
- **tryVerifyJwt** _(function)_ - `tryVerifyJwt: <C extends JwtClaims = JwtClaims>(token: string, options: VerifyJwtOptions) => Promise<VerifyJwtResult<C>>`
- **verifyCsrfToken** _(function)_ - `verifyCsrfToken: (token: string, secret: CsrfSecret) => Promise<boolean>`
- **verifyJwt** _(function)_ - `verifyJwt: <C extends JwtClaims = JwtClaims>(token: string, options: VerifyJwtOptions) => Promise<VerifiedJwt<C>>`

### `@nifrajs/middleware/context-storage`

- **contextStorage** _(function)_ - `contextStorage: () => Middleware`
  Store the current nifra `Context` in `AsyncLocalStorage` for helpers that run away from the handler argument, e.g. repository/logger functions called deep in the stack.
- **getContext** _(function)_ - `getContext: <C extends Context = Context<string, import("@nifrajs/core").RouteSchema>>() => C`
  Return the current request context, or throw when no context-storage wrapper is active.
- **tryGetContext** _(function)_ - `tryGetContext: <C extends Context = Context<string, import("@nifrajs/core").RouteSchema>>() => C | undefined`
  Return the current request context, or `undefined` outside a context-storage request.

## @nifrajs/mock

- **MockServer** _(interface)_ - `interface MockServer`
- **MockServerOptions** _(interface)_ - `interface MockServerOptions`
- **MockableApp** _(interface)_ - `interface MockableApp`
  App shape - anything with a `routes()` method.
- **MockableRoute** _(interface)_ - `interface MockableRoute`
  Minimal route shape returned by `app.routes()`.
- **UnsupportedMockSchemaError** _(class)_ - `class UnsupportedMockSchemaError`
- **autoReflectJsonSchema** _(function)_ - `autoReflectJsonSchema: (schema: unknown) => JsonSchema | undefined`
  Derive a JSON Schema from a Standard Schema's own converter, or from zod for a zod schema without one; `undefined` for anything else (no converter and not zod, zod not installed, unconvertible schemas). Safe as an always-on default: it can only ever turn an opaque schema inspectable, never change o…
- **createMockServer** _(function)_ - `createMockServer: (app: MockableApp, options?: MockServerOptions | undefined) => MockServer`
  Create a mock server from a Nifra app's route definitions. For each route with a `schema.response`, generates a handler returning fake data that matches the response schema structure. Routes without response schemas return `{}`.
- **explainAutoReflectJsonSchema** _(function)_ - `explainAutoReflectJsonSchema: (schema: unknown) => string | undefined`
  Why {@link autoReflectJsonSchema} could not read a schema: its converter threw or returned nothing, or, for a zod schema without one, zod is not resolvable or is older than 4. `undefined` for a schema it reads, or one it has no way to read.
- **generateMockValue** _(function)_ - `generateMockValue: (schema: unknown, fieldName?: string | undefined, rng?: (() => number) | undefined) => unknown`
  Generate a mock value from a schema object. Inspects JSON Schema properties (`type`, `properties`, `items`, `enum`, `format`) that TypeBox / NifraSchema objects carry directly. Unsupported constraints fail closed with {@link UnsupportedMockSchemaError} rather than returning a known-invalid response.

## @nifrajs/node

### `@nifrajs/node`

- **FetchHandler** _(interface)_ - `interface FetchHandler`
  Anything exposing a Web `fetch` handler - a nifra `app`, for instance.
- **HashedFiles** _(type)_ - `type HashedFiles = Iterable<string> | readonly RegExp[] | ((pathname: string) => boolean)`
  Which files {@link ServeStaticOptions.hashedFiles} names: paths, patterns, or a predicate.
- **NodeServer** _(interface)_ - `interface NodeServer`
- **NodeStopOptions** _(interface)_ - `interface NodeStopOptions`
  How `stop()` winds the server down; the same shape as nifra's Bun `stop()` takes.
- **RequestProtocol** _(type)_ - `type RequestProtocol = "http" | "https"`
- **RequestProtocolOption** _(type)_ - `type RequestProtocolOption = | RequestProtocol | ((request: IncomingMessage) => RequestProtocol)`
- **ServeOptions** _(interface)_ - `interface ServeOptions`
- **ServeStaticOptions** _(interface)_ - `interface ServeStaticOptions`
  One directory `serveStatic()` serves under a URL prefix: the same options on Bun (`@nifrajs/core/serve-static`), `@nifrajs/node` and `@nifrajs/deno`. Each runtime reads the files with its own fastest file API; which request a mount takes, and how it answers, is decided here.
- **serve** _(function)_ - `serve: (app: FetchHandler, options: ServeOptions) => Promise<NodeServer>`
- **serveStatic** _(function)_ - `serveStatic: (mounts: ServeStaticOptions | readonly ServeStaticOptions[]) => (request: Request) => Promise<Response | undefined> | undefined`
  The `static` handler for files on disk: each mount serves a directory under a URL prefix, and the first mount whose prefix (and `files`, when set) takes a GET or HEAD path answers it. Passed to {@link serve}, the mounts run on Node's own request, so a request none of them takes reaches the app on i…

### `@nifrajs/node/transport`

- **HostPolicy** _(interface)_ - `interface HostPolicy`
  The Host and target options `serve()` accepts, resolved once at startup.
- **HostPolicyOptions** _(interface)_ - `interface HostPolicyOptions`
- **NodeServeOutcome** _(type)_ - `type NodeServeOutcome`
- **NodeStopOptions** _(interface)_ - `interface NodeStopOptions`
  How `stop()` winds the server down; the same shape `serve()` takes in `@nifrajs/node`.
- **StaticRequestResolver** _(type)_ - `type StaticRequestResolver = ( method: string, pathname: string, getHeader: (name: string) => string | null, buildRequest: () => Request, authority?: string, ) => NodeServeOutcome | Promise<NodeServeOutcome | undefined>…`
  Resolver built by {@link createStaticResolver} for sibling HTTP adapters supporting `static`.
- **activateAsyncContextFrame** _(const)_ - `activateAsyncContextFrame: () => void`
  Node's async-context bookkeeping flips on lazily; flipping it before listening keeps the tick loop monomorphic.
- **createStaticResolver** _(const)_ - `createStaticResolver: (staticOption: unknown) => StaticRequestResolver`
  Compile a `static` option (`serveStatic(...)` or fallback handler) into a zero-alloc request resolver.
- **enableNodeDirect** _(const)_ - `enableNodeDirect: (app: object) => void`
  Install the app's node-direct hooks (a no-op for a plain `{ fetch }` handler or an already-served app).
- **errorReporterOf** _(const)_ - `errorReporterOf: (app: object) => ((error: unknown) => void) | undefined`
  The app's own error log, when it has one.
- **hostPolicyOf** _(const)_ - `hostPolicyOf: (options: HostPolicyOptions) => HostPolicy`
  Validate and normalize `allowedHosts` / `canonicalHost` / `normalizeTarget`; throws a `TypeError` on a malformed entry.
- **installFastResponse** _(const)_ - `installFastResponse: () => void`
  Swap `globalThis.Response` for the lazy direct-write `DeferringResponse` (`fastResponse: true`).
- **lifecycleOf** _(const)_ - `lifecycleOf: (app: object) => (phase: "stopping" | "stopped") => Promise<void>`
  The app's `onStopping` / `onStop` hooks as one function; a no-op for a plain handler.
- **needsRequestScope** _(const)_ - `needsRequestScope: () => boolean`
  Whether `enterWith()` outlives the scope it ran in, so each request needs its own `AsyncResource`.
- **nodeOutcomeRuntime** _(const)_ - `nodeOutcomeRuntime: object`
  Handed to `app.resolveNodeSource(source, platform, runtime)`; opaque to the transport.
- **resolveRequestHost** _(const)_ - `resolveRequestHost: (host: string | null | undefined, policy: HostPolicy) => string | undefined`
  The authority a request is answered as, or `undefined` to refuse it with 400. `null` means Host repeated.
- **resolveRequestTarget** _(const)_ - `resolveRequestTarget: (target: string, normalizeTarget: boolean) => string`
  The origin-form target the app routes on: absolute-form unwrapped, dot segments resolved when asked.

## @nifrajs/node-engine

- **CompressionOptions** _(interface)_ - `interface CompressionOptions`
  Native HTTP response compression (`zstd`, `br`, `gzip`, `deflate`) negotiated via `Accept-Encoding`.
- **ConnectHandler** _(type)_ - `type ConnectHandler = ( request: Request, socket: Duplex, head: Buffer, ) => undefined | Response | Promise<undefined | Response>`
  Handler invoked for HTTP/1.1 or HTTP/2 `CONNECT` tunnel requests.
- **EngineServer** _(interface)_ - `interface EngineServer`
- **EngineSocket** _(interface)_ - `interface EngineSocket`
  What `ws.raw` is on this transport: the engine keeps no socket object to hand out, so this is the socket's id and what the engine still knows about its handshake.
- **EngineTuning** _(interface)_ - `interface EngineTuning`
  Engine limits and timeouts beyond the first-class options.
- **FetchHandler** _(interface)_ - `interface FetchHandler`
  Anything exposing a Web `fetch` handler - a nifra `app`, for instance.
- **Http2Options** _(interface)_ - `interface Http2Options`
  HTTP/2 settings the server advertises.
- **NodeCompatPair** _(interface)_ - `interface NodeCompatPair`
- **NodeMiddleware** _(type)_ - `type NodeMiddleware = ( req: IncomingMessage, res: ServerResponse, next: (error?: unknown) => void, ) => void`
- **NodeMiddlewareContextLike** _(interface)_ - `interface NodeMiddlewareContextLike`
- **NodeRequestListener** _(type)_ - `type NodeRequestListener = (req: IncomingMessage, res: ServerResponse) => void`
- **NodeStopOptions** _(interface)_ - `interface NodeStopOptions`
  How `stop()` winds the server down; the same shape `serve()` takes in `@nifrajs/node`.
- **PeerCertificateInfo** _(interface)_ - `interface PeerCertificateInfo`
  Parsed mTLS peer certificate information exposed by {@link getPeerCertificate}.
- **ProbeResult** _(interface)_ - `interface ProbeResult`
  Native engine probe result describing loaded platform, transport, and capability flags.
- **ServeOptions** _(interface)_ - `interface ServeOptions`
- **TlsOptions** _(interface)_ - `interface TlsOptions`
  In-process TLS: inline PEM or file names, encrypted key passphrase, mTLS & TLS policy.
- **TlsSniEntry** _(interface)_ - `interface TlsSniEntry`
  Per-hostname certificate entry for TLS Server Name Indication (SNI), matching exact or single-level wildcard (`*.example.com`).
- **WsDeflateOptions** _(interface)_ - `interface WsDeflateOptions`
  RFC 7692 WebSocket `permessage-deflate` negotiation and compression settings.
- **bodyCeiling** _(function)_ - `bodyCeiling: (app: object) => number | undefined`
  The largest `maxBodyBytes` among the app and the apps mounted under it, or `undefined` when none is declared. The engine buffers a body before the app sees it, so a cap below what the app accepts would refuse bodies the app allows, with an empty 413 and no way for the app to answer.
- **createNodeCompat** _(function)_ - `createNodeCompat: (request: Request) => NodeCompatPair`
  Create a genuine Node `IncomingMessage` and `ServerResponse` pair wired to a Web `Request` (and underlying `@nifrajs/node-engine` request metadata when served by `serve()`).
- **fromNodeHandler** _(function)_ - `fromNodeHandler: (handler: NodeRequestListener) => FetchHandler & ((request: Request) => Promise<Response>)`
  Wrap a Node `http.RequestListener` — including an entire Express application (`express()`) — into a Web `FetchHandler` + fetch function that runs directly inside `@nifrajs/node-engine` `serve()`.
- **fromNodeMiddleware** _(function)_ - `fromNodeMiddleware: (...middlewares: readonly NodeMiddleware[]) => (target: Request | NodeMiddlewareContextLike) => Promise<Response | undefined>`
  Run one or more Node/Express-style `(req, res, next)` middlewares inside either a Nifra hook (`app.onRequest(...)` / route handler) or a plain Fetch pipeline. Short-circuits with a `Response` when middleware ends `res`, propagates headers/status to `c.set` when calling `next()`, and rejects when `n…
- **getPeerCertificate** _(function)_ - `getPeerCertificate: (request: Request, detailed?: boolean) => PeerCertificateInfo | null`
  Return the client certificate presented on an mTLS connection for `request`, or `null` when the request did not arrive over TLS with a client certificate.
- **isNativeAvailable** _(function)_ - `isNativeAvailable: () => boolean`
  Whether the native Rust engine addon can be loaded in this process.
- **mayServeSockets** _(function)_ - `mayServeSockets: (app: object) => boolean`
  Whether a handshake could be taken by this app or an app mounted in it. `false` only when that is certain: an app with no socket route and mounts that each say, through the same `wsRuntime` seam `listen()` asks, that nothing in them can take an upgrade. Anything the adapter cannot read counts as ab…
- **payloadCeiling** _(function)_ - `payloadCeiling: (app: object) => number | undefined`
  The largest `wsMaxPayloadBytes` among the app and the apps mounted under it that serve sockets, or `undefined` when none is declared. The engine takes one limit per listener, so it has to admit every mounted app's cap; a route whose app declares less is held to it by the hub. Reads each server's ow…
- **probe** _(function)_ - `probe: () => ProbeResult`
  Probe whether a native addon binary is available on this host and report its transport/capabilities.
- **serve** _(function)_ - `serve: (app: FetchHandler, options: ServeOptions) => Promise<EngineServer>`
- **serveStatic** _(function)_ - `serveStatic: (mounts: ServeStaticOptions | readonly ServeStaticOptions[]) => (request: Request) => Promise<Response | undefined> | undefined`
  The `static` handler for files on disk: each mount serves a directory under a URL prefix, and the first mount whose prefix (and `files`, when set) takes a GET or HEAD path answers it. Passed to {@link serve}, the mounts run on Node's own request, so a request none of them takes reaches the app on i…
- **setResponseTrailers** _(function)_ - `setResponseTrailers: (request: Request, trailers: Readonly<Record<string, string>>) => boolean`
  HTTP/2 only: set the fields the response to `request` ends with, replacing any set before. Call it before the body ends, with the `Request` the engine made (`c.req` in a nifra route), not a copy. `false`, and nothing is set, on HTTP/1.1, once the response is complete, or when a name or value cannot…
- **writeEarlyHints** _(function)_ - `writeEarlyHints: (request: Request, hints: Readonly<Record<string, string | readonly string[]>>) => boolean`
  Send a `103 Early Hints` informational response before the final response for `request`.
- **writeInformational** _(function)_ - `writeInformational: (request: Request, status: number, headers?: Readonly<Record<string, string | readonly string[]>>) => boolean`
  Send an HTTP `1xx` informational response (such as `103 Early Hints`) before the final response is sent for `request`. Supports HTTP/1.1 (including pipelining) and HTTP/2.

## @nifrajs/node-uws

- **FetchHandler** _(interface)_ - `interface FetchHandler`
  Anything exposing a Web `fetch` handler - a nifra `app`, for instance.
- **NodeStopOptions** _(interface)_ - `interface NodeStopOptions`
  How `stop()` winds the server down; the same shape `serve()` takes in `@nifrajs/node`.
- **ServeOptions** _(interface)_ - `interface ServeOptions`
- **UwsServer** _(interface)_ - `interface UwsServer`
- **UwsTlsOptions** _(interface)_ - `interface UwsTlsOptions`
  HTTPS from files, in uWS's own terms: it reads the key and certificate itself, so these are paths rather than the PEM text `@nifrajs/node` takes.
- **serve** _(function)_ - `serve: (app: FetchHandler, options: ServeOptions) => Promise<UwsServer>`

## @nifrajs/otel

### `@nifrajs/otel`

- **ActiveObservation** _(interface)_ - `interface ActiveObservation`
- **AttributeValue** _(type)_ - `type AttributeValue = string | number | boolean`
- **EffectTracingOptions** _(interface)_ - `interface EffectTracingOptions`
- **EffectTracingPlugin** _(interface)_ - `interface EffectTracingPlugin`
- **EndObservation** _(interface)_ - `interface EndObservation`
- **NifraSpan** _(interface)_ - `interface NifraSpan`
  A completed (or in-flight) server span for one request.
- **ObservationAdapter** _(interface)_ - `interface ObservationAdapter`
  Where ended spans go. Implement this to bridge to the OpenTelemetry SDK (map each field onto a real `Span` from a `Tracer`), ship to a collector, or just log. `onStart` is optional (most backends only need the completed span).
- **ObservationClock** _(interface)_ - `interface ObservationClock`
- **ObservationContext** _(interface)_ - `interface ObservationContext`
- **ObservationLifecycle** _(interface)_ - `interface ObservationLifecycle`
- **ObservationLifecycleOptions** _(interface)_ - `interface ObservationLifecycleOptions`
- **ObservationLink** _(interface)_ - `interface ObservationLink`
  A non-parent causal relationship to a span in another trace (the OTel `Link` model).
- **ObservationParent** _(interface)_ - `interface ObservationParent`
- **ObservationScope** _(type)_ - `type ObservationScope = <T>(trace: ObservationContext, run: () => T) => T`
  Runs `run` with a span active in an ambient context (OpenTelemetry's, for one), so code that only sees that context - a pg or undici instrumentation - nests under the span. `otelBridge().scope` from `@nifrajs/otel/sdk-bridge` is one.
- **OtlpExporter** _(interface)_ - `interface OtlpExporter`
- **OtlpExporterOptions** _(interface)_ - `interface OtlpExporterOptions`
- **ParsedTraceparent** _(interface)_ - `interface ParsedTraceparent`
  A parsed inbound `traceparent`.
- **RecordingObservationLifecycle** _(interface)_ - `interface RecordingObservationLifecycle`
  Factory lifecycles can record completed work; custom start-only implementations remain valid.
- **SpanKind** _(type)_ - `type SpanKind = "server" | "client" | "producer" | "consumer" | "internal"`
  The OTel span kind. A span without one is exported as `server`, the kind of the request spans that predate this field.
- **SpanStatus** _(type)_ - `type SpanStatus = "unset" | "ok" | "error"`
  The span model + exporter seam. Attribute names follow OpenTelemetry HTTP semantic conventions (`http.request.method`, `url.path`, `http.response.status_code`, …) so a span maps cleanly onto an OTel `Span` when bridged - but nothing here depends on the OTel SDK. You supply an {@link ObservationAdap…
- **StartObservation** _(interface)_ - `interface StartObservation`
- **TraceContext** _(type)_ - `type TraceContext = ObservationContext`
  The trace context exposed on the handler `c.trace` (typed, threaded via `derive`).
- **TracingOptions** _(interface)_ - `interface TracingOptions`
- **causalitySpanLink** _(function)_ - `causalitySpanLink: (context: CausalityContext) => ObservationLink | undefined`
  Convert the nearest observed causal ancestor into an OTel span link. Returns `undefined` instead of inventing a trace identity when the durable context has no observation anchor.
- **combineObservationAdapters** _(function)_ - `combineObservationAdapters: (adapters: readonly ObservationAdapter[]) => ObservationAdapter`
  Fan out lifecycle notifications to several adapters. Each adapter is isolated: an exception in one sink cannot prevent the remaining sinks from observing the span.
- **consoleSpanExporter** _(function)_ - `consoleSpanExporter: (log?: (line: string) => void) => ObservationAdapter`
  A no-frills exporter that logs each completed span as one structured line. Useful in dev or as a starting point before wiring a real backend.
- **createObservationLifecycle** _(function)_ - `createObservationLifecycle: (options?: ObservationLifecycleOptions) => RecordingObservationLifecycle`
  Creates an independent lifecycle factory. Adapters are always called fail-open.
- **effectTracing** _(function)_ - `effectTracing: (options?: EffectTracingOptions) => EffectTracingPlugin`
  Installs child effect spans on subsequent routes. The observer consumes only the constrained `EffectLifecycleEvent` contract; request/business payloads and error text cannot enter an export.
- **formatTraceparent** _(function)_ - `formatTraceparent: (traceId: string, spanId: string, sampled: boolean) => string`
  Format a `traceparent` header value (version `00`).
- **generateSpanId** _(function)_ - `generateSpanId: () => string`
  A fresh 8-byte (16-hex) span id.
- **generateTraceId** _(function)_ - `generateTraceId: () => string`
  A fresh 16-byte (32-hex) trace id.
- **otlpExporter** _(function)_ - `otlpExporter: (options: OtlpExporterOptions) => OtlpExporter`
- **parseTraceparent** _(function)_ - `parseTraceparent: (header: string | null | undefined) => ParsedTraceparent | null`
  Parse a `traceparent` header, or `null` if it's absent/malformed/version-unknown - per the spec, a bad header means "start a fresh trace", never an error. Only version `00` is accepted.
- **traceHeaders** _(function)_ - `traceHeaders: (trace: TraceContext, causality?: CausalityContext) => { readonly traceparent: string; } & Readonly<Record<string, string>>`
  Spread into an outgoing `fetch`/`ctx.api` call's headers to continue the trace downstream: `fetch(url, { headers: traceHeaders(c.trace) })`.
- **tracing** _(function)_ - `tracing: (options?: TracingOptions) => ContextPlugin<TracingContext>`
  Distributed-tracing plugin. Each request continues the inbound trace (or starts one), opens a server span, and ends it on response with the status + HTTP attributes. Idempotent.

### `@nifrajs/otel/cache`

- **CacheKeyAttribute** _(type)_ - `type CacheKeyAttribute = "prefix" | "none" | ((key: string) => string | undefined)`
  What of a key (or an invalidated tag) a span carries: - `"prefix"` (default): the leading token before the first `:`, exported as `nifra.cache.key_prefix` only when it matches `^[a-z][a-z0-9_-]{0,31}$` - `user:42` gives `user`, a key with no `:` gives nothing; - `"none"`: nothing; - a function: its…
- **CacheTracingEvent** _(interface)_ - `interface CacheTracingEvent`
  The `CacheEvent` of `@nifrajs/cache`, declared structurally so this package does not depend on it.
- **CacheTracingObserver** _(type)_ - `type CacheTracingObserver = (event: CacheTracingEvent) => void`
  Pass as `createCache({ observer })`.
- **CacheTracingOptions** _(interface)_ - `interface CacheTracingOptions`
- **cacheTracing** _(function)_ - `cacheTracing: (options?: CacheTracingOptions) => CacheTracingObserver`
  Spans for cache operations on views bound with `for(context)`. A bound operation becomes a child of the context's trace; an operation on the unbound cache, or under a context with no trace, is not traced. A stale `wrap` that starts a background refresh gets a separate `cache revalidate` span in its…

### `@nifrajs/otel/effects`

- **EffectTracingOptions** _(interface)_ - `interface EffectTracingOptions`
- **EffectTracingPlugin** _(interface)_ - `interface EffectTracingPlugin`
- **effectTracing** _(function)_ - `effectTracing: (options?: EffectTracingOptions) => EffectTracingPlugin`
  Installs child effect spans on subsequent routes. The observer consumes only the constrained `EffectLifecycleEvent` contract; request/business payloads and error text cannot enter an export.

### `@nifrajs/otel/events`

- **EventConsumerContext** _(interface)_ - `interface EventConsumerContext`
  What the wrapped handler receives next to the envelope: the consumer span's trace context.
- **EventTracingOptions** _(interface)_ - `interface EventTracingOptions`
- **TracedEventConsumer** _(type)_ - `type TracedEventConsumer<Value> = ( input: unknown, parent?: ObservationContext, ) => Promise<TracedEventResult<Value>>`
  The traced consumer. `parent` is an ambient trace (`c.trace` in a webhook route), if there is one.
- **TracedEventEnvelope** _(interface)_ - `interface TracedEventEnvelope`
  The envelope fields a consumer span reads. `EventEnvelope` from `@nifrajs/events` has them.
- **TracedEventResult** _(type)_ - `type TracedEventResult<Value> = | { readonly success: true; readonly value: Value } | { readonly success: false; readonly issueCount: number }`
- **TracedEventSource** _(interface)_ - `interface TracedEventSource<Envelope extends TracedEventEnvelope>`
  An event contract or a registry from `@nifrajs/events`, declared structurally: anything whose `parse(input)` never throws and reports success with an envelope, or failure with `issues` (a contract) or a `reason` (a registry).
- **traceEventConsumer** _(function)_ - `traceEventConsumer: <Envelope extends TracedEventEnvelope, Result>(source: TracedEventSource<Envelope>, handler: (envelope: Envelope, context: EventConsumerContext) => Result, options?: EventTracingOptions) => TracedEve…`
  Wrap an event consumer so each envelope is one `process <type>` span (kind consumer), linked to the producer's span through `causalitySpanLink(envelope.causality)`. With a `parent`, the span is that span's child; otherwise it starts its own trace. Attributes: `nifra.event.type`, `nifra.event.versio…

### `@nifrajs/otel/jobs`

- **JobTracingEnqueueInfo** _(interface)_ - `interface JobTracingEnqueueInfo`
  `JobEnqueueInfo` from `@nifrajs/jobs`, declared structurally so this package does not depend on it.
- **JobTracingInstrument** _(interface)_ - `interface JobTracingInstrument`
  Structurally a `QueueInstrument` from `@nifrajs/jobs`: pass it as `createQueue({ instrument })`.
- **JobTracingOptions** _(interface)_ - `interface JobTracingOptions`
- **JobTracingRunInfo** _(interface)_ - `interface JobTracingRunInfo`
  `JobRunInfo` from `@nifrajs/jobs`, declared structurally.
- **jobTracing** _(function)_ - `jobTracing: (options?: JobTracingOptions) => JobTracingInstrument`
  The queue instrument. Span names are `send <job name>` (kind producer) and `process <job name>` (kind consumer), with `messaging.system = "nifra.jobs"`, `messaging.operation.type`/`.name`, `messaging.destination.name` (the job name) and `messaging.message.id`. A process span also carries `nifra.job…

### `@nifrajs/otel/metrics`

- **Counter** _(class)_ - `class Counter`
  A monotonically increasing counter (requests, errors).
- **Gauge** _(class)_ - `class Gauge`
  A value that can go up and down (in-flight requests, queue depth).
- **Histogram** _(class)_ - `class Histogram`
  Latency-style distribution over fixed buckets (seconds). Renders Prometheus cumulative buckets.
- **MetricsOptions** _(interface)_ - `interface MetricsOptions`
- **MetricsRegistry** _(class)_ - `class MetricsRegistry`
  A collection of metrics that renders one Prometheus exposition document.
- **createMetricsRegistry** _(function)_ - `createMetricsRegistry: () => MetricsRegistry`
  Create a standalone registry to register custom app metrics on, shared into `metrics({ registry })`.
- **metrics** _(function)_ - `metrics: (options?: MetricsOptions) => IdentityPlugin`
  Enable RED metrics + a `/metrics` Prometheus endpoint. Records `nifra_http_requests_total`, `nifra_http_request_duration_seconds`, and `nifra_http_requests_in_flight`, labeled by method, matched route template, and status. Apply once (named-plugin dedupe).

### `@nifrajs/otel/sdk-bridge`

- **OtelApi** _(interface)_ - `interface OtelApi`
  The part of `@opentelemetry/api` the bridge uses: pass `import * as api from "@opentelemetry/api"`.
- **OtelBridge** _(interface)_ - `interface OtelBridge`
- **OtelBridgeOptions** _(interface)_ - `interface OtelBridgeOptions`
- **OtelIdGenerator** _(interface)_ - `interface OtelIdGenerator`
  The SDK's `IdGenerator`.
- **OtelSpan** _(interface)_ - `interface OtelSpan`
  The part of an OTel `Span` the bridge uses. Every `Span` from `@opentelemetry/api` has it.
- **OtelSpanContext** _(interface)_ - `interface OtelSpanContext`
  The OTel `SpanContext` shape.
- **OtelTracer** _(interface)_ - `interface OtelTracer`
  The part of an OTel `Tracer` the bridge uses.
- **otelBridge** _(function)_ - `otelBridge: (options: OtelBridgeOptions) => OtelBridge`
  Build the bridge. See {@link OtelBridge} for what each part does.

## @nifrajs/pi

- **PiBackend** _(class)_ - `class PiBackend`
  Spawn Pi in its documented JSONL RPC mode and translate its events into the Nifra protocol.
- **PiBackendOptions** _(interface)_ - `interface PiBackendOptions`

## @nifrajs/prompt

- **Prompt** _(interface)_ - `interface Prompt<Input, Output>`
- **PromptInputError** _(class)_ - `class PromptInputError`
  A failed prompt input - the caller's variables did not satisfy the input schema.
- **PromptMessage** _(interface)_ - `interface PromptMessage`
  One chat message. The union every provider API accepts.
- **PromptOutputError** _(class)_ - `class PromptOutputError`
  The model's reply did not satisfy the output schema (after any heal attempts).
- **PromptRequest** _(interface)_ - `interface PromptRequest`
  Everything a provider adapter needs to execute one prompt call.
- **PromptResponseFormat** _(interface)_ - `interface PromptResponseFormat`
  The structured-output format handed to the provider (OpenAI `json_schema` shape; trivially adaptable to Anthropic tool-input or Gemini `responseSchema`).
- **RunOptions** _(interface)_ - `interface RunOptions`
- **prompt** _(function)_ - `prompt: (instruction: string) => Prompt<undefined, string>`
  Define a type-safe prompt. Chain `.input()` / `.output()` with Standard Schemas, then `.run()` with a provider `complete` fn. Immutable - each chain step returns a new prompt.

## @nifrajs/proxy

### `@nifrajs/proxy`

- **FetchTransportOptions** _(interface)_ - `interface FetchTransportOptions`
  Options for {@link fetchTransport}.
- **NativeProxyTransport** _(type)_ - `type NativeProxyTransport = ( target: URL, request: NativeProxyTransportRequest, ) => Promise<NativeProxyUpstreamResponse>`
- **NativeProxyTransportRequest** _(interface)_ - `interface NativeProxyTransportRequest`
- **NativeProxyUpstreamResponse** _(interface)_ - `interface NativeProxyUpstreamResponse`
- **NodeNativeProxyRequest** _(interface)_ - `interface NodeNativeProxyRequest`
  Structural request view used only by the Node-native mount seam. The raw body stays the IncomingMessage; no Web Request, Headers, or Web stream is created before the transport sees it.
- **NodeNativeProxyResponse** _(interface)_ - `interface NodeNativeProxyResponse`
  Structural response view used by the Node-native mount seam.
- **ProxyContext** _(interface)_ - `interface ProxyContext`
  Structural slice of a nifra `Context` the proxy reads - a plain `Request` works too.
- **ProxyHandler** _(type)_ - `type ProxyHandler = (input: Request | ProxyContext) => Promise<Response>`
  Forward a request (or a nifra context) to the configured upstream.
- **ProxyOptions** _(interface)_ - `interface ProxyOptions`
- **ProxyTransport** _(type)_ - `type ProxyTransport = ( target: URL, request: ProxyUpstreamRequest, ) => Promise<ProxyUpstreamResponse>`
  How the forwarded request reaches the upstream. Defaults to the undici transport on Node when `undici` is installed (substantially faster there), and to `fetch` everywhere else.
- **ProxyUpstreamRequest** _(interface)_ - `interface ProxyUpstreamRequest`
  The forwarded request, after hygiene, as handed to a {@link ProxyTransport}.
- **ProxyUpstreamResponse** _(interface)_ - `interface ProxyUpstreamResponse`
  What a {@link ProxyTransport} returns. Header hygiene on the way back is the proxy's job.
- **createProxy** _(function)_ - `createProxy: (options: ProxyOptions) => ProxyHandler`
  Create a proxy handler bound to one upstream origin.
- **fetchTransport** _(function)_ - `fetchTransport: (options?: FetchTransportOptions) => ProxyTransport`
  Create the portable `fetch`-backed {@link ProxyTransport} - the default off Node, and the fallback everywhere the undici transport cannot be used. `redirect: "manual"` is not a preference: following an upstream redirect would let the upstream choose the proxy's next destination, so it is pinned her…

### `@nifrajs/proxy/undici`

- **UndiciTransportOptions** _(interface)_ - `interface UndiciTransportOptions`
- **undiciTransport** _(function)_ - `undiciTransport: (options?: UndiciTransportOptions) => ProxyTransport`
  Create an undici-backed {@link ProxyTransport}.

## @nifrajs/runner

- **AppLike** _(interface)_ - `interface AppLike`
  Anything with a Web-standard fetch handler - a nifra app, or any `(Request) => Response`. Declared structurally so this package has zero dependency on `@nifrajs/core`.
- **RequestSpec** _(interface)_ - `interface RequestSpec`
  One request to drive through the app.
- **RunOptions** _(interface)_ - `interface RunOptions`
- **RunResult** _(interface)_ - `interface RunResult`
  The captured outcome of one request.
- **runApp** _(function)_ - `runApp: (app: AppLike, requests: readonly RequestSpec[], options?: RunOptions) => Promise<RunResult[]>`
  Run a batch of requests through the app, in order, and return a result per request. Never throws: an app crash on any request is captured as that result's `error` and the run continues.
- **runRequest** _(function)_ - `runRequest: (app: AppLike, spec: RequestSpec, options?: RunOptions) => Promise<RunResult>`
  Drive a single request through the app, capturing the outcome (never throws - a thrown app error becomes `result.error`).

## @nifrajs/schema

### `@nifrajs/schema`

- **DeferredValue** _(interface)_ - `interface DeferredValue<T>`
  A value `defer()` from `@nifrajs/web` marked to stream in after the page shell.
- **ImportOpenAPIOptions** _(interface)_ - `interface ImportOpenAPIOptions`
- **ImportedApiInventory** _(interface)_ - `interface ImportedApiInventory`
- **ImportedRoute** _(interface)_ - `interface ImportedRoute`
- **ImportedRouteQuery** _(interface)_ - `interface ImportedRouteQuery`
- **JsonValue** _(type)_ - `type JsonValue = | string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue }`
  Any value that survives `JSON.stringify` and `JSON.parse` unchanged.
- **NifraSchema** _(type)_ - `type NifraSchema<T extends TSchema = TSchema> = StandardSchemaV1<Static<T>, Static<T>> & { readonly jsonSchema: T }`
  A `t` schema. It is a Standard Schema (so any nifra route validates it with no special-casing) whose raw TypeBox definition stays reachable as `jsonSchema` - and because a TypeBox schema *is* a JSON Schema, that field is exactly what lets `toOpenAPI` emit a real request/response schema for the rout…
- **OpenAPIDocument** _(interface)_ - `interface OpenAPIDocument`
- **OpenAPIImportError** _(class)_ - `class OpenAPIImportError`
- **OpenAPIInfo** _(interface)_ - `interface OpenAPIInfo`
  OpenAPI 3.1 generation. We model a practical slice of the spec - enough to feed Swagger UI / codegen and to validate structurally: paths, parameters, request bodies, responses (incl. non-200 and non-JSON), tags, security, servers, and `$ref` reuse via `components.schemas`.
- **OpenAPIVersion** _(type)_ - `type OpenAPIVersion = "3.1.0" | "3.2.0"`
- **OpenApiInventoryDrift** _(interface)_ - `interface OpenApiInventoryDrift`
- **Page** _(interface)_ - `interface Page<Item>`
  A cursor-pagination page - matches the shape of `t.paginated(item)`.
- **decodeCursor** _(function)_ - `decodeCursor: <T = unknown>(cursor: string | null | undefined) => T | undefined`
  Decode a cursor back to its value. Returns `undefined` for a null/empty/malformed cursor - treat that as "start from the beginning" rather than erroring on a client-supplied string.
- **diffOpenApiInventory** _(function)_ - `diffOpenApiInventory: (expected: ImportedApiInventory, actual: ImportedApiInventory) => readonly OpenApiInventoryDrift[]`
  Compare two inventories. Empty means the export/import cycle preserved the route table.
- **encodeCursor** _(function)_ - `encodeCursor: (value: unknown) => string`
  Encode any JSON-serializable value (e.g. the last row's sort key) into an opaque cursor string.
- **fromTypeBox** _(function)_ - `fromTypeBox: <T extends TSchema>(schema: T, options?: { readonly coerce?: boolean; }) => NifraSchema<T>`
  Wrap a TypeBox schema as a `NifraSchema`.
- **importOpenAPI** _(function)_ - `importOpenAPI: (document: unknown, options?: ImportOpenAPIOptions) => ImportedApiInventory`
  Parse an OpenAPI 3.0, 3.1 or 3.2 document into a canonical route inventory. Throws on invalid input.
- **paginate** _(function)_ - `paginate: <Row>(rows: readonly Row[], limit: number, cursorOf: (row: Row) => unknown) => Page<Row>`
  Build a page from rows you fetched with `limit + 1`. If the extra row came back there are more pages: drop it and emit a `nextCursor` from the last KEPT row via `cursorOf`; otherwise `nextCursor` is `null`.
- **registerFormat** _(function)_ - `registerFormat: (name: string, validate: (value: string) => boolean) => void`
  Register (or override) a string format usable as `t.string({ format: name })`.
- **t** _(const)_ - `t: { readonly string: (options?: StringOptions) => NifraSchema<import("@sinclair/typebox").TString>; readonly number: (options?: NumberOptions) => NifraSchema<import("@sinclair/typebox").TNumber>; readonly integer: (opt…`
  The built-in schema builder. Each constructor returns a `NifraSchema` - a Standard Schema whose validated output type flows into `c.body`/`c.query`, and whose `jsonSchema` powers `toOpenAPI`. Options (min/max, length, pattern, …) pass straight through to TypeBox and so become JSON Schema constraint…
- **toOpenAPI** _(function)_ - `toOpenAPI: (input: ContractShape | Server | OpenAPIRouteSource, options?: ToOpenAPIOptions) => OpenAPIDocument`
  Generate an OpenAPI 3.1 document from a contract or a running app. See the module doc for the detail model.
- **toOpenAPIFromEvidence** _(function)_ - `toOpenAPIFromEvidence: (evidence: ProjectEvidenceSnapshot, options?: Omit<ToOpenAPIOptions, "evidence">) => OpenAPIDocument`
  Generate OpenAPI from an existing canonical project-evidence snapshot without loading a server.

### `@nifrajs/schema/compile`

- **CompileSchemaOptions** _(interface)_ - `interface CompileSchemaOptions`
- **compileSchema** _(function)_ - `compileSchema: <T extends TSchema>(schema: NifraSchema<T>, options: CompileSchemaOptions) => string`
  Generate a typed module with static validation code. Run at build time, then import its export at runtime.

### `@nifrajs/schema/form`

- **FileOptions** _(interface)_ - `interface FileOptions`
- **FormOptions** _(interface)_ - `interface FormOptions`
  The multipart limits (`maxFields`, `maxFiles`, `maxFieldBytes`, `maxFileBytes`) bound what the body may carry before any of it is validated; a request over one is answered `413`.
- **t** _(const)_ - `t: { file: (options?: FileOptions) => NifraSchema<TUnsafe<File>>; form: <P extends Props>(props: P, options?: FormOptions) => NifraSchema<FormShape<P>>; string: (options?: import("@sinclair/typebox").StringOptions) => N…`
  `t` from `@nifrajs/schema`, plus the two constructors a `multipart/form-data` body needs.

### `@nifrajs/schema/openapi`

- **OpenAPIDocument** _(interface)_ - `interface OpenAPIDocument`
- **OpenAPIInfo** _(interface)_ - `interface OpenAPIInfo`
  OpenAPI 3.1 generation. We model a practical slice of the spec - enough to feed Swagger UI / codegen and to validate structurally: paths, parameters, request bodies, responses (incl. non-200 and non-JSON), tags, security, servers, and `$ref` reuse via `components.schemas`.
- **OpenAPIRouteSource** _(interface)_ - `interface OpenAPIRouteSource`
  Minimal structural route source accepted by {@link toOpenAPI} alongside a live {@link Server}.
- **OpenAPIServer** _(interface)_ - `interface OpenAPIServer`
- **OpenAPITag** _(interface)_ - `interface OpenAPITag`
- **OpenAPIVersion** _(type)_ - `type OpenAPIVersion = "3.1.0" | "3.2.0"`
- **SecurityRequirement** _(type)_ - `type SecurityRequirement = Readonly<Record<string, readonly string[]>>`
  A document-wide / per-operation security requirement: scheme name → required scopes.
- **ToOpenAPIOptions** _(interface)_ - `interface ToOpenAPIOptions`
- **toOpenAPI** _(function)_ - `toOpenAPI: (input: ContractShape | Server | OpenAPIRouteSource, options?: ToOpenAPIOptions) => OpenAPIDocument`
  Generate an OpenAPI 3.1 document from a contract or a running app. See the module doc for the detail model.
- **toOpenAPIFromEvidence** _(function)_ - `toOpenAPIFromEvidence: (evidence: ProjectEvidenceSnapshot, options?: Omit<ToOpenAPIOptions, "evidence">) => OpenAPIDocument`
  Generate OpenAPI from an existing canonical project-evidence snapshot without loading a server.

### `@nifrajs/schema/precompiled`

- **Kind** _(const)_ - `Kind: typeof Kind`
  Symbol key applied to types
- **OptionalKind** _(const)_ - `OptionalKind: typeof OptionalKind`
  Symbol key applied to optional types
- **ReadonlyKind** _(const)_ - `ReadonlyKind: typeof ReadonlyKind`
  Symbol key applied to readonly types
- **compiledFormat** _(function)_ - `compiledFormat: (name: string, value: string) => boolean`
  The format callback used by generated validators; custom formats retain their registry semantics.
- **compiledHash** _(function)_ - `compiledHash: (value: unknown) => bigint`
  Creates a FNV1A-64 non cryptographic hash of the given value
- **fromPrecompiled** _(function)_ - `fromPrecompiled: <T extends TSchema>(schema: T, check: (value: unknown) => boolean) => StandardSchemaV1<Static<T>, Static<T>> & { readonly jsonSchema: T; }`
  Wrap a build-generated checker without shipping a schema builder or dynamic compiler.

## @nifrajs/storage

- **BeaconingStorageAdapter** _(type)_ - `type BeaconingStorageAdapter<A extends StorageAdapter = StorageAdapter> = A & { for(context: object): A }`
  A storage adapter that can be bound to a request context.
- **CapabilityBeacon** _(type)_ - `type CapabilityBeacon = (context: object, capability: string) => void`
  `useCapability` from `@nifrajs/core/capabilities`, taken as a parameter rather than imported so this package keeps its zero dependencies.
- **FileStorage** _(class)_ - `class FileStorage`
- **GcsStorage** _(class)_ - `class GcsStorage`
- **GcsStorageOptions** _(interface)_ - `interface GcsStorageOptions`
- **ListOptions** _(interface)_ - `interface ListOptions`
- **MemoryStorage** _(class)_ - `class MemoryStorage`
- **MovableStorageAdapter** _(interface)_ - `interface MovableStorageAdapter`
  Optional server-side copy/move capability.
- **PagedStorageAdapter** _(interface)_ - `interface PagedStorageAdapter`
  Optional cursor-listing capability. Kept out of {@link StorageAdapter} for simple stores.
- **PresignableStorageAdapter** _(interface)_ - `interface PresignableStorageAdapter`
  Optional provider-side URL-signing capability. Asset sensitivity and TTL policy stay with callers.
- **PutOptions** _(interface)_ - `interface PutOptions`
- **R2BucketLike** _(interface)_ - `interface R2BucketLike`
  The slice of the R2 bucket binding this adapter calls. `env.<BUCKET>` satisfies it.
- **R2ObjectLike** _(interface)_ - `interface R2ObjectLike`
  The slice of R2's object metadata this adapter reads.
- **R2Storage** _(class)_ - `class R2Storage`
- **S3Storage** _(class)_ - `class S3Storage`
- **S3StorageOptions** _(interface)_ - `interface S3StorageOptions`
- **StorageAdapter** _(interface)_ - `interface StorageAdapter`
  A blob store keyed by string. Keys are POSIX-ish paths (`avatars/u1.png`); every adapter rejects unsafe keys (absolute, `..` traversal, NUL, backslash) so a key valid in one adapter is valid in all. All methods are async.
- **StorageAdapterConformanceError** _(class)_ - `class StorageAdapterConformanceError`
  A failed invariant reported by {@link assertStorageAdapterConformance}.
- **StorageAdapterConformanceOptions** _(interface)_ - `interface StorageAdapterConformanceOptions`
  Construction and cleanup hooks for {@link assertStorageAdapterConformance}.
- **StorageBeaconOptions** _(interface)_ - `interface StorageBeaconOptions`
- **StorageCapabilities** _(interface)_ - `interface StorageCapabilities`
  Tokens the wrapper announces. Defaults: `storage.read` and `storage.write`.
- **StorageData** _(type)_ - `type StorageData = Uint8Array | ArrayBuffer | string`
  Accepted `put` payloads - normalized to bytes by each adapter.
- **StorageKeyError** _(class)_ - `class StorageKeyError`
  Storage-key safety. A key is a POSIX-ish relative path (`avatars/u1.png`); we reject anything that could escape a `FileStorage` root or otherwise misbehave - absolute paths, `..` traversal, NUL bytes, backslashes (Windows traversal), and empty or `.` segments (aliases on a file system). Enforced by…
- **StorageListPage** _(interface)_ - `interface StorageListPage`
  One page of keys from stores that expose cursor-based listing.
- **StorageListPageOptions** _(interface)_ - `interface StorageListPageOptions`
  Cursor-aware listing options. `cursor` is adapter-owned and must be treated as opaque.
- **StorageObject** _(interface)_ - `interface StorageObject`
  An object read back from storage. `body` is buffered (not streamed) - fine for typical uploads.
- **StorageObjectMetadata** _(interface)_ - `interface StorageObjectMetadata`
  Metadata for a stored object, without buffering its bytes.
- **StoragePresignOperation** _(type)_ - `type StoragePresignOperation = "get" | "put"`
  Operation represented by a presigned storage URL.
- **StoragePresignOptions** _(interface)_ - `interface StoragePresignOptions`
  Mechanical constraints applied while minting a presigned URL.
- **StoragePresignedUrl** _(interface)_ - `interface StoragePresignedUrl`
  A provider-minted URL and its known expiry.
- **StorageStreamObject** _(interface)_ - `interface StorageStreamObject`
  A streamed object read back from storage without buffering the full payload in memory.
- **StreamableStorageAdapter** _(interface)_ - `interface StreamableStorageAdapter`
  Optional streaming and metadata-only capability for large objects without full-body buffering.
- **assertSafeKey** _(function)_ - `assertSafeKey: (key: string) => void`
  Throw {@link StorageKeyError} unless `key` is a safe relative storage key.
- **assertStorageAdapterConformance** _(function)_ - `assertStorageAdapterConformance: (options: StorageAdapterConformanceOptions) => Promise<void>`
  Execute the observable {@link StorageAdapter} contract without depending on a test runner.
- **toBytes** _(function)_ - `toBytes: (data: StorageData) => Uint8Array`
  Normalize any accepted payload to bytes.
- **withCapabilityBeacon** _(function)_ - `withCapabilityBeacon: <A extends StorageAdapter>(adapter: A, options: StorageBeaconOptions) => BeaconingStorageAdapter<A>`
  Wrap an adapter so `for(context)` announces each operation's capability.

## @nifrajs/testing

### `@nifrajs/testing`

- **AdapterCertificationError** _(class)_ - `class AdapterCertificationError`
- **AdapterCertificationProfile** _(interface)_ - `interface AdapterCertificationProfile<Adapter>`
- **AdapterCertificationReport** _(interface)_ - `interface AdapterCertificationReport`
- **AdversarialContractError** _(class)_ - `class AdversarialContractError`
- **AdversarialContractOptions** _(interface)_ - `interface AdversarialContractOptions`
- **AdversarialContractReport** _(interface)_ - `interface AdversarialContractReport`
- **AdversarialContractResult** _(interface)_ - `interface AdversarialContractResult`
- **AgentEvalCase** _(interface)_ - `interface AgentEvalCase`
  One eval case. `evaluate` is a deterministic producer of rubric verdicts - evidence, not a run.
- **AgentEvalComponentEvidence** _(interface)_ - `interface AgentEvalComponentEvidence`
- **AgentEvalCompositionOptions** _(interface)_ - `interface AgentEvalCompositionOptions`
- **AgentEvalCompositionReport** _(interface)_ - `interface AgentEvalCompositionReport`
- **AgentEvalRegressionError** _(class)_ - `class AgentEvalRegressionError`
  Thrown by {@link assertAgentEvalBaseline} when a comparison contains a failing code.
- **AgentEvalReport** _(interface)_ - `interface AgentEvalReport`
- **AgentEvalSuite** _(interface)_ - `interface AgentEvalSuite`
- **AgentEvalSuiteSpec** _(interface)_ - `interface AgentEvalSuiteSpec`
- **AgentFailureMatrixCase** _(interface)_ - `interface AgentFailureMatrixCase`
- **AgentFailureMatrixError** _(class)_ - `class AgentFailureMatrixError`
- **AgentFailureMatrixKind** _(type)_ - `type AgentFailureMatrixKind = | "model" | "tool" | "approval" | "cancellation" | "lease" | "cursor" | "registry" | "deployment"`
  Fault boundaries covered by the public deterministic matrix.
- **AgentFailureMatrixOptions** _(interface)_ - `interface AgentFailureMatrixOptions`
- **AgentFailureMatrixReport** _(interface)_ - `interface AgentFailureMatrixReport`
- **AppLike** _(interface)_ - `interface AppLike`
  The minimal shape a nifra `server()` app satisfies - its own `fetch`.
- **BaselineComparison** _(interface)_ - `interface BaselineComparison`
- **BaselineOptions** _(interface)_ - `interface BaselineOptions`
- **CaptureIncidentOptions** _(interface)_ - `interface CaptureIncidentOptions`
- **CapturedRequest** _(interface)_ - `interface CapturedRequest`
- **CapturedRequestInput** _(interface)_ - `interface CapturedRequestInput`
- **CaseComparison** _(interface)_ - `interface CaseComparison`
- **CaseResult** _(interface)_ - `interface CaseResult`
- **CertifiableCacheEntry** _(interface)_ - `interface CertifiableCacheEntry`
- **CertifiableCacheStore** _(interface)_ - `interface CertifiableCacheStore`
- **CertifiableDeploymentAdapter** _(interface)_ - `interface CertifiableDeploymentAdapter`
- **CertifiableDescriptorAdapter** _(interface)_ - `interface CertifiableDescriptorAdapter`
  The test-only surface a descriptor adapter exposes for certification. `describe` yields the adapter's representative descriptor; `describeDrift` yields a descriptor with the SAME identity (kind and name) but a DIFFERENT schema digest, so the drift check can prove the adapter's identity is stable ac…
- **CertifiableDomainEvent** _(interface)_ - `interface CertifiableDomainEvent`
- **CertifiableEventDeliveryAdapter** _(interface)_ - `interface CertifiableEventDeliveryAdapter`
- **CertifiableEventRecord** _(interface)_ - `interface CertifiableEventRecord`
- **CertifiableJobStore** _(interface)_ - `interface CertifiableJobStore`
- **CertifiableModelGateway** _(interface)_ - `interface CertifiableModelGateway`
- **CertifiableRuntimeAdapter** _(interface)_ - `interface CertifiableRuntimeAdapter`
- **CertifiableRuntimeServer** _(interface)_ - `interface CertifiableRuntimeServer`
- **CertifiableStorageAdapter** _(interface)_ - `interface CertifiableStorageAdapter`
- **CertificationCapabilityEvidence** _(interface)_ - `interface CertificationCapabilityEvidence`
- **CertificationCheck** _(interface)_ - `interface CertificationCheck<Adapter>`
- **CertificationCheckEvidence** _(interface)_ - `interface CertificationCheckEvidence`
- **CertificationTarget** _(interface)_ - `interface CertificationTarget`
  Portable identity for the artifact, runtime, and witness that produced one check result.
- **ComparisonCode** _(type)_ - `type ComparisonCode = | "equal" | "improved" | "tolerated" | "regressed" | "missing" | "added" | "incomparable"`
- **ContractAuthContext** _(type)_ - `type ContractAuthContext = "authenticated" | "unauthenticated"`
  Specify the credentials available to a contract case.
- **ContractCaseContext** _(interface)_ - `interface ContractCaseContext`
  Stable context passed to request/rejection hooks. It contains no request payloads or secrets.
- **ContractCaseKind** _(type)_ - `type ContractCaseKind = "input-rejection" | "response-conformance"`
  Distinguish rejected input from response conformance checks.
- **ContractCoverageGap** _(interface)_ - `interface ContractCoverageGap`
- **ContractCoverageGapCode** _(type)_ - `type ContractCoverageGapCode`
- **ContractExpectedResponse** _(interface)_ - `interface ContractExpectedResponse`
  Describe the expected response to a contract probe.
- **ContractLabHandler** _(interface)_ - `interface ContractLabHandler`
- **ContractLabRuntimeAdapter** _(interface)_ - `interface ContractLabRuntimeAdapter`
- **ContractLabServer** _(interface)_ - `interface ContractLabServer`
- **ContractLabWitness** _(interface)_ - `interface ContractLabWitness`
- **ContractReplay** _(interface)_ - `interface ContractReplay`
- **ContractRuntime** _(interface)_ - `interface ContractRuntime`
  A runtime target for the same generated contract cases (for example Bun, Node, and Workers).
- **ContractTarget** _(type)_ - `type ContractTarget = "headers" | "cookies" | "params" | "body" | "query" | "response"`
  Identify the part of a request exercised by a case.
- **ContractTestApp** _(interface)_ - `interface ContractTestApp`
  Anything that exposes reflected routes and a Web-standard in-process fetch handler.
- **ContractWitness** _(interface)_ - `interface ContractWitness`
  A known-good request. Missing body/query values are synthesized from inspectable JSON Schema.
- **CookieJar** _(interface)_ - `interface CookieJar`
  A tiny cookie jar for in-process tests - parses `Set-Cookie` off responses and emits a `Cookie` request header, so a login → authenticated-request flow works without threading headers by hand. It honours removal (`Max-Age` of zero or less, or a past `Expires`) so logout clears the cookie; other att…
- **CreateTrajectoryTranscriptOptions** _(interface)_ - `interface CreateTrajectoryTranscriptOptions`
- **DataAdapterConformanceError** _(class)_ - `class DataAdapterConformanceError`
- **DataAdapterConformanceReport** _(interface)_ - `interface DataAdapterConformanceReport`
- **DataAdapterConformanceTarget** _(interface)_ - `interface DataAdapterConformanceTarget<Adapter, Row, Snapshot, Cursor = string>`
- **DataConformanceCheck** _(type)_ - `type DataConformanceCheck = | "rls-isolation" | "transaction-rollback" | "cancellation" | "pagination" | "backup-restore" | "multi-instance"`
- **DataConformanceFailure** _(interface)_ - `interface DataConformanceFailure`
- **DataConformancePage** _(interface)_ - `interface DataConformancePage<Row, Cursor = string>`
- **DataConformanceScope** _(interface)_ - `interface DataConformanceScope`
  Behavioral conformance checks for durable data adapters.
- **DataConformanceTransaction** _(interface)_ - `interface DataConformanceTransaction<Row>`
- **EffectLedger** _(type)_ - `type EffectLedger = SealedEffectLedger`
- **FailureDirective** _(type)_ - `type FailureDirective`
- **FailureEvidence** _(interface)_ - `interface FailureEvidence`
- **FailureInjectedError** _(class)_ - `class FailureInjectedError`
- **FailureKind** _(type)_ - `type FailureKind = | "crash" | "duplicate-delivery" | "reorder-events" | "delay" | "expire-budget" | "lose-provider-reply" | "contend-checkpoint"`
  Deterministic durable-failure laboratory.
- **FailureLab** _(interface)_ - `interface FailureLab`
- **FailureLabOptions** _(interface)_ - `interface FailureLabOptions`
- **FailureReplay** _(interface)_ - `interface FailureReplay`
- **FailureScenario** _(interface)_ - `interface FailureScenario<Output>`
- **FailureScenarioReport** _(interface)_ - `interface FailureScenarioReport`
- **FaultProfile** _(interface)_ - `interface FaultProfile`
  A named adapter profile composed from the deterministic failure laboratory.
- **FaultProfileFault** _(interface)_ - `interface FaultProfileFault`
- **FaultProfileFaultKind** _(type)_ - `type FaultProfileFaultKind = | "tool-error" | "malformed-model-output" | "budget-pressure" | "approval-denial" | "cancellation"`
- **FaultProfileReport** _(interface)_ - `interface FaultProfileReport`
- **FaultProfileScenario** _(interface)_ - `interface FaultProfileScenario`
- **FaultProfileScenarioReport** _(interface)_ - `interface FaultProfileScenarioReport`
- **GenerateRegressionTestOptions** _(interface)_ - `interface GenerateRegressionTestOptions`
- **IdempotencyDivergence** _(interface)_ - `interface IdempotencyDivergence`
- **IdempotencyProof** _(interface)_ - `interface IdempotencyProof`
- **IncidentCapsule** _(interface)_ - `interface IncidentCapsule`
- **IncidentReplayError** _(class)_ - `class IncidentReplayError`
- **IncidentReplayResult** _(interface)_ - `interface IncidentReplayResult`
- **PREDICTION_LAB_SEED** _(const)_ - `PREDICTION_LAB_SEED: 1347568964`
- **PredictionLabContext** _(interface)_ - `interface PredictionLabContext`
- **PredictionLabOptions** _(interface)_ - `interface PredictionLabOptions`
- **PredictionLabReplay** _(interface)_ - `interface PredictionLabReplay`
- **PredictionLabReport** _(interface)_ - `interface PredictionLabReport`
- **PredictionLabResult** _(interface)_ - `interface PredictionLabResult`
- **PredictionLabTarget** _(type)_ - `type PredictionLabTarget = "prediction" | "projection"`
- **ReplayIncidentOptions** _(interface)_ - `interface ReplayIncidentOptions`
- **ReplayTrajectoryOptions** _(interface)_ - `interface ReplayTrajectoryOptions`
- **RubricShape** _(interface)_ - `interface RubricShape`
  The frozen shape of a rubric, embedded so a baseline comparison is self-contained.
- **RubricSpec** _(interface)_ - `interface RubricSpec`
  A closed rubric contract. Outcomes are ordered worst -> best; the index is the outcome rank.
- **RubricVerdict** _(interface)_ - `interface RubricVerdict`
  One rubric's verdict on one case. Numbers and codes only; no free-form text field exists.
- **RunFaultProfileOptions** _(interface)_ - `interface RunFaultProfileOptions`
- **ScoreTolerance** _(interface)_ - `interface ScoreTolerance`
  Explicit tolerance for a score regression. `rubricId` omitted applies to every rubric.
- **TestSession** _(interface)_ - `interface TestSession<App>`
- **TestSessionOptions** _(interface)_ - `interface TestSessionOptions`
- **TrajectoryInvariantId** _(type)_ - `type TrajectoryInvariantId = | "ledger-evidence" | "capability-admission" | "budget-monotonic" | "bounded-stop" | "resumable-suspension"`
- **TrajectoryInvariantOptions** _(interface)_ - `interface TrajectoryInvariantOptions`
- **TrajectoryInvariantResult** _(interface)_ - `interface TrajectoryInvariantResult`
- **TrajectoryReplayResult** _(interface)_ - `interface TrajectoryReplayResult<Output>`
- **TrajectoryRun** _(interface)_ - `interface TrajectoryRun<Output>`
- **TrajectoryTranscript** _(interface)_ - `interface TrajectoryTranscript`
- **assertAdapterCertification** _(function)_ - `assertAdapterCertification: (report: AdapterCertificationReport) => void`
- **assertAdversarialContract** _(function)_ - `assertAdversarialContract: (app: ContractTestApp, options?: AdversarialContractOptions) => Promise<AdversarialContractReport>`
  Run the contract laboratory and throw an {@link AdversarialContractError} unless it is fully green.
- **assertAgentEval** _(function)_ - `assertAgentEval: (report: AgentEvalCompositionReport) => void`
- **assertAgentEvalBaseline** _(function)_ - `assertAgentEvalBaseline: (baseline: AgentEvalReport, current: AgentEvalReport, options?: BaselineOptions) => Promise<BaselineComparison>`
  Assert no failing comparison. Throws {@link AgentEvalRegressionError} with the stable ids.
- **assertAgentFailureMatrix** _(function)_ - `assertAgentFailureMatrix: (report: AgentFailureMatrixReport) => void`
- **assertDataAdapterConformance** _(function)_ - `assertDataAdapterConformance: <Adapter, Row, Snapshot, Cursor = string>(target: DataAdapterConformanceTarget<Adapter, Row, Snapshot, Cursor>, options?: Parameters<typeof runDataAdapterConformance<Adapter, Row, Snapshot,…`
- **assertIncidentReplays** _(function)_ - `assertIncidentReplays: (app: AppLike, capsule: IncidentCapsule, options?: ReplayIncidentOptions) => Promise<void>`
  Assert a captured incident still reproduces against the current app. Throws {@link IncidentReplayError}.
- **assertPredictionLab** _(function)_ - `assertPredictionLab: (options?: PredictionLabOptions) => Promise<PredictionLabReport>`
  Run the lab and throw a joined error on failure - the `assertAdversarialContract` shape.
- **assertTrajectoryInvariants** _(function)_ - `assertTrajectoryInvariants: (result: AgentRunResult<unknown>, options?: TrajectoryInvariantOptions) => void`
- **cacheStoreCertificationProfile** _(function)_ - `cacheStoreCertificationProfile: (options?: { readonly fencing?: boolean; }) => AdapterCertificationProfile<CertifiableCacheStore>`
  The cache-store profile. `fencing: true` adds the optional `fenced-write` capability: `setIfFence` refuses a write after an invalidation of its tag, a delete or set of its key, or a clear since its `fence`, and accepts one after an unrelated change. A store several caches share needs it, or a load …
- **captureIncident** _(function)_ - `captureIncident: (request: Request | CapturedRequestInput, response: Response | { status: number; body?: unknown; }, options?: CaptureIncidentOptions) => Promise<IncidentCapsule>`
  Build a capsule from a real `Request`+`Response`, or from plain captured fields.
- **certifyAdapter** _(function)_ - `certifyAdapter: <Adapter>(options: { readonly profile: AdapterCertificationProfile<Adapter>; readonly adapterId: string; readonly target?: CertificationTarget; readonly createAdapter: () => Adapter | Promise<Adapter>; r…`
- **checkTrajectoryInvariants** _(function)_ - `checkTrajectoryInvariants: (result: AgentRunResult<unknown>, options?: TrajectoryInvariantOptions) => readonly TrajectoryInvariantResult[]`
- **compareAgentEvalBaseline** _(function)_ - `compareAgentEvalBaseline: (baseline: AgentEvalReport, current: AgentEvalReport, options?: BaselineOptions) => Promise<BaselineComparison>`
  Compare a fresh report against a baseline report. Every (case, rubric) gets a stable id.
- **contractLabWitnesses** _(const)_ - `contractLabWitnesses: readonly ContractLabWitness[]`
  The shared cross-runtime wire contract. Keep this list small and stable: it is evidence, not a load test.
- **cookieJar** _(function)_ - `cookieJar: () => CookieJar`
  Create an empty cookie jar.
- **createFailureLab** _(function)_ - `createFailureLab: (options: FailureLabOptions) => FailureLab`
  Build one isolated deterministic controller. Construct a fresh lab for every replay.
- **createReferenceContractLabHandler** _(function)_ - `createReferenceContractLabHandler: () => ContractLabHandler`
  A reference Web handler for adapter-only suites. Core and edge suites use their real routers instead.
- **createTrajectoryTranscript** _(function)_ - `createTrajectoryTranscript: (transcript: AgentTranscript, options?: CreateTrajectoryTranscriptOptions) => Promise<TrajectoryTranscript>`
  Record the transcript emitted by a turn without adding a second execution recording path.
- **defineAgentEvalSuite** _(function)_ - `defineAgentEvalSuite: (spec: AgentEvalSuiteSpec) => AgentEvalSuite`
  Declare a bounded, deterministic eval suite. Duplicate case or rubric ids fail closed.
- **defineCertificationProfile** _(function)_ - `defineCertificationProfile: <Adapter>(profile: AdapterCertificationProfile<Adapter>) => AdapterCertificationProfile<Adapter>`
  Define and validate a custom domain/provider profile at module initialization.
- **defineFaultProfile** _(function)_ - `defineFaultProfile: (profile: FaultProfile) => FaultProfile`
  Validate and freeze a reusable fault profile.
- **deploymentAdapterCertificationProfile** _(const)_ - `deploymentAdapterCertificationProfile: () => AdapterCertificationProfile<CertifiableDeploymentAdapter>`
- **deploymentCertificationProfile** _(function)_ - `deploymentCertificationProfile: () => AdapterCertificationProfile<CertifiableDeploymentAdapter>`
  Certification for lifecycle cleanup, capability truthfulness, authority, and isolation claims.
- **eventDeliveryCertificationProfile** _(function)_ - `eventDeliveryCertificationProfile: () => AdapterCertificationProfile<CertifiableEventDeliveryAdapter>`
- **gatewayCertificationProfile** _(function)_ - `gatewayCertificationProfile: () => AdapterCertificationProfile<CertifiableModelGateway>`
  Certification for provider-neutral gateways. It never emits request or response content.
- **generateRegressionTest** _(function)_ - `generateRegressionTest: (capsule: IncidentCapsule, options?: GenerateRegressionTestOptions) => string`
  Emit a committable regression test from a capsule. Body strings, query values, header values (bar `content-type`) and the note are redacted BY DEFAULT with a sanitize banner - replace the `<redacted>` placeholders with safe, reproducing values before you commit. The path is kept verbatim because it…
- **httpToolAdapter** _(function)_ - `httpToolAdapter: <Input, Output>(tool: ToolContract<Input, Output>, baseOptions?: Omit<ToolCallOptions, "signal" | "ledger">) => ToolAdapter`
  Exercise the Web adapter while returning the same normalized result shape as direct calls.
- **inProcessToolAdapter** _(function)_ - `inProcessToolAdapter: <Input, Output>(tool: ToolContract<Input, Output>, baseOptions?: ToolCallOptions) => ToolAdapter`
- **jobStoreCertificationProfile** _(function)_ - `jobStoreCertificationProfile: (options?: { readonly traceparent?: boolean; }) => AdapterCertificationProfile<CertifiableJobStore>`
  The job-store profile. `traceparent: true` adds the optional `traceparent-roundtrip` capability: the trace context given to `enqueue` comes back on every lease, including after a retry. A store without it still runs jobs; traced runs just lose their link to the producer.
- **mcpToolAdapter** _(function)_ - `mcpToolAdapter: <Input, Output>(tool: ToolContract<Input, Output>, baseOptions?: Omit<ToolCallOptions, "signal" | "ledger">) => ToolAdapter`
- **modelGatewayCertificationProfile** _(const)_ - `modelGatewayCertificationProfile: () => AdapterCertificationProfile<CertifiableModelGateway>`
- **parseRubricVerdict** _(function)_ - `parseRubricVerdict: (rubric: RubricSpec, value: unknown) => RubricVerdict`
  Parse one verdict against its rubric. Fails closed on unknown outcome, bad range, or stray key.
- **predictionLabCaseIds** _(const)_ - `predictionLabCaseIds: readonly string[]`
  Stable case IDs in run order.
- **proveIdempotency** _(function)_ - `proveIdempotency: (options: { readonly run: () => Promise<EffectLedger> | EffectLedger; readonly runs?: number; }) => Promise<IdempotencyProof>`
  Run a token-only effect workload repeatedly and report the first stable replay differences.
- **recordTrajectory** _(const)_ - `recordTrajectory: (transcript: AgentTranscript, options?: CreateTrajectoryTranscriptOptions) => Promise<TrajectoryTranscript>`
  Alias that reads naturally at a call site which has just completed a run.
- **redactForEmission** _(function)_ - `redactForEmission: (value: unknown, allow: ReadonlySet<string>, path?: string) => unknown`
  Redact leaf string values by default (unless the dotted key path is allow-listed). Non-strings and object keys are kept - they carry the structure that makes the fixture reproduce - and the emitted file says so in a review banner. A committed fixture must not leak PII/secrets.
- **referenceFaultProfile** _(const)_ - `referenceFaultProfile: FaultProfile`
  A small smoke profile for consumers that only need to verify the harness wiring.
- **registryCertificationProfile** _(function)_ - `registryCertificationProfile: () => AdapterCertificationProfile<CertifiableDescriptorAdapter>`
  Build the descriptor-adapter certification profile. Every check runs against a fresh adapter, so a failure never leaks into the next capability's evidence.
- **replayIncident** _(function)_ - `replayIncident: (app: AppLike, capsule: IncidentCapsule, options?: ReplayIncidentOptions) => Promise<IncidentReplayResult>`
  Replay a captured incident against the current app and report whether it reproduces.
- **replayTrajectory** _(function)_ - `replayTrajectory: <InputSchema extends StandardSchemaV1, OutputSchema extends StandardSchemaV1>(definition: AgentDefinition<InputSchema, OutputSchema>, input: AgentTurnInput, ports: Omit<AgentPorts, "model">, transcript…`
  Replay a recorded run with local model decisions and dry-run tools. The supplied model port is never called. Fault schedules use the existing deterministic failure-lab controller.
- **runAdversarialContract** _(function)_ - `runAdversarialContract: (app: ContractTestApp, options?: AdversarialContractOptions) => Promise<AdversarialContractReport>`
  Execute contract-derived hostile inputs and declared-response conformance against a runtime matrix. Runtime/request failures are captured in the report; inspect `report.ok`, `failures`, and `gaps` (or use {@link assertAdversarialContract} for a throwing test assertion).
- **runAgentEvalComposition** _(function)_ - `runAgentEvalComposition: (options: AgentEvalCompositionOptions) => Promise<AgentEvalCompositionReport>`
  Compose existing trajectory, fault, contract, idempotency, and certification owners.
- **runAgentFailureMatrix** _(function)_ - `runAgentFailureMatrix: (options?: AgentFailureMatrixOptions) => Promise<AgentFailureMatrixReport>`
  Inject a crash at each agent boundary. The implementation intentionally delegates scheduling and replay identity to the existing failure laboratory; this is a matrix consumer, not a second fault engine.
- **runContractLab** _(function)_ - `runContractLab: (handler: ContractLabHandler, origin?: string) => Promise<void>`
  Execute every witness against one runtime and throw a bounded, replayable mismatch.
- **runContractLabOverHttp** _(function)_ - `runContractLabOverHttp: (origin: string, fetcher?: typeof fetch) => Promise<void>`
  Execute the same shared witnesses through a real HTTP origin.
- **runContractLabThroughAdapter** _(function)_ - `runContractLabThroughAdapter: (adapter: ContractLabRuntimeAdapter, app?: ContractLabHandler) => Promise<void>`
  Run the shared witnesses through a real HTTP adapter and always release its server.
- **runDataAdapterConformance** _(function)_ - `runDataAdapterConformance: <Adapter, Row, Snapshot, Cursor = string>(target: DataAdapterConformanceTarget<Adapter, Row, Snapshot, Cursor>, options?: { readonly scopes?: { readonly left: DataConformanceScope; readonly ri…`
  Run the portable data-adapter contract and return machine-readable evidence.
- **runFailureScenario** _(function)_ - `runFailureScenario: <Output>(scenario: FailureScenario<Output>, options: FailureLabOptions) => Promise<FailureScenarioReport>`
  Run one scenario and evaluate its post-failure invariant without leaking its result or error text.
- **runFaultProfile** _(function)_ - `runFaultProfile: (profile: FaultProfile, options?: RunFaultProfileOptions) => Promise<FaultProfileReport>`
  Run every profile scenario with the same deterministic seed and failure schedule.
- **runPredictionLab** _(function)_ - `runPredictionLab: (options?: PredictionLabOptions) => Promise<PredictionLabReport>`
- **runTrajectory** _(function)_ - `runTrajectory: <InputSchema extends StandardSchemaV1, OutputSchema extends StandardSchemaV1>(definition: AgentDefinition<InputSchema, OutputSchema>, input: AgentTurnInput, ports: AgentPorts, options: { readonly state: A…`
- **runtimeAdapterCertificationProfile** _(function)_ - `runtimeAdapterCertificationProfile: () => AdapterCertificationProfile<CertifiableRuntimeAdapter>`
- **shapeOf** _(function)_ - `shapeOf: (value: unknown) => unknown`
  A stable structural fingerprint: keys + value *types*, not values. Used for the optional shape check.
- **storageAdapterCertificationProfile** _(function)_ - `storageAdapterCertificationProfile: (options?: { readonly paging?: boolean; readonly presign?: boolean; readonly move?: boolean; }) => AdapterCertificationProfile<CertifiableStorageAdapter>`
- **testSession** _(function)_ - `testSession: <App extends AppLike>(app: App, options?: TestSessionOptions) => TestSession<App>`
  Create a cookie-persisting in-process test client for `app`.
- **testToolAdapter** _(function)_ - `testToolAdapter: <Input, Output>(tool: ToolContract<Input, Output>, baseOptions?: ToolCallOptions) => ToolAdapter`
- **toPredictionLabContext** _(function)_ - `toPredictionLabContext: (seed: number, labCase: { readonly id: string; readonly target: PredictionLabTarget; readonly mutation?: string; }) => PredictionLabContext`
- **trajectoryRegressionId** _(function)_ - `trajectoryRegressionId: (transcript: TrajectoryTranscript, faultProfile: string, invariant: TrajectoryInvariantId) => Promise<string>`
- **verifyAdapterCertification** _(function)_ - `verifyAdapterCertification: (report: AdapterCertificationReport) => Promise<boolean>`
  Recompute the portable evidence hash. Consumers should verify before trusting a stored report.

### `@nifrajs/testing/certification`

- **AdapterCertificationError** _(class)_ - `class AdapterCertificationError`
- **AdapterCertificationProfile** _(interface)_ - `interface AdapterCertificationProfile<Adapter>`
- **AdapterCertificationReport** _(interface)_ - `interface AdapterCertificationReport`
- **CertifiableCacheEntry** _(interface)_ - `interface CertifiableCacheEntry`
- **CertifiableCacheStore** _(interface)_ - `interface CertifiableCacheStore`
- **CertifiableDomainEvent** _(interface)_ - `interface CertifiableDomainEvent`
- **CertifiableEventDeliveryAdapter** _(interface)_ - `interface CertifiableEventDeliveryAdapter`
- **CertifiableEventRecord** _(interface)_ - `interface CertifiableEventRecord`
- **CertifiableJobStore** _(interface)_ - `interface CertifiableJobStore`
- **CertifiableRuntimeAdapter** _(interface)_ - `interface CertifiableRuntimeAdapter`
- **CertifiableRuntimeServer** _(interface)_ - `interface CertifiableRuntimeServer`
- **CertifiableStorageAdapter** _(interface)_ - `interface CertifiableStorageAdapter`
- **CertifiableStorageObject** _(interface)_ - `interface CertifiableStorageObject`
- **CertifiableStoredJob** _(interface)_ - `interface CertifiableStoredJob`
- **CertificationCapabilityEvidence** _(interface)_ - `interface CertificationCapabilityEvidence`
- **CertificationCheck** _(interface)_ - `interface CertificationCheck<Adapter>`
- **CertificationCheckEvidence** _(interface)_ - `interface CertificationCheckEvidence`
- **CertificationContext** _(interface)_ - `interface CertificationContext`
  What a certification check receives besides the adapter under test.
- **CertificationTarget** _(interface)_ - `interface CertificationTarget`
  Portable identity for the artifact, runtime, and witness that produced one check result.
- **assertAdapterCertification** _(function)_ - `assertAdapterCertification: (report: AdapterCertificationReport) => void`
- **cacheStoreCertificationProfile** _(function)_ - `cacheStoreCertificationProfile: (options?: { readonly fencing?: boolean; }) => AdapterCertificationProfile<CertifiableCacheStore>`
  The cache-store profile. `fencing: true` adds the optional `fenced-write` capability: `setIfFence` refuses a write after an invalidation of its tag, a delete or set of its key, or a clear since its `fence`, and accepts one after an unrelated change. A store several caches share needs it, or a load …
- **certifyAdapter** _(function)_ - `certifyAdapter: <Adapter>(options: { readonly profile: AdapterCertificationProfile<Adapter>; readonly adapterId: string; readonly target?: CertificationTarget; readonly createAdapter: () => Adapter | Promise<Adapter>; r…`
- **defineCertificationProfile** _(function)_ - `defineCertificationProfile: <Adapter>(profile: AdapterCertificationProfile<Adapter>) => AdapterCertificationProfile<Adapter>`
  Define and validate a custom domain/provider profile at module initialization.
- **eventDeliveryCertificationProfile** _(function)_ - `eventDeliveryCertificationProfile: () => AdapterCertificationProfile<CertifiableEventDeliveryAdapter>`
- **jobStoreCertificationProfile** _(function)_ - `jobStoreCertificationProfile: (options?: { readonly traceparent?: boolean; }) => AdapterCertificationProfile<CertifiableJobStore>`
  The job-store profile. `traceparent: true` adds the optional `traceparent-roundtrip` capability: the trace context given to `enqueue` comes back on every lease, including after a retry. A store without it still runs jobs; traced runs just lose their link to the producer.
- **runtimeAdapterCertificationProfile** _(function)_ - `runtimeAdapterCertificationProfile: () => AdapterCertificationProfile<CertifiableRuntimeAdapter>`
- **storageAdapterCertificationProfile** _(function)_ - `storageAdapterCertificationProfile: (options?: { readonly paging?: boolean; readonly presign?: boolean; readonly move?: boolean; }) => AdapterCertificationProfile<CertifiableStorageAdapter>`
- **verifyAdapterCertification** _(function)_ - `verifyAdapterCertification: (report: AdapterCertificationReport) => Promise<boolean>`
  Recompute the portable evidence hash. Consumers should verify before trusting a stored report.

### `@nifrajs/testing/contract-lab`

- **ContractLabHandler** _(interface)_ - `interface ContractLabHandler`
- **ContractLabRuntimeAdapter** _(interface)_ - `interface ContractLabRuntimeAdapter`
- **ContractLabServer** _(interface)_ - `interface ContractLabServer`
- **ContractLabWitness** _(interface)_ - `interface ContractLabWitness`
- **contractLabWitnesses** _(const)_ - `contractLabWitnesses: readonly ContractLabWitness[]`
  The shared cross-runtime wire contract. Keep this list small and stable: it is evidence, not a load test.
- **createReferenceContractLabHandler** _(function)_ - `createReferenceContractLabHandler: () => ContractLabHandler`
  A reference Web handler for adapter-only suites. Core and edge suites use their real routers instead.
- **runContractLab** _(function)_ - `runContractLab: (handler: ContractLabHandler, origin?: string) => Promise<void>`
  Execute every witness against one runtime and throw a bounded, replayable mismatch.
- **runContractLabOverHttp** _(function)_ - `runContractLabOverHttp: (origin: string, fetcher?: typeof fetch) => Promise<void>`
  Execute the same shared witnesses through a real HTTP origin.
- **runContractLabThroughAdapter** _(function)_ - `runContractLabThroughAdapter: (adapter: ContractLabRuntimeAdapter, app?: ContractLabHandler) => Promise<void>`
  Run the shared witnesses through a real HTTP adapter and always release its server.

### `@nifrajs/testing/e2e`

- **E2EApp** _(interface)_ - `interface E2EApp`
  The minimal shape a nifra `server()` app satisfies - its own `fetch`.
- **E2EPaths** _(type)_ - `type E2EPaths<App> = App extends Server<infer R, infer _Ctx> ? keyof R & string : never`
  Every route path the app declares - constrains `e2eUrl`, so a wrong path is a type error.
- **ServeTestAppOptions** _(interface)_ - `interface ServeTestAppOptions`
- **ServedTestApp** _(interface)_ - `interface ServedTestApp`
- **e2eUrl** _(function)_ - `e2eUrl: <App>(baseUrl: string, path: E2EPaths<App>) => string`
  Join `baseUrl` and a declared route path. The path is checked against the app's registry, so `page.goto(e2eUrl<typeof app>(www.baseUrl, "/dashbord"))` fails typecheck instead of 404ing mid-suite - the same guarantee `formFor` gives form fields.
- **e2eWebSocket** _(function)_ - `e2eWebSocket: <App>(baseUrl: string, path: E2EPaths<App>) => string`
  Build a real WebSocket URL for an adapter-backed test server. The path uses the same-origin guard as {@link e2eUrl}; `http`/`https` are translated to `ws`/`wss` so callers cannot accidentally dial an HTTP URL with a WebSocket client or escape the test server origin.
- **serveTestApp** _(function)_ - `serveTestApp: (app: E2EApp, options?: ServeTestAppOptions) => Promise<ServedTestApp>`
  Serve an app on an ephemeral port for one browser test. The server is `@nifrajs/node` (an optional peer - install it in devDependencies); when it is absent this throws a plain error naming the missing package instead of a module-resolution crash.

### `@nifrajs/testing/zod`

- **zodJsonSchema** _(function)_ - `zodJsonSchema: (schema: unknown) => JsonSchema | undefined`
  Convert a zod schema to a JSON Schema the mock/mutation generators understand, or `undefined` when the value is not a convertible zod schema. Options chosen for this consumer: - target "draft-7" → the keyword set `@nifrajs/mock` + the laboratory's `candidateMutations` read - io "input" → the reques…

## @nifrajs/ts-plugin

### `@nifrajs/ts-plugin`

- **default** _(function)_ - `default: (modules: { typescript: typeof ts; }) => ts.server.PluginModule`
- **findRoutePathLiteral** _(function)_ - `findRoutePathLiteral: (tsm: typeof ts, source: ts.SourceFile, position: number) => { text: string; span: ts.TextSpan; } | undefined`
  If `position` sits on a string-literal route path (`"/..."`), return its text and the span INSIDE the quotes (so the editor highlights the path, not the quotes). Exported for unit testing against a `SourceFile` built with `ts.createSourceFile`.
- **findRoutesDir** _(function)_ - `findRoutesDir: (fromFile: string, exists?: (p: string) => boolean) => string | undefined`
  Walk up from a source file to the nearest directory that has a `routes/` folder - the app root.

### `@nifrajs/ts-plugin/resolve`

- **RouteLocation** _(interface)_ - `interface RouteLocation`
  A route as the plugin needs it: its URL pattern and the source file that serves it.
- **resolveRouteFile** _(function)_ - `resolveRouteFile: (path: string, routes: readonly RouteLocation[]) => string | undefined`
  Resolve a route path literal to the first route whose pattern matches it. Query/hash are ignored (a link's `?tab=x` does not change which route file serves it). Returns the route's `file`, or undefined when the value is not a path or matches no route.

## @nifrajs/uploads

- **ImagePixelLimitError** _(class)_ - `class ImagePixelLimitError`
  Thrown before decoding a source larger than `maxPixels`; answer it with a `413`.
- **ImageReencoder** _(interface)_ - `interface ImageReencoder`
  The slice of `@nifrajs/image`'s `ImageBackend` this needs - `probe` for dims/format, `transform` to re-encode.
- **SignDownloadUrlOptions** _(interface)_ - `interface SignDownloadUrlOptions`
- **StripImageMetadataOptions** _(interface)_ - `interface StripImageMetadataOptions`
- **UploadResult** _(type)_ - `type UploadResult`
  Validate an upload's **size** and **real type** (by magic bytes, not the client's `Content-Type`). Direct request reads follow the configured route body limit. Use `c.boundedBody(maxBytes)` from `@nifrajs/core` for an explicit per-read cap, then `validateUpload(bytes, …)` to confirm the size and sn…
- **ValidateUploadOptions** _(interface)_ - `interface ValidateUploadOptions`
- **signDownloadUrl** _(function)_ - `signDownloadUrl: (url: string, secret: string, options: SignDownloadUrlOptions) => Promise<string>`
  Sign a relative URL/path → a relative URL with `?vexp=&vsig=` appended. Throws a `RangeError` for an `expiresInSeconds` or `now` that is not a whole number of seconds, since {@link verifyDownloadUrl} accepts only a whole-second expiry.
- **stripImageMetadata** _(function)_ - `stripImageMetadata: (bytes: Uint8Array, backend: ImageReencoder, options?: StripImageMetadataOptions) => Promise<Uint8Array>`
  Re-encode an image to its intrinsic size, dropping all embedded metadata. Returns clean bytes. A source over `maxPixels` throws {@link ImagePixelLimitError} without being decoded. Each call holds a full decoded image in memory, so bound how many run at once where uploads arrive.
- **validateUpload** _(function)_ - `validateUpload: (input: Uint8Array | ArrayBuffer | Blob, options: ValidateUploadOptions) => Promise<UploadResult>`
  Validate uploaded bytes/Blob: size cap + magic-byte type sniff against an optional allow-list.
- **verifyDownloadUrl** _(function)_ - `verifyDownloadUrl: (url: string, secret: string, options?: { readonly now?: number; }) => Promise<boolean>`
  Verify a URL produced by {@link signDownloadUrl}: signature (constant-time) + not expired.

## @nifrajs/utils

### `@nifrajs/utils`

- **bytesToHex** _(function)_ - `bytesToHex: (bytes: Uint8Array) => string`
  Lowercase hex, two digits per byte.
- **concatBytes** _(function)_ - `concatBytes: (chunks: readonly Uint8Array[], total: number) => Uint8Array`
  Concatenate chunks into an output array with the supplied total byte length.
- **escapeRegExp** _(function)_ - `escapeRegExp: (value: string) => string`
  Escape every RegExp metacharacter so `value` matches literally inside a pattern.
- **isRecord** _(function)_ - `isRecord: (value: unknown) => value is Record<string, unknown>`
  A non-null, non-array object; its prototype is not restricted.
- **sha256Hex** _(function)_ - `sha256Hex: (input: string | Uint8Array) => Promise<string>`
  SHA-256 of UTF-8 text or a stable copy of bytes, as lowercase hex. Collision-resistant so a digest cannot be forged from content.

### `@nifrajs/utils/bytes`

- **concatBytes** _(function)_ - `concatBytes: (chunks: readonly Uint8Array[], total: number) => Uint8Array`
  Concatenate chunks into an output array with the supplied total byte length.

### `@nifrajs/utils/escape-regexp`

- **escapeRegExp** _(function)_ - `escapeRegExp: (value: string) => string`
  Escape every RegExp metacharacter so `value` matches literally inside a pattern.

### `@nifrajs/utils/hash`

- **bytesToHex** _(function)_ - `bytesToHex: (bytes: Uint8Array) => string`
  Lowercase hex, two digits per byte.
- **sha256Hex** _(function)_ - `sha256Hex: (input: string | Uint8Array) => Promise<string>`
  SHA-256 of UTF-8 text or a stable copy of bytes, as lowercase hex. Collision-resistant so a digest cannot be forged from content.

### `@nifrajs/utils/record`

- **isRecord** _(function)_ - `isRecord: (value: unknown) => value is Record<string, unknown>`
  A non-null, non-array object; its prototype is not restricted.

## @nifrajs/web

### `@nifrajs/web`

- **ACTION_GLOBAL** _(const)_ - `ACTION_GLOBAL: "__NIFRA_ACTION__"`
  Global the server serializes an action's data return into (absent on GETs); the client reads it so hydration after a native form POST matches the server-rendered markup.
- **Action** _(type)_ - `type Action = (ctx: LoaderContext) => unknown | Promise<unknown>`
  A route's optional mutation, run on POST. Shares the loader context (params/request/api); read the form/JSON body off `request`. Returns either a control-flow value (a `redirect()`, a `status(...)` render, or a hand-rolled `Response` - all passed straight through) or data, surfaced to the page comp…
- **BOUNDARY_GLOBAL** _(const)_ - `BOUNDARY_GLOBAL: "__NIFRA_BOUNDARIES__"`
  Dynamic-boundary states for hydration; absent when a route declares no boundaries.
- **BackendOnly** _(type)_ - `type BackendOnly<T> = T & { readonly [BACKEND_ONLY_BRAND]?: never }`
  Type-level intent marker for a value that must only exist on the server - a secret, a DB handle, a server-only client. `BackendOnly<T>` is structurally `T` (the brand is an optional phantom field, so existing code keeps type-checking), but it advertises to readers + the compiler that the value is n…
- **Blocker** _(interface)_ - `interface Blocker`
  A navigation guard, mirroring react-router's shape. When `state` is `blocked`, `proceed()` lets the held navigation through and `reset()` cancels it (staying put); both are `undefined` otherwise. The pair is what a boolean `when` can't express - the app shows its OWN async confirmation UI, then cal…
- **BlockerController** _(interface)_ - `interface BlockerController`
  The browser layer's blocker registry - installed by `installHistory` (which owns navigation and can therefore halt, restore, and replay it) and read by an adapter's `useBlocker` through {@link registerBlocker}. Kept here, DOM-free, for the same reason as {@link BrowserNavigate}: a route component's…
- **BlockerFunction** _(type)_ - `type BlockerFunction = (args: { readonly currentLocation: BlockerLocation; readonly nextLocation: BlockerLocation }) => boolean`
  Decide whether a navigation should be halted. Receives where the app is (`currentLocation`) and where it's heading (`nextLocation`), so a guard can allow same-section moves and block only real exits. A boolean form (`useBlocker(isDirty)`) is sugar for `() => isDirty`. Runs synchronously at navigati…
- **BlockerLocation** _(interface)_ - `interface BlockerLocation`
  A parsed navigation target the {@link BlockerFunction} decides on. `pathname`/`search`/`hash` match the DOM `Location` shape (search keeps its `?`, hash its `#`).
- **BlockerState** _(type)_ - `type BlockerState = "unblocked" | "blocked" | "proceeding"`
  The blocker's lifecycle. `unblocked` - idle, nothing intercepted. `blocked` - a navigation was halted and is awaiting the app's decision (`proceed`/`reset` are live). `proceeding` - the app called `proceed`; the held navigation is being replayed.
- **Boundary** _(type)_ - `type Boundary<Data, UI> = | StaticBoundary<Data, UI> | DynamicBoundary<Data, UI> | SharedBoundary<Data, UI> | InterceptBoundary<Data, UI>`
  A discriminated union: the `mode` selects the context type accepted by `load`.
- **BoundaryDescriptor** _(interface)_ - `interface BoundaryDescriptor`
  Neutral manifest descriptor: no framework component crosses the web core boundary.
- **BoundaryError** _(interface)_ - `interface BoundaryError`
- **BoundaryLoaderEntry** _(interface)_ - `interface BoundaryLoaderEntry`
  A boundary's server loader, declared in the route's backend half under `boundaryLoaders`.
- **BoundaryLoadersOf** _(type)_ - `type BoundaryLoadersOf<Frontend, Backend>`
  The `boundaryLoaders` a backend half may export, from the module types of both halves: an entry names a boundary the page declares, and a route with a `shellLoader` needs one for each hole. Unchecked when TypeScript cannot read the page (`.svelte`, `.vue`) or its boundary names are not literal type…
- **BoundaryMode** _(type)_ - `type BoundaryMode = "static" | "dynamic" | "shared" | { readonly intercept: string }`
- **BoundaryRegistration** _(type)_ - `type BoundaryRegistration`
- **BoundaryRequestCtx** _(interface)_ - `interface BoundaryRequestCtx`
  Request-scoped inputs available to dynamic and intercepting boundaries.
- **BoundaryState** _(interface)_ - `interface BoundaryState`
  Serializable boundary state passed to the adapter's render seam.
- **BoundaryStates** _(type)_ - `type BoundaryStates = Readonly<Record<string, BoundaryState>>`
- **BoundaryStatus** _(type)_ - `type BoundaryStatus = "unresolved" | "pending" | "ready" | "error"`
- **BrowserNavigate** _(type)_ - `type BrowserNavigate = (to: string | number, options?: NavigateOptions) => void`
  A history-aware navigate. A **string** `to` is a same-origin path (`/users/7?tab=a`) navigated to (push, or replace with `{ replace: true }`); a **number** is a history delta (`-1` back, `1` forward), matching the browser's `history.go`. Registered by `installHistory`.
- **BuildAssetSet** _(interface)_ - `interface BuildAssetSet`
  The files a build emitted, by request path: the generated server manifest's `buildAssets`.
- **CacheStore** _(interface)_ - `interface CacheStore`
  Pluggable ISR cache backend. **Production deploys MUST use a shared/durable store** (Workers KV, Redis, the platform Cache API) so cached pages *and* revalidation hold across instances; {@link MemoryCacheStore} is dev / single-instance only. Implementations are async so a network store (KV/Redis) f…
- **CachedResponse** _(interface)_ - `interface CachedResponse`
  A cached SSR response - the bytes + metadata a {@link CacheStore} persists.
- **CdnPurgeOutcome** _(interface)_ - `interface CdnPurgeOutcome`
  What a CDN purge came to: sent and accepted, queued behind a rate limit or retry, or refused.
- **CdnPurgeTarget** _(interface)_ - `interface CdnPurgeTarget`
  A CDN a revalidation purges after the origin store; every `@nifrajs/web/cdn` provider is one.
- **ClientAction** _(type)_ - `type ClientAction = ( args: ClientActionArgs, ) => ClientActionResult | undefined | Promise<ClientActionResult | undefined>`
  A client-only action wrapper; it never replaces the server action.
- **ClientActionArgs** _(interface)_ - `interface ClientActionArgs`
  Safe, client-visible context for a client action. No secrets or raw request headers cross this seam.
- **ClientActionResult** _(interface)_ - `interface ClientActionResult`
  Client action preparation. `body` is sent as untrusted input; `optimisticData` is never sent.
- **ClientLoader** _(type)_ - `type ClientLoader = (args: ClientLoaderArgs) => unknown | Promise<unknown>`
  A client-only post-hydration data loader. Its return value replaces the route's rendered data.
- **ClientLoaderArgs** _(interface)_ - `interface ClientLoaderArgs`
  Safe, client-visible context for a client loader. It intentionally exposes no Request or headers.
- **ClientRequestBody** _(type)_ - `type ClientRequestBody = NonNullable<RequestInit["body"]>`
  The body a client action may prepare for the server action. The server must validate it again.
- **ClientRouteHooks** _(interface)_ - `interface ClientRouteHooks`
  Client hooks populated by the generated route entry after a route chunk loads.
- **ClientRouter** _(interface)_ - `interface ClientRouter`
  The agnostic router store consumed by per-adapter Router bindings.
- **ClientRouterOptions** _(interface)_ - `interface ClientRouterOptions`
- **ConstantScriptDescriptor** _(interface)_ - `interface ConstantScriptDescriptor`
  An executable inline script whose body is the same on every request: no nonce, listed in the CSP by its sha256 instead, so the document stays identical for every visitor and cacheable. Only for a fixed string - a body that varies per request would grow the policy and is refused.
- **CreateCspPolicyOptions** _(interface)_ - `interface CreateCspPolicyOptions`
- **CreateNonceResolverOptions** _(interface)_ - `interface CreateNonceResolverOptions<Env = unknown>`
- **CreateWebAppOptions** _(interface)_ - `interface CreateWebAppOptions<Env = unknown>`
- **CspHeaderContext** _(interface)_ - `interface CspHeaderContext`
  What {@link CreateCspPolicyOptions.header} receives for one document.
- **CspPolicy** _(interface)_ - `interface CspPolicy`
  A hash-based Content-Security-Policy for nifra documents - see {@link createCspPolicy}. Opaque: pass it to `createWebApp({ csp })` or `renderPage({ csp })`.
- **CssLoadingMode** _(type)_ - `type CssLoadingMode = "blocking" | "deferred"`
  How framework-owned stylesheets are made active during the first document load.
- **DATA_GLOBAL** _(const)_ - `DATA_GLOBAL: "__NIFRA_DATA__"`
  Global the server serializes loader data into; the client reads it to hydrate.
- **DATA_HEADER** _(const)_ - `DATA_HEADER: "x-nifra-data"`
  Request header that asks a nifra route's GET to return just the loader data as JSON (instead of the full HTML document). Set by client-side navigation; read by `createWebApp`'s GET handler.
- **DEFAULT_CSS_LOADING** _(const)_ - `DEFAULT_CSS_LOADING: CssLoadingMode`
  The default remains the ordinary render-blocking stylesheet link.
- **DEFAULT_DEV_PORT** _(const)_ - `DEFAULT_DEV_PORT: 4321`
  The single default port for the dev server (`@nifrajs/web/dev`, `@nifrajs/web/vite`) **and** `nifra start`. Deliberately uncommon: `3000`/`5173`/`8080` collide with whatever else is running (Next, Vite, a stray Node API). `4321` rarely is - and being the *same* constant across `nifra dev` and `nifr…
- **DRAFT_COOKIE** _(const)_ - `DRAFT_COOKIE: "__nifra_draft"`
  The cookie name nifra uses for draft/preview mode.
- **DataText** _(interface)_ - `interface DataText`
  What the router knows about the response text a path's data on screen was read from. The router's own transport resolves a reload answering that same text to this object itself, and the router keeps the data on screen without parsing it; for any other plain JSON response it records the text in `tex…
- **Deferred** _(interface)_ - `interface Deferred<T>`
  A loader value marked to stream in after the shell. The component consumes it with the adapter's `<Await resolve={...}>`; until the promise settles the shell shows the `<Suspense>` fallback. `id` is assigned by the server at serialization time - the streamed resolve script keys off it.
- **DehydrateOptions** _(interface)_ - `interface DehydrateOptions`
  Select which successful query values may cross the SSR-to-browser boundary.
- **DehydratedQueryInfo** _(interface)_ - `interface DehydratedQueryInfo`
  Metadata passed to a dehydration filter before query data is sent to the browser.
- **DehydratedState** _(interface)_ - `interface DehydratedState`
  A serializable snapshot of the cache's successful queries - the SSR→client bridge payload.
- **DocumentParts** _(interface)_ - `interface DocumentParts`
  Markup a render produced for outside the app root, which an adapter that sets {@link RenderAdapter.documentParts} appends to. Each part must be complete before the render settles: `renderToString` resolving, or `renderToStream` returning its stream.
- **DraftCookieControls** _(interface)_ - `interface DraftCookieControls`
  The response-cookie surface `enableDraft`/`disableDraft` need - nifra's `c.set`. Structural, so any nifra handler context satisfies it without importing the full `Context`.
- **DynamicBoundary** _(type)_ - `type DynamicBoundary<Data, UI> = BoundaryBase<Data, UI> & { readonly mode: "dynamic"; readonly load?: (ctx: BoundaryRequestCtx) => Data | Promise<Data>; readonly interactive?: boolean; readonly timeout?: number }`
- **DynamicBoundaryBatch** _(interface)_ - `interface DynamicBoundaryBatch`
  Runtime handles for a concurrent boundary batch. `initial` is renderable immediately.
- **EnableDraftOptions** _(interface)_ - `interface EnableDraftOptions`
- **FetchRouteData** _(type)_ - `type FetchRouteData`
  How a router fetches a route's loader data on navigation. `signal` aborts a superseded fetch (and its deferred stream). `purpose` is `"prefetch"` when no navigation is waiting on the result. `hosts` names the holes of the page on screen whose hosts reload in place ({@link HOLE_FILL_HEADER}). `read`…
- **Fetcher** _(interface)_ - `interface Fetcher`
  An independent load/submit state machine, retrieved by `router.fetcher(key)`. Runs **concurrently** with the main router and with other fetchers - each is single-flight against *itself* (its own monotonic generation), so N row-level mutations / side-channel loads can be in flight at once without di…
- **FetcherState** _(interface)_ - `interface FetcherState`
  A fetcher's observable state - independent of the main router. `pending` covers its in-flight load/submit; `data` is its last `load()` result; `actionData` its last `submit()` result; `submission` the in-flight submit (for optimistic UI). Client-only (never SSR'd).
- **FontDisplay** _(type)_ - `type FontDisplay = "auto" | "block" | "swap" | "fallback" | "optional"`
  `font-display` strategy. `swap` (the default here) paints fallback text immediately, then swaps.
- **FontFace** _(interface)_ - `interface FontFace`
- **FontPreloadInput** _(interface)_ - `interface FontPreloadInput`
- **FontSource** _(interface)_ - `interface FontSource`
- **GenerateClientEntryOptions** _(interface)_ - `interface GenerateClientEntryOptions`
- **GenerateServerManifestOptions** _(interface)_ - `interface GenerateServerManifestOptions`
- **GetStaticPaths** _(type)_ - `type GetStaticPaths = () => StaticPaths | Promise<StaticPaths>`
  A dynamic route's build-time param enumeration (the SSG equivalent of "which pages exist").
- **HANDOVER_ID** _(const)_ - `HANDOVER_ID: "__nifra-handover"`
  `id` of the inert `<script type="application/json">` a hydrating document hands its page state over in: one JSON object keyed by the `*_GLOBAL` names below, which the client entry assigns onto `window` before anything reads them. Data the browser never executes needs no CSP nonce or hash.
- **HostPolicy** _(interface)_ - `interface HostPolicy`
- **HostPolicyOptions** _(interface)_ - `interface HostPolicyOptions`
- **HostPolicyRule** _(interface)_ - `interface HostPolicyRule`
  One host's surface. A request on a host no rule names is not restricted.
- **Href** _(type)_ - `type Href<Pattern extends string = string> = string & { readonly "~nifraHref": Pattern }`
  An in-app URL: what `href()` builds from a route and `rawHref()` returns for a checked path. A string at runtime, a branded string to the compiler, so a plain string or a template literal is not assignable to it. `Pattern` is the {@link RouteTable} key it was built for. The brand is a named propert…
- **HrefOptions** _(type)_ - `type HrefOptions<K extends Pattern> = { readonly to: K; readonly search?: SearchOfRoute<K> | undefined; readonly hash?: string | undefined } & ParamsOption<K> & SlotOptions<K>`
  What {@link href} takes: the route's pattern as `to`, its `params` (required when the pattern has any, absent when it has none), the route's `search` as its `searchSchema` accepts it (a defaulted field may be left out), and the `hash` without its `#`.
- **HrefRefusal** _(interface)_ - `interface HrefRefusal`
  One refused call, as {@link onHrefRefused} hands it over. It never holds a param, hash or path value.
- **HtmlSanitizer** _(type)_ - `type HtmlSanitizer = (value: string) => string`
  The only contract a project-specific, allowlist-based HTML sanitizer must satisfy.
- **IDLE_BLOCKER** _(const)_ - `IDLE_BLOCKER: Blocker`
  The idle blocker - a stable reference (no needless adapter re-renders while unblocked).
- **ISRApp** _(interface)_ - `interface ISRApp`
  The app `withISR` wraps - anything with a `fetch(req, platform?)` (a `createWebApp` result).
- **ISROptions** _(interface)_ - `interface ISROptions`
- **ISRPlatform** _(interface)_ - `interface ISRPlatform`
  Minimal platform shape `withISR` needs - just `waitUntil` (edge runtimes extend the response lifetime so background regeneration finishes). Off-edge it's absent and regen runs fire-and-forget.
- **ISRQuery** _(type)_ - `type ISRQuery = "bypass" | "all" | readonly string[]`
  Which query parameters an ISR key carries - see {@link ISROptions.query}.
- **ISRStoreOp** _(type)_ - `type ISRStoreOp = "get" | "set" | "delete" | "fence" | "verify"`
  The store operation an {@link ISROptions.onStoreError} report is about.
- **ISR_REVALIDATE_HEADER** _(const)_ - `ISR_REVALIDATE_HEADER: "x-nifra-isr-revalidate"`
  Response header a route uses to advertise its ISR freshness (**seconds**) to a {@link withISR} wrapper - `createWebApp` emits it from a route's `export const revalidate`. Deliberately distinct from the action-revalidation `x-nifra-revalidate` header (a CSV path list the *client* parses to refetch):…
- **ISR_REVALIDATE_TAGS_HEADER** _(const)_ - `ISR_REVALIDATE_TAGS_HEADER: "x-nifra-isr-tags"`
  Response header carrying bounded route tags into {@link withISR}.
- **ISR_STATUS_HEADER** _(const)_ - `ISR_STATUS_HEADER: "x-nifra-isr"`
  Response header marking how an ISR response was served: a cache `hit` (fresh), `stale` (served + regenerating behind it), or `miss` (rendered now + stored). Useful for debugging + tests.
- **IdentityEpochContext** _(interface)_ - `interface IdentityEpochContext`
  The response-cookie surface {@link rotateIdentityEpoch} needs: nifra's handler context.
- **InertScriptType** _(type)_ - `type InertScriptType = "application/ld+json" | "application/json"`
  One `<script>` element a route contributes to `<head>` - for structured data (JSON-LD) and other inert, non-executable head scripts. The `content` is the script body; `type` defaults to `"application/ld+json"` (the common case). The renderer escapes `content` against an HTML breakout (`</`, `<!--`,…
- **InfiniteData** _(interface)_ - `interface InfiniteData<T, P>`
  An infinite (paged) query's accumulated data: the fetched `pages` in order + the `pageParam` each was fetched with (so the next/previous param can be derived).
- **InfiniteQueryHandle** _(interface)_ - `interface InfiniteQueryHandle<T, P>`
  A stable per-key handle for an infinite (paged) query.
- **InfiniteQueryOptions** _(interface)_ - `interface InfiniteQueryOptions<T, P>`
  Options for an {@link InfiniteQueryHandle}. `getNextPageParam` (required) derives the param for the next page from the last page - return `undefined`/`null` to signal there is no next page.
- **InterceptBoundary** _(type)_ - `type InterceptBoundary<Data, UI> = BoundaryBase<Data, UI> & { readonly mode: { readonly intercept: string }; readonly load?: (ctx: BoundaryRequestCtx) => Data | Promise<Data> }`
- **Intercepted** _(interface)_ - `interface Intercepted`
  Which intercept boundary is open, and the page underneath it.
- **KVCacheStore** _(class)_ - `class KVCacheStore`
  A {@link CacheStore} backed by a **Cloudflare Workers KV** namespace (or any {@link KVNamespaceLike} binding) - the production-grade shared/durable store ISR wants: cached pages and on-demand purges hold *across* worker instances (unlike the per-instance {@link MemoryCacheStore}). Entries serialize…
- **KVCacheStoreOptions** _(interface)_ - `interface KVCacheStoreOptions`
- **KVNamespaceLike** _(interface)_ - `interface KVNamespaceLike`
  Minimal structural shape of a Cloudflare Workers **KV namespace** binding - the methods {@link KVCacheStore} uses. Structural (not a dependency on `@cloudflare/workers-types`) so any KV-like binding satisfies it and tests can pass an in-memory double.
- **KeepAliveOptions** _(interface)_ - `interface KeepAliveOptions`
  A page's `keepAlive` export as an object.
- **KeepAliveServerOptions** _(interface)_ - `interface KeepAliveServerOptions`
  `createWebApp`'s `keepAlive` option: which cookies say who is signed in.
- **KeptPage** _(interface)_ - `interface KeptPage`
  A page kept mounted while its history entry is not the one on screen.
- **LAYOUT_DATA_GLOBAL** _(const)_ - `LAYOUT_DATA_GLOBAL: "__NIFRA_LAYOUT_DATA__"`
  Per-layout loader data for hydration.
- **LOCALES_GLOBAL** _(const)_ - `LOCALES_GLOBAL: "__NIFRA_LOCALES__"`
  The handover global carrying {@link PageLocales}.
- **LayoutEntry** _(interface)_ - `interface LayoutEntry`
  A layout (or `_404`/`_error`) entry: its source file (for client codegen) + a lazy loader.
- **LinkDescriptor** _(interface)_ - `interface LinkDescriptor`
  One `<link>` tag's attributes for a route/layout's `meta.link`. The common HTML `<link>` attributes are spelled out and **optional** so a typed partial like `{ rel, href, hreflang }` is assignable - the previous `Record<string, string>` required *every* value to be a present string, which rejected …
- **LiveClientEntry** _(interface)_ - `interface LiveClientEntry`
  A client entry for a live server: `{}`, or the endpoints when the runtime moves them.
- **Loader** _(type)_ - `type Loader = (ctx: LoaderContext) => unknown | Promise<unknown>`
  A route's optional data loader: params/request in, data out.
- **LoaderContext** _(interface)_ - `interface LoaderContext`
  Context passed to a route `loader`. The `api` + `env` are injected by `createWebApp` and typed per-route via `@nifrajs/client`'s `LoaderArgs<Api, Env>` (here they are opaque to the agnostic core).
- **LoaderResponseControls** _(interface)_ - `interface LoaderResponseControls`
  Response controls a loader or action reaches as `ctx.set` - the page counterpart of a route handler's `c.set`. Write before the loader or action returns; a write from a deferred promise that settles later throws.
- **LoadingEntry** _(interface)_ - `interface LoadingEntry`
  A `_loading` page: what the page slot shows while a client navigation loads.
- **Manifest** _(interface)_ - `interface Manifest`
  The full route manifest.
- **MatchChain** _(interface)_ - `interface MatchChain`
  The modules a render stacks, as `useMatches` needs them: each one's id and `handle` export, outermost layout first and the page (or status page) last. Built by the server for SSR and by the generated client entry per route, from the same manifest, so both sides report the same matches.
- **MemoryCacheStore** _(class)_ - `class MemoryCacheStore`
  In-process ISR cache. Refuses to run in production unless explicitly allowed (mirrors the rate-limit `MemoryStore` - a per-instance cache is unsafe across instances). Bounded **LRU**: a read or write bumps the entry, so the least-recently-used evicts past `max` (a hot, frequently-read page survives…
- **MemoryCacheStoreOptions** _(interface)_ - `interface MemoryCacheStoreOptions`
- **MemoryStaticBoundaryCache** _(class)_ - `class MemoryStaticBoundaryCache`
- **Meta** _(interface)_ - `interface Meta`
  The document head a route contributes - title + `<meta>`/`<link>`/`<script>` tag sets. Returned by a route/layout `meta` (statically, or from a {@link MetaArgs} function). Every value is serialized into managed (`data-nifra`) head tags: tag-specific attribute allowlists reject event handlers and ac…
- **MetaArgs** _(interface)_ - `interface MetaArgs<Data = unknown>`
  Args for a route's or layout's `meta` function: its own loader's `data` + the page's `pageData` + the route `params` + the request `origin`. `meta()` runs in BOTH SSR and client navigation, so it has **no `request`/`process.env`/server access** - `origin` is the only server-resolved fact it gets (s…
- **MetaDescriptor** _(interface)_ - `interface MetaDescriptor`
  One managed `<meta>` tag. Standard attributes and inert `data-*` metadata only.
- **MetaInput** _(type)_ - `type MetaInput = Meta | ((args: MetaArgs) => Meta)`
  A route's `meta`: a static {@link Meta}, or a function of the loader data + params + the request origin ({@link MetaArgs}). Use the `origin` arg for absolute `canonical`/`og:url`/`og:image` URLs - it's resolved server-side from the request and matches the client's `location.origin`.
- **MiddlewareOutcome** _(type)_ - `type MiddlewareOutcome = undefined | Response | ResponseResult`
  What a {@link RouteMiddleware} answers with: nothing, to let the request through, or a response.
- **MountRouterOptions** _(interface)_ - `interface MountRouterOptions`
  Options for a per-adapter `mountRouter` (the Router binding that hydrates + re-renders).
- **MutationCallbacks** _(interface)_ - `interface MutationCallbacks<TData, TVariables>`
  Lifecycle callbacks for a mutation. All optional; `onSettled` runs after success OR error.
- **MutationCancelledError** _(class)_ - `class MutationCancelledError`
  Rejection returned when {@link MutationHandle.cancel} discards an in-flight result.
- **MutationContext** _(interface)_ - `interface MutationContext`
  Cooperative cancellation context supplied to mutation functions and callbacks.
- **MutationHandle** _(interface)_ - `interface MutationHandle<TData, TVariables>`
  A standalone mutation store: subscribe to its state, fire `mutate`, `reset` back to idle.
- **MutationState** _(interface)_ - `interface MutationState<TData, TVariables>`
  A mutation's observable state. A new (frozen) object per transition (reference-comparable).
- **MutationStatus** _(type)_ - `type MutationStatus = "idle" | "pending" | "success" | "error"`
  A mutation's lifecycle status.
- **NAV_FROM_HEADER** _(const)_ - `NAV_FROM_HEADER: "x-nifra-from"`
  The path a client navigation is coming FROM, sent on the data-mode GET.
- **NavigateFunction** _(type)_ - `type NavigateFunction = (to: Href | number, options?: NavigateOptions) => void`
  A programmatic navigate, shared by every adapter's `useNavigate`. It takes an {@link Href}, built by `href({ to, params, search, hash })` or `rawHref(path)` (push, or replace with `{ replace: true }`), or a history delta (`-1` back, `1` forward). A plain string or a template literal is a compile er…
- **NavigateOptions** _(interface)_ - `interface NavigateOptions`
  Options for a programmatic navigation.
- **NonceContext** _(interface)_ - `interface NonceContext<Env = unknown>`
  Context supplied while resolving a document's CSP nonce.
- **NonceGenerator** _(type)_ - `type NonceGenerator<Env = unknown> = ( context: NonceContext<Env>, ) => string | undefined | Promise<string | undefined>`
  Generate a nonce for one request, or return `undefined` to keep the document nonce-free.
- **NonceHeader** _(type)_ - `type NonceHeader = (context: NonceHeaderContext) => string | undefined`
  Return the complete Content-Security-Policy value for a nonce-bearing document.
- **NonceHeaderContext** _(interface)_ - `interface NonceHeaderContext`
  Context supplied to the optional Content-Security-Policy header callback.
- **NonceResolver** _(interface)_ - `interface NonceResolver<Env = unknown>`
  A request-aware nonce resolver. It is callable so existing `createWebApp({ nonce })` code can pass it directly. When created with a `header` callback, `createWebApp` also installs its response hook automatically and applies that callback's CSP value to the same request that received the nonce.
- **NotFoundEntry** _(interface)_ - `interface NotFoundEntry`
  A `_404` page below the routes root.
- **NotFoundScope** _(interface)_ - `interface NotFoundScope`
  One URL pattern a nested `_404` answers when no route matches it.
- **OpenGraphInput** _(interface)_ - `interface OpenGraphInput`
  Inputs for {@link openGraph} - the common Open Graph properties. All optional; only the provided ones become tags. `type` defaults to `"website"`.
- **PREFETCH_HEADER** _(const)_ - `PREFETCH_HEADER: "x-nifra-prefetch"`
  Sent beside {@link DATA_HEADER} by a prefetch. A partially prerendered route answers it with its shell data and starts no hole: nothing could cancel that work if the link is never followed.
- **PRE_HYDRATION_GUARD** _(const)_ - `PRE_HYDRATION_GUARD: string`
  Pre-hydration form guard - a tiny inline script flushed in `<head>` (it runs in the window between first paint and the island bundle taking over). It neutralizes the one real hydration footgun: a JS-only form (a hand-wired `onSubmit` with no native fallback) submitting *natively* before its handler…
- **PageLocale** _(interface)_ - `interface PageLocale`
  A served locale as a page renders in it: from the app's locale registry.
- **PageLocales** _(interface)_ - `interface PageLocales`
  The served locales, handed to the client so it names a page's locale from its path the way the server does.
- **ParamsOfFrom** _(type)_ - `type ParamsOfFrom<K extends string> = K extends RouteTablePattern ? Readonly<RouteParamsOf<K>> : Readonly<Record<string, string>>`
  The params `useParams(from)` gives: the route's, or the loose record for a pattern outside the table.
- **PendingBoundary** _(interface)_ - `interface PendingBoundary`
  A dynamic load that has started but is not part of the initial render barrier.
- **PlainKeyDefault** _(type)_ - `type PlainKeyDefault = | string | number | readonly unknown[] | Record<string, unknown> | object`
  The key type a plain-key overload assumes when its caller names only the data type (`useQuery<Todo>(...)`). A fallback to `unknown` would let a typed key of another data type through.
- **PlainQueryKey** _(type)_ - `type PlainQueryKey<K> = K & { readonly "~nifraQueryData"?: undefined }`
  A key that is not a {@link QueryKey}. A typed key does not fit it, so the plain-key overload of `query` / `useQuery` cannot take one: a typed key goes through the overload that checks its data type.
- **PrefetchMode** _(type)_ - `type PrefetchMode = "intent" | "viewport" | "render" | "none"`
  When a link warms its route's chunk and loader data ahead of a click. Set it with the `data-nifra-prefetch` attribute on the link or on any ancestor (the nearest wins): - `intent` (the default) - on hover or keyboard focus. - `viewport` - once the link scrolls into view. - `render` - as soon as a p…
- **PrerenderedPageReaderOptions** _(interface)_ - `interface PrerenderedPageReaderOptions`
- **PrerenderedPages** _(interface)_ - `interface PrerenderedPages`
  Pages a self-hosted build prerendered, which `createWebApp` answers from their file instead of rendering them. The file is served from inside the app, after `use` middleware, so a gate in front of the pages still runs.
- **PreviewEndpointOptions** _(interface)_ - `interface PreviewEndpointOptions`
  Config for {@link previewEndpoint}.
- **QueryClient** _(interface)_ - `interface QueryClient`
  The keyed query cache. One per app (a binding registers it like the router).
- **QueryClientOptions** _(interface)_ - `interface QueryClientOptions`
- **QueryHandle** _(interface)_ - `interface QueryHandle<T = unknown>`
  A stable per-key handle: subscribe to its state, read a snapshot, trigger a fetch/refetch.
- **QueryKey** _(type)_ - `type QueryKey<T> = { readonly "~nifraQueryData": T }`
  What a typed query key adds to the key itself: the type of the data stored under it. Make one with {@link queryKey} - `const todosKey = queryKey<Todo[]>(["todos"])` - and use it everywhere: the fetcher must return that type, and `getQueryData` / `setQueryData` read and write it, so a key and its da…
- **QueryOptions** _(interface)_ - `interface QueryOptions`
  Per-query overrides passed alongside the fetcher.
- **QueryState** _(interface)_ - `interface QueryState<T = unknown>`
  A query's observable state - what a binding renders. A new (frozen) object per transition, so a `useSyncExternalStore`/signal binding can compare by reference.
- **QueryStatus** _(type)_ - `type QueryStatus = "pending" | "success" | "error"`
  A query's lifecycle status. `pending` = no data yet; `success`/`error` once it has settled once.
- **REDIRECT_HEADER** _(const)_ - `REDIRECT_HEADER: "x-nifra-redirect"`
  Response header a data-mode action POST uses to convey a redirect (`redirect(...)`) to the client - fetch would otherwise silently follow a 3xx to its HTML, losing the target. The client reads this and performs a client-side navigation instead.
- **RETAIN_HEADER** _(const)_ - `RETAIN_HEADER: "x-nifra-retain"`
  Layout indices a client navigation is asking the server NOT to re-run, comma separated.
- **REVALIDATE_HEADER** _(const)_ - `REVALIDATE_HEADER: "x-nifra-revalidate"`
  Response header an action sets (via the `revalidate(paths, data)` helper) to tell the client which routes the mutation changed - a comma-separated list of paths. After the submit, the client marks those cached routes stale (refetching any that are mounted) so a mutation can refresh views beyond the…
- **ROOT_ATTRIBUTE** _(const)_ - `ROOT_ATTRIBUTE: "data-nifra-root"`
  Marker attribute used to find a non-default hydration container.
- **ROUTE_GLOBAL** _(const)_ - `ROUTE_GLOBAL: "__NIFRA_ROUTE__"`
  Global the server writes the matched route id into.
- **RedirectOptions** _(interface)_ - `interface RedirectOptions`
  Options for {@link redirect}.
- **RenderAdapter** _(interface)_ - `interface RenderAdapter`
  The seam every render adapter implements. New adapters should prove these invariants with `assertRenderAdapterConformance`; framework-specific behavior remains locally tested.
- **RenderAdapterConformanceError** _(class)_ - `class RenderAdapterConformanceError`
  A failed invariant reported by {@link assertRenderAdapterConformance}.
- **RenderAdapterConformanceFixture** _(interface)_ - `interface RenderAdapterConformanceFixture`
  Framework-specific values that let the shared conformance module exercise a render adapter.
- **RenderAssemblyCache** _(interface)_ - `interface RenderAssemblyCache`
  The mutable per-route slot {@link RenderPageOptions.assemblyCache} fills. Opaque - create as `{}`.
- **RenderPageInput** _(type)_ - `type RenderPageInput = RenderPageOptions & ({ readonly hydrate?: true; readonly clientEntry: string } | { readonly hydrate: false })`
  `renderPage` input. A hydrating page (the default) must supply `clientEntry`, because the document loads it as a module script; a `hydrate: false` page may omit it, because nothing in the emitted document references it. Expressed as a union so the compiler enforces the pairing rather than the rende…
- **RenderPageOptions** _(interface)_ - `interface RenderPageOptions`
- **RenderProps** _(interface)_ - `interface RenderProps`
  The data handed to a route component.
- **RenderStreamOptions** _(interface)_ - `interface RenderStreamOptions`
  Per-document options for {@link RenderAdapter.renderToStream}.
- **RenderedPage** _(interface)_ - `interface RenderedPage`
- **RevalidateEndpointOptions** _(interface)_ - `interface RevalidateEndpointOptions`
- **RevalidateOptions** _(interface)_ - `interface RevalidateOptions`
  Cache tags and live keys an action's write made stale, beside its paths.
- **RevalidateResult** _(interface)_ - `interface RevalidateResult<T>`
  The wrapper `revalidate()` returns: the action's `data` plus the paths it changed. A plain tagged shape (not a class) so `@nifrajs/client`'s `ActionData` can unwrap it structurally without importing from `@nifrajs/web`. `createWebApp` strips the wrapper - the client receives `data` as the body and …
- **RevalidateTags** _(type)_ - `type RevalidateTags = | readonly string[] | { tags(input: RevalidateTagsInput): readonly string[] }["tags"]`
  A route's `revalidateTags`: a fixed list, or one computed per request from its params and URL. The function is declared as a method so a route may annotate its own params (`{ params: { id: string } }`).
- **RevalidateTagsInput** _(interface)_ - `interface RevalidateTagsInput`
  What a `revalidateTags` function is given: the URL and route params only, both already public.
- **RouteEntry** _(interface)_ - `interface RouteEntry`
  One matched route: pattern, nested layout ids (outermost → innermost), source file, loader.
- **RouteFrom** _(type)_ - `type RouteFrom = [RouteTablePattern] extends [never] ? string : RouteTablePattern`
  What a route hook's argument accepts: a {@link RouteTable} key, or any string while the table is empty (before `nifra types` has run, or in a program that never loads it), the way `href` does.
- **RouteMatch** _(interface)_ - `interface RouteMatch`
  A URL matched against the manifest patterns: which route + its extracted params.
- **RouteMiddleware** _(type)_ - `type RouteMiddleware<Ctx = LoaderContext> = ( ctx: Ctx, ) => MiddlewareOutcome | Promise<MiddlewareOutcome>`
  The `middleware` export of a `_layout.backend.ts` file. It runs on the server before the layouts, loaders and action of every route in its directory and below - on a document request, a client navigation and a form post alike - and before a nested `_404` there. Middleware higher in the tree runs fi…
- **RouteModule** _(interface)_ - `interface RouteModule`
  A route module - the default component + optional loader / action / meta.
- **RouteParamsOf** _(type)_ - `type RouteParamsOf<K extends RouteTablePattern> = RouteTable[K] extends { readonly params: infer Params } ? Params : never`
  The params of route `K`, as its pattern declares them (an empty object type when it has none).
- **RoutePattern** _(interface)_ - `interface RoutePattern`
  A route id paired with its nifra pattern (e.g. `":id"` segments) - the matcher input.
- **RouteSearchInOf** _(type)_ - `type RouteSearchInOf<K extends RouteTablePattern> = RouteTable[K] extends { readonly searchIn: infer Input } ? Input : RouteSearchOf<K>`
  The search a link to route `K` may carry: the entry's `searchIn` (the schema's input, so a defaulted field is optional), else its `search`. A hand-written entry with only `search` keeps working.
- **RouteSearchOf** _(type)_ - `type RouteSearchOf<K extends RouteTablePattern> = RouteTable[K] extends { readonly search: infer Search } ? Search : never`
  The search of route `K`, as its `searchSchema` outputs it.
- **RouteSlotName** _(type)_ - `type RouteSlotName = NamesInRoute<RouteTable[keyof RouteTable]> & string`
  Union of slot names registered by the generated route manifest.
- **RouteSlotPatternsOf** _(type)_ - `type RouteSlotPatternsOf<T> = T extends { readonly routeSlots: infer Slots } ? Slots extends Readonly<Record<string, readonly string[]>> ? Slots : Readonly<Record<never, never>> : Readonly<Record<never, never>>`
  Preserve route-module slot declarations in the generated, per-route `RouteTable`.
- **RouteSlotRegistry** _(type)_ - `type RouteSlotRegistry = Readonly<Record<string, readonly string[]>>`
- **RouteSlotTarget** _(type)_ - `type RouteSlotTarget = Href<keyof RouteTable & string>`
  A typed route URL that a registered route slot may display.
- **RouteTable** _(interface)_ - `interface RouteTable`
  Every route the app serves, keyed by URL pattern. An entry is `{ params, search }`: `params` is the object a link to the route needs (an empty object type when the pattern has none), `search` the output of the route's `searchSchema` (the raw query when it declares none). Empty here; `nifra types` w…
- **RouteTablePattern** _(type)_ - `type RouteTablePattern = keyof RouteTable & string`
  A {@link RouteTable} key: the pattern of one route. `never` until `nifra types` fills the table.
- **RouterState** _(interface)_ - `interface RouterState`
  The router's observable state. A new object is published on every transition.
- **SERVER_FN_MODULE** _(const)_ - `SERVER_FN_MODULE: RegExp`
  Modules whose exports become client stubs: `todos.fn.ts`, `x.fn.mjs`, or the extensionless `foo.fn`.
- **STATUS_HEADER** _(const)_ - `STATUS_HEADER: "x-nifra-status"`
  Response header carrying a **terminal status** a loader signalled with `notFound()` / `gone()` / `statusPage(n)` during a client-side navigation's data fetch.
- **SanitizedHtml** _(type)_ - `type SanitizedHtml = TrustedHtml & { readonly [SANITIZED_HTML_BRAND]: "sanitized-html" }`
  HTML returned by an explicit, caller-supplied sanitizer. It is also trusted by the adapters.
- **ScriptDescriptor** _(interface)_ - `interface ScriptDescriptor`
- **SearchInputOf** _(type)_ - `type SearchInputOf<Module>`
  The search INPUT type for a route MODULE - what a link may carry, so a field its `searchSchema` defaults is optional. The schema's input when it is an object, else the {@link SearchOf} output. The route table holds it as `searchIn`, and `href()` reads it, where the hooks and `ctx.search` read the o…
- **SearchOf** _(type)_ - `type SearchOf<Module> = Module extends { searchSchema: infer S } ? S extends StandardSchemaV1 ? InferOutput<S> extends Record<string, unknown> ? InferOutput<S> : never : Record<string, unknown> : Record<string, unknown>`
  The search OUTPUT type for a route MODULE - its `searchSchema`'s validated output, or the raw parsed query (`Record<string, unknown>`) when it declares none. The building block for typed cross-route navigation: `nifra types` maps each route pattern to `SearchOf<typeof import("./routes/<file>")>` in…
- **SearchOfFrom** _(type)_ - `type SearchOfFrom<K extends string> = K extends RouteTablePattern ? RouteSearchOf<K> : Record<string, unknown>`
  The search `useSearch(from)` gives: the route's, or the loose record for a pattern outside the table.
- **SharedBoundary** _(type)_ - `type SharedBoundary<Data, UI> = BoundaryBase<Data, UI> & { readonly mode: "shared"; readonly load?: (ctx: SharedHoleCtx) => Data | Promise<Data>; readonly interactive?: boolean; readonly timeout?: number }`
  Partial prerendering: a hole that is the same for every visitor, built like the shell from a request-free context and cached on its own `revalidate`, then written right after the shell. Its loader entry in `boundaryLoaders` needs `revalidate`.
- **SharedHoleCtx** _(interface)_ - `interface SharedHoleCtx`
  What a shared hole's loader receives. The keys it declares are kept with the built entry and watched for every visitor it serves; a change reloads the hole, which the shared entry answers until a purge by one of its `revalidateTags` drops it, so publish each key with a tag.
- **ShellCtx** _(interface)_ - `interface ShellCtx`
  What a partially prerendered page's `shellLoader` receives. No request, env, draft or search: the shell is shared by every visitor whose URL maps to the same params and locale.
- **ShouldRevalidate** _(type)_ - `type ShouldRevalidate = (args: ShouldRevalidateArgs) => boolean`
  A layout's say over whether its loader runs again on a client navigation. Export it from a `_layout.backend.ts` next to the loader: `export const shouldRevalidate: ShouldRevalidate = (args) => ...`.
- **ShouldRevalidateArgs** _(interface)_ - `interface ShouldRevalidateArgs`
  One client navigation, as a layout's {@link ShouldRevalidate} sees it.
- **SsrModuleLoader** _(type)_ - `type SsrModuleLoader = (id: string) => Promise<unknown>`
  Loads a module through the dev server's module graph rather than the runtime's resolver.
- **StaticBoundary** _(type)_ - `type StaticBoundary<Data, UI> = BoundaryBase<Data, UI> & { readonly mode: "static"; readonly load?: (ctx: StaticCtx) => Data | Promise<Data> }`
- **StaticBoundaryCache** _(interface)_ - `interface StaticBoundaryCache`
  Public in-memory reference cache for build-safe static boundary values. It holds no payload outside the process and is intentionally not a durable or tenant-aware cache implementation.
- **StaticBoundaryImportEdge** _(interface)_ - `interface StaticBoundaryImportEdge`
- **StaticBoundaryRoot** _(interface)_ - `interface StaticBoundaryRoot`
- **StaticCtx** _(interface)_ - `interface StaticCtx`
  Build-safe inputs available to a static boundary. It intentionally has no request/session/params API.
- **StaticPath** _(interface)_ - `interface StaticPath`
  One concrete parameterization of a dynamic route, returned by {@link GetStaticPaths}.
- **StaticPaths** _(interface)_ - `interface StaticPaths`
  What a route's `getStaticPaths` returns: the param sets to prerender + the unlisted-path policy.
- **StaticRoutes** _(interface)_ - `interface StaticRoutes`
  The static-routing facts a server needs from the route modules: which concrete paths are prerendered, plus each dynamic route's `getStaticPaths` fallback policy.
- **StatusPageOptions** _(interface)_ - `interface StatusPageOptions`
  Options shared by {@link notFound}, {@link gone}, and {@link statusPage}.
- **Submission** _(interface)_ - `interface Submission`
  An in-flight client submit - the action it targets + the `FormData` being sent. Set while the submit is pending, cleared when it settles. A component reads `submission.formData` to render an **optimistic** view (the expected result) before the server responds.
- **SubmitOptions** _(interface)_ - `interface SubmitOptions`
  Per-submit options. `revalidate: false` opts out of the post-action loader re-fetch.
- **TrustedHtml** _(type)_ - `type TrustedHtml = string & { readonly [TRUSTED_HTML_BRAND]: "trusted-html" }`
- **UIMatch** _(interface)_ - `interface UIMatch`
  One module of the rendered chain, as `useMatches` returns it.
- **UnsafeScriptDescriptor** _(interface)_ - `interface UnsafeScriptDescriptor`
  Explicit escape hatch for executable inline code. A CSP nonce is mandatory.
- **WebAppI18n** _(interface)_ - `interface WebAppI18n`
  An app's locale routing as `createWebApp` reads it: what `defineI18nRouting()` from `@nifrajs/i18n/routing` returns.
- **assertCssLoadingCompatible** _(function)_ - `assertCssLoadingCompatible: (cssCodeSplit: boolean, cssLoading: CssLoadingMode) => void`
  Guard the only Vite combination that would claim to solve the stylesheet-insertion regression while leaving the cause in place. A deferred split build can still attach CSS when a prefetched lazy chunk evaluates, so it must fail closed instead of producing a misleadingly healthy deployment.
- **assertRenderAdapterConformance** _(function)_ - `assertRenderAdapterConformance: (adapter: RenderAdapter, fixture: RenderAdapterConformanceFixture) => Promise<void>`
  Execute the observable {@link RenderAdapter} interface against a framework-specific fixture.
- **assertStaticBoundaryImports** _(function)_ - `assertStaticBoundaryImports: (roots: readonly StaticBoundaryRoot[], edges: readonly StaticBoundaryImportEdge[], requestScopedModules: ReadonlySet<string>) => void`
  Enforce the second half of the static-boundary safety boundary. A build adapter supplies the transitive module graph and the modules it has classified as request-scoped; a static root that reaches one fails before any shared shell is emitted. Keeping this check graph-shaped makes it usable by Bun/V…
- **boundaryDescriptors** _(function)_ - `boundaryDescriptors: (boundaries: readonly BoundaryRegistration[]) => ReadonlyArray<BoundaryDescriptor>`
  Validate and serialize the neutral boundary manifest. Duplicate names fail closed at startup.
- **boundaryModeKey** _(function)_ - `boundaryModeKey: (mode: BoundaryMode) => string`
  Stable mode label for adapter registries and diagnostics.
- **buildManifest** _(function)_ - `buildManifest: (files: readonly string[], importer: (file: string) => () => Promise<RouteModule>, options?: BuildManifestOptions) => Manifest`
  Build a manifest from route file paths (relative to the routes dir) + an `importer` that turns a path into a lazy module loader. Pure - no fs. Throws at boot (the loud-and-early RouteConfigError ethos) on duplicate patterns. `_layout`/`_404`/`_error`/`_loading`/`_middleware` files are special; othe…
- **canonical** _(function)_ - `canonical: (href: string) => LinkDescriptor`
  A `<link rel="canonical">` descriptor for a route's `meta.link`. The canonical URL tells search engines which URL is authoritative for a page (deduping query-string / tracking variants).
- **closeBoundary** _(function)_ - `closeBoundary: (name: string) => void`
  Close the intercept boundary `name` and return to the page underneath it: back through the history entries the boundary added when the page's entry is there, otherwise by replacing the boundary's URL with the page's. A no-op on the server, before hydration, and when `name` holds no target.
- **createClientRouter** _(function)_ - `createClientRouter: (options: ClientRouterOptions) => ClientRouter`
- **createCspPolicy** _(function)_ - `createCspPolicy: (options: CreateCspPolicyOptions) => CspPolicy`
  Create a hash-based Content-Security-Policy for nifra documents, so a page can carry a strict CSP and still be cached.
- **createHostPolicy** _(function)_ - `createHostPolicy: (options: HostPolicyOptions) => HostPolicy`
  Declare which pages and files each host serves. Hand the result to `createWebApp({ hostPolicy })` (or export it as `hostPolicy` from the framework module, which `nifra build`'s server entry reads): it is evaluated before the build's static files, the prerendered pages, the mounts and every page. On…
- **createMatcher** _(function)_ - `createMatcher: (patterns: readonly RoutePattern[]) => (path: string) => RouteMatch | null`
  Build a matcher from route patterns (built from the SAME manifest the server routes from, so client and server agree). Returns the first matching route + decoded params, or null. The query string is ignored for matching (it is not part of the route pattern).
- **createMutation** _(function)_ - `createMutation: <TData, TVariables>(fn: (variables: TVariables, context: MutationContext) => Promise<TData>, callbacks?: MutationCallbacks<TData, TVariables>) => MutationHandle<TData, TVariables>`
  Create a standalone mutation state machine - framework-agnostic, so a per-adapter `useMutation` binding just subscribes to it. Single-flight by a monotonic token: overlapping `mutate` calls each run their `fn`, but only the latest publishes state (an older, slower response can't clobber a newer one…
- **createNonceResolver** _(function)_ - `createNonceResolver: <Env = unknown>(options?: CreateNonceResolverOptions<Env>) => NonceResolver<Env>`
  Create a request-memoized CSP nonce resolver for `createWebApp`.
- **createQueryClient** _(function)_ - `createQueryClient: (options: QueryClientOptions) => QueryClient`
- **createWebApp** _(function)_ - `createWebApp: <Env = unknown>(options: CreateWebAppOptions<Env>) => ReturnType<typeof server<Env>>`
  Build a nifra app from a route manifest: every route SSRs its layout chain via `renderPage`, and a wildcard catch-all renders `_404` (or a plain 404). Reuses
- **defer** _(function)_ - `defer: <T>(promise: Promise<T>) => Deferred<T>`
  Mark a loader value as deferred - it streams in after the shell instead of blocking it. Works **anywhere** in the loader's returned data - a top-level key, or nested in objects/arrays:
- **disableDraft** _(function)_ - `disableDraft: (c: { readonly set: DraftCookieControls; }, options?: { readonly path?: string; }) => void`
  Turn draft mode **off**: clear the `__nifra_draft` cookie. Match the `path` used in `enableDraft`.
- **enableDraft** _(function)_ - `enableDraft: (c: { readonly set: DraftCookieControls; }, secret: string, options?: EnableDraftOptions) => Promise<void>`
  Turn draft mode **on** for this client by setting a signed, HttpOnly `__nifra_draft` cookie. Call it from a route you've already authorized. `secret` signs the cookie - pass the SAME secret to `createWebApp({ draftSecret })` and `withISR({ draftSecret })` so the framework can verify it.
- **enumerateStaticRoutes** _(function)_ - `enumerateStaticRoutes: (routes: readonly RouteEntry[]) => Promise<StaticRoutes>`
  Enumerate the static-routing facts `prerenderRoutes` would produce - static routes opted in via `export const prerender = true`, each `getStaticPaths` entry of a dynamic route, and each dynamic route's `fallback` policy. Pure (no rendering), so a server can compute what to hand `createWebApp` (the …
- **filePathToPattern** _(function)_ - `filePathToPattern: (file: string) => string`
  The **canonical** single pattern for a route file - all optional segments present. A file with no optionals yields its one pattern. Use {@link filePathToPatterns} to get every pattern (optionals expand the set).
- **filePathToPatterns** _(function)_ - `filePathToPatterns: (file: string) => string[]`
- **fontFace** _(function)_ - `fontFace: (face: FontFace) => string`
  Build a single `@font-face` CSS rule. Defaults to `font-display: swap`; infers each source's `format()` from its extension. All values are CSS-escaped, so a dynamic family/URL can't inject CSS. Put the result in a stylesheet your app imports (nifra's CSS pipeline bundles + links it).
- **fontPreload** _(function)_ - `fontPreload: (input: FontPreloadInput) => LinkDescriptor`
  Build a font preload as a `<link>` attribute set for a route/layout's `meta.link` - nifra injects it into `<head>` (`<link rel="preload" as="font" type="font/woff2" crossorigin="anonymous">`). Values are escaped at injection by the head renderer. Preloading the font file removes a render-blocking r…
- **generateClientEntry** _(function)_ - `generateClientEntry: (manifest: Manifest, options: GenerateClientEntryOptions) => string`
- **generateServerManifest** _(function)_ - `generateServerManifest: (manifest: Manifest, options: GenerateServerManifestOptions) => string`
- **getBrowserNavigate** _(function)_ - `getBrowserNavigate: () => BrowserNavigate | undefined`
  The active browser navigate, or `undefined` on the server / before `installHistory` has run. A binding calls it when present and falls back to native navigation otherwise.
- **gone** _(function)_ - `gone: (options?: StatusPageOptions) => never`
  Render a terminal page at status **410 Gone**. `throw` it from a loader for a record that existed and was deliberately removed - a withdrawn listing, a deleted post.
- **hashQueryKey** _(function)_ - `hashQueryKey: (key: unknown) => string`
  Hash a query key to a stable cache string. Object keys are sorted; arrays keep order. Keys must be serializable - a function/symbol in the key throws. Query-key objects are cached by identity, so treat them as immutable after hashing. Mirrors TanStack Query's structural hashing.
- **href** _(function)_ - `href: <K extends Pattern>(options: HrefOptions<K>) => Href<K>`
  The in-app URL for a route: the pattern filled with `params` (each value encoded as one path segment), then `search` serialized as the router reads it, then the `hash`. `to` is a key of the generated route table, so a misspelt route, a missing or misspelt param and a `search` that breaks the route'…
- **isCacheablePage** _(const)_ - `isCacheablePage: (req: Request, res: Response) => boolean`
  Whether `res` may be stored by a shared cache and served to anyone requesting `req`'s URL: a full-document `GET` 200 `text/html` with no Set-Cookie, no `private`/`no-store`, no `Vary` beyond the data/swap headers, and, for a request carrying a cookie or Authorization or accepted by an authenticatio…
- **isDraftEnabled** _(function)_ - `isDraftEnabled: (request: Request, secret: string) => Promise<boolean>`
  Whether `request` carries a **valid**, unexpired signed draft cookie (constant-time verify via `unsignValue`). `createWebApp` uses it to set `ctx.draft`; `withISR` uses it to bypass the cache for editors. A missing, forged, tampered, or expired cookie returns `false`.
- **isHostPolicy** _(function)_ - `isHostPolicy: (value: unknown) => value is HostPolicy`
  Whether `value` came from {@link createHostPolicy}.
- **isInertHref** _(function)_ - `isInertHref: (value: string) => boolean`
  Whether `value` is what `href()` and `rawHref()` return for input they refused.
- **jsonLd** _(function)_ - `jsonLd: (data: Record<string, unknown>) => ScriptDescriptor`
  Build a JSON-LD `<script type="application/ld+json">` entry for a route's `meta.script` from a plain object. `JSON.stringify` produces the body; the head renderer breakout-escapes it (see `escapeScriptContent`), so a string field containing `</script>` is embedded safely.
- **localeOfProps** _(function)_ - `localeOfProps: (props: RenderProps | undefined) => PageLocale | undefined`
  The locale of the page `props` render: the server's answer on SSR, else the one the client names from `props.path`. What every adapter's `useLocale` reads.
- **memoizeSearchSchema** _(function)_ - `memoizeSearchSchema: <S extends StandardSchemaV1>(schema: S) => S`
  Reuse a deterministic search schema's validation within one server request. Opt in for validators that depend only on the input, leave it unchanged, and return plain search data. Every schema on a route's chain must be wrapped, or none of the chain is reused. Each reader gets its own copy. Use the …
- **mergeHeads** _(function)_ - `mergeHeads: (heads: readonly Meta[]) => Meta`
  Merge a layout chain's heads, outermost first: `title`/`lang`/`dir` are nearest-wins, and `meta`/`link`/`script` concatenate in chain order.
- **nifraScriptHashes** _(function)_ - `nifraScriptHashes: (adapter: RenderAdapter) => Promise<readonly string[]>`
  The `'sha256-…'` sources for the constant inline scripts nifra writes into a document rendered with `adapter`: the pre-hydration form guard and the adapter's hydration head. For a CSP set outside the app (a proxy, a CDN rule); {@link createCspPolicy} computes the same list itself.
- **normalizeCssLoading** _(function)_ - `normalizeCssLoading: (value: unknown) => CssLoadingMode`
  Runtime validation for JavaScript callers, generated manifests, and hand-authored integrations.
- **notFound** _(function)_ - `notFound: (options?: StatusPageOptions) => never`
  Render the nearest `_404` page at status **404**. `throw` it from a loader when the record does not exist.
- **onHrefRefused** _(function)_ - `onHrefRefused: (report: (refusal: HrefRefusal) => void) => () => void`
  Take over what happens when `href()` or `rawHref()` refuses a value. `report` runs for every refusal, in place of the default `console.error`, so an app can send them to its error tracker or count them; pass `console.error` to keep the default as well. Returns a function that removes it. One report…
- **openGraph** _(function)_ - `openGraph: (input: OpenGraphInput) => MetaDescriptor[]`
  Build the Open Graph `<meta property="og:*">` entries for a route's `meta.meta`. Returns only the properties you supplied (plus `og:type`, defaulting to `"website"`), so it composes with other meta.
- **pageLocaleIn** _(function)_ - `pageLocaleIn: (config: PageLocales, path: string) => PageLocale | undefined`
  The locale a path is in, by the rule `@nifrajs/i18n/routing`'s `localeOf` follows: a first path segment that names a served locale, ignoring ASCII case, or else the default.
- **prerenderedPageReader** _(function)_ - `prerenderedPageReader: (options: PrerenderedPageReaderOptions) => (pathname: string) => Promise<string | undefined>`
  Read a self-hosted build's prerendered pages for `createWebApp`'s `prerenderedPages`. Only the build's own files are reachable, each opened only once its real path is inside `dir`, so a link planted in the deployed tree cannot point a page elsewhere. A deploy's files do not change while it runs, so…
- **previewEndpoint** _(function)_ - `previewEndpoint: (options: PreviewEndpointOptions) => (request: Request) => Promise<Response>`
  A **preview / draft-mode entry point** - a `fetch` handler that checks a preview token, turns draft mode on, and redirects the editor to the page they wanted. `GET` with `?token=<secret>&to=/some/path`; mount it on a nifra route, e.g. `app.get("/api/preview", (c) => handler(c.req))`.
- **queryKey** _(function)_ - `queryKey: { <T = unknown, K extends readonly unknown[] = readonly unknown[]>(key: K): K & QueryKey<T>; <T = unknown, K = unknown>(key: K): K & QueryKey<T>; }`
  Type a key with the data stored under it. The same key, typed. Name the data type and the key keeps its array type, so `queryKey<Todo[]>(["todos"])` can still be spread or indexed.
- **rawHref** _(function)_ - `rawHref: (path: string) => Href`
  An {@link Href} for a same-origin path built elsewhere: a CMS link, a `@nifrajs/content` page, a public file such as `/llms.txt`. The path is returned as written, never encoded, after `isSameOriginPath` (the check `redirect()` makes) accepts it: one leading `/`, not `//`, no backslash and no contro…
- **redirect** _(function)_ - `redirect: { (location: Href, options?: RedirectOptions & { readonly external?: false; }): ResponseResult; (location: string, options: RedirectOptions & { readonly external: true; }): ResponseResult; }`
  Build a redirect - return it from a route `action` for the Post/Redirect/Get pattern (POST mutates, 303 sends the browser to a fresh GET, so a reload doesn't re-submit). Defaults to 303 (See Other); pass `{ status: 307 }` or `{ status: 308 }` to preserve the method.
- **registerBlocker** _(function)_ - `registerBlocker: (shouldBlock: BlockerFunction, onChange: (blocker: Blocker) => void) => () => void`
  Register a navigation guard, returning an unregister function. `onChange` is called with the current {@link Blocker} whenever its state changes (so the adapter can re-render its confirmation UI). Before `installHistory` has run (SSR, pre-hydration), there's no controller: registration is a no-op an…
- **renderPage** _(function)_ - `renderPage: (options: RenderPageInput) => MaybePromise<Response>`
  Server: render a full HTML document for a page - the adapter's hydration head + the SSR markup (**streamed**) + the serialized loader data + the client module - as a `Response`. The shell (`<head>` + the open container) flushes first, the adapter's app stream follows, then the tail (data globals + …
- **renderPageResult** _(function)_ - `renderPageResult: (options: RenderPageInput) => MaybePromise<RenderedPage>`
- **resolveChainMeta** _(function)_ - `resolveChainMeta: (metas: readonly (MetaInput | undefined)[], layoutData: readonly unknown[] | undefined, args: MetaArgs) => Meta[]`
  Resolve a route's `meta` chain, outermost layout first and the page last. The page's `meta` gets `args`; a layout's gets its own loader data as `data` (`null` when it has no loader), the value its component renders. The SSR head and a soft navigation both resolve through this, so they match.
- **resolveDynamicBoundaries** _(function)_ - `resolveDynamicBoundaries: (boundaries: readonly BoundaryRegistration[], context: BoundaryRequestCtx) => Promise<BoundaryStates>`
  Resolve all dynamic boundaries concurrently. Each receives a fresh frozen context object; one failure becomes that boundary's error state and never rejects a sibling or exposes sibling data. Static/intercepting modes remain `unresolved` until their phase-specific runtime owns them.
- **resolveMeta** _(function)_ - `resolveMeta: (meta: MetaInput | undefined, args: MetaArgs) => Meta`
  Resolve a route's `meta` export - a static object, or a function of the route's data/params.
- **resolvePublicPath** _(function)_ - `resolvePublicPath: (root: string, pathname: string) => string | undefined`
  Resolve a URL pathname to an absolute path **confined** to `root`, or `undefined` if it escapes.
- **resolveStaticBoundaries** _(function)_ - `resolveStaticBoundaries: (boundaries: readonly BoundaryRegistration[], context: StaticCtx, cache?: StaticBoundaryCache) => Promise<BoundaryStates>`
  Resolve only explicitly annotated static boundaries with a request-free build context. Dynamic and intercepting boundaries remain unresolved. Values are cached by boundary object identity in the supplied in-memory cache, so a worker instance does not repeat a build-safe computation per request. A r…
- **revalidate** _(function)_ - `revalidate: <T>(paths: readonly string[], data: T, options?: RevalidateOptions) => RevalidateResult<T>`
  Return this from an action to declare which routes the mutation changed (alongside the action's `data`). `createWebApp` sets the `X-Nifra-Revalidate` response header; after the submit the client marks those cached routes stale - refetching the active one and any mounted fetcher showing them - so a …
- **revalidateEndpoint** _(function)_ - `revalidateEndpoint: (options: RevalidateEndpointOptions) => (req: Request, platform?: ISRPlatform) => Promise<Response>`
  An **on-demand revalidation** (purge) endpoint - a `fetch` handler that drops cached pages by path or invalidates every entry carrying a tag. `POST` with the secret in the token header and either `?path=/blog/x`, `?tag=products`, a JSON `{ "path": "/blog/x" }` / `{ "tag": "products" }` body, or a b…
- **rotateIdentityEpoch** _(function)_ - `rotateIdentityEpoch: (c: IdentityEpochContext) => void`
  Rotate the identity epoch from a flow that changes who is signed in without changing a cookie `createWebApp` watches - say, a session kept server-side under a cookie whose value stays the same. Every tab then drops the pages it kept alive for the previous visitor.
- **sanitizeHtml** _(function)_ - `sanitizeHtml: (value: string, sanitizer: HtmlSanitizer) => SanitizedHtml`
  Run untrusted markup through an explicit sanitizer before it reaches a raw-HTML adapter.
- **sanitizedHtml** _(const)_ - `sanitizedHtml: (value: string, sanitizer: HtmlSanitizer) => SanitizedHtml`
  Explicit sanitized-content vocabulary for callers and security audits.
- **searchOf** _(function)_ - `searchOf: (searchSchema: StandardSchemaV1 | undefined, rawSearch: string) => Record<string, unknown>`
  The search a route sees for a raw URL query: parsed, then validated against a single `searchSchema` when the route declares one (failing closed to its defaults), or the raw parsed query otherwise. A one-link {@link searchOfChain}; use that directly for a layout+page chain. Both the server (`renderP…
- **searchOfChain** _(function)_ - `searchOfChain: (schemas: readonly (StandardSchemaV1 | undefined)[], rawSearch: string) => Record<string, unknown>`
  The search for a route whose effective schema is a CHAIN - a `_layout` may declare `searchSchema` for shared keys (`?org`, `?theme`) and each page declares its own. The raw query is validated against every schema in the chain (outermost layout first, page last) and their outputs are merged, page-wi…
- **serializeData** _(function)_ - `serializeData: (data: unknown) => string`
  Serialize loader data for embedding inside an inline `<script>`. `JSON.stringify` alone is NOT safe there: a string containing `</script>` or `<!--` would break out of the script element (an XSS vector). Escape `<`/`>` to `\uXXXX`, plus the U+2028/U+2029 separators. The result is JSON text: read it…
- **serializeSearch** _(function)_ - `serializeSearch: (value: Record<string, unknown>, codec?: SearchCodec) => string`
  Serialize a structured search object back to a query string (leading `?`, or `""` when empty).
- **setBlockerController** _(function)_ - `setBlockerController: (controller: BlockerController | undefined) => void`
  Register (or clear, with `undefined`) the blocker controller - called by `installHistory`. Not for app use.
- **setBrowserNavigate** _(function)_ - `setBrowserNavigate: (navigate: BrowserNavigate | undefined, router?: ClientRouter, close?: (name: string) => void) => void`
  Register (or clear, with `undefined`) the browser navigate, its router and its boundary close - called by `installHistory`. Not for app use.
- **setSsrModuleLoader** _(function)_ - `setSsrModuleLoader: (load: SsrModuleLoader | undefined) => void`
  Publish or clear the dev server's SSR module loader.
- **ssrModuleLoader** _(function)_ - `ssrModuleLoader: () => SsrModuleLoader | undefined`
  Return the dev server's SSR module loader, when one owns SSR resolution.
- **startDynamicBoundaries** _(function)_ - `startDynamicBoundaries: (boundaries: readonly BoundaryRegistration[], context: BoundaryRequestCtx) => DynamicBoundaryBatch`
  Start all dynamic boundary loads at once without making the page wait for the slowest sibling. The initial states contain `status: "pending"`; callers that support deferred values can attach each `pending.promise` to its own slot. `complete` still provides settled, isolated states to non-streaming …
- **statusPage** _(function)_ - `statusPage: (status: number, options?: StatusPageOptions) => never`
  Render a terminal page at any 4xx/5xx status - the escape hatch behind {@link notFound} and {@link gone} (402, 451, …). Uses `_<status>.tsx` if present, otherwise `_404`.
- **trustHtml** _(function)_ - `trustHtml: (value: string) => TrustedHtml`
  Mark already-sanitized or application-owned HTML for an intentional raw-HTML adapter sink.
- **unsafeInlineScript** _(function)_ - `unsafeInlineScript: (content: string, options: { readonly nonce: string; readonly type?: "module" | "text/javascript"; }) => UnsafeScriptDescriptor`
  Deliberately unsafe escape hatch for executable inline code. The required nonce keeps the result compatible with a strict CSP and makes the security-sensitive choice visible at the call site.
- **webProjectEvidence** _(function)_ - `webProjectEvidence: (source: unknown) => Promise<import("@nifrajs/core/evidence").ProjectEvidenceSnapshot>`
  Resolve one composed, token-only evidence snapshot for a web app and its mounted surfaces.
- **withISR** _(function)_ - `withISR: (app: ISRApp, options: ISROptions) => (req: Request, platform?: ISRPlatform) => Promise<Response>`
  Wrap a nifra app with **Incremental Static Regeneration**: a cacheable page is served from {@link CacheStore} when fresh, served **stale while a fresh copy regenerates in the background** (`platform.waitUntil` on edge), or rendered + stored on a miss. Framework-agnostic (it caches the rendered byte…

### `@nifrajs/web/backend-only`

_No named exports (side-effect entrypoint)._

### `@nifrajs/web/build`

- **BUILD_TARGETS** _(const)_ - `BUILD_TARGETS: readonly ["bun", "node", "deno", "cloudflare", "vercel", "static"]`
  A deploy target `nifra build --target <t>` can emit. `static` is pure SSG (no server).
- **BuildClientOptions** _(interface)_ - `interface BuildClientOptions`
- **BuildManifest** _(interface)_ - `interface BuildManifest`
- **BuildServerOptions** _(interface)_ - `interface BuildServerOptions`
- **BuildTarget** _(type)_ - `type BuildTarget = (typeof BUILD_TARGETS)[number]`
- **BuildTargetOptions** _(interface)_ - `interface BuildTargetOptions`
- **BuildTargetPlan** _(type)_ - `type BuildTargetPlan = StaticBuildTargetPlan | ServerBuildTargetPlan`
- **BuildTargetResult** _(interface)_ - `interface BuildTargetResult`
  The result of a target build - the deploy dir + the client manifest + an optional size report.
- **Bundler** _(interface)_ - `interface Bundler`
  A build-tool STRATEGY for {@link buildTargetWith} - the two bundling steps, and nothing else. Everything around them (server-entry codegen, deploy assembly, prerender, size report) is bundler-agnostic and lives in `buildTargetWith`, so a second bundler (Vite) is this interface, not a second orchest…
- **ChunkSize** _(interface)_ - `interface ChunkSize`
  One emitted chunk's measured size, in raw bytes + gzipped bytes (over-the-wire weight).
- **ClientRouteAssets** _(interface)_ - `interface ClientRouteAssets`
- **ClientRouteSize** _(interface)_ - `interface ClientRouteSize`
- **CloudflarePagesRoutes** _(interface)_ - `interface CloudflarePagesRoutes`
  A Cloudflare Pages `_routes.json` document. `exclude`d paths are served straight from the CDN (the Function/worker is NOT invoked); everything else in `include` hits the worker.
- **CloudflarePagesRoutesOptions** _(interface)_ - `interface CloudflarePagesRoutesOptions`
- **CloudflareRouteRules** _(interface)_ - `interface CloudflareRouteRules`
- **DEPLOYMENT_ADAPTER_API_VERSION** _(const)_ - `DEPLOYMENT_ADAPTER_API_VERSION: 1`
- **DeploymentAdapterBuildInput** _(interface)_ - `interface DeploymentAdapterBuildInput<T>`
- **DeploymentAdapterBuildResult** _(interface)_ - `interface DeploymentAdapterBuildResult<T>`
- **DeploymentAdapterContext** _(interface)_ - `interface DeploymentAdapterContext`
  Stable facts passed to an adapter after the selected built-in target has been assembled.
- **DeploymentAdapterFile** _(interface)_ - `interface DeploymentAdapterFile`
  A portable file an adapter wants to add to the finished deploy directory.
- **DeploymentAdapterOutput** _(interface)_ - `interface DeploymentAdapterOutput`
  Files and deploy/run guidance emitted by a deployment adapter.
- **DeploymentTargetAdapter** _(interface)_ - `interface DeploymentTargetAdapter`
  A versioned public deployment adapter. `baseTarget` selects Nifra's runtime/build semantics; the adapter only describes packaging metadata and files. `componentPipeline` must be true for an adapter to opt into Nifra's separate coordinated component pipeline.
- **HostReachOptions** _(interface)_ - `interface HostReachOptions`
- **HostReachReport** _(interface)_ - `interface HostReachReport`
- **HostReachResult** _(interface)_ - `interface HostReachResult`
  One request the check made.
- **ManifestDrift** _(interface)_ - `interface ManifestDrift`
  A drift finding between a committed server-manifest and the live `routes/` tree.
- **NodeBuiltinFinding** _(interface)_ - `interface NodeBuiltinFinding`
  One `node:`-builtin-in-the-client finding: the offending builtin, the emitted chunk it landed in, and the shortest USER-module import chain that pulled it there (entry → … → builtin).
- **PrerenderApp** _(interface)_ - `interface PrerenderApp`
  Minimal app surface the driver needs - just a fetch handler (a built `createWebApp`).
- **PrerenderAppLike** _(interface)_ - `interface PrerenderAppLike`
  Minimal app surface `buildTarget`'s static path needs - a fetch handler (a built `createWebApp`).
- **PrerenderEntry** _(interface)_ - `interface PrerenderEntry`
- **PrerenderOptions** _(interface)_ - `interface PrerenderOptions`
- **PrerenderResult** _(interface)_ - `interface PrerenderResult`
- **SERVER_ENTRY_OPTIONS** _(const)_ - `SERVER_ENTRY_OPTIONS: readonly ["apiPrefix", "apiStrip", "mounts", "csp", "nonce", "i18n", "hostPolicy", "live", "keepAlive"]`
  The `createWebApp` options a generated server entry can import from the app's framework module.
- **SERVER_ONLY_MARKER** _(const)_ - `SERVER_ONLY_MARKER: "@nifrajs/web/backend-only"`
  The marker specifier an author imports to opt a module into the client-leak guard. Matched on the import edge's *as-written* `original` first (the robust signal: it's exactly what the author typed, before Bun resolves it to `src/backend-only.ts` / `dist/backend-only.js`).
- **SecretExemption** _(interface)_ - `interface SecretExemption`
  One reviewed false positive. A file scope exempts a rule throughout that file. For `private-env-value`, an env scope exempts every finding sourced from that variable anywhere in scanned output.
- **SecretRule** _(type)_ - `type SecretRule = | "private-key" | "credential-url" | "key-format" | "assigned-secret" | "private-env-value"`
- **ServerBuild** _(interface)_ - `interface ServerBuild`
  The built worker bundle - point your `wrangler.toml`'s `main` at `worker`.
- **ServerBuildTarget** _(type)_ - `type ServerBuildTarget = "browser" | "node" | "bun"`
- **ServerBuildTargetPlan** _(interface)_ - `interface ServerBuildTargetPlan`
- **ServerEntryClientIp** _(type)_ - `type ServerEntryClientIp = "platform"`
  Where `c.clientIp` comes from in a generated server entry. Left out (the default), an edge target has no caller address at all and a self-hosting target uses the socket peer. `"platform"` also trusts the header an edge target's platform overwrites at its edge (see {@link PLATFORM_CLIENT_IP_HEADERS}…
- **ServerEntryOption** _(type)_ - `type ServerEntryOption = (typeof SERVER_ENTRY_OPTIONS)[number]`
- **ServerEntryOptionImports** _(type)_ - `type ServerEntryOptionImports = Readonly<Partial<Record<ServerEntryOption, string>>>`
  Each importable option mapped to the specifier of the module that exports it.
- **ServerEntrySelfHost** _(interface)_ - `interface ServerEntrySelfHost`
  Settings the server of a self-hosting target (`bun`, `node`, `deno`) starts with; an edge target has no process of its own and ignores them. `gracefulSignals` stops the server gracefully on SIGTERM and SIGINT (`docker stop`, Ctrl-C): `true`, or the `{ drainMs, delayMs }` its `stop()` takes. `idleTi…
- **ServerOnlyFinding** _(interface)_ - `interface ServerOnlyFinding`
  One `server-only`-module-in-the-client finding: the offending module (the as-written marker-import chain's tail before the marker), the emitted chunk it landed in, and the shortest USER-module import chain that pulled it there (entry → … → the server-only module).
- **ServerPrerenderedPage** _(interface)_ - `interface ServerPrerenderedPage`
  One page a self-hosting build prerendered: its file and the headers it is served with.
- **SizeReport** _(interface)_ - `interface SizeReport`
  A whole build's size report - every chunk (largest first) + the totals.
- **StaticBuildTargetPlan** _(interface)_ - `interface StaticBuildTargetPlan`
- **VercelRuntime** _(type)_ - `type VercelRuntime = "edge" | "node"`
  Ordinary Vercel SSR uses Edge unless Node is explicitly selected.
- **aggregateSizeReport** _(function)_ - `aggregateSizeReport: (chunks: readonly ChunkSize[]) => SizeReport`
  Aggregate a list of measured chunks into a {@link SizeReport}: sort biggest-gzip-first (ties broken by raw bytes, then name for stable output) and sum the totals. Pure - the measurement (reading the file + gzipping it) happens in the orchestrator; this is the deterministic, unit-testable core.
- **buildAssetPaths** _(function)_ - `buildAssetPaths: (client: BuildManifest) => string[]`
  Every file a client build emitted, by request path: its `assets` and the `public/` files it copied.
- **buildClient** _(function)_ - `buildClient: (options: BuildClientOptions) => Promise<BuildManifest>`
  Build the client bundle for a file-routed app. Writes the hashed assets + `manifest.json` to `outDir` and returns the manifest. Throws (with the bundler logs) on build failure - never silently ships a broken bundle.
- **buildServer** _(function)_ - `buildServer: (options: BuildServerOptions) => Promise<ServerBuild>`
  Build a self-contained **worker bundle** for a file-routed app on a disk-less edge (Cloudflare Workers / workerd). Discovers routes (build-time fs), codegens the static-import server manifest (`generateServerManifest`, written next to `serverEntry`), then bundles `serverEntry` with `Bun.build` usin…
- **buildTarget** _(function)_ - `buildTarget: (target: BuildTarget, options: BuildTargetOptions) => Promise<BuildTargetResult>`
  Build a full deploy dir for `target` using the default Bun bundler. See {@link buildTargetWith}.
- **buildTargetWith** _(function)_ - `buildTargetWith: (target: BuildTarget, options: BuildTargetOptions, bundler: Bundler) => Promise<BuildTargetResult>`
  The bundler-agnostic deploy orchestrator: everything `buildTarget` does EXCEPT the two bundling steps, which come from `bundler`. `buildTarget` passes {@link bunBundler}; `buildTargetVite` (`@nifrajs/web/build-vite`) passes the Vite strategy. One orchestrator, so the deploy-dir shape, server-entry …
- **buildWithDeploymentAdapter** _(function)_ - `buildWithDeploymentAdapter: <T>(input: DeploymentAdapterBuildInput<T>) => Promise<DeploymentAdapterBuildResult<T>>`
  Build a base target and publish adapter additions as one transaction. A failed base build, adapter, validation, secret scan or publish leaves the prior output directory in place.
- **bunBundler** _(const)_ - `bunBundler: Bundler`
  The default (Bun) strategy - `buildClient`/`buildServer` from this module.
- **checkHostReach** _(function)_ - `checkHostReach: (options: HostReachOptions) => Promise<HostReachReport>`
  Render each page on `host`, then fetch every same-origin file each page references, following scripts' imports and stylesheets' `url()`s, and expect 200 for all of them; then expect each `refused` path to answer `refusedStatus`. Cross-origin references are skipped: they are not this app's to serve.
- **clientRouteAssets** _(function)_ - `clientRouteAssets: (manifest: BuildManifest, routes: readonly (Pick<RouteEntry, "id" | "pattern"> & { readonly hydrate?: boolean | "unknown"; })[], imports: ReadonlyMap<string, readonly string[]>) => readonly ClientRout…`
  The client entry plus the matched page and layout chunks and their eager dependencies.
- **cloudflarePagesRoutes** _(function)_ - `cloudflarePagesRoutes: (options: CloudflarePagesRoutesOptions) => CloudflarePagesRoutes`
  Build a Cloudflare Pages `_routes.json` for a HYBRID SSG deploy: the prerendered HTML + their static `_data.json` + the asset bundle are `exclude`d (CDN serves them directly), and everything else falls through to the SSR `_worker.js`. Write the result to `dist/_routes.json`.
- **cloudflareRouteRules** _(function)_ - `cloudflareRouteRules: (publicFiles: readonly string[], routePatterns: readonly string[]) => CloudflareRouteRules`
  Build the cloudflare `_routes.json` rules for a set of copied public files, within Cloudflare's budget.
- **copyPublicDir** _(function)_ - `copyPublicDir: (from: string, to: string) => Promise<string[]>`
  Copy `from` into `to`, returning the URL paths copied (sorted). Hidden entries other than `.well-known` are skipped, as development never serves them: every target ships this list, and a CDN-hosted one serves whatever was copied.
- **dataFileFor** _(function)_ - `dataFileFor: (pattern: string) => string`
  The static loader-data file next to a route's `index.html`: `/` → `_data.json`, `/a/b` → `a/b/_data.json`. The client fetches it on soft-nav into a prerendered route (no worker).
- **detectNodeBuiltinsInClient** _(function)_ - `detectNodeBuiltinsInClient: (graph: ClientModuleGraph) => ReadonlyArray<NodeBuiltinFinding>`
  Scan a build's metafile for any `node:` builtin that a USER module pulled into a CLIENT output chunk, returning a sorted, deduped list of {@link NodeBuiltinFinding}s. Three graph facts combine so the report is precise AND actionable: 1. **What the user wrote** - only builtins imported by a NON-`nod…
- **detectServerOnlyInClient** _(function)_ - `detectServerOnlyInClient: (graph: ClientModuleGraph) => ReadonlyArray<ServerOnlyFinding>`
  Scan a build's metafile for any module that opts into the `server-only` marker (a side-effect `import "@nifrajs/web/backend-only"`) yet landed in a CLIENT output chunk, returning a sorted, deduped list of {@link ServerOnlyFinding}s. Mirrors {@link detectNodeBuiltinsInClient}: it reads the SAME grap…
- **diffManifestRoutes** _(function)_ - `diffManifestRoutes: (manifestFiles: readonly string[], discoveredFiles: readonly string[]) => ManifestDrift`
  Diff the route files a committed server-manifest imports against the files freshly discovered in `routes/`. Returns the `missing` (in routes/, not in manifest - stale manifest) and `extra` (in manifest, gone from routes/ - dangling import) sets. Empty arrays ⇒ in sync. Pure - the caller supplies bo…
- **formatBytes** _(function)_ - `formatBytes: (bytes: number) => string`
  Human-readable byte count: `B`/`KB`/`MB` with one decimal above 1 KB (e.g. `12.3 KB`). Pure.
- **formatManifestDrift** _(function)_ - `formatManifestDrift: (drift: ManifestDrift, manifestPath?: string) => string | undefined`
  Format a {@link ManifestDrift} as a named, actionable error message, or `undefined` when in sync. Names the exact missing/extra routes + the one fix (regenerate the manifest by re-running the build). `manifestPath` is shown for the dev to locate the stale file. Pure.
- **formatNodeBuiltinLeak** _(function)_ - `formatNodeBuiltinLeak: (findings: ReadonlyArray<NodeBuiltinFinding>) => string | undefined`
  The build-failing message for `node:` builtins that reached the client bundle. `undefined` ⇒ clean.
- **formatServerOnlyLeak** _(function)_ - `formatServerOnlyLeak: (findings: ReadonlyArray<ServerOnlyFinding>) => string | undefined`
  The build-failing message for `server-only`-marked modules that reached the client. `undefined` ⇒ clean.
- **generateServerEntry** _(function)_ - `generateServerEntry: (options: { readonly target: BuildTarget; readonly vercelRuntime?: VercelRuntime; readonly adapterImport: string; readonly backendImport?: string; readonly useImport?: string; readonly optionImports…`
  Codegen the per-target **server entry** module (source text) for `buildServer` to bundle. It imports the app's `adapter` (from `framework.ts`), the optional `backend` (from `backend.ts`), and the generated `{ manifest, clientEntry }` (from `./server-manifest`), builds `createWebApp`, then wires the…
- **htmlFileFor** _(function)_ - `htmlFileFor: (pattern: string) => string`
  Map a route path to its output file: `/` → `index.html`, `/a/b` → `a/b/index.html`. Segments are written decoded (`/caf%C3%A9` → `café/index.html`) because a static host decodes the request path before it looks for a file; a segment with no such file name stays as written.
- **importGlobPlugin** _(function)_ - `importGlobPlugin: (options: { readonly root: string; }) => BunPlugin`
  Expand `import.meta.glob` in the app's own modules, for `Bun.build`. `root` is the app root, which a pattern starting with `/` is read from. Installed packages are left as published. Register it after every plugin that loads app modules itself (a server-function stub must win over it). For those mo…
- **isBuildTarget** _(function)_ - `isBuildTarget: (value: string) => value is BuildTarget`
  A type guard narrowing an arbitrary string to a {@link BuildTarget}.
- **isManifestInSync** _(function)_ - `isManifestInSync: (drift: ManifestDrift) => boolean`
  True when a drift report is clean (no missing + no extra routes).
- **parseBuildTarget** _(function)_ - `parseBuildTarget: (value: string, label?: string) => BuildTarget`
  `value` as a {@link BuildTarget}, or throw naming the valid ones (and the renamed `cf-pages`).
- **parseManifestBuildAssets** _(function)_ - `parseManifestBuildAssets: (source: string) => string[] | undefined`
  The baked `buildAssets` set in a committed server-manifest, or `undefined` when it bakes none. Pure.
- **parseManifestClientEntry** _(function)_ - `parseManifestClientEntry: (source: string) => string | undefined`
  The baked `clientEntry` URL in a committed server-manifest, or `undefined` if absent. Pure.
- **parseManifestCopyChunks** _(function)_ - `parseManifestCopyChunks: (source: string) => Record<string, string> | undefined`
  The baked `copyChunks` map in a committed server-manifest, or `undefined` when it has none. Pure.
- **parseManifestCssLoading** _(function)_ - `parseManifestCssLoading: (source: string) => CssLoadingMode | undefined`
  The baked framework stylesheet activation mode, or `undefined` for an older manifest. Pure.
- **parseManifestRouteFiles** _(function)_ - `parseManifestRouteFiles: (source: string, _routesPrefix?: string) => string[]`
  Extract the route-relative file list a committed server-manifest declares, as the same `routes/`-relative keys `discoverRoutes` produces (e.g. `docs/index.tsx`). Reads the route map's KEYS, which carry the file extension and no directory prefix - exactly discovery's shape - so the result is indepen…
- **parseManifestRouteStyles** _(function)_ - `parseManifestRouteStyles: (source: string) => Record<string, string[]>`
  The baked per-route `routeStyles` map in a committed server-manifest (empty if absent/unparseable). Pure.
- **parseManifestStyles** _(function)_ - `parseManifestStyles: (source: string) => string[]`
  The baked top-level `styles` array in a committed server-manifest (empty if absent/unparseable). Pure.
- **planBuildTarget** _(function)_ - `planBuildTarget: (target: BuildTarget, outDir: string, vercelRuntime?: VercelRuntime) => BuildTargetPlan`
  Resolve the target-specific deploy shape before any bundling starts. Keeping this decision pure means Bun and Vite strategies share the same output filename, server target, and hand-off text; the filesystem emitter only has to execute the plan.
- **preactDedupePlugin** _(const)_ - `preactDedupePlugin: (from: string) => BunPlugin`
- **prerenderRoutes** _(function)_ - `prerenderRoutes: (options: PrerenderOptions) => Promise<PrerenderResult>`
- **publicEnvDefines** _(function)_ - `publicEnvDefines: (prefix: string, env: Readonly<Record<string, string | undefined>>) => Record<string, string>`
- **reactDedupePlugin** _(const)_ - `reactDedupePlugin: (from: string) => BunPlugin`
- **renderSizeReport** _(function)_ - `renderSizeReport: (report: SizeReport) => string`
  Render a {@link SizeReport} as a terse aligned table (biggest first) with a totals row - the text `nifra build --report` prints. Pure (string in, string out) so the formatting is unit-testable.
- **resyncServerManifestSource** _(function)_ - `resyncServerManifestSource: (source: string, manifest: Parameters<typeof generateServerManifest>[0], routesPrefix: string) => string`
  Re-emit a committed server-manifest from a freshly-discovered route tree, PRESERVING its baked client-asset references (`clientEntry` / `styles` / `routeStyles`) and its eager-vs-lazy shape. This is what makes `nifra sync-manifest` a route-table refresh (renamed / added / removed routes) that does …
- **serverFnStubPlugin** _(const)_ - `serverFnStubPlugin: () => BunPlugin`
  Server functions in the CLIENT build: replace each `*.fn.ts` module with stubs that call the routes the server mounted, so the function bodies - and everything they import - never reach a browser.
- **svelteDedupePlugin** _(const)_ - `svelteDedupePlugin: (from: string) => BunPlugin`
  Dedupe Svelte to a single copy - the Svelte analogue of `reactDedupePlugin`/`preactDedupePlugin`, closing the same class of bug for Svelte (which had NO build-time dedup before). A workspace- or file-linked `@nifrajs/web-svelte` can resolve its OWN `svelte` (e.g. a sibling repo's install store) whi…
- **validateVercelRuntime** _(function)_ - `validateVercelRuntime: (target: BuildTarget, runtime: unknown) => void`
  Validate before any deploy directory is cleared, including untyped config/API callers.
- **zoneGuardPlugin** _(function)_ - `zoneGuardPlugin: (options: ZoneGuardOptions) => BunPlugin`

### `@nifrajs/web/build-vite`

- **BuildClientViteOptions** _(interface)_ - `interface BuildClientViteOptions`
  Options for {@link buildClientVite} - the Bun {@link BuildClientOptions} minus Bun-plugin specifics, plus the Vite plugin list the app injects for its transforms.
- **BuildServerViteOptions** _(interface)_ - `interface BuildServerViteOptions`
  Options for {@link buildServerVite} - the same surface as `buildServer` minus Bun-plugin specifics.
- **buildClientVite** _(function)_ - `buildClientVite: (options: BuildClientViteOptions) => Promise<BuildManifest>`
  Build the client bundle with Vite, emitting the SAME {@link BuildManifest} `buildClient` (Bun) does: a content-hashed entry, per-route chunk lists, aggregate + per-route CSS, and copied `public/` files.
- **buildServerVite** _(function)_ - `buildServerVite: (options: BuildServerViteOptions) => Promise<ServerBuild>`
  Build the SSR worker with Vite, emitting the SAME {@link ServerBuild} `buildServer` (Bun) does: a self-contained worker bundle whose path is returned as `worker`.
- **buildTargetVite** _(function)_ - `buildTargetVite: (target: BuildTarget, options: BuildTargetOptions) => Promise<BuildTargetResult>`
  Build a full deploy dir for `target` using the Vite/Rollup pipeline - the escape hatch for apps that need a Vite-only transform in production. Identical output shape to {@link import ("./build.ts").buildTarget} (same deploy dir, same server entry, same prerender + size report), because both delegat…
- **viteBundler** _(const)_ - `viteBundler: Bundler`
  The Vite build STRATEGY - plugged into `buildTargetWith`. `plugins` arriving through the shared orchestrator are the app's Vite plugins (the escape hatch's whole reason), cast to Vite's plugin type.

### `@nifrajs/web/cdn`

- **CDN_BROWSER_CACHE_CONTROL** _(const)_ - `CDN_BROWSER_CACHE_CONTROL: "public, max-age=0, must-revalidate"`
  What browsers are told about a page the CDN may store: revalidate every time.
- **CdnCacheInput** _(interface)_ - `interface CdnCacheInput`
  What a cacheable page tells the CDN: its tags and how long the CDN may serve it.
- **CdnProvider** _(interface)_ - `interface CdnProvider`
  A CDN nifra can tag pages for and purge. Build one with {@link defineCdnProvider}.
- **CdnProviderDefinition** _(interface)_ - `interface CdnProviderDefinition`
  What a provider file supplies; {@link defineCdnProvider} adds the queue.
- **CdnPurgeError** _(interface)_ - `interface CdnPurgeError`
  A purge that did not go through, as reported to {@link PurgeQueueOptions.onError}.
- **CdnPurgeOutcome** _(interface)_ - `interface CdnPurgeOutcome`
  What a CDN purge came to: sent and accepted, queued behind a rate limit or retry, or refused.
- **CdnPurgeTarget** _(interface)_ - `interface CdnPurgeTarget`
  A CDN a revalidation purges after the origin store; every `@nifrajs/web/cdn` provider is one.
- **CloudflareWorkersCacheOptions** _(interface)_ - `interface CloudflareWorkersCacheOptions`
- **CloudflareZoneOptions** _(interface)_ - `interface CloudflareZoneOptions`
- **FastlyOptions** _(interface)_ - `interface FastlyOptions`
- **InvalidateResult** _(interface)_ - `interface InvalidateResult`
- **InvalidatorOptions** _(interface)_ - `interface InvalidatorOptions`
- **PurgeAttempt** _(type)_ - `type PurgeAttempt`
  One purge API call's result. A refusal is `retryable` when sending it again may succeed.
- **PurgeQueueOptions** _(interface)_ - `interface PurgeQueueOptions`
- **VercelOptions** _(type)_ - `type VercelOptions`
- **WithCdnOptions** _(interface)_ - `interface WithCdnOptions`
- **WorkersCacheLike** _(interface)_ - `interface WorkersCacheLike`
  The Worker's cache binding: `import { cache } from "cloudflare:workers"`, or `ctx.cache`.
- **cloudflareWorkersCache** _(function)_ - `cloudflareWorkersCache: (options: CloudflareWorkersCacheOptions) => CdnProvider`
  Workers Cache in front of the Worker serving the app. Purges are scoped to the calling entrypoint.
- **cloudflareZone** _(function)_ - `cloudflareZone: (options: CloudflareZoneOptions) => CdnProvider`
  A Cloudflare zone proxying the origin. HTML is only cached by a Cache Rule that makes it eligible, and the zone's cache ignores `Vary`: the rule must also bypass the cache when the request carries `x-nifra-data` or `x-nifra-swap` (soft navigations and slot swaps fetch the page URL with those header…
- **createInvalidator** _(function)_ - `createInvalidator: (options: InvalidatorOptions) => { invalidate(target: { readonly tags?: readonly string[]; readonly paths?: readonly string[]; }, platform?: ISRPlatform): Promise<InvalidateResult>; }`
  Purge pages after a mutation, from app code: `await invalidate({ tags: ["product:42"] })`. The origin store goes first, so a CDN refetch cannot repopulate from a stale origin entry. At most 32 tags and 100 paths a call.
- **defineCdnProvider** _(function)_ - `defineCdnProvider: (definition: CdnProviderDefinition, options?: PurgeQueueOptions) => CdnProvider`
  A {@link CdnProvider} from a provider's API calls, with the purge queue in front: tags arriving within `debounceMs` go out together, chunked to the provider's per-call limit and sent one call at a time; a 429 or 5xx is retried with capped exponential backoff that honors `Retry-After`. A `purge` res…
- **fastly** _(function)_ - `fastly: (options: FastlyOptions) => CdnProvider`
- **pathTag** _(function)_ - `pathTag: (path: string) => Promise<string>`
  The tag every page a CDN stores carries for its own path, so a path purge works on CDNs that only purge by tag. It hashes the normalized pathname alone: the query and the host stay out, so one purge reaches every query variant and needs no knowledge of the public origin. Two hosts serving the same …
- **vercel** _(function)_ - `vercel: (options: VercelOptions) => CdnProvider`
- **withCdn** _(function)_ - `withCdn: (app: ISRApp | Handler, options: WithCdnOptions) => (req: Request, platform?: ISRPlatform) => Promise<Response>`
  Wrap `app` (a `createWebApp` app or a `withISR` handler) so a CDN stores exactly the pages a shared cache may serve to anyone, tagged for purging, for as long as the route's `revalidate` allows. Non-HTML responses (assets, JSON, navigation data) pass through with the app's own headers.

### `@nifrajs/web/client`

- **HrefRefusal** _(interface)_ - `interface HrefRefusal`
  One refused call, as {@link onHrefRefused} hands it over. It never holds a param, hash or path value.
- **IDLE_BLOCKER** _(const)_ - `IDLE_BLOCKER: Blocker`
  The idle blocker - a stable reference (no needless adapter re-renders while unblocked).
- **InstallHistoryOptions** _(interface)_ - `interface InstallHistoryOptions`
- **LoadedRouteSlot** _(interface)_ - `interface LoadedRouteSlot`
- **MutationCancelledError** _(class)_ - `class MutationCancelledError`
  Rejection returned when {@link MutationHandle.cancel} discards an in-flight result.
- **ROUTE_SLOT_QUERY_PREFIX** _(const)_ - `ROUTE_SLOT_QUERY_PREFIX: "slot."`
  Reserved query-key prefix carrying independently navigable route-slot targets.
- **RouteSlotLoadError** _(class)_ - `class RouteSlotLoadError`
- **RouteSlotRuntime** _(interface)_ - `interface RouteSlotRuntime`
- **RouteSlotSnapshot** _(interface)_ - `interface RouteSlotSnapshot`
- **RouteSlotStateError** _(class)_ - `class RouteSlotStateError`
- **RouteSlotStatus** _(type)_ - `type RouteSlotStatus = "idle" | "loading" | "ready" | "error"`
- **RouteSlotStore** _(class)_ - `class RouteSlotStore`
  One shared lifecycle for every adapter consuming the same parent page and slot name.
- **RouterFetch** _(type)_ - `type RouterFetch = (input: string, init?: RequestInit) => Promise<Response>`
  A `fetch` the router sends its server requests through.
- **WaitForStylesOptions** _(interface)_ - `interface WaitForStylesOptions`
  Options for {@link waitForStyles}.
- **applyHead** _(function)_ - `applyHead: (head: Meta, path?: string) => void`
  Sync the document head to a route's resolved {@link Meta} on client navigation. Sets the title (when provided) and replaces the **managed** (`data-nifra`) `<meta>`/`<link>` tags - static head content (charset, hand-written tags) is never touched. SSR injects the same `data-nifra` tags, so the first…
- **closeBoundary** _(function)_ - `closeBoundary: (name: string) => void`
  Close the intercept boundary `name` and return to the page underneath it: back through the history entries the boundary added when the page's entry is there, otherwise by replacing the boundary's URL with the page's. A no-op on the server, before hydration, and when `name` holds no target.
- **createClientRouter** _(function)_ - `createClientRouter: (options: ClientRouterOptions) => ClientRouter`
- **createMatcher** _(function)_ - `createMatcher: (patterns: readonly RoutePattern[]) => (path: string) => RouteMatch | null`
  Build a matcher from route patterns (built from the SAME manifest the server routes from, so client and server agree). Returns the first matching route + decoded params, or null. The query string is ignored for matching (it is not part of the route pattern).
- **createMutation** _(function)_ - `createMutation: <TData, TVariables>(fn: (variables: TVariables, context: MutationContext) => Promise<TData>, callbacks?: MutationCallbacks<TData, TVariables>) => MutationHandle<TData, TVariables>`
  Create a standalone mutation state machine - framework-agnostic, so a per-adapter `useMutation` binding just subscribes to it. Single-flight by a monotonic token: overlapping `mutate` calls each run their `fn`, but only the latest publishes state (an older, slower response can't clobber a newer one…
- **createQueryClient** _(function)_ - `createQueryClient: (options: QueryClientOptions) => QueryClient`
- **currentDocumentNonce** _(function)_ - `currentDocumentNonce: () => string | undefined`
  Read the nonce carried by the current server-rendered document, if any.
- **getBrowserNavigate** _(function)_ - `getBrowserNavigate: () => BrowserNavigate | undefined`
  The active browser navigate, or `undefined` on the server / before `installHistory` has run. A binding calls it when present and falls back to native navigation otherwise.
- **getRouteSlotRuntime** _(function)_ - `getRouteSlotRuntime: () => RouteSlotRuntime | undefined`
- **getRouteSlotStore** _(function)_ - `getRouteSlotStore: (parentPath: string, name: string) => RouteSlotStore`
- **gone** _(function)_ - `gone: (options?: StatusPageOptions) => never`
  Render a terminal page at status **410 Gone**. `throw` it from a loader for a record that existed and was deliberately removed - a withdrawn listing, a deleted post.
- **hasRouteSlotsSearch** _(function)_ - `hasRouteSlotsSearch: (search: string) => boolean`
  Check raw query text for framework-owned slot keys, including percent-encoded names.
- **href** _(function)_ - `href: <K extends Pattern>(options: HrefOptions<K>) => Href<K>`
  The in-app URL for a route: the pattern filled with `params` (each value encoded as one path segment), then `search` serialized as the router reads it, then the `hash`. `to` is a key of the generated route table, so a misspelt route, a missing or misspelt param and a `search` that breaks the route'…
- **identityChanged** _(function)_ - `identityChanged: () => void`
  Tell this tab and every other tab of the origin that the visitor signed in or out. Call it at login and logout when identity lives in client storage (a bearer token) rather than in a cookie, which the server's epoch cookie already covers: every page kept alive for the previous visitor is dropped.
- **installForms** _(function)_ - `installForms: (router: ClientRouter) => () => void`
  Intercept submissions of same-origin `<form method="post">` whose action targets an app route: submit via the router (no full reload - POST the action, then revalidate the active loader). On failure it falls back to a native submit, so the form still works. Returns a teardown function.
- **installHistory** _(function)_ - `installHistory: (router: ClientRouter, options?: InstallHistoryOptions) => () => void`
  Attach history + link interception to a router. Returns a teardown function that removes the listeners. A data-fetch failure during a client navigation falls back to a full-page load, so navigation degrades gracefully rather than leaving the user stuck.
- **isInertHref** _(function)_ - `isInertHref: (value: string) => boolean`
  Whether `value` is what `href()` and `rawHref()` return for input they refused.
- **loadRouteSlot** _(function)_ - `loadRouteSlot: (runtime: RouteSlotRuntime, name: string, parentPath: string, targetValue: string, signal: AbortSignal) => Promise<LoadedRouteSlot>`
  Resolve an addressed slot through the current router and its normal authorized route-data path.
- **localeOfProps** _(function)_ - `localeOfProps: (props: RenderProps | undefined) => PageLocale | undefined`
  The locale of the page `props` render: the server's answer on SSR, else the one the client names from `props.path`. What every adapter's `useLocale` reads.
- **memoizeSearchSchema** _(function)_ - `memoizeSearchSchema: <S extends StandardSchemaV1>(schema: S) => S`
  Reuse a deterministic search schema's validation within one server request. Opt in for validators that depend only on the input, leave it unchanged, and return plain search data. Every schema on a route's chain must be wrapped, or none of the chain is reused. Each reader gets its own copy. Use the …
- **mergeHeads** _(function)_ - `mergeHeads: (heads: readonly Meta[]) => Meta`
  Merge a layout chain's heads, outermost first: `title`/`lang`/`dir` are nearest-wins, and `meta`/`link`/`script` concatenate in chain order.
- **notFound** _(function)_ - `notFound: (options?: StatusPageOptions) => never`
  Render the nearest `_404` page at status **404**. `throw` it from a loader when the record does not exist.
- **onHrefRefused** _(function)_ - `onHrefRefused: (report: (refusal: HrefRefusal) => void) => () => void`
  Take over what happens when `href()` or `rawHref()` refuses a value. `report` runs for every refusal, in place of the default `console.error`, so an app can send them to its error tracker or count them; pass `console.error` to keep the default as well. Returns a function that removes it. One report…
- **onRouteSlotIdentityChange** _(function)_ - `onRouteSlotIdentityChange: (listener: () => void) => () => void`
- **parseRouteSlots** _(function)_ - `parseRouteSlots: (path: string) => RouteSlotTargets`
  Parse and strictly validate flat `slot.<name>=<target>` query values.
- **queryKey** _(function)_ - `queryKey: { <T = unknown, K extends readonly unknown[] = readonly unknown[]>(key: K): K & QueryKey<T>; <T = unknown, K = unknown>(key: K): K & QueryKey<T>; }`
  Type a key with the data stored under it. The same key, typed. Name the data type and the key keeps its array type, so `queryKey<Todo[]>(["todos"])` can still be spread or indexed.
- **rawHref** _(function)_ - `rawHref: (path: string) => Href`
  An {@link Href} for a same-origin path built elsewhere: a CMS link, a `@nifrajs/content` page, a public file such as `/llms.txt`. The path is returned as written, never encoded, after `isSameOriginPath` (the check `redirect()` makes) accepts it: one leading `/`, not `//`, no backslash and no contro…
- **registerBlocker** _(function)_ - `registerBlocker: (shouldBlock: BlockerFunction, onChange: (blocker: Blocker) => void) => () => void`
  Register a navigation guard, returning an unregister function. `onChange` is called with the current {@link Blocker} whenever its state changes (so the adapter can re-render its confirmation UI). Before `installHistory` has run (SSR, pre-hydration), there's no controller: registration is a no-op an…
- **resolveChainMeta** _(function)_ - `resolveChainMeta: (metas: readonly (MetaInput | undefined)[], layoutData: readonly unknown[] | undefined, args: MetaArgs) => Meta[]`
  Resolve a route's `meta` chain, outermost layout first and the page last. The page's `meta` gets `args`; a layout's gets its own loader data as `data` (`null` when it has no loader), the value its component renders. The SSR head and a soft navigation both resolve through this, so they match.
- **resolveMeta** _(function)_ - `resolveMeta: (meta: MetaInput | undefined, args: MetaArgs) => Meta`
  Resolve a route's `meta` export - a static object, or a function of the route's data/params.
- **routeSlotSyncKey** _(function)_ - `routeSlotSyncKey: (parentPath: string, name: string, target: string | undefined, error: string | undefined, pending: boolean) => string`
- **routeSlotTargetFromPath** _(function)_ - `routeSlotTargetFromPath: (path: string, name: string) => { readonly target?: string; readonly error?: string; }`
- **searchOf** _(function)_ - `searchOf: (searchSchema: StandardSchemaV1 | undefined, rawSearch: string) => Record<string, unknown>`
  The search a route sees for a raw URL query: parsed, then validated against a single `searchSchema` when the route declares one (failing closed to its defaults), or the raw parsed query otherwise. A one-link {@link searchOfChain}; use that directly for a layout+page chain. Both the server (`renderP…
- **searchOfChain** _(function)_ - `searchOfChain: (schemas: readonly (StandardSchemaV1 | undefined)[], rawSearch: string) => Record<string, unknown>`
  The search for a route whose effective schema is a CHAIN - a `_layout` may declare `searchSchema` for shared keys (`?org`, `?theme`) and each page declares its own. The raw query is validated against every schema in the chain (outermost layout first, page last) and their outputs are merged, page-wi…
- **setRouteSlot** _(function)_ - `setRouteSlot: (path: string, name: string, target: string | null) => string`
  Change a single slot while retaining the other URL-addressed slots.
- **setRouteSlotRuntime** _(function)_ - `setRouteSlotRuntime: (runtime: RouteSlotRuntime) => void`
  Install the active router tables for `<RouteSlot>` without pulling the full slot loader into applications that never mount a slot.
- **signalHydrated** _(function)_ - `signalHydrated: () => void`
  Mark the document interactive once the client has hydrated: sets `data-nifra-hydrated` on `<html>` and fires a one-shot `nifra:hydrated` event. The generated client entry calls this on the next frame after the adapter mounts (so every framework binding gets it), letting apps gate a custom JS-only i…
- **statusPage** _(function)_ - `statusPage: (status: number, options?: StatusPageOptions) => never`
  Render a terminal page at any 4xx/5xx status - the escape hatch behind {@link notFound} and {@link gone} (402, 451, …). Uses `_<status>.tsx` if present, otherwise `_404`.
- **stripRouteSlots** _(function)_ - `stripRouteSlots: (path: string) => string`
- **syncRouteSlotStore** _(function)_ - `syncRouteSlotStore: (store: RouteSlotStore, parentPath: string, name: string, target: string | undefined, error: string | undefined, pending: boolean) => string`
- **waitForStyles** _(function)_ - `waitForStyles: (options?: WaitForStylesOptions) => Promise<void>`
  Wait for the framework-owned deferred stylesheet links in the initial document, then promote them to `media="all"`. It is safe to call more than once: repeated calls for one document share the same per-link waits, and duplicate framework links are removed before waiting. Blocking links are not touc…
- **withRouteSlots** _(function)_ - `withRouteSlots: (path: string, targets: RouteSlotTargets) => string`
  Replace the slot query values while preserving unrelated query text byte for byte.

### `@nifrajs/web/conformance`

- **RenderAdapterConformanceError** _(class)_ - `class RenderAdapterConformanceError`
  A failed invariant reported by {@link assertRenderAdapterConformance}.
- **RenderAdapterConformanceFixture** _(interface)_ - `interface RenderAdapterConformanceFixture`
  Framework-specific values that let the shared conformance module exercise a render adapter.
- **assertRenderAdapterConformance** _(function)_ - `assertRenderAdapterConformance: (adapter: RenderAdapter, fixture: RenderAdapterConformanceFixture) => Promise<void>`
  Execute the observable {@link RenderAdapter} interface against a framework-specific fixture.

### `@nifrajs/web/dev`

- **CLIENT_ENTRY_PATH** _(const)_ - `CLIENT_ENTRY_PATH: "/__nifra/client.js"`
  The stable URL every SSR'd page points its client entry at.
- **DevAppHooks** _(interface)_ - `interface DevAppHooks`
  What a dev server hands `createApp` so the app reports into the session.
- **DevServer** _(interface)_ - `interface DevServer`
- **DevServerOptions** _(interface)_ - `interface DevServerOptions`
- **LAST_ERROR_PATH** _(const)_ - `LAST_ERROR_PATH: "/__nifra/last-error"`
  Shared endpoint name used by both dev pipelines and the agent-facing MCP tools.
- **buildFailureDetail** _(function)_ - `buildFailureDetail: (err: unknown) => string`
  Format a client-build rejection for the guard's report. Bun.build rejects with an AggregateError whose message is just "Bundle failed" - the actionable part (which file, which import) lives in `.errors`. Surface it, or the guard reports a failure while hiding the reason.
- **createDevServer** _(function)_ - `createDevServer: (options: DevServerOptions) => Promise<DevServer>`
  Start the Bun dev server: generate → bundle → serve → watch → hot-reload on change.
- **devHtml** _(function)_ - `devHtml: (entryHref: string) => string`
  The throwaway HTML document. Its only job is to make Bun bundle the entry and assign it a URL - it is never shown to a user, so it carries no app markup. The `<div id="root">` is there purely so the document stands on its own if someone opens the probe path directly while debugging.
- **injectStyles** _(function)_ - `injectStyles: (html: string, styles: readonly string[]) => string`
  Inject Bun's stylesheet links into an SSR'd document.
- **styleTags** _(function)_ - `styleTags: (styles: readonly string[]) => string`
  `<link rel="stylesheet">` tags for Bun's extracted CSS, injected into each SSR'd page's `<head>`.
- **writeDevFiles** _(function)_ - `writeDevFiles: (options: WriteDevFilesOptions) => void`
  Generate the client entry + the HTML route that carries it.

### `@nifrajs/web/dev-feed`

- **CaptureSink** _(interface)_ - `interface CaptureSink`
- **CoreLogEntry** _(interface)_ - `interface CoreLogEntry`
- **DEFAULT_DEV_FEED_LIMITS** _(const)_ - `DEFAULT_DEV_FEED_LIMITS: DevFeedLimits`
- **DEV_ERROR_CATEGORIES** _(const)_ - `DEV_ERROR_CATEGORIES: readonly DevErrorCategory[]`
- **DEV_FEED_HEADER** _(const)_ - `DEV_FEED_HEADER: "x-nifra-dev-feed"`
  Response header marking a body as dev-feed JSON (so a tool can tell it from an app route).
- **DEV_FEED_PATHS** _(const)_ - `DEV_FEED_PATHS: Readonly<{ identity: "/__nifra/dev"; errors: "/__nifra/errors"; logs: "/__nifra/logs"; requests: "/__nifra/requests"; clientEvent: "/__nifra/client-event"; indicator: "/__nifra/dev-indicator.js"; }>`
  The dev server's agent-facing endpoints. All live under `/__nifra/`, which no route can produce.
- **DEV_FEED_SCHEMA** _(const)_ - `DEV_FEED_SCHEMA: 1`
  Version of the HTTP + record contract between a dev server and the tools that read it.
- **DEV_LOG_LEVELS** _(const)_ - `DEV_LOG_LEVELS: readonly DevLogLevel[]`
- **DEV_REQUEST_ID_HEADER** _(const)_ - `DEV_REQUEST_ID_HEADER: "x-nifra-request-id"`
  Response header naming the request id every entry recorded during that request carries.
- **DEV_SERVER_FILES** _(const)_ - `DEV_SERVER_FILES: RegExp`
  Every file the feed writes (record, its temp file, log, rotated log): what a file watcher skips. A RegExp, not a glob: a glob's `**` does not cross a dot-directory such as the project's own path.
- **DEV_SERVER_LOG_FILE** _(const)_ - `DEV_SERVER_LOG_FILE: ".nifra/dev-server.log"`
- **DEV_SERVER_RECORD_FILE** _(const)_ - `DEV_SERVER_RECORD_FILE: ".nifra/dev-server.json"`
  Discovery record and persisted log, relative to the project root. `.nifra/` is gitignored.
- **DEV_TOKEN_HEADER** _(const)_ - `DEV_TOKEN_HEADER: "x-nifra-dev-token"`
  Request header carrying the agent token from the discovery record.
- **DevEntrySource** _(type)_ - `type DevEntrySource = "server" | "browser"`
- **DevErrorCategory** _(type)_ - `type DevErrorCategory = | "ssr" | "page" | "api" | "build" | "browser" | "hydration" | "process"`
- **DevErrorEntry** _(interface)_ - `interface DevErrorEntry`
- **DevErrorsQuery** _(interface)_ - `interface DevErrorsQuery`
- **DevErrorsResult** _(interface)_ - `interface DevErrorsResult`
- **DevFeed** _(interface)_ - `interface DevFeed`
- **DevFeedLimits** _(interface)_ - `interface DevFeedLimits`
- **DevFeedOptions** _(interface)_ - `interface DevFeedOptions`
- **DevLogEntry** _(interface)_ - `interface DevLogEntry`
- **DevLogLevel** _(type)_ - `type DevLogLevel = "debug" | "info" | "log" | "warn" | "error"`
- **DevLogsQuery** _(interface)_ - `interface DevLogsQuery`
- **DevLogsResult** _(interface)_ - `interface DevLogsResult`
- **DevPipeline** _(type)_ - `type DevPipeline = "bun" | "vite"`
- **DevRequestContext** _(interface)_ - `interface DevRequestContext`
- **DevRequestTrace** _(interface)_ - `interface DevRequestTrace`
- **DevRequestsQuery** _(interface)_ - `interface DevRequestsQuery`
- **DevRequestsResult** _(interface)_ - `interface DevRequestsResult`
- **DevRouteTiming** _(interface)_ - `interface DevRouteTiming`
- **DevServerIdentity** _(interface)_ - `interface DevServerIdentity`
  The identity a dev server reports at {@link DEV_FEED_PATHS.identity}.
- **DevServerRecord** _(interface)_ - `interface DevServerRecord`
  What a running dev server writes to {@link DEV_SERVER_RECORD_FILE} so tools can find it.
- **ErrorMeta** _(interface)_ - `interface ErrorMeta`
- **LogMeta** _(interface)_ - `interface LogMeta`
- **captureInto** _(function)_ - `captureInto: (feed: DevFeed) => () => void`
  Record the process's console and stream output into `feed`: every line as a log entry, and core's `unhandled request error` line additionally as an `api` error with a full Diagnostic. The one sink both dev servers and `nifra_run` use. Returns the detach function.
- **createDevFeed** _(function)_ - `createDevFeed: (options: DevFeedOptions) => DevFeed`
  Create the store a dev server records into.
- **createDevToken** _(function)_ - `createDevToken: () => string`
  A fresh 256-bit token.
- **currentDevRequest** _(function)_ - `currentDevRequest: () => DevRequestContext | undefined`
  The request being handled on this async path, if any.
- **errorFromCoreLog** _(function)_ - `errorFromCoreLog: (entry: CoreLogEntry) => Error | undefined`
  The thrown error core's `unhandled request error` log line describes, rebuilt for a Diagnostic.
- **formatConsoleArgs** _(function)_ - `formatConsoleArgs: (args: readonly unknown[]) => string`
  Format console arguments the way the console itself would, without color.
- **installCapture** _(function)_ - `installCapture: (sink: CaptureSink) => () => void`
  Tee the process's console and stdout/stderr into `sink`, leaving the real output untouched. Global and reference-counted: several dev servers (tests start many) share one patch, and the originals come back when the last sink detaches. Returns the detach function.
- **isDevErrorCategory** _(function)_ - `isDevErrorCategory: (value: unknown) => value is DevErrorCategory`
  Narrow a string to a {@link DevErrorCategory}.
- **isDevLogLevel** _(function)_ - `isDevLogLevel: (value: unknown) => value is DevLogLevel`
  Narrow a string to a {@link DevLogLevel}.
- **isProcessAlive** _(function)_ - `isProcessAlive: (pid: number) => boolean`
  Whether a process with `pid` exists (EPERM means it exists but is not ours).
- **parseCoreLogLine** _(function)_ - `parseCoreLogLine: (line: string) => CoreLogEntry | undefined`
  Parse a line core's default JSON logger wrote, or undefined for anything else.
- **readDevServerRecord** _(function)_ - `readDevServerRecord: (root: string) => DevServerRecord | undefined`
  The record at `root`, or undefined when absent or malformed. Says nothing about liveness.
- **readPersistedFeed** _(function)_ - `readPersistedFeed: (root: string, limit?: number) => { readonly errors: DevErrorEntry[]; readonly logs: DevLogEntry[]; }`
  The persisted record of a dev server that may no longer be running: newest last.
- **recordDevCrash** _(function)_ - `recordDevCrash: (root: string, exitCode: number | null, stderrTail: string) => void`
  Record a dev server process that died, from the process that supervised it (`nifra dev` re-execs the Bun pipeline and pipes the child's stderr). The child's own monitor never sees an unhandled rejection on Bun, and a native crash print bypasses the console, so the supervisor's view of stderr is the…
- **removeDevServerRecord** _(function)_ - `removeDevServerRecord: (root: string, token: string) => void`
  Remove the record only while it is still this server's: a newer server may have replaced it.
- **runWithDevRequest** _(function)_ - `runWithDevRequest: <T>(ctx: DevRequestContext, fn: () => T) => T`
  Run `fn` as the handling of one request: entries recorded inside it carry `ctx.requestId`.
- **writeDevServerRecord** _(function)_ - `writeDevServerRecord: (root: string, record: DevServerRecord) => void`
  Write the record atomically (temp file + rename) and owner-only.

### `@nifrajs/web/diagnostic`

- **BuildDiagnosticOptions** _(interface)_ - `interface BuildDiagnosticOptions`
- **Codeframe** _(interface)_ - `interface Codeframe`
  A source window around the offending line. `caret` marks the exact line the top frame points at.
- **DIAGNOSTIC_CATALOG** _(const)_ - `DIAGNOSTIC_CATALOG: readonly CatalogEntry[]`
  The recognised-failure catalog. Seeded with the highest-signal nifra failures; extend it as new classes of error earn a stable code. Order matters only in that the first match wins.
- **Diagnostic** _(interface)_ - `interface Diagnostic`
  The structured failure. Serialisable as-is to JSON for the agent surfaces.
- **DiagnosticFrame** _(interface)_ - `interface DiagnosticFrame`
  One parsed stack frame. `file`/`line`/`column` are present only when the frame could be located.
- **FixOption** _(interface)_ - `interface FixOption`
  One labeled way to fix a recognised failure.
- **FixPrompt** _(interface)_ - `interface FixPrompt`
- **FixPromptContext** _(interface)_ - `interface FixPromptContext`
- **FixPromptSurface** _(type)_ - `type FixPromptSurface = "overlay" | "indicator" | "cli" | "docs"`
  Where the prompt is shown; it decides how the agent is told to reproduce and verify.
- **LAST_ERROR_PATH** _(const)_ - `LAST_ERROR_PATH: "/__nifra/last-error"`
  Shared endpoint name used by both dev pipelines and the agent-facing MCP tools.
- **SOLID_ERROR_CODES** _(const)_ - `SOLID_ERROR_CODES: readonly string[]`
  The codes Solid 2.0 raises at error severity (the rest are warnings), from its diagnostics.json.
- **SourceReader** _(type)_ - `type SourceReader = (file: string) => string | undefined`
  Reads a source file's text, or returns undefined if it cannot (missing, binary, permission).
- **buildCodeframe** _(function)_ - `buildCodeframe: (file: string, line: number, column: number | undefined, read?: SourceReader, radius?: number) => Codeframe | undefined`
  Build a source codeframe: `radius` lines either side of `line`, each tagged with its 1-based number and whether it is the offending line. Returns undefined if the source can't be read or the line is out of range - a diagnostic without a codeframe is still useful, so this never throws.
- **buildDiagnostic** _(function)_ - `buildDiagnostic: (err: unknown, options?: BuildDiagnosticOptions) => Diagnostic`
  Resolve any thrown value into a `Diagnostic`: parse the (already source-mapped) stack, locate the top user frame, attach a codeframe, and classify the failure for a cause/fix. The caller is responsible for running Vite's `ssrFixStacktrace` first so the frames point at real source.
- **buildFixPrompt** _(function)_ - `buildFixPrompt: (diagnostic: Diagnostic, context: FixPromptContext, option?: FixOption) => string`
  The prompt for one way of fixing `diagnostic` (its default `fix` when `option` is left out).
- **classify** _(function)_ - `classify: (name: string, message: string, fromNifra?: boolean) => { code: string; cause?: string; fix?: string; docsAnchor?: string; fixOptions?: readonly FixOption[] | undefined; severity?: "warning" | undefined; }`
  Classify an error name+message against the catalog; falls back to the generic unhandled code.
- **fixPrompts** _(function)_ - `fixPrompts: (diagnostic: Diagnostic, context: FixPromptContext) => readonly FixPrompt[]`
  One prompt per labeled fix option, or a single prompt when the failure has one fix (or none).
- **formatBuildLog** _(function)_ - `formatBuildLog: (log: unknown, root?: string) => string`
  One bundler log as `file:line:column: message`, the source line it points at underneath. Bun's `BuildMessage`/`ResolveMessage` carry the place in `position`, which their `String()` drops: a failed build said "Could not resolve: ./db" without naming the module that imported it.
- **isConsoleDiagnostic** _(function)_ - `isConsoleDiagnostic: (message: string) => boolean`
  True when a console `message` reports a catalog failure that is only ever logged, never thrown.
- **isHydrationMismatch** _(function)_ - `isHydrationMismatch: (message: string) => boolean`
  True when `message` is a framework's report of a server/browser render mismatch.
- **parseFrames** _(function)_ - `parseFrames: (stack: string) => DiagnosticFrame[]`
  Parse a V8/Node stack into structured frames. Handles the `at fn (path:line:col)`, bare `at path:line:col`, and `at async fn (...)` shapes; a frame that doesn't match keeps its raw text with no location (so nothing is silently dropped).
- **promptPath** _(function)_ - `promptPath: (file: string, root: string | undefined) => string`
  A path a reader of the prompt may see: project-relative, package-relative, or a base name.
- **thrownByNifra** _(function)_ - `thrownByNifra: (frames: readonly DiagnosticFrame[]) => boolean`
  True when the error was thrown from inside an installed nifra package (the innermost located frame sits under `node_modules/@nifrajs/`), as opposed to app code that happens to word a message alike.
- **topUserFrame** _(function)_ - `topUserFrame: (frames: readonly DiagnosticFrame[], root: string | undefined) => DiagnosticFrame | undefined`
  The first frame that points at the user's own source - what the codeframe should show.

### `@nifrajs/web/diagnostic-prompt`

- **FixPrompt** _(interface)_ - `interface FixPrompt`
- **FixPromptContext** _(interface)_ - `interface FixPromptContext`
- **FixPromptSurface** _(type)_ - `type FixPromptSurface = "overlay" | "indicator" | "cli" | "docs"`
  Where the prompt is shown; it decides how the agent is told to reproduce and verify.
- **buildFixPrompt** _(function)_ - `buildFixPrompt: (diagnostic: Diagnostic, context: FixPromptContext, option?: FixOption) => string`
  The prompt for one way of fixing `diagnostic` (its default `fix` when `option` is left out).
- **catalogFixPrompts** _(function)_ - `catalogFixPrompts: (code: string) => readonly FixPrompt[]`
  The prompts for a catalog code with no failure in hand (the error codes page): the agent looks the newest entry up in the dev feed instead of being given its message and location.
- **diagnosticHeadline** _(function)_ - `diagnosticHeadline: (diagnostic: Diagnostic) => string`
  The error's first line as a person reads it: `TypeError: x is undefined`, never the bare message.
- **fixPrompts** _(function)_ - `fixPrompts: (diagnostic: Diagnostic, context: FixPromptContext) => readonly FixPrompt[]`
  One prompt per labeled fix option, or a single prompt when the failure has one fix (or none).
- **promptPath** _(function)_ - `promptPath: (file: string, root: string | undefined) => string`
  A path a reader of the prompt may see: project-relative, package-relative, or a base name.

### `@nifrajs/web/fn`

- **ClientServerFn** _(type)_ - `type ClientServerFn<Input, Output> = (input: Input) => MaybePromise<Output>`
  The one-argument callable emitted into a client bundle for a {@link ServerFn}.
- **SERVER_FN** _(const)_ - `SERVER_FN: typeof SERVER_FN`
  Brand identifying a value produced by {@link serverFn}, so mounting cannot pick up stray exports.
- **SERVER_FN_PREFIX** _(const)_ - `SERVER_FN_PREFIX: "/_nifra/fn"`
  The URL prefix every mounted function lives under. Namespaced per mount, then by export name.
- **ServerFn** _(interface)_ - `interface ServerFn<Input, Output, Direct = Output>`
  A declared server function. Callable directly on the server (the same value your own server-side code can await); in a client build, this module becomes typed stubs that POST under its file's name (`todos.fn.ts` posts under `todos`), so {@link serverFunctions} must mount it under that name.
- **ServerFnConfig** _(interface)_ - `interface ServerFnConfig<Input>`
  What a server function declares about itself.
- **ServerFnHost** _(interface)_ - `interface ServerFnHost`
  The minimum a server needs to expose for functions to be mounted onto it.
- **ServerFnModule** _(type)_ - `type ServerFnModule = Readonly<Record<string, unknown>>`
  Every server function a module exports, keyed by export name.
- **ServerFnReference** _(type)_ - `type ServerFnReference<Input, Output> = | ServerFn<Input, Output, unknown> | ClientServerFn<Input, Output>`
  A UI binding boundary: source declarations and generated client stubs are both accepted.
- **ServerFunctionsOptions** _(interface)_ - `interface ServerFunctionsOptions`
- **serverFn** _(function)_ - `serverFn: { <Input = void, Schema extends StandardSchemaV1 = StandardSchemaV1<unknown, unknown>>(config: ServerFnConfig<Input> & { readonly output: Schema; }, fn: (input: Input, context: Context) => MaybePromise<InferIn…`
  Declare a server function.
- **serverFunctions** _(function)_ - `serverFunctions: (namespace: string, module: ServerFnModule, options?: ServerFunctionsOptions) => IdentityPlugin`
  Mount a module's server functions under `namespace`, returning a plugin for `app.use(...)`.

### `@nifrajs/web/fn-state`

- **ServerFnState** _(interface)_ - `interface ServerFnState<Output>`
  What a component renders from.
- **ServerFnStore** _(interface)_ - `interface ServerFnStore<Input, Output>`
  A subscribable call site. One per component instance, created by the framework binding.
- **createServerFnStore** _(function)_ - `createServerFnStore: <Input, Output>(fn: (input: Input) => Promise<Output> | Output) => ServerFnStore<Input, Output>`
  Wrap a server function (or any async function) in a subscribable pending/error state.
- **idleServerFnState** _(function)_ - `idleServerFnState: <Output>() => ServerFnState<Output>`
  The idle state, shared so a server render and the first client render agree by reference.

### `@nifrajs/web/fonts`

- **FontAsset** _(interface)_ - `interface FontAsset`
  One downloaded + written font file.
- **GoogleFontOptions** _(interface)_ - `interface GoogleFontOptions`
  Options describing the Google font to fetch + self-host.
- **LoadGoogleFontIO** _(interface)_ - `interface LoadGoogleFontIO`
- **LoadGoogleFontResult** _(interface)_ - `interface LoadGoogleFontResult`
- **ParsedFontFace** _(interface)_ - `interface ParsedFontFace`
  A single `@font-face` block parsed out of Google's stylesheet.
- **googleFontsCssUrl** _(function)_ - `googleFontsCssUrl: (options: GoogleFontOptions) => string`
  Build the Google Fonts CSS2 request URL. Pure + fully validated, so it's safe to feed a dynamic family/weights/text. Exported for advanced callers who fetch + parse the stylesheet themselves.
- **isAllowedFontUrl** _(function)_ - `isAllowedFontUrl: (raw: string) => boolean`
  `true` iff `raw` is an `https://fonts.gstatic.com/…` URL - the only host we'll download from.
- **loadGoogleFont** _(function)_ - `loadGoogleFont: (options: GoogleFontOptions, io: LoadGoogleFontIO) => Promise<LoadGoogleFontResult>`
  Download a Google font, self-host it, and return a CLS-safe `@font-face` stylesheet + preloads. See the module header for the full flow and security model. I/O (`fetch`, `writeFile`) is injectable so this is unit-testable without the network.
- **parseGoogleFontCss** _(function)_ - `parseGoogleFontCss: (css: string) => ParsedFontFace[]`
  Parse Google's stylesheet into structured faces, capturing the `/* subset *​/` label that precedes each `@font-face`. Pure - exported so callers can run their own download/write pipeline.

### `@nifrajs/web/forms`

- **FieldKey** _(type)_ - `type FieldKey<App, Path extends string, Method extends string> = [ RouteBody<App, Path, Method>, ] extends [never] ? never : keyof RouteBody<App, Path, Method> & string`
  The valid field names for that route's body - the schema's keys as a string union.
- **FieldProps** _(type)_ - `type FieldProps = Record<string, unknown>`
  Extra attributes merged into the returned input props (id, type, defaultValue, placeholder, …).
- **FormFor** _(interface)_ - `interface FormFor<App>`
- **FormHandle** _(interface)_ - `interface FormHandle<App, Path extends string, Method extends string>`
- **RouteBody** _(type)_ - `type RouteBody<App, Path extends string, Method extends string> = Path extends keyof RegistryOf<App> ? Uppercase<Method> extends keyof RegistryOf<App>[Path] ? (RegistryOf<App>[Path][Uppercase<Method>] & RouteInfo)["body…`
  The body object type of `App`'s `Method Path` route (`never` when the route declares no body).
- **RouteMethods** _(type)_ - `type RouteMethods<App, Path extends string> = Path extends keyof RegistryOf<App> ? Lowercase<keyof RegistryOf<App>[Path] & string> : never`
  The lowercase methods `App` declares for `Path`: what a form for that route may use.
- **RoutePaths** _(type)_ - `type RoutePaths<App> = keyof RegistryOf<App> & string`
  Every route path the app declares - constrains `Path`, so a wrong path is itself a type error.
- **formFor** _(function)_ - `formFor: <App>() => FormFor<App>`
  Bind a form to a backend route at the type level. `App` is `typeof backend`; the path is one of the app's real routes (a wrong path is a type error), and the method one that route declares: left out, it is `"post"`, and a route with no POST handler needs its method named. A path with params takes t…

### `@nifrajs/web/fs`

- **DiscoverRoutesOptions** _(interface)_ - `interface DiscoverRoutesOptions`
  Options for {@link discoverRoutes}.
- **discoverRoutes** _(function)_ - `discoverRoutes: (dir: string, options?: DiscoverRoutesOptions) => Manifest`
  Scan a `routes/` directory (recursively) and build the route manifest.

### `@nifrajs/web/islands`

- **BindIslandContext** _(interface)_ - `interface BindIslandContext<P>`
  What a `bindIsland` setup receives.
- **BindListOptions** _(interface)_ - `interface BindListOptions<T, E extends ListNode = HTMLElement>`
  How `bindList` turns items into keyed DOM.
- **Computed** _(type)_ - `type Computed<T> = { (): T; dispose(): void }`
  A derived value: call it to read (tracking), `.dispose()` to stop recomputing it.
- **IslandBusUnsubscribe** _(type)_ - `type IslandBusUnsubscribe = () => void`
  Unsubscribe one bus handler; calling twice is a no-op. Also returned so an enhancer can hand it straight back as its `IslandCleanup`.
- **IslandCleanup** _(type)_ - `type IslandCleanup = () => void`
  Optional teardown an enhancer returns (remove listeners/observers); run on `dispose()`.
- **IslandEnhancer** _(type)_ - `type IslandEnhancer<P = unknown> = (el: HTMLElement, props: P) => IslandCleanup | void`
  Enhances one island element with its (typed) props. Return a cleanup function to tear down on `dispose()` (listeners, observers) - optional; an enhancer with nothing to clean up returns nothing. The `void` member is the no-cleanup case, the same shape as React's `EffectCallback`.
- **IslandStrategy** _(type)_ - `type IslandStrategy = "load" | "idle" | "visible" | "interaction" | { readonly media: string; }`
  When an island's enhancer runs. `interaction` waits for the first hover, press, focus or click on the island's own element. A click mounts during capture on the host. Listeners attached during mount can receive the click at a descendant target or in the host's non-capture phase. An object strategy …
- **ListContainer** _(interface)_ - `interface ListContainer<E extends ListNode>`
  The container surface `bindList` uses; an `Element` has it.
- **ListNode** _(interface)_ - `interface ListNode`
  The node surface `bindList` uses; an `Element` has it.
- **MAX_MEDIA_QUERY_LENGTH** _(const)_ - `MAX_MEDIA_QUERY_LENGTH: 256`
  The maximum media-query length accepted from an HTML data attribute.
- **Resource** _(type)_ - `type Resource<T> = { (): ResourceState<T>; refetch(): void; dispose(): void }`
  Call it to read the current state (tracking, like a signal).
- **ResourceState** _(type)_ - `type ResourceState<T>`
  An async value's state. `status` narrows `value` and `error`, so no branch can be skipped.
- **Signal** _(type)_ - `type Signal<T> = { (): T; set(next: T | ((prev: T) => T)): void }`
  A readable/writable reactive value: call it to read (tracking), `.set` to write.
- **batch** _(function)_ - `batch: <T>(fn: () => T) => T`
  Batch writes: effects triggered inside `fn` run ONCE after it returns, deduplicated - so `setA(); setB()` updates the DOM once, not twice. Re-entrant; an effect re-queued during the flush runs in the same flush.
- **bindIsland** _(function)_ - `bindIsland: <P = Record<string, unknown>>(setup: (ctx: BindIslandContext<P>) => Record<string, (event: Event) => void> | void) => IslandEnhancer<P>`
  The binding tier: `setup` creates the island's state and returns the event handlers its markup names; the island's `data-bind-*` attributes then bind them.
- **bindList** _(function)_ - `bindList: <T, E extends ListNode = HTMLElement>(source: () => readonly T[], container: ListContainer<NoInfer<E>>, options: BindListOptions<T, E>) => () => void`
  Render a list signal (or any getter) into `container` with keyed reconciliation. A surviving item keeps its node, so focus, selection and input state survive a reorder. A render with no earlier nodes replaces the container's children; later renders move only the nodes outside the longest run alread…
- **computed** _(function)_ - `computed: <T>(fn: () => T) => Computed<T>`
  Derived value, cached into a signal and computed on first read. While an effect (or another computed) reads it, it recomputes when its tracked inputs change. Once nothing reads it, the next input change stops it instead of recomputing, so a dropped computed costs nothing; reading it again starts it…
- **createIslandBus** _(function)_ - `createIslandBus: <Events extends Record<string, unknown> = Record<string, unknown>>() => { emit<K extends keyof Events>(type: K, detail: Events[K]): void; on<K extends keyof Events>(type: K, handler: (detail: Events[K])…`
  A typed publish/subscribe channel for coordinating islands that must talk to each other without a shared reactive store - a cart badge reacting to an "add to cart" island, a filter island driving a results island. Create ONE bus in your mount entry and close over it in each enhancer; there is no im…
- **defineIsland** _(function)_ - `defineIsland: <P = unknown>(enhancer: IslandEnhancer<P>) => IslandEnhancer<P>`
  Author a typed enhancer. Pure identity at runtime (zero cost, tree-shaken away) - its only job is to pin the props shape so `el` and `props` are typed inside the body and the enhancer is assignable to `mountIslands`. Prefer this over an inline arrow whenever an island reads props:
- **effect** _(function)_ - `effect: (fn: () => void) => () => void`
  Run `fn` now and again whenever any signal it read changes. Returns a disposer. Dependencies re-track on every run, so conditional reads subscribe to exactly the live branch. Every run, the first included, finishes before the effects its writes trigger run, itself among them.
- **islandProps** _(function)_ - `islandProps: (props: Record<string, unknown>) => string`
  The `data-island-props` value for `props`: JSON. Emit it through an escaping renderer into a quoted attribute (`data-island-props="${...}"`): unquoted, a space in the JSON ends the value and the rest parses as attributes.
- **mountIslands** _(function)_ - `mountIslands: (enhancers: Readonly<Record<string, IslandEnhancer<never>>>, options?: { readonly root?: ParentNode; }) => () => void`
  Find every `[data-island]` element under `root` (default `document`) and enhance each with the matching enhancer, honoring its `data-island-strategy`. An island whose id has no enhancer, or that is already mounted, is left alone, so calling again after a soft navigation mounts only new hosts. An en…
- **onPageHide** _(function)_ - `onPageHide: (el: Element, callback: () => void) => () => void`
  Run `callback` each time the `keepAlive` page `el` renders in is hidden behind another page, just before it leaves the document. An island in a kept page stays mounted, and its timers and window listeners keep running, while the page is hidden: pause them here. Returns its removal - hand it back as…
- **onPageShow** _(function)_ - `onPageShow: (el: Element, callback: () => void) => () => void`
  Run `callback` each time the `keepAlive` page `el` renders in is shown again; returns its removal.
- **resource** _(function)_ - `resource: <K, T>(source: () => K, fetcher: (key: K, abort: AbortSignal) => Promise<T>) => Resource<T>`
  An async value keyed by `source`. `source` runs tracked, so a write to any signal it reads starts a new fetch; `fetcher` runs untracked with that key, so nothing it reads (before or after an `await`) is a dependency. A newer fetch aborts the older one and only the newest result lands. Inside an isl…
- **scheduleTrigger** _(function)_ - `scheduleTrigger: (strategy: IslandStrategy, run: () => void, options?: TriggerOptions) => () => void`
  Schedule an island trigger and return a disposer. Every successful trigger is one-shot: a late media/visibility/idle event cannot run an enhancer twice. Invalid media strategies remain inert, which keeps malformed untrusted HTML fail-closed while leaving its server-rendered content usable.
- **signal** _(function)_ - `signal: <T>(initial: T) => Signal<T>`
  Create a signal. Reads inside an {@link effect} (or {@link computed}) subscribe automatically.
- **untrack** _(function)_ - `untrack: <T>(fn: () => T) => T`
  Run `fn` without subscribing the running effect or computed to the signals it reads.

### `@nifrajs/web/islands/swap`

- **SwapOptions** _(interface)_ - `interface SwapOptions`
  Where `enableSwap` looks for links, forms, slots and islands.
- **enableSwap** _(function)_ - `enableSwap: (enhancers: Readonly<Record<string, IslandEnhancer<never>>>, options?: SwapOptions) => () => void`
  Mount the page's islands, as `mountIslands` does, and make every `data-swap` link and GET form under `root` refresh its slot in place. Call it instead of `mountIslands`.

### `@nifrajs/web/keep-alive`

- **EPOCH_COOKIE** _(const)_ - `EPOCH_COOKIE: "__Host-nifra-epoch"`
  The readable cookie holding the epoch on an `https:` origin.
- **IDENTITY_CHANNEL** _(const)_ - `IDENTITY_CHANNEL: "nifra-identity-v1"`
  The channel every tab of an origin hears a sign-in or sign-out on.
- **KEEP_ALIVE_MAX** _(const)_ - `KEEP_ALIVE_MAX: 3`
  Most pages kept per tab.
- **KEEP_ALIVE_MAX_AGE_MS** _(const)_ - `KEEP_ALIVE_MAX_AGE_MS: number`
  Longest a page stays hidden unless its route sets `keepAlive: { maxAge }`, in milliseconds.
- **KEPT_PAGES_GLOBAL** _(const)_ - `KEPT_PAGES_GLOBAL: "__nifraKeepAlive"`
  Where a development build lists its kept pages, for `@nifrajs/devtools`.
- **KeepAliveClient** _(interface)_ - `interface KeepAliveClient`
  What {@link keepAliveClient} returns: the transport to build the router with, then the layer.
- **KeepAliveClientOptions** _(interface)_ - `interface KeepAliveClientOptions`
- **KeepAliveDropReason** _(type)_ - `type KeepAliveDropReason = | "identity" | "pagehide" | "forward" | "lru" | "expired" | "layout" | "hot-update" | "manual"`
  Why kept pages were dropped.
- **KeepAliveNavigateOptions** _(interface)_ - `interface KeepAliveNavigateOptions`
  Per-navigation options of {@link KeepAliveRouter.navigate}.
- **KeepAliveRouter** _(interface)_ - `interface KeepAliveRouter`
  The router as {@link keepAliveClient} hands it to the history layer and the adapter.
- **KeepAliveTable** _(interface)_ - `interface KeepAliveTable`
  What the server and the browser both read to place the slot wrappers.
- **KeptPageInfo** _(interface)_ - `interface KeptPageInfo`
  One kept page, as the devtools panel lists it.
- **PAGE_HIDE_EVENT** _(const)_ - `PAGE_HIDE_EVENT: "nifra:pagehide"`
  Dispatched on a kept page's element as the router hides it (`keepAlive`), while it is still in the document and before the router's subscribers see the state that hides it.
- **PAGE_SHOW_EVENT** _(const)_ - `PAGE_SHOW_EVENT: "nifra:pageshow"`
  Dispatched on a kept page's element once it is shown again.
- **PageView** _(interface)_ - `interface PageView`
  What a page showed as it was hidden, put back by {@link PageView.restore}.
- **SlotNode** _(interface)_ - `interface SlotNode`
  One element of the view: a layout and the slots under it, or a page.
- **SlotParking** _(interface)_ - `interface SlotParking`
  The DOM half of keep-alive: takes hidden slots out of the document and puts them back.
- **checkSlotCss** _(function)_ - `checkSlotCss: (entry: Element, page: Element) => void`
  Dev only: report each same-origin style rule whose selector the slot wrappers around `page` stop matching (`NIFRA_KEEPALIVE_DIRECT_CHILD_CSS`). A stylesheet the page cannot read is skipped.
- **createSlotParking** _(function)_ - `createSlotParking: () => SlotParking`
  One per mounted view.
- **identityChanged** _(function)_ - `identityChanged: () => void`
  Tell this tab and every other tab of the origin that the visitor signed in or out. Call it at login and logout when identity lives in client storage (a bearer token) rather than in a cookie, which the server's epoch cookie already covers: every page kept alive for the previous visitor is dropped.
- **keepAliveClient** _(function)_ - `keepAliveClient: (options: KeepAliveClientOptions) => KeepAliveClient`
  Keep-alive for a router. See the module docs; the generated client entry wires it:
- **noteKeptView** _(function)_ - `noteKeptView: (key: string, elements: (() => readonly Element[]) | undefined) => void`
  For an adapter, in development: the elements slot `key` renders, read when the devtools panel counts a kept page's nodes. `undefined` once the slot has left the view.
- **rememberView** _(function)_ - `rememberView: (elements: readonly Element[]) => PageView`
  Note the inner scroll offsets of a page's top-level `elements` and the element inside them that has focus, while they are still laid out. For an adapter whose framework takes a hidden page out of the document itself (Vue's `KeepAlive`), in place of {@link createSlotParking}.
- **slotTree** _(function)_ - `slotTree: (state: RouterState, chains: Readonly<Record<string, MatchChain | undefined>>, table: KeepAliveTable, previous?: readonly SlotNode[]) => readonly SlotNode[]`
  The view of `state`: the page on screen and every kept page, grouped by the layouts they share. A layout every page under it shares renders once; where two chains part, each part is a slot. Pass the previous tree to keep the identity of every node that did not change.

### `@nifrajs/web/live`

- **Live** _(interface)_ - `interface Live`
  A live runtime: pass it to `createWebApp({ live })`.
- **LiveBus** _(interface)_ - `interface LiveBus`
- **LiveBusEvent** _(type)_ - `type LiveBusEvent = LiveBusInput & { readonly seq: number }`
- **LiveBusInput** _(type)_ - `type LiveBusInput = LiveChange | LiveRevocation`
- **LiveBusListener** _(interface)_ - `interface LiveBusListener`
- **LiveBusSubscription** _(interface)_ - `interface LiveBusSubscription`
- **LiveChange** _(interface)_ - `interface LiveChange`
  Something a loader declared with `ctx.live` changed.
- **LiveOptions** _(interface)_ - `interface LiveOptions`
- **LiveRevocation** _(interface)_ - `interface LiveRevocation`
  Grants issued before this event stop working: every grant (`sub` and `key` null), one subject's (`key` null), or, with `key`, any grant holding that key (for everyone, or for `sub`).
- **LiveStatus** _(interface)_ - `interface LiveStatus`
  What one process's live runtime is doing now; counters run from its start.
- **live** _(function)_ - `live: (options: LiveOptions) => Live`
  Create the live runtime for one app.
- **livePublisher** _(function)_ - `livePublisher: (bus: Pick<LiveBus, "append">) => (...keys: string[]) => Promise<void>`
  Publish changes from a process that serves no live pages: a worker, or another app whose writes change what the pages show. Give it the bus the serving processes read; each applies the change as if it had published it. It needs no grant secret, and reads nothing from the bus.
- **memoryBus** _(function)_ - `memoryBus: () => LiveBus`
  The single-process bus: an in-memory clock, events delivered to every subscriber before `append` resolves. Processes do not share it; run several behind a shared bus instead.
- **nextSeq** _(const)_ - `nextSeq: (last: number, nowMs: number) => number`
  The seq a clock reading allows, never at or below `last`.

### `@nifrajs/web/live-client`

- **LiveClient** _(interface)_ - `interface LiveClient`
- **LiveClientOptions** _(interface)_ - `interface LiveClientOptions`
- **liveClient** _(function)_ - `liveClient: (options?: LiveClientOptions) => LiveClient`

### `@nifrajs/web/live-hub`

- **ALARM_GAP_MS** _(const)_ - `ALARM_GAP_MS: 30000`
  Alarms come no closer together than this: expiry is checked again before every frame anyway.
- **DEFAULT_HUB_MEMBERSHIPS** _(const)_ - `DEFAULT_HUB_MEMBERSHIPS: 150000`
  About 440 bytes of heap each when no two sockets share a tag, the worst case; far less when they do. 150,000 of them stay near 66 MB, inside the 128 MB a Durable Object's isolate may use.
- **DEFAULT_HUB_SOCKETS** _(const)_ - `DEFAULT_HUB_SOCKETS: 5000`
  The most sockets one hub was verified to hold, with every publish reaching them all well under 200 ms.
- **LiveHubObject** _(class)_ - `class LiveHubObject`
- **LiveHubOptions** _(interface)_ - `interface LiveHubOptions`
- **LiveHubState** _(interface)_ - `interface LiveHubState`
  The part of a Durable Object's state the hub uses (no Cloudflare types dependency).
- **LiveHubStorage** _(interface)_ - `interface LiveHubStorage`
- **LiveHubWebSocket** _(interface)_ - `interface LiveHubWebSocket`
  A hibernatable server socket, as far as the hub uses one.
- **MAX_ATTACHMENT_BYTES** _(const)_ - `MAX_ATTACHMENT_BYTES: 512`
  Per-socket limits the platform sets; the hub stays well under both (see the tests).
- **MAX_SOCKET_RECORD_BYTES** _(const)_ - `MAX_SOCKET_RECORD_BYTES: 30720`
- **liveHub** _(function)_ - `liveHub: <Env = Record<string, string | undefined>>(options: LiveHubOptions | ((env: Env) => LiveHubOptions)) => new (state: LiveHubState, env: Env) => LiveHubObject`
  The live hub's Durable Object class. Export it from the Worker's main module under the class name the binding names.

### `@nifrajs/web/live-redis`

- **APPEND_SCRIPT** _(const)_ - `APPEND_SCRIPT: "local t = redis.call('TIME')\nlocal now = tonumber(t[1]) * 1000000 + tonumber(t[2])\nlocal last = tonumber(redis.call('HGET', KEYS[2], 'seq') or '0')\nlocal seq = math.max(last + 1, now)\nlocal id = stri…`
  KEYS[1] the stream, KEYS[2] the clock hash; ARGV[1] the event JSON, ARGV[2] the trim length. Lua numbers are doubles: a microsecond clock stays exact below 2^53 (the year 2255).
- **RedisCommand** _(type)_ - `type RedisCommand = (command: string, args: readonly string[]) => Promise<unknown>`
  Send one Redis command and resolve with its reply, as any client's raw-command call does.
- **RedisLiveBusOptions** _(interface)_ - `interface RedisLiveBusOptions`
- **redisLiveBus** _(function)_ - `redisLiveBus: (options: RedisLiveBusOptions) => LiveBus`

### `@nifrajs/web/plugins/css-modules`

- **CssModuleResult** _(interface)_ - `interface CssModuleResult`
  The transform result: the `{ original: scoped }` export map + the rewritten (scoped) stylesheet.
- **cssModulesBunPlugin** _(function)_ - `cssModulesBunPlugin: (generate: "dom" | "ssr") => BunPlugin`
  The CSS Modules Bun plugin. `"dom"` → the `.module.css` import becomes the class map AND emits the scoped stylesheet as a virtual `?nifra-css-module` module that `Bun.build`'s CSS bundler folds into the app stylesheet. `"ssr"` → the class map only (no CSS; the scoped names match the client build). …
- **scopedName** _(function)_ - `scopedName: (filePath: string, className: string) => string`
  The scoped name for a class. Keyed by `filePath` + `className` (NUL-separated so `"a"+"bc"` can't collide with `"ab"+"c"`), so the same class name in two different files gets two different scoped names - cross-file collision resistance - while staying stable across builds.
- **transformCssModule** _(function)_ - `transformCssModule: (source: string, filePath: string) => CssModuleResult`
  Pure core (no I/O): scope a CSS-module source. Same `(source, filePath)` in → byte-identical out, so the `"dom"` and `"ssr"` plugin forms produce the same class map. Exposed for direct testing.

### `@nifrajs/web/plugins/kit`

- **DEV_HMR_ENV** _(const)_ - `DEV_HMR_ENV: "NIFRA_DEV_HMR"`
  Env flag a nifra dev server sets for its own lifetime, so a framework compiler plugin can tell a dev compile from a `nifra build` one. Exported for the dev server that sets it; plugins ask {@link devServerCompile} instead of reading it.
- **DEV_ROOT_ENV** _(const)_ - `DEV_ROOT_ENV: "NIFRA_DEV_ROOT"`
  The app root and the routes directory of the running dev server, for plugins that need to tell one of the app's own components from a dependency or a route module. Set alongside {@link DEV_HMR_ENV}; read through {@link devHotComponent}.
- **DEV_ROUTES_ENV** _(const)_ - `DEV_ROUTES_ENV: "NIFRA_DEV_ROUTES"`
- **PluginBuilder** _(type)_ - `type PluginBuilder = Parameters<BunPlugin["setup"]>[0]`
  The argument Bun passes to a plugin's `setup` - Bun doesn't export the type, so derive it.
- **RawSourceMap** _(interface)_ - `interface RawSourceMap`
  A source map as its v3 JSON object.
- **SourceTransform** _(type)_ - `type SourceTransform = (path: string, source: string) => string | undefined`
  A rewrite of a source file's text before any plugin compiles it; `undefined` leaves the text as is.
- **StylesheetEmitter** _(interface)_ - `interface StylesheetEmitter`
  Records compiled CSS and wires it into the client bundle through a virtual `?<namespace>` module - the idiom the Vue plugin established (`?vue-css`). Register one per plugin `setup`; call `emit` per file to stash its CSS and get back the `import` line to append to the JS module.
- **addSourceTransform** _(function)_ - `addSourceTransform: (build: PluginBuilder, transform: SourceTransform) => void`
  Register a source rewrite for one build. Bun runs only the first `onLoad` that returns contents, so a plugin that claims a file and reads it off disk would compile it without the rewrite: such a plugin reads through {@link readSource} instead. Stored on the build's config, which every plugin of one…
- **concatSourceMaps** _(function)_ - `concatSourceMaps: (parts: readonly { readonly code: string; readonly map?: RawSourceMap | undefined; }[]) => RawSourceMap`
  One map over parts joined with no separator, each part either mapped by its own map or unmapped (generated glue). Sources are merged by name.
- **createStylesheetEmitter** _(function)_ - `createStylesheetEmitter: (build: PluginBuilder, namespace: string) => StylesheetEmitter`
  Wire the virtual-CSS-module handlers onto `build` for `namespace`, returning an {@link StylesheetEmitter}. The `namespace` must be a plain identifier (letters/`-`); it's used verbatim as the import suffix and the Bun namespace. Only the `"dom"` build should emit CSS - the `"ssr"` build ships no sty…
- **devHotComponent** _(function)_ - `devHotComponent: (path: string) => boolean`
  Whether a dev compile of `path` may wrap the module in component-level hot-patching - i.e. whether it is one of the app's OWN components rather than a dependency or a route module.
- **devServerCompile** _(function)_ - `devServerCompile: () => boolean`
  True while a nifra dev server is running, i.e. the compile may emit HMR wiring (and, where the framework couples the two, dev-mode runtime output).
- **hash8** _(function)_ - `hash8: (input: string) => string`
  Deterministic 8-hex hash (djb2/xor). Stable across builds - no `Date.now`/`Math.random` - so build output is reproducible. The single hash implementation behind CSS-module scoped names (and a drop-in for any SFC scope id).
- **normalizeFilePath** _(function)_ - `normalizeFilePath: (path: string) => string`
  Convert a plugin/runtime path into a path the host filesystem can open.
- **portablePath** _(function)_ - `portablePath: (path: string) => string`
  A stable slash-separated path for generated imports, virtual module IDs, and diagnostics.
- **readSource** _(function)_ - `readSource: (build: PluginBuilder, path: string) => Promise<string>`
  A source file's text as this build compiles it: off disk, through each {@link addSourceTransform}.
- **reproduciblePath** _(function)_ - `reproduciblePath: (absolutePath: string) => string`
  A **package-root-relative**, forward-slashed form of an absolute path - the input to {@link hash8} for any build-stable identifier (e.g. CSS-module scoped names). Anchoring on the file's nearest `package.json` (not the absolute path, not `process.cwd()`) makes the result independent of BOTH the mac…
- **requirePeer** _(function)_ - `requirePeer: <T>(specifier: string, hint: { readonly feature: string; readonly install: string; }) => Promise<T>`
  Load an optional peer compiler at build time, throwing a consistent, actionable install-hint error if it's absent - the `@vue/compiler-sfc` peer pattern, centralized. Build-time only, so the dynamic `import` (which keeps the peer out of the package's hard dependencies) is correct here.
- **rewriteSsrImports** _(function)_ - `rewriteSsrImports: (contents: string, path: string, generate: "dom" | "ssr") => string`
  Re-key the app-owned imports of a module a **server-side** plugin just compiled. A plugin that claims a file extension is the only code that sees that file's source, so it is the only place its imports can be versioned; without this call every component in that language stays on the code it had at …
- **withDevSourceMap** _(function)_ - `withDevSourceMap: (code: string, map: RawSourceMap | undefined, path: string, generate: "dom" | "ssr") => string`
  A compiled module carrying its map back to the file it came from, during a dev server only. The client half gets it inline: Bun's bundler keeps a plugin's output as the bundle map's source, and the dev server's frame mapper follows the inline map from there. The SSR half goes in the process registr…

### `@nifrajs/web/plugins/postcss`

- **PostcssConfigLoader** _(type)_ - `type PostcssConfigLoader = ( ctx?: Record<string, unknown>, path?: string, ) => Promise<{ readonly plugins?: readonly unknown[]; readonly options?: Record<string, unknown> }>`
  The subset of `postcss-load-config` this plugin uses when no explicit `plugins` are given.
- **PostcssPluginOptions** _(interface)_ - `interface PostcssPluginOptions`
- **PostcssProcessor** _(type)_ - `type PostcssProcessor = (plugins?: readonly unknown[]) => { process( css: string, options: { readonly from?: string; readonly to?: string }, ): PromiseLike<{ readonly css: string }> }`
  The subset of the `postcss` API this plugin uses (structural, so no hard dependency on its types).
- **postcssBunPlugin** _(function)_ - `postcssBunPlugin: (generate: "dom" | "ssr", options?: PostcssPluginOptions) => BunPlugin`
  The PostCSS Bun plugin. `"dom"` → bundles the processed CSS (and, for `*.module.*`, exports the scoped class map); `"ssr"` → the class map only for `*.module.*`, an empty module for plain CSS. Tolerates a trailing `?query` (dev servers append one to bust Bun's import cache).

### `@nifrajs/web/plugins/scss`

- **SassCompiler** _(interface)_ - `interface SassCompiler`
  The subset of the `sass` / `sass-embedded` API this plugin uses. Both packages satisfy it.
- **ScssPluginOptions** _(interface)_ - `interface ScssPluginOptions`
- **scssBunPlugin** _(function)_ - `scssBunPlugin: (generate: "dom" | "ssr", options?: ScssPluginOptions) => BunPlugin`
  The SASS/SCSS Bun plugin. `"dom"` → bundles the compiled CSS (and, for `*.module.scss`, exports the scoped class map); `"ssr"` → the class map only for `*.module.scss`, an empty module for plain Sass. Tolerates a trailing `?query` (dev servers append one to bust Bun's import cache).

### `@nifrajs/web/plugins/stylex`

- **StylexBabelCompiler** _(interface)_ - `interface StylexBabelCompiler`
  Structural slice of `@babel/core` used by the adapter.
- **StylexCompiler** _(interface)_ - `interface StylexCompiler`
  Structural slice of the StyleX Babel plugin used by the adapter.
- **StylexModuleResolution** _(interface)_ - `interface StylexModuleResolution`
  StyleX's module resolution option, kept structural so the compiler remains an optional peer.
- **StylexPluginOptions** _(interface)_ - `interface StylexPluginOptions`
  Optional peer injection and compiler configuration shared by Bun and Vite adapters.
- **StylexVitePlugin** _(interface)_ - `interface StylexVitePlugin`
  Structural Vite plugin return type. Vite remains an optional peer of `@nifrajs/web`.
- **stylexBunPlugin** _(function)_ - `stylexBunPlugin: (generate: "dom" | "ssr", options?: StylexPluginOptions) => BunPlugin`
  Build a Bun plugin that transforms StyleX and emits CSS for the browser or class maps for SSR.
- **stylexVite** _(const)_ - `stylexVite: (options?: StylexPluginOptions) => StylexVitePlugin`
  Convenience alias for apps that configure only a browser Vite build.
- **stylexVitePlugin** _(function)_ - `stylexVitePlugin: (generate: "dom" | "ssr", options?: StylexPluginOptions) => StylexVitePlugin`
  Build a Vite plugin that maps each transformed StyleX module to a virtual CSS asset.

### `@nifrajs/web/plugins/svg`

- **SVG_COMPONENT_FILTER** _(const)_ - `SVG_COMPONENT_FILTER: RegExp`
  The Bun `onLoad` filter every adapter's SVG-component plugin matches: `*.svg?component`.
- **SvgMarkupRules** _(interface)_ - `interface SvgMarkupRules`
  How a framework's template must spell an SVG file's text and names, for {@link svgTemplateMarkup}.
- **SvgOptimizer** _(interface)_ - `interface SvgOptimizer`
  The subset of the `svgo` API this plugin uses (structural, so no hard dependency on its types).
- **SvgPluginOptions** _(interface)_ - `interface SvgPluginOptions`
- **SvgToJsxOptions** _(interface)_ - `interface SvgToJsxOptions`
- **stripSvgPreamble** _(function)_ - `stripSvgPreamble: (xml: string) => string`
  Strip the XML declaration, comments, and DOCTYPE from an SVG source by index scan. Shared by every adapter's SVG-component transform instead of chained regex `replace`s, for two reasons: the lazy `[\s\S]*?` scans backtrack quadratically on an unterminated marker, and sequential single-pass replaces…
- **svgComponentBunPlugin** _(function)_ - `svgComponentBunPlugin: (_generate: "dom" | "ssr", options?: SvgPluginOptions) => BunPlugin`
  The SVG-as-component Bun plugin (React/Preact). `generate` is accepted for parity with the other plugin pairs; the emitted component is the same on `"dom"` and `"ssr"`.
- **svgComponentSource** _(function)_ - `svgComponentSource: (xml: string, options?: SvgToJsxOptions) => string`
  Emit the component module source for a `?component` SVG import. Identical on dom + ssr (isomorphic).
- **svgTemplateMarkup** _(function)_ - `svgTemplateMarkup: (xml: string, rules: SvgMarkupRules) => string`
  An SVG file's markup rewritten for a framework template: one `<svg>` root, its text and attribute values put through `rules` so none of it reads as template syntax. Markup a well-formed SVG cannot hold is refused rather than passed on - a brace, a bare name or an unquoted value in a tag, content af…
- **svgToJsx** _(function)_ - `svgToJsx: (xml: string, options?: SvgToJsxOptions) => string`
  Convert an SVG XML string into a JSX-safe `<svg>…</svg>` element with `{...props}` spread on the root.

### `@nifrajs/web/plugins/vite-leak-guard`

- **AssetUrlGuardPlugin** _(interface)_ - `interface AssetUrlGuardPlugin`
  The minimal Vite plugin shape {@link viteAssetUrlGuard} returns.
- **BareBuiltinPlugin** _(interface)_ - `interface BareBuiltinPlugin`
  The minimal Vite plugin shape {@link viteBareBuiltinExternal} returns.
- **LeakGuardOptions** _(interface)_ - `interface LeakGuardOptions`
- **LeakGuardPlugin** _(interface)_ - `interface LeakGuardPlugin`
  The minimal Rollup plugin shape this returns - `generateBundle` bound to the plugin context.
- **LeakGuardSecretOptions** _(interface)_ - `interface LeakGuardSecretOptions`
- **ServerZoneGuardOptions** _(type)_ - `type ServerZoneGuardOptions = Pick< LeakGuardOptions, "appRoot" | "routesDir" | "generatedFiles" | "publicEnvPrefix" > & { readonly componentModules?: ReadonlySet<string> }`
  What {@link viteServerZoneGuard} needs: the zones of the app, nothing about the output.
- **viteAssetUrlGuard** _(function)_ - `viteAssetUrlGuard: (options?: ServerZoneGuardOptions) => AssetUrlGuardPlugin`
  Keep server files out of a Vite client build's assets. A `new URL("./x", import.meta.url)` makes Vite copy the file it names into the output, or inline it into the chunk as a `data:` URL when it is small - no module and no import edge, so {@link viteLeakGuard}'s graph never sees it. This refuses a …
- **viteBareBuiltinExternal** _(function)_ - `viteBareBuiltinExternal: () => BareBuiltinPlugin`
  Keep a bare Node built-in (`fs/promises`, `path`) visible to {@link viteLeakGuard}. Vite resolves a bare built-in that is not an installed package to one shared `__vite-browser-external` stub: the import builds, does nothing in the browser, and no longer names the module. This plugin externalizes i…
- **viteLeakGuard** _(function)_ - `viteLeakGuard: (options?: LeakGuardOptions) => LeakGuardPlugin`
  A Vite/Rollup plugin that fails the build when anything the zones keep on the server reaches the client bundle, with the same checks and messages as nifra's Bun build: every module classified, the graph evidence complete, every emitted file traced back to it, and the `node:` and `backend-only` guar…
- **viteServerZoneGuard** _(function)_ - `viteServerZoneGuard: (options?: ServerZoneGuardOptions) => LeakGuardPlugin`
  The server build's half of the zone rules, with the same checks and message as nifra's Bun server build: every first-party module zoned, backend code never importing frontend code, shared code importing only shared code. It records the refusal in `leak` for the same reason the client guard does.

### `@nifrajs/web/plugins/vite-server-fn`

- **ServerFnStubPlugin** _(interface)_ - `interface ServerFnStubPlugin`
  The slice of a Vite/Rollup plugin this returns. Structural, so `vite` stays an optional peer.
- **viteServerFnStub** _(function)_ - `viteServerFnStub: () => ServerFnStubPlugin`
  Replace every `*.fn` module with its client stubs.

### `@nifrajs/web/ppr`

- **CanaryCarrier** _(type)_ - `type CanaryCarrier = "cookie" | "authorization" | "header" | "query"`
  Where a canary value went into the request whose shell carried it.
- **CompileShellsOptions** _(interface)_ - `interface CompileShellsOptions`
- **PPR_DEFAULTS** _(const)_ - `PPR_DEFAULTS: ResolvedPprOptions`
- **PprConfig** _(interface)_ - `interface PprConfig`
- **PprOptions** _(interface)_ - `interface PprOptions`
  Overrides for {@link PPR_DEFAULTS}. Every field is optional; an omitted one keeps its default.
- **PprSetup** _(interface)_ - `interface PprSetup`
  What `partialPrerendering()` returns for `createWebApp({ ppr })`.
- **PprShells** _(interface)_ - `interface PprShells`
  One app's shell cache.
- **PprStats** _(type)_ - `type PprStats = PprServerStats`
  Admission, shedding and unsent-byte counters of one app's partially prerendered responses.
- **SharedHoleCtx** _(interface)_ - `interface SharedHoleCtx`
  What a shared hole's loader receives. The keys it declares are kept with the built entry and watched for every visitor it serves; a change reloads the hole, which the shared entry answers until a purge by one of its `revalidateTags` drops it, so publish each key with a tag.
- **ShellCanaryFinding** _(interface)_ - `interface ShellCanaryFinding`
- **ShellCanaryOptions** _(interface)_ - `interface ShellCanaryOptions`
- **ShellCheckError** _(class)_ - `class ShellCheckError`
- **ShellCheckRecord** _(interface)_ - `interface ShellCheckRecord`
  Which routes passed the shell check for one deployment. The server shares a shell only for a route listed here under its own deployment; anything else renders blocking (fail closed).
- **ShellCtx** _(interface)_ - `interface ShellCtx`
  What a partially prerendered page's `shellLoader` receives. No request, env, draft or search: the shell is shared by every visitor whose URL maps to the same params and locale.
- **checkShellCanaries** _(function)_ - `checkShellCanaries: (app: { fetch(request: Request): Response | Promise<Response>; }, paths: readonly string[], options?: ShellCanaryOptions) => Promise<readonly ShellCanaryFinding[]>`
  The canary check. Each path is requested through the app's own middleware and gates with a unique value in a cookie, an `Authorization` header, a custom header and the query, until a response carries a shell (`shellAfterRequests` decides which request builds it) and a built frame for each shared ho…
- **compileShells** _(function)_ - `compileShells: (options: CompileShellsOptions) => Promise<ShellCheckRecord>`
  Bundle each route's shell (its page and layout modules, its backend `shellLoader`, and nothing else) and refuse it when the emitted code reaches a request-scoped module. A module counts only when its code reached the output, so an import only a hole loader uses is not a leak. Routes whose backend h…
- **defineShellLoader** _(const)_ - `defineShellLoader: <Data>(loader: (ctx: ShellCtx) => Data | Promise<Data>) => ((ctx: ShellCtx) => Data | Promise<Data>)`
  Types a backend half's `shellLoader` from its context; returns it unchanged.
- **partialPrerendering** _(function)_ - `partialPrerendering: (config: PprConfig) => PprSetup`
  Partial prerendering for `createWebApp({ ppr })`. Options are checked here, at startup; each app the value is given to gets its own shell cache.
- **pprShells** _(function)_ - `pprShells: (app: object) => PprShells`
  The shell cache of an app made with `ppr`. Pass it in `createInvalidator`'s `dataCaches` so a purge by tag also drops the shells built from the purged data.

### `@nifrajs/web/pwa-manifest`

- **ManifestDir** _(type)_ - `type ManifestDir = "ltr" | "rtl" | "auto"`
- **ManifestDisplay** _(type)_ - `type ManifestDisplay = "fullscreen" | "standalone" | "minimal-ui" | "browser"`
  `@nifrajs/web/pwa-manifest` - a Web App Manifest builder, the declarative half of PWA next to `@nifrajs/web/service-worker`'s generated worker. Pure + runtime-agnostic: describe the app and get the `manifest.json` bytes to serve (typically `app.get("/manifest.webmanifest", ...)` with `content-type:…
- **ManifestIcon** _(interface)_ - `interface ManifestIcon`
- **ManifestPurpose** _(type)_ - `type ManifestPurpose = "any" | "maskable" | "monochrome"`
- **ManifestScreenshot** _(interface)_ - `interface ManifestScreenshot`
- **ManifestShortcut** _(interface)_ - `interface ManifestShortcut`
- **PwaManifestOptions** _(interface)_ - `interface PwaManifestOptions`
- **manifestLink** _(function)_ - `manifestLink: (href?: string) => string`
  The `<link rel="manifest">` tag for the document head.
- **pwaManifest** _(function)_ - `pwaManifest: (options: PwaManifestOptions) => Record<string, unknown>`
  Build the manifest document object (pass through `JSON.stringify` to serve it).
- **serializeManifest** _(function)_ - `serializeManifest: (manifest: Record<string, unknown>) => string`
  Serialize a manifest document to servable JSON (stable key order, no whitespace).

### `@nifrajs/web/route-manifest`

- **BACKEND_ROUTE_EXPORTS** _(const)_ - `BACKEND_ROUTE_EXPORTS: ReadonlySet<string>`
  Exports only the server or the build reads. They live in the route's `x.backend.ts`.
- **FRONTEND_ROUTE_EXPORTS** _(const)_ - `FRONTEND_ROUTE_EXPORTS: ReadonlySet<string>`
  Exports the browser runs or reads. They live in a route's frontend file, which ships whole.
- **RenderMode** _(type)_ - `type RenderMode = "static" | "isr" | "ssr"`
  How a route produces its HTML.
- **RouteCapability** _(type)_ - `type RouteCapability = "server" | "revalidation"`
  What a route needs from its host in order to behave as declared.
- **RouteManifest** _(interface)_ - `interface RouteManifest`
  The whole artifact: every route's behaviour, plus anything the target cannot honour.
- **RouteManifestConflict** _(interface)_ - `interface RouteManifestConflict`
  A route whose declaration the chosen target cannot honour, and what actually happens if it ships.
- **RouteManifestEntry** _(interface)_ - `interface RouteManifestEntry`
  One route's resolved behaviour.
- **ShadowedPage** _(interface)_ - `interface ShadowedPage`
  A page file whose URL pattern sits under a mount.
- **buildRouteManifest** _(function)_ - `buildRouteManifest: (manifest: Manifest, options?: { readonly target?: string; readonly prerendered?: Readonly<Record<string, readonly string[]>>; readonly capabilities?: readonly RouteCapability[]; }) => Promise<RouteM…`
  Build the route manifest for a discovered app, optionally resolved against a deploy target.
- **deriveRouteEntry** _(function)_ - `deriveRouteEntry: (id: string, pattern: string, module: Pick<RouteModule, "prerender" | "getStaticPaths" | "revalidate" | "revalidateTags" | "hydrate">, prerenderedPaths?: readonly string[]) => RouteManifestEntry`
  Derive one route's behaviour from its module exports.
- **formatShadowedPages** _(function)_ - `formatShadowedPages: (pages: readonly ShadowedPage[]) => string`
  The message every surface reports shadowed pages with.
- **normalizeMountPath** _(function)_ - `normalizeMountPath: (path: string) => string | undefined`
  Normalize a mount path the way the server's mount table does: drop a trailing `/*` and a trailing `/`, keep `/` for a root mount. `undefined` for a path the server would refuse (not absolute, a query or hash, a param or an inner wildcard) - the mount itself reports that.
- **renderRouteManifest** _(function)_ - `renderRouteManifest: (manifest: RouteManifest) => string`
  Render the manifest as a readable report - the `nifra routes --modes` output.
- **shadowedPages** _(function)_ - `shadowedPages: (manifest: Pick<Manifest, "routes" | "notFounds">, mountPaths: readonly string[]) => readonly ShadowedPage[]`
  The page routes and nested `_404` scopes that sit under one of `mountPaths`, in manifest order. Paths are normalized here; one the server would refuse is skipped.

### `@nifrajs/web/route-types`

- **ROUTE_TABLE_FILE** _(const)_ - `ROUTE_TABLE_FILE: ".nifra/types/routes.d.ts"`
  The generated `RouteTable`, relative to the app root.
- **ROUTE_TYPES_DIR** _(const)_ - `ROUTE_TYPES_DIR: ".nifra/types"`
  Where the generated types live, relative to the app root.
- **RouteTypesOptions** _(interface)_ - `interface RouteTypesOptions`
- **RouteTypesResult** _(interface)_ - `interface RouteTypesResult`
- **routeTypeFiles** _(function)_ - `routeTypeFiles: (options: RouteTypesOptions) => ReadonlyMap<string, string>`
  Every generated types file for the app, by absolute path.
- **staleRouteTypes** _(function)_ - `staleRouteTypes: (options: RouteTypesOptions) => readonly string[]`
  Generated files missing or different on disk, and files on disk the app no longer generates.
- **writeRouteTypes** _(function)_ - `writeRouteTypes: (options: RouteTypesOptions) => RouteTypesResult`
  Bring `.nifra/types` up to date with the app's routes. Unchanged files are left alone, so an editor watching them sees only real changes. Owns the directory: anything else in it is removed.

### `@nifrajs/web/seo`

- **OpenGraphInput** _(interface)_ - `interface OpenGraphInput`
  Inputs for {@link openGraph} - the common Open Graph properties. All optional; only the provided ones become tags. `type` defaults to `"website"`.
- **canonical** _(function)_ - `canonical: (href: string) => LinkDescriptor`
  A `<link rel="canonical">` descriptor for a route's `meta.link`. The canonical URL tells search engines which URL is authoritative for a page (deduping query-string / tracking variants).
- **jsonLd** _(function)_ - `jsonLd: (data: Record<string, unknown>) => ScriptDescriptor`
  Build a JSON-LD `<script type="application/ld+json">` entry for a route's `meta.script` from a plain object. `JSON.stringify` produces the body; the head renderer breakout-escapes it (see `escapeScriptContent`), so a string field containing `</script>` is embedded safely.
- **openGraph** _(function)_ - `openGraph: (input: OpenGraphInput) => MetaDescriptor[]`
  Build the Open Graph `<meta property="og:*">` entries for a route's `meta.meta`. Returns only the properties you supplied (plus `og:type`, defaulting to `"website"`), so it composes with other meta.

### `@nifrajs/web/server-components`

- **ComponentErrorCode** _(type)_ - `type ComponentErrorCode = (typeof COMPONENT_ERROR_CODES)[number]`
- **ComponentInstance** _(interface)_ - `interface ComponentInstance`
- **ComponentIsland** _(interface)_ - `interface ComponentIsland`
- **ComponentKey** _(type)_ - `type ComponentKey = string | number`
- **ComponentOwner** _(interface)_ - `interface ComponentOwner`
- **ComponentOwnerCachePolicy** _(interface)_ - `interface ComponentOwnerCachePolicy`
- **ComponentRecord** _(interface)_ - `interface ComponentRecord`
- **ComponentRender** _(interface)_ - `interface ComponentRender`
- **ComponentRenderContext** _(interface)_ - `interface ComponentRenderContext`
- **ComponentState** _(interface)_ - `interface ComponentState`
- **ComponentValue** _(type)_ - `type ComponentValue = | null | boolean | number | string | readonly ComponentValue[] | { readonly [key: string]: ComponentValue }`
- **PreparedServerComponent** _(interface)_ - `interface PreparedServerComponent<Props = unknown, View = unknown>`
- **ServerComponent** _(interface)_ - `interface ServerComponent<Input = unknown, Props = unknown, View = unknown>`
- **ServerComponentContext** _(interface)_ - `interface ServerComponentContext`
- **ServerComponentDefinition** _(interface)_ - `interface ServerComponentDefinition<Input, Props, View>`
- **ServerComponentError** _(class)_ - `class ServerComponentError`
- **ServerComponentHandle** _(interface)_ - `interface ServerComponentHandle`
- **ServerComponentRenderAdapter** _(interface)_ - `interface ServerComponentRenderAdapter`
- **ServerComponentRuntime** _(interface)_ - `interface ServerComponentRuntime`
  Optional seam passed to createWebApp; disabled applications have no runtime import of this feature.
- **ServerComponentsOptions** _(interface)_ - `interface ServerComponentsOptions`
- **createServerComponents** _(function)_ - `createServerComponents: (options: ServerComponentsOptions) => ServerComponentRuntime`
- **defineComponentOwner** _(function)_ - `defineComponentOwner: <const Owner extends ComponentOwner>(owner: Owner) => Owner`
- **defineServerComponent** _(function)_ - `defineServerComponent: <Input, Props, View>(definition: ServerComponentDefinition<Input, Props, View>, reference?: string) => ServerComponent<Input, Props, View>`
- **inheritOwnerAuthorization** _(function)_ - `inheritOwnerAuthorization: () => void`
- **isServerComponent** _(function)_ - `isServerComponent: (value: unknown) => value is ServerComponent`
- **prepareServerComponent** _(function)_ - `prepareServerComponent: <Input, Props, View>(component: ServerComponent<Input, Props, View>, input: unknown, ctx: ServerComponentContext) => Promise<PreparedServerComponent<Props, View>>`
- **serverComponentIdentity** _(function)_ - `serverComponentIdentity: (owner: string, component: ServerComponentHandle, key: string | number, parent?: string | null) => Promise<string>`
- **serverComponentInstance** _(function)_ - `serverComponentInstance: <Input, Props, View>(component: ServerComponent<Input, Props, View>, key: string | number, input: Input, parent?: string) => ComponentInstance`

### `@nifrajs/web/server-components/build`

- **ComponentPipelineOptions** _(interface)_ - `interface ComponentPipelineOptions`
- **buildServerComponents** _(function)_ - `buildServerComponents: (options: ComponentPipelineOptions) => Promise<ComponentBuildResult>`
- **componentBuildId** _(function)_ - `componentBuildId: (root: string, outDir?: string) => string`
  One content-derived generation for every environment; no payloads or paths are published.
- **devServerComponents** _(function)_ - `devServerComponents: (options: ComponentPipelineOptions) => Promise<Awaited<ReturnType<typeof createServer>>>`
- **serverComponentsConfig** _(function)_ - `serverComponentsConfig: (options: ComponentPipelineOptions, generationId?: string) => Promise<UserConfig>`
  Coordinated Vite 8 build/dev configuration with the ordinary Nifra boundary guards.

### `@nifrajs/web/server-components/build-info`

- **componentBuild** _(const)_ - `componentBuild: string`
  The coordinated compiler replaces this value in every environment.

### `@nifrajs/web/server-components/client`

- **ComponentClientAdapter** _(interface)_ - `interface ComponentClientAdapter`
- **ComponentClientRoot** _(interface)_ - `interface ComponentClientRoot`
- **ComponentController** _(class)_ - `class ComponentController`
- **ComponentControllerOptions** _(interface)_ - `interface ComponentControllerOptions`
- **ComponentKey** _(type)_ - `type ComponentKey = string | number`
- **ComponentRecord** _(interface)_ - `interface ComponentRecord`
- **ComponentState** _(interface)_ - `interface ComponentState`
- **CurrentComponent** _(type)_ - `type CurrentComponent = () => boolean`
- **ServerComponent** _(interface)_ - `interface ServerComponent<Input = unknown, Props = unknown, View = unknown>`
- **ServerComponentHandle** _(interface)_ - `interface ServerComponentHandle`
- **bindComponentRouter** _(function)_ - `bindComponentRouter: (router: Pick<ClientRouter, "snapshot" | "subscribe">) => () => void`
  Optional router integration; imported only by opted-in application entries. The components of a `keepAlive` page are parked while it is hidden, so navigation leaves them as they are.
- **holeComponents** _(function)_ - `holeComponents: (client: ComponentClientAdapter | undefined) => void`
  How the client islands inside partially prerendered holes that show server components mount, as the adapter's component client, such as `vueComponentClient({ islands })`; `undefined` forgets it. Call it in the client entry before the router mounts. Without one such a hole shows its error slot.
- **invalidateComponentScope** _(function)_ - `invalidateComponentScope: () => Promise<void>`
- **parseComponentState** _(function)_ - `parseComponentState: (value: unknown, maxBytes?: number, externalParent?: string | null) => ComponentState`
- **refreshAfterComponentMutation** _(function)_ - `refreshAfterComponentMutation: <T extends { readonly ok: boolean; }>(mutation: Promise<T>, controller: ComponentController, instances: readonly string[]) => Promise<T>`
  Refresh only after the existing mutation transport reports success.
- **resolveComponentRecord** _(function)_ - `resolveComponentRecord: <Input>(state: ComponentState, component: Pick<ServerComponent<Input>, "reference" | "input">, key: ComponentKey, input: NoInfer<Input>, parent?: string | null) => ComponentRecord`

### `@nifrajs/web/server-components/hole`

- **serverHole** _(function)_ - `serverHole: <Input, Props, View>(component: ServerComponent<Input, Props, View>) => (data: Input) => never`
  A `dynamic` hole's `render`: the hole shows `component`, given the hole loader's output as its input. The page's app lists the component under `createServerComponents({ holes })` for the route. The hole cannot be `interactive`; its client islands are.

### `@nifrajs/web/server-components/islands`

- **ClientIsland** _(interface)_ - `interface ClientIsland<Props = unknown, Component = unknown>`
- **IslandInstance** _(interface)_ - `interface IslandInstance`
- **NativeServerView** _(interface)_ - `interface NativeServerView`
- **clientIsland** _(function)_ - `clientIsland: <Props>(contract: ClientIsland<Props>, key: ComponentKey, props: NoInfer<Props>, slots?: Readonly<Record<string, string>>) => IslandInstance`
- **defineClientIsland** _(function)_ - `defineClientIsland: <Props, Component>(definition: { readonly props: StandardSchemaV1<unknown, Props>; readonly component: Component; readonly slots?: readonly string[]; } & CompatibleComponent<NoInfer<Props>, NoInfer<C…`
- **isClientIsland** _(function)_ - `isClientIsland: (value: unknown) => value is ClientIsland`
- **isNativeServerView** _(function)_ - `isNativeServerView: (value: unknown) => value is NativeServerView`
- **nativeServerView** _(function)_ - `nativeServerView: (component: unknown, islands?: Readonly<Record<string, IslandInstance>>, ranges?: Readonly<Record<string, ComponentRecord>>) => NativeServerView`
  Server-only native view rendered by the selected framework's own renderer.
- **serverComponentChild** _(function)_ - `serverComponentChild: (children: readonly ComponentRecord[], component: Pick<ServerComponentHandle, "reference">, key: ComponentKey) => ComponentRecord`

### `@nifrajs/web/server-components/native`

- **NativeRender** _(type)_ - `type NativeRender = ( component: unknown, props: Record<string, unknown>, renderId: string, ) => string | Promise<string>`
- **nativeServerComponents** _(function)_ - `nativeServerComponents: (name: "vue" | "svelte" | "solid" | "preact", render: NativeRender) => ServerComponentRenderAdapter`

### `@nifrajs/web/server-components/portal`

- **componentPortalTarget** _(function)_ - `componentPortalTarget: (source: Element, target: Element) => Element`
  Resolve only a declared target inside the island or component that owns the calling node.
- **disposeComponentPortals** _(function)_ - `disposeComponentPortals: (owner: Element) => Promise<void>`
- **ownComponentPortal** _(function)_ - `ownComponentPortal: (source: Element, target: Element, cleanup: () => void | Promise<void>) => () => Promise<void>`
  Native portal actions register cleanup with the island that owns their target.

### `@nifrajs/web/server-components/props`

- **guardComponentProps** _(function)_ - `guardComponentProps: (schema: StandardSchemaV1, value: unknown) => Promise<unknown>`

### `@nifrajs/web/server-components/range`

- **NativeIslandRoot** _(interface)_ - `interface NativeIslandRoot`
- **NativeIslandRuntime** _(interface)_ - `interface NativeIslandRuntime`
- **NativeRangeOptions** _(interface)_ - `interface NativeRangeOptions`
- **nativeComponentClient** _(function)_ - `nativeComponentClient: (options: NativeRangeOptions) => ComponentClientAdapter`
- **parseComponentHTML** _(function)_ - `parseComponentHTML: (html: string, context: Element, trustedHTML?: NativeRangeOptions["trustedHTML"]) => DocumentFragment`
  Parse inertly and reject executable content before it can reach a live document.

### `@nifrajs/web/server-components/source`

- **CompiledComponentModule** _(interface)_ - `interface CompiledComponentModule`
- **compileComponentModule** _(function)_ - `compileComponentModule: (source: string, file: string, root: string, environment: string, kind?: "server" | "island") => CompiledComponentModule`
- **componentReference** _(function)_ - `componentReference: (file: string, root: string, name: string) => string`
- **directive** _(function)_ - `directive: (file: TS.SourceFile, value: string) => boolean`
- **exportedValues** _(function)_ - `exportedValues: (file: TS.SourceFile) => readonly string[]`
- **guardCreateElementCalls** _(function)_ - `guardCreateElementCalls: (source: string, file: string) => string`
- **sourceFile** _(function)_ - `sourceFile: (source: string, file: string) => TS.SourceFile`
- **staticComponentPipeline** _(function)_ - `staticComponentPipeline: (source: string, file: string) => unknown`
  The `componentPipeline` a config module exports as a plain literal, read without running the module, or `undefined` when it exports none or one that is not a literal.

### `@nifrajs/web/server-components/state`

- **componentToken** _(function)_ - `componentToken: (value: unknown) => value is string`
- **parseComponentRecord** _(function)_ - `parseComponentRecord: (value: unknown) => ComponentRecord`
  A record that arrives alone, as a partially prerendered hole's does, checked as a state's are.
- **parseComponentState** _(function)_ - `parseComponentState: (value: unknown, maxBytes?: number, externalParent?: string | null) => ComponentState`

### `@nifrajs/web/server-components/stream`

- **COMPONENT_OUTPUT_LIMIT** _(const)_ - `COMPONENT_OUTPUT_LIMIT: 1048576`
- **bytesStream** _(function)_ - `bytesStream: (bytes: Uint8Array) => ReadableStream<Uint8Array>`
- **decodeComponentBytes** _(function)_ - `decodeComponentBytes: (value: unknown) => Uint8Array`
- **encodeComponentBytes** _(function)_ - `encodeComponentBytes: (bytes: Uint8Array) => string`
- **readComponentBytes** _(function)_ - `readComponentBytes: (stream: ReadableStream<Uint8Array>, signal: AbortSignal, limit?: number) => Promise<Uint8Array>`
  The bounded snapshot is shared by SSR and hydration; it never tees into an unread branch.

### `@nifrajs/web/server-components/trusted-html`

- **installComponentTrustedTypesPolicy** _(function)_ - `installComponentTrustedTypesPolicy: () => void`
  Explicit opt-in for native framework HTML sinks. Every accepted string is tokenized first.

### `@nifrajs/web/server-components/vite`

- **ServerComponentsPluginOptions** _(interface)_ - `interface ServerComponentsPluginOptions`
- **serverComponentsPlugin** _(function)_ - `serverComponentsPlugin: (options: ServerComponentsPluginOptions) => Plugin & { readonly api: { readonly componentModules: ReadonlySet<string>; }; }`
  Compiler bridge. The ordinary build must continue rejecting arbitrary server imports.

### `@nifrajs/web/service-worker`

- **ServiceWorkerManifest** _(interface)_ - `interface ServiceWorkerManifest`
  The parts of a `BuildManifest` a worker needs. Structural, so a caller can pass extra fields.
- **ServiceWorkerOptions** _(interface)_ - `interface ServiceWorkerOptions`
- **generateServiceWorker** _(function)_ - `generateServiceWorker: (manifest: ServiceWorkerManifest, options: ServiceWorkerOptions) => string`
  Generate the service worker source for a build.
- **serviceWorkerRegistration** _(function)_ - `serviceWorkerRegistration: (scriptUrl?: string) => string`
  The registration snippet, for a `<script>` in your document shell.

### `@nifrajs/web/shell`

- **RouterFetch** _(type)_ - `type RouterFetch = (input: string, init?: RequestInit) => Promise<Response>`
  A `fetch` the router sends its server requests through.
- **ServerFetch** _(type)_ - `type ServerFetch = RouterFetch & { readonly origin: string }`
  A router `fetch` that also names the origin it sends to, which the live socket needs.
- **ServerFetchOptions** _(interface)_ - `interface ServerFetchOptions`
- **appFetch** _(const)_ - `appFetch: RouterFetch`
  The `fetch` an app's own requests to its server should use: the build's `transport` when it has one, the global `fetch` otherwise. Hand it to `useQuery`'s fetcher or to the typed client (`client(url, { fetch: appFetch })`) and the same code runs in a browser and in a native shell.
- **routeDataTransport** _(const)_ - `routeDataTransport: (send: RouterFetch) => FetchRouteData`
  The router's own route-data transport, over `send`: for a layer that wraps the data fetch (keep-alive in a build with a `transport`) and has to leave the request going where the router would send it.
- **serverFetch** _(function)_ - `serverFetch: (options: ServerFetchOptions) => ServerFetch`
  A router `fetch` for an app whose pages ship inside a native shell and whose server lives elsewhere. A path-absolute URL (`/todos`) is sent to `origin`, with the headers and credentials; a URL on `origin` gets them too, and any other URL is sent as written without them, so a call to a third party n…

### `@nifrajs/web/vitals`

- **ReportWebVitalsOptions** _(interface)_ - `interface ReportWebVitalsOptions`
  How {@link reportWebVitals} reports.
- **WebVitalsMetric** _(type)_ - `type WebVitalsMetric = MetricType & { readonly route: string | undefined }`
  One measurement from `web-vitals` - `name` is `"LCP"`, `"INP"`, `"CLS"`, `"FCP"` or `"TTFB"`, with its `value`, `rating` (`"good"`, `"needs-improvement"` or `"poor"`), `delta` since the last report and an `id` unique to the measurement - plus the route it belongs to.
- **reportWebVitals** _(function)_ - `reportWebVitals: (report: (metric: WebVitalsMetric) => void, options?: ReportWebVitalsOptions) => () => void`
  Report the page's Core Web Vitals to `report`, each with the route it belongs to. A metric is reported once its value is final - FCP and TTFB as soon as they are known, LCP at the first interaction or when the page is hidden, CLS and INP when the page is hidden - unless `reportAllChanges` asks for …

### `@nifrajs/web/vite`

- **DevAppHooks** _(interface)_ - `interface DevAppHooks`
  What a dev server hands `createApp` so the app reports into the session.
- **LAST_ERROR_PATH** _(const)_ - `LAST_ERROR_PATH: "/__nifra/last-error"`
  Shared endpoint name used by both dev pipelines and the agent-facing MCP tools.
- **ViteDevServer** _(interface)_ - `interface ViteDevServer`
- **ViteDevServerOptions** _(interface)_ - `interface ViteDevServerOptions`
- **applyResponseHeaders** _(function)_ - `applyResponseHeaders: (headers: Headers, res: NodeHeaderSink) => void`
  Copy a Web `Response`'s headers onto a Node response, emitting EACH `Set-Cookie` as its own header. The `Headers` iterator (and `.get`) join multiple set-cookie values with ", ", which corrupts cookies - e.g. better-auth's `session_token` + `session_data` collapse into one unparseable cookie and th…
- **createViteDevServer** _(function)_ - `createViteDevServer: (options: ViteDevServerOptions) => Promise<ViteDevServer>`
  Start the Vite-backed dev server: Vite serves/HMRs the client; nifra SSRs each request and Vite injects its HMR client + the framework refresh preamble via `transformIndexHtml`.
- **normalizeRolldownPlugins** _(function)_ - `normalizeRolldownPlugins: (plugins: readonly unknown[], isRolldown: boolean) => readonly unknown[]`
  Move a plugin's `optimizeDeps.rollupOptions` to `optimizeDeps.rolldownOptions` under rolldown-vite and drop its `jsx` key, so Vite 8 warns about neither on `nifra dev` or a Vite build.
- **pipeWebBodyToNode** _(function)_ - `pipeWebBodyToNode: (body: ReadableStream<Uint8Array> | null, res: NodeResLike) => Promise<void>`
  Stream a Web `Response` body to a Node response chunk-by-chunk. Buffering the whole body (e.g. `arrayBuffer()`) waits for the stream to END - which an open-ended SSE (`text/event-stream`) body never does, so it hung `nifra dev` (the Bun production server streamed it fine). This flushes each chunk a…

### `@nifrajs/web/zones`

- **BACKEND_ONLY_MARKER** _(const)_ - `BACKEND_ONLY_MARKER: "@nifrajs/web/backend-only"`
  The nifra marker a module imports to refuse the browser outright.
- **BROWSER_ZONES** _(const)_ - `BROWSER_ZONES: ReadonlySet<Zone>`
  Zones whose code may ship to a browser. `fn` is listed because its stub is what ships.
- **Classification** _(type)_ - `type Classification`
- **PackageEnvironment** _(type)_ - `type PackageEnvironment = "frontend" | "backend" | "shared" | "library"`
- **ROUTE_BACKEND_FILE** _(const)_ - `ROUTE_BACKEND_FILE: RegExp`
  A route's backend half: `x.backend.ts`. Script extensions only; JSX belongs to the frontend half.
- **SERVER_COMPONENT_FILE** _(const)_ - `SERVER_COMPONENT_FILE: RegExp`
- **SERVER_PACKAGES** _(const)_ - `SERVER_PACKAGES: readonly string[]`
  Third-party packages that never belong in a browser bundle: database drivers, ORMs' server entries, mailers and server SDKs. A package reaching a `node:` builtin is caught separately; this list covers the ones that bundle "fine" and leak credentials or query code instead.
- **SecretExemption** _(interface)_ - `interface SecretExemption`
  One reviewed false positive. A file scope exempts a rule throughout that file. For `private-env-value`, an env scope exempts every finding sourced from that variable anywhere in scanned output.
- **SecretFinding** _(interface)_ - `interface SecretFinding`
- **SecretRule** _(type)_ - `type SecretRule = | "private-key" | "credential-url" | "key-format" | "assigned-secret" | "private-env-value"`
- **SecretScanFile** _(interface)_ - `interface SecretScanFile`
- **SecretScanInput** _(interface)_ - `interface SecretScanInput`
- **Zone** _(type)_ - `type Zone = | "route-frontend" | "route-backend" | "frontend" | "backend" | "shared" | "fn" | "component" | "generated" | "library"`
- **ZoneClassifier** _(interface)_ - `interface ZoneClassifier`
- **ZoneClassifierOptions** _(interface)_ - `interface ZoneClassifierOptions`
- **ZoneConfig** _(interface)_ - `interface ZoneConfig`
  App-side zone settings, read from `"nifra": { "zones": ... }` in the app's package.json so every build, dev server, `nifra check` and the editor plugin see the same ones without running app code.
- **ZoneConfigError** _(class)_ - `class ZoneConfigError`
  A `"nifra": { "zones": ... }` setting that cannot be applied. Thrown when a classifier is created.
- **browserDenial** _(function)_ - `browserDenial: (classification: Classification, specifier?: string) => string | undefined`
  Why a classified file may not ship to a browser, or `undefined` when it may. A `drizzle-orm` driver entry is recognized by the import as written (`specifier`) or by the file's path in the package.
- **createZoneClassifier** _(function)_ - `createZoneClassifier: (options: ZoneClassifierOptions) => ZoneClassifier`
  Create a classifier for one app. Cheap to create; it caches per file and per package directory, so build plugins and dev servers keep one for the life of a build or a session.
- **declaredSide** _(function)_ - `declaredSide: (environment: unknown, specifier: string) => PackageEnvironment | undefined`
  The side a package's `"nifra": { "environment": ... }` value gives the bare import `specifier` of it: the package-wide string, or the side of the entry it names - the map's exact subpath, else its most specific `*` pattern. `undefined` when it gives none, as a map that leaves the entry out does.
- **importAllowed** _(function)_ - `importAllowed: (from: Zone, to: Zone) => boolean`
  Whether a module in `from` may import (with a value import) a module in `to`.
- **importRuleMessage** _(function)_ - `importRuleMessage: (fromFile: string, from: Zone, toFile: string, to: Zone) => string`
  The message for an import {@link importAllowed} refuses.
- **isSensitiveFieldName** _(function)_ - `isSensitiveFieldName: (name: string) => boolean`
  A field name that usually holds a credential or personal identifier.
- **isServerPackageSpecifier** _(function)_ - `isServerPackageSpecifier: (specifier: string) => boolean`
  Whether a bare specifier names one of {@link SERVER_PACKAGES} or a database driver entry.
- **parseZoneConfig** _(function)_ - `parseZoneConfig: (value: unknown, source: string) => ZoneConfig`
  Validate a `zones` setting. `source` names where it came from in the error. Folders and files are plain app-relative paths (a trailing `/**` is accepted and dropped); any other glob is refused, so a pattern can never match less than its author meant without saying so. One path under two sides is re…
- **privateEnvReads** _(function)_ - `privateEnvReads: (file: string, source: string, publicPrefix: string) => string[]`
  The private environment reads in one browser-reachable file, as written (`process.env.SECRET`). `publicPrefix` is the app's public-env prefix; `""` makes every variable but `NODE_ENV` private.
- **privateEnvReason** _(function)_ - `privateEnvReason: (reads: readonly string[], publicPrefix: string) => string`
  The denial reason for a file's private environment reads.
- **publicScanFiles** _(function)_ - `publicScanFiles: (dir: string, label: string) => SecretScanFile[]`
  Every file under a `public/` directory, named as the app sees it (`public/robots.txt`).
- **scanForSecrets** _(function)_ - `scanForSecrets: (input: SecretScanInput) => SecretFinding[]`
  Scan what a build publishes. Sources are scanned first: a match there is reported at its source location, and the same text in an emitted file (where names are hashed) is not reported again, exempted or not.
- **specifierPackage** _(function)_ - `specifierPackage: (specifier: string) => string | undefined`
  The package name a bare specifier names, or `undefined` for a relative path, a builtin, a subpath import (`#x`) or a bundler-virtual id.

## @nifrajs/web-blood

### `@nifrajs/web-blood`

- **BloodAdapterOptions** _(interface)_ - `interface BloodAdapterOptions`
- **BloodComponent** _(type)_ - `type BloodComponent = RustComponent`
- **BloodComponentProps** _(type)_ - `type BloodComponentProps = RustComponentProps`
- **BloodEffectViolation** _(interface)_ - `interface BloodEffectViolation`
- **BloodIslandOptions** _(interface)_ - `interface BloodIslandOptions`
- **BloodRenderResult** _(type)_ - `type BloodRenderResult = RustRenderResult`
- **BloodRouteContractInput** _(interface)_ - `interface BloodRouteContractInput`
- **BloodSchemaInput** _(type)_ - `type BloodSchemaInput = BloodSchemaNode | { readonly jsonSchema: BloodSchemaNode }`
- **BloodSchemaNode** _(interface)_ - `interface BloodSchemaNode`
- **BloodSsrEngine** _(type)_ - `type BloodSsrEngine = RustSsrEngine`
- **BridgeDocument** _(interface)_ - `interface BridgeDocument`
  Minimal Document factory surface (defaults to browser `document`; injectable for tests).
- **DEFAULT_MAX_PROPS_BYTES** _(const)_ - `DEFAULT_MAX_PROPS_BYTES: 262144`
  `@nifrajs/web-blood/security` — Security boundary guards for pre-alpha Blood/WASM modules.
- **DEFAULT_MAX_PROPS_DEPTH** _(const)_ - `DEFAULT_MAX_PROPS_DEPTH: 32`
- **DEFAULT_MAX_PROPS_KEYS** _(const)_ - `DEFAULT_MAX_PROPS_KEYS: 512`
- **DomBridge** _(interface)_ - `interface DomBridge`
- **EVT_CHANGE** _(const)_ - `EVT_CHANGE: 2`
- **EVT_CLICK** _(const)_ - `EVT_CLICK: 0`
- **EVT_FOCUSIN** _(const)_ - `EVT_FOCUSIN: 5`
- **EVT_FOCUSOUT** _(const)_ - `EVT_FOCUSOUT: 6`
- **EVT_INPUT** _(const)_ - `EVT_INPUT: 1`
- **EVT_KEYDOWN** _(const)_ - `EVT_KEYDOWN: 4`
- **EVT_NAMES** _(const)_ - `EVT_NAMES: readonly ["click", "input", "change", "submit", "keydown", "focusin", "focusout", "pointerdown"]`
- **EVT_POINTERDOWN** _(const)_ - `EVT_POINTERDOWN: 7`
- **EVT_SUBMIT** _(const)_ - `EVT_SUBMIT: 3`
- **FORBIDDEN_BROWSER_EFFECTS** _(const)_ - `FORBIDDEN_BROWSER_EFFECTS: ReadonlySet<string>`
  Blood capabilities/packages that must never be required by browser-targeted WASM islands.
- **HydrateBloodIslandsOptions** _(interface)_ - `interface HydrateBloodIslandsOptions`
- **JsonSchemaNode** _(interface)_ - `interface JsonSchemaNode`
  `@nifrajs/web-rust/contracts` — `@nifrajs/schema` (JSON Schema) to Rust `serde` struct codegen.
- **NODE_NULL** _(const)_ - `NODE_NULL: 0`
- **NODE_ROOT** _(const)_ - `NODE_ROOT: 1`
- **NamedSlot** _(class)_ - `class NamedSlot`
  Named `x-nifra-swap` slot wrapper captured by `renderSlot`.
- **OP_BIND_EVENT** _(const)_ - `OP_BIND_EVENT: 22`
- **OP_CLEAR_CHILDREN** _(const)_ - `OP_CLEAR_CHILDREN: 21`
- **OP_CLONE_1** _(const)_ - `OP_CLONE_1: 2`
- **OP_CLONE_N** _(const)_ - `OP_CLONE_N: 3`
- **OP_FOCUS** _(const)_ - `OP_FOCUS: 23`
- **OP_HYDRATE** _(const)_ - `OP_HYDRATE: 4`
- **OP_INSERT_BEFORE** _(const)_ - `OP_INSERT_BEFORE: 19`
- **OP_MASK** _(const)_ - `OP_MASK: 31`
  Binary opcode, template path bytecode, and delegated event constants.
- **OP_NOOP** _(const)_ - `OP_NOOP: 0`
- **OP_REG_TPL** _(const)_ - `OP_REG_TPL: 1`
- **OP_REMOVE** _(const)_ - `OP_REMOVE: 20`
- **OP_REMOVE_ATTR** _(const)_ - `OP_REMOVE_ATTR: 12`
- **OP_SET_ATTR_D** _(const)_ - `OP_SET_ATTR_D: 10`
- **OP_SET_ATTR_S** _(const)_ - `OP_SET_ATTR_S: 11`
- **OP_SET_BOOL_PROP** _(const)_ - `OP_SET_BOOL_PROP: 13`
- **OP_SET_CLASS_D** _(const)_ - `OP_SET_CLASS_D: 15`
- **OP_SET_CLASS_S** _(const)_ - `OP_SET_CLASS_S: 16`
- **OP_SET_STYLE_D** _(const)_ - `OP_SET_STYLE_D: 18`
- **OP_SET_TEXT_D** _(const)_ - `OP_SET_TEXT_D: 5`
- **OP_SET_TEXT_F64** _(const)_ - `OP_SET_TEXT_F64: 9`
- **OP_SET_TEXT_I32** _(const)_ - `OP_SET_TEXT_I32: 7`
- **OP_SET_TEXT_S** _(const)_ - `OP_SET_TEXT_S: 6`
- **OP_SET_TEXT_U32** _(const)_ - `OP_SET_TEXT_U32: 8`
- **OP_SET_VALUE_D** _(const)_ - `OP_SET_VALUE_D: 14`
- **OP_SHIFT** _(const)_ - `OP_SHIFT: 5`
- **OP_TOGGLE_CLASS** _(const)_ - `OP_TOGGLE_CLASS: 17`
- **PATH_FIRST_CHILD** _(const)_ - `PATH_FIRST_CHILD: 0`
- **PATH_NEXT_SIBLING** _(const)_ - `PATH_NEXT_SIBLING: 1`
- **PATH_PARENT** _(const)_ - `PATH_PARENT: 2`
- **PATH_SAVE_SLOT** _(const)_ - `PATH_SAVE_SLOT: 3`
- **PropsValidationOptions** _(interface)_ - `interface PropsValidationOptions`
- **PropsValidationResult** _(interface)_ - `interface PropsValidationResult`
- **RouteContractInput** _(interface)_ - `interface RouteContractInput`
- **SafeHtml** _(class)_ - `class SafeHtml`
  Trusted pre-escaped HTML fragment produced by Rust SSR or `html` tagged templates.
- **SchemaInput** _(type)_ - `type SchemaInput = JsonSchemaNode | { readonly jsonSchema: JsonSchemaNode }`
  Accepts either a raw JSON Schema object or a `@nifrajs/schema` wrapper carrying `.jsonSchema`.
- **WasmBridgeExports** _(interface)_ - `interface WasmBridgeExports`
  Minimal WASM exports required by the root event delegation dispatcher.
- **WasmUrlOptions** _(interface)_ - `interface WasmUrlOptions`
- **auditBloodBrowserEffects** _(function)_ - `auditBloodBrowserEffects: (source: string, forbidden?: ReadonlySet<string>) => readonly BloodEffectViolation[]`
  Scans Blood source code (including multi-line `needs { ... }` clauses) for forbidden host-I/O or unaudited crypto/TLS capabilities in a browser-targeted WASM package.
- **bloodAdapter** _(const)_ - `bloodAdapter: RenderAdapter`
  Default `@nifrajs/web-blood` render adapter for `@nifrajs/web`'s `renderPage` / `createWebApp`.
- **bloodIsland** _(function)_ - `bloodIsland: (options: BloodIslandOptions) => SafeHtml`
  Renders a semantic, zero-JS-fallback SSR wrapper for a lazy-hydrated Blood/WASM island. Throws if `wasmUrl` violates the same-origin/allowlist policy or `props` fails validation.
- **createBloodAdapter** _(function)_ - `createBloodAdapter: (config?: BloodAdapterOptions) => RenderAdapter`
  Creates a `@nifrajs/web` `RenderAdapter` for Blood/WASM applications. Validates `wasmUrl` (if provided) before emitting `<link rel="preload">` in `hydrationHead()`.
- **createBridge** _(function)_ - `createBridge: (root: Element, memory: WebAssembly.Memory, exports: WasmBridgeExports, doc?: BridgeDocument) => DomBridge`
- **decodeStrategy** _(function)_ - `decodeStrategy: (rawValue: string | null) => IslandStrategy`
- **escapeAttr** _(function)_ - `escapeAttr: (input: string) => string`
  Escapes an HTML attribute value (`&`, `"`, `'`, `<`, `>`).
- **escapeHtml** _(function)_ - `escapeHtml: (input: string) => string`
  Escapes HTML text (`&`, `<`, `>`).
- **generateBloodRouteContracts** _(function)_ - `generateBloodRouteContracts: (routes: readonly BloodRouteContractInput[]) => string`
  Generates a complete `.nifra/blood-contracts/contracts.blood` module for a set of Nifra routes.
- **html** _(function)_ - `html: (strings: TemplateStringsArray, ...values: readonly RustRenderResult[]) => SafeHtml`
  Auto-escaping HTML tagged template for Rust-adapter layouts and hybrid routes.
- **hydrateBloodIslands** _(function)_ - `hydrateBloodIslands: (root?: ParentNode, options?: HydrateBloodIslandsOptions) => () => void`
  Finds all `<nifra-blood-island>` hosts inside `root`, verifies each host's `data-wasm` URL and `data-props` payload against the security policy, and schedules lazy hydration via `@nifrajs/island-trigger`.
- **isAllowedWasmUrl** _(function)_ - `isAllowedWasmUrl: (rawUrl: string, options?: WasmUrlOptions) => boolean`
  Validates that a `.wasm` asset URL is either a safe root-relative path (`/assets/app.wasm`) or an HTTPS URL whose origin is explicitly allowlisted. Blocks `javascript:`, `data:`, `blob:`, protocol-relative URLs (`//evil.com`), control characters, and `..` / `%2e%2e` traversal.
- **packHeader** _(function)_ - `packHeader: (arg0: number, op: number) => number`
- **raw** _(function)_ - `raw: (html: string) => SafeHtml`
  Marks a trusted, pre-escaped HTML string (for example output from `crates/nifra-ui-ssr`).
- **schemaToBlood** _(function)_ - `schemaToBlood: (name: string, input: BloodSchemaInput) => string`
  Generates a Blood `@derive(std.Json, Eq)` struct/enum/type definition for a single schema.
- **slot** _(function)_ - `slot: (name: string, content: RustRenderResult) => NamedSlot`
  Marks a named `x-nifra-swap` slot inside a component render result.
- **validatePropsPayload** _(function)_ - `validatePropsPayload: (input: unknown, options?: PropsValidationOptions) => PropsValidationResult`
  Parses (if string) and validates a JSON props payload before crossing into Blood/WASM memory.

### `@nifrajs/web-blood/bridge`

- **BridgeDocument** _(interface)_ - `interface BridgeDocument`
  Minimal Document factory surface (defaults to browser `document`; injectable for tests).
- **DomBridge** _(interface)_ - `interface DomBridge`
- **WasmBridgeExports** _(interface)_ - `interface WasmBridgeExports`
  Minimal WASM exports required by the root event delegation dispatcher.
- **createBridge** _(function)_ - `createBridge: (root: Element, memory: WebAssembly.Memory, exports: WasmBridgeExports, doc?: BridgeDocument) => DomBridge`

### `@nifrajs/web-blood/client`

- **BloodClientEntry** _(interface)_ - `interface BloodClientEntry`
  Client-side route entry contract produced by `@nifrajs/web-rust/plugin` or handwritten islands.
- **ErrorBoundaryElement** _(interface)_ - `interface ErrorBoundaryElement`
- **LoadWasmBridgeOptions** _(interface)_ - `interface LoadWasmBridgeOptions`
- **MountedBloodRoute** _(interface)_ - `interface MountedBloodRoute`
  Lifecycle handle returned by a mounted or hydrated Rust/WASM route root.
- **NifraWasmInstance** _(interface)_ - `interface NifraWasmInstance`
  Streaming WASM exports expected by `loadWasmBridge`.
- **errorBoundary** _(function)_ - `errorBoundary: (fallback: unknown) => ErrorBoundaryElement`
  Builds an error-boundary chain element bound to `fallback` (a route's `_error` component). DOM-transparent when no error occurs so SSR hydration markers stay aligned.
- **hydrate** _(function)_ - `hydrate: (chain: readonly unknown[], props: RenderProps, container: Element) => MountedRustRoute`
  Hydrates a single server-rendered Rust layout `chain` inside `container`.
- **loadWasmBridge** _(function)_ - `loadWasmBridge: (root: Element, source: Response | Promise<Response> | BufferSource, docOrOptions?: BridgeDocument | LoadWasmBridgeOptions) => Promise<NifraWasmInstance>`
  Instantiates a compiled `@nifrajs/web-rust` WASM module (preferring `WebAssembly.instantiateStreaming`) and wires its `nifra_dom` imports to `createBridge`.
- **mountRouter** _(function)_ - `mountRouter: (options: MountRouterOptions) => () => void`
  Mounts the `@nifrajs/web-rust` client router driven by Nifra's agnostic router store.

### `@nifrajs/web-blood/contracts`

- **BloodRouteContractInput** _(interface)_ - `interface BloodRouteContractInput`
- **BloodSchemaInput** _(type)_ - `type BloodSchemaInput = BloodSchemaNode | { readonly jsonSchema: BloodSchemaNode }`
- **BloodSchemaNode** _(interface)_ - `interface BloodSchemaNode`
- **JsonSchemaNode** _(interface)_ - `interface JsonSchemaNode`
  `@nifrajs/web-rust/contracts` — `@nifrajs/schema` (JSON Schema) to Rust `serde` struct codegen.
- **RouteContractInput** _(interface)_ - `interface RouteContractInput`
- **SchemaInput** _(type)_ - `type SchemaInput = JsonSchemaNode | { readonly jsonSchema: JsonSchemaNode }`
  Accepts either a raw JSON Schema object or a `@nifrajs/schema` wrapper carrying `.jsonSchema`.
- **generateBloodRouteContracts** _(function)_ - `generateBloodRouteContracts: (routes: readonly BloodRouteContractInput[]) => string`
  Generates a complete `.nifra/blood-contracts/contracts.blood` module for a set of Nifra routes.
- **schemaToBlood** _(function)_ - `schemaToBlood: (name: string, input: BloodSchemaInput) => string`
  Generates a Blood `@derive(std.Json, Eq)` struct/enum/type definition for a single schema.

### `@nifrajs/web-blood/islands`

- **BloodIslandOptions** _(interface)_ - `interface BloodIslandOptions`
- **HydrateBloodIslandsOptions** _(interface)_ - `interface HydrateBloodIslandsOptions`
- **bloodIsland** _(function)_ - `bloodIsland: (options: BloodIslandOptions) => SafeHtml`
  Renders a semantic, zero-JS-fallback SSR wrapper for a lazy-hydrated Blood/WASM island. Throws if `wasmUrl` violates the same-origin/allowlist policy or `props` fails validation.
- **decodeStrategy** _(function)_ - `decodeStrategy: (rawValue: string | null) => IslandStrategy`
- **hydrateBloodIslands** _(function)_ - `hydrateBloodIslands: (root?: ParentNode, options?: HydrateBloodIslandsOptions) => () => void`
  Finds all `<nifra-blood-island>` hosts inside `root`, verifies each host's `data-wasm` URL and `data-props` payload against the security policy, and schedules lazy hydration via `@nifrajs/island-trigger`.

### `@nifrajs/web-blood/opcodes`

- **EVT_CHANGE** _(const)_ - `EVT_CHANGE: 2`
- **EVT_CLICK** _(const)_ - `EVT_CLICK: 0`
- **EVT_FOCUSIN** _(const)_ - `EVT_FOCUSIN: 5`
- **EVT_FOCUSOUT** _(const)_ - `EVT_FOCUSOUT: 6`
- **EVT_INPUT** _(const)_ - `EVT_INPUT: 1`
- **EVT_KEYDOWN** _(const)_ - `EVT_KEYDOWN: 4`
- **EVT_NAMES** _(const)_ - `EVT_NAMES: readonly ["click", "input", "change", "submit", "keydown", "focusin", "focusout", "pointerdown"]`
- **EVT_POINTERDOWN** _(const)_ - `EVT_POINTERDOWN: 7`
- **EVT_SUBMIT** _(const)_ - `EVT_SUBMIT: 3`
- **NODE_NULL** _(const)_ - `NODE_NULL: 0`
- **NODE_ROOT** _(const)_ - `NODE_ROOT: 1`
- **OP_BIND_EVENT** _(const)_ - `OP_BIND_EVENT: 22`
- **OP_CLEAR_CHILDREN** _(const)_ - `OP_CLEAR_CHILDREN: 21`
- **OP_CLONE_1** _(const)_ - `OP_CLONE_1: 2`
- **OP_CLONE_N** _(const)_ - `OP_CLONE_N: 3`
- **OP_FOCUS** _(const)_ - `OP_FOCUS: 23`
- **OP_HYDRATE** _(const)_ - `OP_HYDRATE: 4`
- **OP_INSERT_BEFORE** _(const)_ - `OP_INSERT_BEFORE: 19`
- **OP_MASK** _(const)_ - `OP_MASK: 31`
  Binary opcode, template path bytecode, and delegated event constants.
- **OP_NOOP** _(const)_ - `OP_NOOP: 0`
- **OP_REG_TPL** _(const)_ - `OP_REG_TPL: 1`
- **OP_REMOVE** _(const)_ - `OP_REMOVE: 20`
- **OP_REMOVE_ATTR** _(const)_ - `OP_REMOVE_ATTR: 12`
- **OP_SET_ATTR_D** _(const)_ - `OP_SET_ATTR_D: 10`
- **OP_SET_ATTR_S** _(const)_ - `OP_SET_ATTR_S: 11`
- **OP_SET_BOOL_PROP** _(const)_ - `OP_SET_BOOL_PROP: 13`
- **OP_SET_CLASS_D** _(const)_ - `OP_SET_CLASS_D: 15`
- **OP_SET_CLASS_S** _(const)_ - `OP_SET_CLASS_S: 16`
- **OP_SET_STYLE_D** _(const)_ - `OP_SET_STYLE_D: 18`
- **OP_SET_TEXT_D** _(const)_ - `OP_SET_TEXT_D: 5`
- **OP_SET_TEXT_F64** _(const)_ - `OP_SET_TEXT_F64: 9`
- **OP_SET_TEXT_I32** _(const)_ - `OP_SET_TEXT_I32: 7`
- **OP_SET_TEXT_S** _(const)_ - `OP_SET_TEXT_S: 6`
- **OP_SET_TEXT_U32** _(const)_ - `OP_SET_TEXT_U32: 8`
- **OP_SET_VALUE_D** _(const)_ - `OP_SET_VALUE_D: 14`
- **OP_SHIFT** _(const)_ - `OP_SHIFT: 5`
- **OP_TOGGLE_CLASS** _(const)_ - `OP_TOGGLE_CLASS: 17`
- **PATH_FIRST_CHILD** _(const)_ - `PATH_FIRST_CHILD: 0`
- **PATH_NEXT_SIBLING** _(const)_ - `PATH_NEXT_SIBLING: 1`
- **PATH_PARENT** _(const)_ - `PATH_PARENT: 2`
- **PATH_SAVE_SLOT** _(const)_ - `PATH_SAVE_SLOT: 3`
- **packHeader** _(function)_ - `packHeader: (arg0: number, op: number) => number`

### `@nifrajs/web-blood/plugin`

- **BloodPluginOptions** _(interface)_ - `interface BloodPluginOptions`
  `@nifrajs/web-blood/plugin` — Bun and Vite build/dev plugins for compiling Blood UI packages to WebAssembly (`wasm32`) with isolated release `.blood/store` caches and optional `wasm-opt`.
- **BloodWasmBuildPlan** _(interface)_ - `interface BloodWasmBuildPlan`
- **NifraBloodBunPlugin** _(interface)_ - `interface NifraBloodBunPlugin`
  Minimal BunPlugin-compatible shape so this module typechecks without global Bun types.
- **NifraBloodVitePlugin** _(interface)_ - `interface NifraBloodVitePlugin`
  Minimal Vite plugin shape compatible with `@nifrajs/web`'s Vite dev/build pipeline.
- **bloodBunPlugin** _(function)_ - `bloodBunPlugin: (generate: "dom" | "ssr", options: BloodPluginOptions) => NifraBloodBunPlugin`
  Bun build/runtime plugin for `@nifrajs/web-blood`. Pass `"dom"` for the browser bundle and `"ssr"` for the server bundle.
- **bloodVitePlugin** _(function)_ - `bloodVitePlugin: (options: BloodPluginOptions, onBloodChange?: (file: string) => void) => NifraBloodVitePlugin`
  Vite plugin exposing `nifra-blood:<pkg>` virtual modules and `.blood` file hot-update hooks.
- **buildBloodWasmCommand** _(function)_ - `buildBloodWasmCommand: (options: BloodPluginOptions) => BloodWasmBuildPlan`

### `@nifrajs/web-blood/security`

- **BloodEffectViolation** _(interface)_ - `interface BloodEffectViolation`
- **DEFAULT_MAX_PROPS_BYTES** _(const)_ - `DEFAULT_MAX_PROPS_BYTES: 262144`
  `@nifrajs/web-blood/security` — Security boundary guards for pre-alpha Blood/WASM modules.
- **DEFAULT_MAX_PROPS_DEPTH** _(const)_ - `DEFAULT_MAX_PROPS_DEPTH: 32`
- **DEFAULT_MAX_PROPS_KEYS** _(const)_ - `DEFAULT_MAX_PROPS_KEYS: 512`
- **FORBIDDEN_BROWSER_EFFECTS** _(const)_ - `FORBIDDEN_BROWSER_EFFECTS: ReadonlySet<string>`
  Blood capabilities/packages that must never be required by browser-targeted WASM islands.
- **PropsValidationOptions** _(interface)_ - `interface PropsValidationOptions`
- **PropsValidationResult** _(interface)_ - `interface PropsValidationResult`
- **WasmUrlOptions** _(interface)_ - `interface WasmUrlOptions`
- **auditBloodBrowserEffects** _(function)_ - `auditBloodBrowserEffects: (source: string, forbidden?: ReadonlySet<string>) => readonly BloodEffectViolation[]`
  Scans Blood source code (including multi-line `needs { ... }` clauses) for forbidden host-I/O or unaudited crypto/TLS capabilities in a browser-targeted WASM package.
- **isAllowedWasmUrl** _(function)_ - `isAllowedWasmUrl: (rawUrl: string, options?: WasmUrlOptions) => boolean`
  Validates that a `.wasm` asset URL is either a safe root-relative path (`/assets/app.wasm`) or an HTTPS URL whose origin is explicitly allowlisted. Blocks `javascript:`, `data:`, `blob:`, protocol-relative URLs (`//evil.com`), control characters, and `..` / `%2e%2e` traversal.
- **validatePropsPayload** _(function)_ - `validatePropsPayload: (input: unknown, options?: PropsValidationOptions) => PropsValidationResult`
  Parses (if string) and validates a JSON props payload before crossing into Blood/WASM memory.

## @nifrajs/web-preact

### `@nifrajs/web-preact`

- **preactAdapter** _(const)_ - `preactAdapter: RenderAdapter`
  The Preact server render adapter - pass to

### `@nifrajs/web-preact/await`

- **Await** _(function)_ - `Await: <T>(props: AwaitProps<T>) => VNode | ComponentChildren`
  Render deferred loader data: show `fallback` until the `Deferred` settles (streamed in by the server), then `children(value)`. An already-resolved `resolve` (a client navigation awaited it) renders immediately. Pairs with a loader's `defer(...)`.
- **AwaitProps** _(interface)_ - `interface AwaitProps<T>`

### `@nifrajs/web-preact/client`

- **errorBoundary** _(function)_ - `errorBoundary: (fallback: unknown) => unknown`
  Build an error-boundary chain element bound to `fallback` (a route's `_error` component). nifra's client codegen inserts it before the page in the matched chain; a render error in the subtree renders `fallback` with `{ data: { name, message } }` instead of crashing the app. DOM-transparent (it rend…
- **hotUpdateNeedsReload** _(const)_ - `hotUpdateNeedsReload: true`
  Preact cannot apply Bun's hot updates, so the generated client entry reloads instead.
- **hydrate** _(function)_ - `hydrate: (chain: readonly unknown[], props: RenderProps, container: unknown) => void`
  Hydrate a server-rendered Preact layout `chain` (with the loader `props`) inside `container`.
- **mountRouter** _(function)_ - `mountRouter: (options: MountRouterOptions) => void`
  Hydrate a stateful Preact Router. `useSyncExternalStore` (preact/compat) subscribes to the agnostic store and re-renders the matched layout chain on each store change - so client navigations swap routes without a full reload. Preact's compat `useSyncExternalStore` is 2-arg (no `getServerSnapshot`);…

### `@nifrajs/web-preact/content`

- **Content** _(function)_ - `Content: ({ html, as, ...rest }: ContentProps) => VNode`
  Render trusted HTML into a wrapper element. Extra props (`class`, `id`, `style`, …) pass through.
- **ContentProps** _(interface)_ - `interface ContentProps`

### `@nifrajs/web-preact/fetcher`

- **FetcherHandle** _(interface)_ - `interface FetcherHandle`
  A fetcher's reactive {@link FetcherState} plus its imperative `load`/`submit`.
- **setMountedRouter** _(function)_ - `setMountedRouter: (router: ClientRouter | undefined) => void`
  Register (or clear) the router that owns fetchers - called by `mountRouter`. Not for app use.
- **useFetcher** _(function)_ - `useFetcher: (key: string) => FetcherHandle`
  Subscribe to the independent fetcher for `key` (created lazily, stable across renders). Returns its state (`pending`/`data`/`actionData`/`submission`) + `load`/`submit`. Multiple `useFetcher` calls with different keys run concurrently without disturbing the active route or each other.
- **useFetchers** _(function)_ - `useFetchers: () => readonly Fetcher[]`
  Subscribe to the whole live fetcher collection - for a global busy view (e.g. "3 saving…"). Read each entry's `.snapshot()` for its state. Re-renders whenever any fetcher transitions or a new one is created.

### `@nifrajs/web-preact/fn`

- **ServerFnHandle** _(interface)_ - `interface ServerFnHandle<Input, Output>`
  A server function's state plus the call itself.
- **useServerFn** _(function)_ - `useServerFn: <Input, Output>(fn: ServerFnReference<Input, Output>) => ServerFnHandle<Input, Output>`
  Track one server function's call state.

### `@nifrajs/web-preact/i18n`

- **I18nProvider** _(function)_ - `I18nProvider: (props: I18nProviderProps) => VNode`
  Provide a {@link Formatter} (built from `locale` + `messages`, with the optional `fallback`, `onMissing`, `timeZone` and `numberingSystem` of `createFormatter`) to the subtree. Memoized on those props, so switching locale rebuilds it and re-renders consumers; formatters are cached by catalog identi…
- **I18nProviderProps** _(interface)_ - `interface I18nProviderProps`
- **RichTags** _(type)_ - `type RichTags = Readonly<Record<string, (content: ComponentChildren) => ComponentChildren>>`
  Tag handlers for {@link rich}, by tag name: each receives its tag's content as one node.
- **rich** _(function)_ - `rich: <M extends object = import("@nifrajs/i18n").MessageTree>(formatter: Formatter<M>, key: MessageKey<M>, tags?: RichTags, vars?: Readonly<Record<string, unknown>>) => ComponentChildren`
  The message at `key` with its tags rendered by `tags`, as Preact nodes - no HTML, no `dangerouslySetInnerHTML`. `"Read the <link>terms</link>"` with `{ link: (content) => <a href="/terms">{content}</a> }` renders the link around "terms"; a tag with no handler renders its content as text, `<br/>` is…
- **useLocale** _(function)_ - `useLocale: () => string`
  The page's locale key (`ur`, the URL segment), in an app that registers its locale routing (`i18n` in `backend/framework.ts`): from the request on the server, from the URL after each navigation. Without one, the nearest `<I18nProvider>`'s locale; with neither, it throws.
- **useT** _(function)_ - `useT: () => Formatter`
  Read the current {@link Formatter} (`{ locale, t, get, n, d }`). Throws if no `<I18nProvider>` is above.

### `@nifrajs/web-preact/image`

- **Image** _(function)_ - `Image: (props: ImageComponentProps | StaticImageComponentProps) => VNode`
  Render a responsive, CLS-safe `<img>`. String URLs require dimensions; asset imports infer them; `priority` marks the LCP image (`eager` + `fetchpriority="high"`). Extra DOM props pass through.
- **ImageComponentProps** _(interface)_ - `interface ImageComponentProps`
- **StaticImageComponentProps** _(type)_ - `type StaticImageComponentProps = StaticImageProps & Omit<ImageComponentProps, "src" | "width" | "height">`

### `@nifrajs/web-preact/keep-alive`

- **KeepAliveMountOptions** _(interface)_ - `interface KeepAliveMountOptions`
  `mountRouter`'s options in a keep-alive app: the generated entry adds where the wrappers go.
- **errorBoundary** _(function)_ - `errorBoundary: (fallback: unknown) => unknown`
  Build an error-boundary chain element bound to `fallback` (a route's `_error` component). nifra's client codegen inserts it before the page in the matched chain; a render error in the subtree renders `fallback` with `{ data: { name, message } }` instead of crashing the app. DOM-transparent (it rend…
- **hotUpdateNeedsReload** _(const)_ - `hotUpdateNeedsReload: true`
  Preact cannot apply Bun's hot updates, so the generated client entry reloads instead.
- **hydrate** _(function)_ - `hydrate: (chain: readonly unknown[], props: RenderProps, container: unknown) => void`
  Hydrate a server-rendered Preact layout `chain` (with the loader `props`) inside `container`.
- **mountRouter** _(function)_ - `mountRouter: (options: KeepAliveMountOptions) => void`
  Hydrate the keep-alive view. Like `mountRouter` from `@nifrajs/web-preact/client`, it hydrates against the state the server rendered and then follows the store.
- **onPageHide** _(function)_ - `onPageHide: (callback: () => void) => void`
  Run `callback` each time the `keepAlive` page this component renders in is hidden behind another page, before it leaves the document. The page keeps running while it is hidden: pause its timers, sockets and media here. A hook: call it unconditionally while rendering. A no-op outside a kept page.
- **onPageShow** _(function)_ - `onPageShow: (callback: () => void) => void`
  Run `callback` each time the `keepAlive` page this component renders in is shown again. A hook.
- **usePageVisibility** _(function)_ - `usePageVisibility: () => boolean`
  Whether the page this component renders in is on screen. `false` while it is kept hidden behind another page, where its effects keep running: pause timers and listeners on it. Always `true` on the server and on a page that does not keep alive.

### `@nifrajs/web-preact/ppr`

- **Hole** _(function)_ - `Hole: <Data>(props: HoleProps<Data>) => ComponentChildren`
  One `dynamic` or `shared` boundary of a partially prerendered page.
- **HoleDefinition** _(interface)_ - `interface HoleDefinition<Data>`
  The fields of a route's boundary declaration a hole renders from.
- **HoleProps** _(interface)_ - `interface HoleProps<Data>`

### `@nifrajs/web-preact/query`

- **HydrationBoundary** _(function)_ - `HydrationBoundary: (props: { readonly state: DehydratedState | undefined; readonly children?: ComponentChildren; }) => ComponentChildren`
  Seed the provider's cache before its child queries read their first snapshot.
- **QueryClientProvider** _(function)_ - `QueryClientProvider: (props: { readonly client: QueryClient; readonly children?: ComponentChildren; }) => ComponentChildren`
  Provide an SSR/request-scoped query client or an application-specific client.
- **UseInfiniteQueryOptions** _(interface)_ - `interface UseInfiniteQueryOptions<T, P>`
  Options for an infinite query.
- **UseInfiniteQueryResult** _(interface)_ - `interface UseInfiniteQueryResult<T, P>`
  Infinite-query state and page controls.
- **UseMutationResult** _(interface)_ - `interface UseMutationResult<TData, TVariables>`
  Observable mutation state and imperative controls.
- **UseQueryResult** _(interface)_ - `interface UseQueryResult<T>`
  A query's reactive {@link QueryState} plus `isPending` + `refetch`.
- **useInfiniteQuery** _(function)_ - `useInfiniteQuery: <T, P>(key: unknown, fn: (pageParam: P) => Promise<T>, options: UseInfiniteQueryOptions<T, P>) => UseInfiniteQueryResult<T, P>`
  A paged query binding that follows Preact's mount and subscription lifecycle.
- **useMutation** _(function)_ - `useMutation: <TData, TVariables = void>(fn: (variables: TVariables, context: MutationContext) => Promise<TData>, callbacks?: MutationCallbacks<TData, TVariables>) => UseMutationResult<TData, TVariables>`
  A mutation binding with Preact state subscriptions and identity-boundary cancellation.
- **useQuery** _(function)_ - `useQuery: { <T>(key: QueryKey<T>, fn: () => Promise<T>, options?: QueryOptions): UseQueryResult<T>; <T, K = PlainKeyDefault>(key: PlainQueryKey<K>, fn: () => Promise<T>, options?: QueryOptions): UseQueryResult<T>; }`
  Subscribe to the keyed query for `key`, fetched via `fn`. Returns `{ status, data, error, isFetching, updatedAt, isPending, refetch }`. Concurrent `useQuery`s with the same key share one cache entry + one in-flight fetch (dedup). Refetches on mount and when the key changes; SSR-idle. `options.live`…
- **useQueryClient** _(function)_ - `useQueryClient: () => Pick<QueryClient, "invalidateQueries">`
  Access the query client to imperatively `invalidateQueries(keyOrPrefix)` (e.g. after a mutation).

### `@nifrajs/web-preact/router`

- **Blocker** _(interface)_ - `interface Blocker`
  A navigation guard, mirroring react-router's shape. When `state` is `blocked`, `proceed()` lets the held navigation through and `reset()` cancels it (staying put); both are `undefined` otherwise. The pair is what a boolean `when` can't express - the app shows its OWN async confirmation UI, then cal…
- **BlockerFunction** _(type)_ - `type BlockerFunction = (args: { readonly currentLocation: BlockerLocation; readonly nextLocation: BlockerLocation; }) => boolean`
  Decide whether a navigation should be halted. Receives where the app is (`currentLocation`) and where it's heading (`nextLocation`), so a guard can allow same-section moves and block only real exits. A boolean form (`useBlocker(isDirty)`) is sugar for `() => isDirty`. Runs synchronously at navigati…
- **BlockerState** _(type)_ - `type BlockerState = "unblocked" | "blocked" | "proceeding"`
  The blocker's lifecycle. `unblocked` - idle, nothing intercepted. `blocked` - a navigation was halted and is awaiting the app's decision (`proceed`/`reset` are live). `proceeding` - the app called `proceed`; the held navigation is being replayed.
- **NavigateFunction** _(type)_ - `type NavigateFunction = (to: Href | number, options?: NavigateOptions) => void`
  A programmatic navigate, shared by every adapter's `useNavigate`. It takes an {@link Href}, built by `href({ to, params, search, hash })` or `rawHref(path)` (push, or replace with `{ replace: true }`), or a history delta (`-1` back, `1` forward). A plain string or a template literal is a compile er…
- **RenderPropsContext** _(const)_ - `RenderPropsContext: import("preact").Context<RenderProps | undefined>`
- **RouteSlot** _(function)_ - `RouteSlot: ({ name, fallback, error }: RouteSlotProps) => VNode | null`
- **RouteSlotController** _(interface)_ - `interface RouteSlotController`
- **RouteSlotProps** _(interface)_ - `interface RouteSlotProps`
- **SearchContext** _(const)_ - `SearchContext: import("preact").Context<Record<string, unknown>>`
- **UIMatch** _(interface)_ - `interface UIMatch`
  One module of the rendered chain, as `useMatches` returns it.
- **href** _(function)_ - `href: <K extends Pattern>(options: HrefOptions<K>) => Href<K>`
  The in-app URL for a route: the pattern filled with `params` (each value encoded as one path segment), then `search` serialized as the router reads it, then the `hash`. `to` is a key of the generated route table, so a misspelt route, a missing or misspelt param and a `search` that breaks the route'…
- **onPageHide** _(function)_ - `onPageHide: (callback: () => void) => void`
  Run `callback` each time the `keepAlive` page this component renders in is hidden behind another page, before it leaves the document. The page keeps running while it is hidden: pause its timers, sockets and media here. A hook: call it unconditionally while rendering. A no-op outside a kept page.
- **onPageShow** _(function)_ - `onPageShow: (callback: () => void) => void`
  Run `callback` each time the `keepAlive` page this component renders in is shown again. A hook.
- **rawHref** _(function)_ - `rawHref: (path: string) => Href`
  An {@link Href} for a same-origin path built elsewhere: a CMS link, a `@nifrajs/content` page, a public file such as `/llms.txt`. The path is returned as written, never encoded, after `isSameOriginPath` (the check `redirect()` makes) accepts it: one leading `/`, not `//`, no backslash and no contro…
- **useBlocker** _(function)_ - `useBlocker: (shouldBlock: boolean | BlockerFunction) => Blocker`
  Guard navigation away from a page with unsaved work, confirming with your OWN async UI. Mirrors react-router's `useBlocker`: pass a boolean (`useBlocker(isDirty)`) or a predicate `({ currentLocation, nextLocation }) => boolean`, and get back a {@link Blocker}. When a navigation (an anchor click, `u…
- **useMatches** _(function)_ - `useMatches: () => readonly UIMatch[]`
  The rendered chain - each layout, then the page - with the URL prefix, params and loader data each one owns, plus its `handle` export. The same list on the server render and the client mount, so a layout can render breadcrumbs from its children's `handle`s without a hydration mismatch.
- **useNavigate** _(function)_ - `useNavigate: () => NavigateFunction`
  Get the {@link NavigateFunction} (an `Href` from `href()` or `rawHref()`, or a history delta). Stable across renders; resolves the browser navigate at call time, so it works as soon as `installHistory` has run and no-ops before then / on the server.
- **usePageVisibility** _(function)_ - `usePageVisibility: () => boolean`
  Whether the page this component renders in is on screen. `false` while it is kept hidden behind another page, where its effects keep running: pause timers and listeners on it. Always `true` on the server and on a page that does not keep alive.
- **useParams** _(function)_ - `useParams: <K extends RouteFrom>(from: K) => ParamsOfFrom<K>`
  The matched route's decoded path params, typed from the generated route table: `useParams("/users/:id")` is `{ readonly id: string }`. The argument only names the route for the compiler (nothing is read from it at runtime), and a pattern the table does not hold is a compile error. SSR-correct: the …
- **useRouteSlot** _(function)_ - `useRouteSlot: (name: RouteSlotName) => RouteSlotController`
- **useSearch** _(function)_ - `useSearch: <K extends RouteFrom>(from: K) => SearchOfFrom<K>`
  The route's validated search params - the SAME value the loader received as `ctx.search`, typed from the generated route table: `useSearch("/reports")` is that route's `searchSchema` output. The argument only names the route for the compiler (nothing is read from it at runtime), and a pattern the t…

### `@nifrajs/web-preact/server-components`

- **preactServerComponents** _(const)_ - `preactServerComponents: () => ServerComponentRenderAdapter`

### `@nifrajs/web-preact/server-components/client`

- **preactComponentClient** _(function)_ - `preactComponentClient: (options: Omit<NativeRangeOptions, "adapter" | "runtime">) => import("@nifrajs/web/server-components/client").ComponentClientAdapter`

### `@nifrajs/web-preact/server-components/outlet`

- **ServerComponent** _(function)_ - `ServerComponent: <Input, Props, View>(props: ServerComponentProps<Input, Props, View>) => import("preact").VNode<import("preact").Attributes & { key: string; state: ComponentState; record: import("@nifrajs/web/server-co…`
- **ServerComponentProps** _(interface)_ - `interface ServerComponentProps<Input, Props, View>`

## @nifrajs/web-react

### `@nifrajs/web-react`

- **reactAdapter** _(const)_ - `reactAdapter: RenderAdapter`
  The React server render adapter - pass to

### `@nifrajs/web-react/await`

- **Await** _(function)_ - `Await: <T>(props: AwaitProps<T>) => ReactNode`
  Render deferred loader data: show `fallback` until the `Deferred` settles (streamed in by the server), then `children(value)`. An already-resolved `resolve` (a client navigation awaited it) renders immediately. Pairs with a loader's `defer(...)`.
- **AwaitProps** _(interface)_ - `interface AwaitProps<T>`

### `@nifrajs/web-react/client`

- **HydrationAssuranceOptions** _(interface)_ - `interface HydrationAssuranceOptions`
  Hydrate a server-rendered React layout `chain` (with the loader `props`) inside `container`.
- **errorBoundary** _(function)_ - `errorBoundary: (fallback: unknown) => unknown`
  Build an error-boundary chain element bound to `fallback` (a route's `_error` component). nifra's client codegen inserts it before the page in the matched chain; a render error in the subtree renders `fallback` with `{ data: { name, message } }` instead of crashing the app. DOM-transparent (it rend…
- **hydrate** _(function)_ - `hydrate: (chain: readonly unknown[], props: RenderProps, container: unknown, options?: HydrationAssuranceOptions) => void`
- **hydrationAssuranceHook** _(const)_ - `hydrationAssuranceHook: Readonly<{ framework: "react"; runtimeIdentity: () => object; }>`
  Testing hook used by verification runners to observe React's recoverable errors and identity.
- **mountRouter** _(function)_ - `mountRouter: (options: MountRouterOptions) => void`
  Hydrate a stateful React Router. `useSyncExternalStore` subscribes to the agnostic store and re-renders the matched layout chain on each store change - so client navigations swap routes without a full reload. `getServerSnapshot` (3rd arg) returns the initial state, matching the SSR markup on hydrat…

### `@nifrajs/web-react/content`

- **Content** _(function)_ - `Content: ({ html, as, ...rest }: ContentProps) => ReactElement`
  Render trusted HTML into a wrapper element. Extra props (`className`, `id`, `style`, …) pass through.
- **ContentProps** _(interface)_ - `interface ContentProps`

### `@nifrajs/web-react/fetcher`

- **FetcherHandle** _(interface)_ - `interface FetcherHandle`
  A fetcher's reactive {@link FetcherState} plus its imperative `load`/`submit`.
- **setMountedRouter** _(function)_ - `setMountedRouter: (router: ClientRouter | undefined) => void`
  Register (or clear) the router that owns fetchers - called by `mountRouter`. Not for app use.
- **useFetcher** _(function)_ - `useFetcher: (key: string) => FetcherHandle`
  Subscribe to the independent fetcher for `key` (created lazily, stable across renders). Returns its state (`pending`/`data`/`actionData`/`submission`) + `load`/`submit`. Multiple `useFetcher` calls with different keys run concurrently without disturbing the active route or each other.
- **useFetchers** _(function)_ - `useFetchers: () => readonly Fetcher[]`
  Subscribe to the whole live fetcher collection - for a global busy view (e.g. "3 saving…"). Read each entry's `.snapshot()` for its state. Re-renders whenever any fetcher transitions or a new one is created.

### `@nifrajs/web-react/fn`

- **ServerFnHandle** _(interface)_ - `interface ServerFnHandle<Input, Output>`
  A server function's state plus the call itself.
- **useServerFn** _(function)_ - `useServerFn: <Input, Output>(fn: ServerFnReference<Input, Output>) => ServerFnHandle<Input, Output>`
  Track one server function's call state.

### `@nifrajs/web-react/i18n`

- **I18nProvider** _(function)_ - `I18nProvider: (props: I18nProviderProps) => ReactNode`
  Provide a {@link Formatter} (built from `locale` + `messages`, with the optional `fallback`, `onMissing`, `timeZone` and `numberingSystem` of `createFormatter`) to the subtree. Memoized on those props, so switching locale rebuilds it and re-renders consumers; formatters are cached by catalog identi…
- **I18nProviderProps** _(interface)_ - `interface I18nProviderProps`
- **RichTags** _(type)_ - `type RichTags = Readonly<Record<string, (content: ReactNode) => ReactNode>>`
  Tag handlers for {@link rich}, by tag name: each receives its tag's content as one node.
- **rich** _(function)_ - `rich: <M extends object = import("@nifrajs/i18n").MessageTree>(formatter: Formatter<M>, key: MessageKey<M>, tags?: RichTags, vars?: Readonly<Record<string, unknown>>) => ReactNode`
  The message at `key` with its tags rendered by `tags`, as React nodes - no HTML, no `dangerouslySetInnerHTML`. `"Read the <link>terms</link>"` with `{ link: (content) => <a href="/terms">{content}</a> }` renders the link around "terms"; a tag with no handler renders its content as text, `<br/>` is …
- **useLocale** _(function)_ - `useLocale: () => string`
  The page's locale key (`ur`, the URL segment), in an app that registers its locale routing (`i18n` in `backend/framework.ts`): from the request on the server, from the URL after each navigation. Without one, the nearest `<I18nProvider>`'s locale; with neither, it throws.
- **useT** _(function)_ - `useT: () => Formatter`
  Read the current {@link Formatter} (`{ locale, t, get, n, d }`). Throws if no `<I18nProvider>` is above.

### `@nifrajs/web-react/image`

- **Image** _(function)_ - `Image: (props: ImageComponentProps | StaticImageComponentProps) => ReactElement`
  Render a responsive, CLS-safe `<img>`. String URLs require dimensions; asset imports infer them; `priority` marks the LCP image (`eager` + `fetchpriority="high"`). Extra DOM props pass through.
- **ImageComponentProps** _(interface)_ - `interface ImageComponentProps`
- **StaticImageComponentProps** _(type)_ - `type StaticImageComponentProps = StaticImageProps & Omit<ImageComponentProps, "src" | "width" | "height">`

### `@nifrajs/web-react/island`

- **Island** _(function)_ - `Island: ({ id, props, strategy, children }: IslandProps) => ReactNode`
  Render a `<nifra-island>` marker around server-rendered `children`. The client enhancer mounts the interactivity (see `mountIslands`). Props are JSON-encoded into `data-island-props`; React escapes the attribute value and the client reads the decoded `dataset.islandProps`.
- **IslandProps** _(interface)_ - `interface IslandProps`

### `@nifrajs/web-react/keep-alive`

- **HydrationAssuranceOptions** _(interface)_ - `interface HydrationAssuranceOptions`
  Hydrate a server-rendered React layout `chain` (with the loader `props`) inside `container`.
- **KeepAliveMountOptions** _(interface)_ - `interface KeepAliveMountOptions`
  `mountRouter`'s options in a keep-alive app: the generated entry adds where the wrappers go.
- **errorBoundary** _(function)_ - `errorBoundary: (fallback: unknown) => unknown`
  Build an error-boundary chain element bound to `fallback` (a route's `_error` component). nifra's client codegen inserts it before the page in the matched chain; a render error in the subtree renders `fallback` with `{ data: { name, message } }` instead of crashing the app. DOM-transparent (it rend…
- **hydrate** _(function)_ - `hydrate: (chain: readonly unknown[], props: RenderProps, container: unknown, options?: HydrationAssuranceOptions) => void`
- **hydrationAssuranceHook** _(const)_ - `hydrationAssuranceHook: Readonly<{ framework: "react"; runtimeIdentity: () => object; }>`
  Testing hook used by verification runners to observe React's recoverable errors and identity.
- **mountRouter** _(function)_ - `mountRouter: (options: KeepAliveMountOptions) => void`
  Hydrate the keep-alive view. Like `mountRouter` from `@nifrajs/web-react/client`, it hydrates against the state the server rendered and then follows the store.
- **usePageVisibility** _(function)_ - `usePageVisibility: () => boolean`
  Whether the page this component renders in is on screen. `false` while it is kept hidden behind another page; its effects have cleaned up by then (`Activity`), and run again when it is shown. Always `true` on the server and on a page that does not keep alive.

### `@nifrajs/web-react/ppr`

- **Hole** _(function)_ - `Hole: <Data>(props: HoleProps<Data>) => ReactNode`
  One `dynamic` or `shared` boundary of a partially prerendered page.
- **HoleDefinition** _(interface)_ - `interface HoleDefinition<Data>`
  The fields of a route's boundary declaration a hole renders from.
- **HoleProps** _(interface)_ - `interface HoleProps<Data>`

### `@nifrajs/web-react/query`

- **DehydratedState** _(interface)_ - `interface DehydratedState`
  A serializable snapshot of the cache's successful queries - the SSR→client bridge payload.
- **HydrationBoundary** _(function)_ - `HydrationBoundary: (props: { readonly state: DehydratedState | undefined; readonly children?: ReactNode; }) => ReactNode`
  Seed the context's {@link QueryClient} from a server {@link dehydrate} snapshot - the SSR data bridge. Wrap the app (inside `QueryClientProvider`) so server-prefetched queries are in the cache before the first client render, avoiding a loading flash. Hydration runs during render (idempotent, freshe…
- **QueryClientProvider** _(function)_ - `QueryClientProvider: (props: { readonly client: QueryClient; readonly children?: ReactNode; }) => ReactNode`
  Provide a {@link QueryClient} to the tree - required for SSR dehydrate/hydrate and for tests; a client-only app can omit it and rely on the built-in client-side singleton.
- **UseInfiniteQueryOptions** _(interface)_ - `interface UseInfiniteQueryOptions<T, P>`
  Options for {@link useInfiniteQuery} - the engine's {@link InfiniteQueryOptions} plus `enabled`.
- **UseInfiniteQueryResult** _(interface)_ - `interface UseInfiniteQueryResult<T, P>`
  An infinite query's reactive state + paging controls.
- **UseMutationResult** _(interface)_ - `interface UseMutationResult<TData, TVariables>`
  A mutation's reactive state + imperative controls (the TanStack `useMutation` shape).
- **UseQueryOptions** _(interface)_ - `interface UseQueryOptions`
  Options for {@link useQuery}.
- **UseQueryResult** _(interface)_ - `interface UseQueryResult<T>`
  A query's reactive {@link QueryState} plus `isPending` + `refetch`.
- **useInfiniteQuery** _(function)_ - `useInfiniteQuery: <T, P>(key: unknown, fn: (pageParam: P) => Promise<T>, options: UseInfiniteQueryOptions<T, P>) => UseInfiniteQueryResult<T, P>`
  Subscribe to a paged (infinite-scroll) query. Returns the accumulated `data.pages` plus `fetchNextPage`/`fetchPreviousPage`/`hasNextPage`/`hasPreviousPage`. Fetches the first page on mount. SSR-idle unless a `QueryClientProvider` supplies a hydrated client.
- **useMutation** _(function)_ - `useMutation: <TData, TVariables = void>(fn: (variables: TVariables, context: MutationContext) => Promise<TData>, callbacks?: MutationCallbacks<TData, TVariables>) => UseMutationResult<TData, TVariables>`
  A mutation hook (create/update/delete). Returns `{ mutate, mutateAsync, data, error, variables, isIdle, isPending, isError, isSuccess, reset, cancel }`. Invalidate affected queries from `onSuccess` via `useQueryClient().invalidateQueries(...)`. The handle is stable across renders; the latest `fn`/ …
- **useQuery** _(function)_ - `useQuery: { <T>(key: QueryKey<T>, fn: () => Promise<T>, options?: UseQueryOptions): UseQueryResult<T>; <T, K = PlainKeyDefault>(key: PlainQueryKey<K>, fn: () => Promise<T>, options?: UseQueryOptions): UseQueryResult<T>;…`
  Subscribe to the keyed query for `key`, fetched via `fn`. Returns `{ status, data, error, isFetching, updatedAt, isPending, isError, isSuccess, refetch }`. Concurrent `useQuery`s with the same key share one cache entry + one in-flight fetch (dedup). Fetches on mount and when the key changes; `enabl…
- **useQueryClient** _(function)_ - `useQueryClient: () => QueryClient`
  The active {@link QueryClient}: a `QueryClientProvider`'s client, else the client-side singleton, else a no-op (server / pre-hydration). Use it to `invalidateQueries`/`setQueryData`/`prefetchQuery`.

### `@nifrajs/web-react/router`

- **Blocker** _(interface)_ - `interface Blocker`
  A navigation guard, mirroring react-router's shape. When `state` is `blocked`, `proceed()` lets the held navigation through and `reset()` cancels it (staying put); both are `undefined` otherwise. The pair is what a boolean `when` can't express - the app shows its OWN async confirmation UI, then cal…
- **BlockerFunction** _(type)_ - `type BlockerFunction = (args: { readonly currentLocation: BlockerLocation; readonly nextLocation: BlockerLocation; }) => boolean`
  Decide whether a navigation should be halted. Receives where the app is (`currentLocation`) and where it's heading (`nextLocation`), so a guard can allow same-section moves and block only real exits. A boolean form (`useBlocker(isDirty)`) is sugar for `() => isDirty`. Runs synchronously at navigati…
- **BlockerState** _(type)_ - `type BlockerState = "unblocked" | "blocked" | "proceeding"`
  The blocker's lifecycle. `unblocked` - idle, nothing intercepted. `blocked` - a navigation was halted and is awaiting the app's decision (`proceed`/`reset` are live). `proceeding` - the app called `proceed`; the held navigation is being replayed.
- **Link** _(const)_ - `Link: import("react").ForwardRefExoticComponent<LinkProps & import("react").RefAttributes<HTMLAnchorElement>>`
  A client-navigating anchor. Renders a real `<a href={to}>` (so it's a working link before hydration and for right-click / open-in-new-tab), and on a plain left-click navigates through the router instead of a full reload. Calling `navigate` + `preventDefault` here means `installHistory`'s document-l…
- **LinkProps** _(interface)_ - `interface LinkProps`
  {@link Link} props: every `<a>` attribute except `href` (set from `to`), plus `to`, `replace` and `prefetch`.
- **Location** _(interface)_ - `interface Location`
  The parsed current location. `hash` is always `""` - the fragment is client-only and never reaches the router state / server, so exposing a live hash would hydration-mismatch; read `window.location.hash` directly (in an effect) if you truly need it.
- **NavLink** _(const)_ - `NavLink: import("react").ForwardRefExoticComponent<NavLinkProps & import("react").RefAttributes<HTMLAnchorElement>>`
  A {@link Link} that knows whether it points at the current location. Adds `aria-current="page"` when active and resolves function-form `className`/`style`/`children` with `{ isActive, isPending }`. Default matching is prefix-on-segment-boundary (so `/users` is active on `/users/7`); pass `end` for …
- **NavLinkProps** _(interface)_ - `interface NavLinkProps`
  {@link NavLink} props - like {@link LinkProps}, but `className`/`style`/`children` may be functions of the active state, and `end`/`caseSensitive` tune matching.
- **NavLinkRenderProps** _(interface)_ - `interface NavLinkRenderProps`
  The state a {@link NavLink}'s function-form `className`/`style`/`children` receive.
- **Navigate** _(function)_ - `Navigate: ({ to, replace }: NavigateProps) => null`
  Declaratively navigate on mount - the component analogue of `useNavigate` (e.g. a guard that renders `<Navigate to={href({ to: "/login" })} replace />`). Navigates in an effect, so it's a safe no-op during SSR (renders `null`); the redirect happens once on the client after hydration.
- **NavigateFunction** _(type)_ - `type NavigateFunction = (to: Href | number, options?: NavigateOptions) => void`
  A programmatic navigate, shared by every adapter's `useNavigate`. It takes an {@link Href}, built by `href({ to, params, search, hash })` or `rawHref(path)` (push, or replace with `{ replace: true }`), or a history delta (`-1` back, `1` forward). A plain string or a template literal is a compile er…
- **NavigateProps** _(interface)_ - `interface NavigateProps`
  {@link Navigate} props: the destination `to` and whether to `replace` the history entry.
- **Navigation** _(interface)_ - `interface Navigation`
  The current navigation state, mirroring the Remix `useNavigation()` shape for familiarity.
- **PrefetchMode** _(type)_ - `type PrefetchMode = "intent" | "viewport" | "render" | "none"`
  When a link warms its route's chunk and loader data ahead of a click. Set it with the `data-nifra-prefetch` attribute on the link or on any ancestor (the nearest wins): - `intent` (the default) - on hover or keyboard focus. - `viewport` - once the link scrolls into view. - `render` - as soon as a p…
- **RouteSlot** _(function)_ - `RouteSlot: ({ name, fallback, error }: RouteSlotProps) => ReactNode`
  Render the registered route's complete layout and page chain in this independently navigable region.
- **RouteSlotController** _(interface)_ - `interface RouteSlotController`
- **RouteSlotProps** _(interface)_ - `interface RouteSlotProps`
- **RouterContext** _(const)_ - `RouterContext: import("react").Context<RouterContextValue>`
- **RouterContextValue** _(interface)_ - `interface RouterContextValue`
  The current route the routing hooks read. Provided by `compose` on SSR + client mount alike.
- **SearchParamsInit** _(type)_ - `type SearchParamsInit = URLSearchParams | Record<string, string | readonly string[]> | string`
  The value forms `setSearchParams` accepts.
- **SetSearchParams** _(type)_ - `type SetSearchParams = ( next: SearchParamsInit | ((prev: URLSearchParams) => SearchParamsInit), options?: NavigateOptions, ) => void`
  Set the query string. Accepts a `URLSearchParams`, a record, a raw string, or an updater of the current params; navigates to the same pathname with the new query (push, or replace via options).
- **UIMatch** _(interface)_ - `interface UIMatch`
  One module of the rendered chain, as `useMatches` returns it.
- **href** _(function)_ - `href: <K extends Pattern>(options: HrefOptions<K>) => Href<K>`
  The in-app URL for a route: the pattern filled with `params` (each value encoded as one path segment), then `search` serialized as the router reads it, then the `hash`. `to` is a key of the generated route table, so a misspelt route, a missing or misspelt param and a `search` that breaks the route'…
- **rawHref** _(function)_ - `rawHref: (path: string) => Href`
  An {@link Href} for a same-origin path built elsewhere: a CMS link, a `@nifrajs/content` page, a public file such as `/llms.txt`. The path is returned as written, never encoded, after `isSameOriginPath` (the check `redirect()` makes) accepts it: one leading `/`, not `//`, no backslash and no contro…
- **useBlocker** _(function)_ - `useBlocker: (shouldBlock: boolean | BlockerFunction) => Blocker`
  Guard navigation away from a page with unsaved work, confirming with your OWN async UI. Mirrors react-router's `useBlocker`: pass a boolean (`useBlocker(isDirty)`) or a predicate `({ currentLocation, nextLocation }) => boolean`, and get back a {@link Blocker}. When a navigation (a `<Link>`/anchor c…
- **useLocation** _(function)_ - `useLocation: () => Location`
  The current {@link Location} (`pathname`/`search`/`hash`), derived from the router context.
- **useMatches** _(function)_ - `useMatches: () => readonly UIMatch[]`
  The rendered chain, outermost layout first and the page last: each module's `id`, the URL `pathname` it wraps, its `params` and loader `data`, and its `handle` export. The same list on the server and in the browser, so a layout can render breadcrumbs or read a flag the page exports:
- **useNavigate** _(function)_ - `useNavigate: () => NavigateFunction`
  Get the {@link NavigateFunction} (an `Href` from `href()` or `rawHref()`, or a history delta; a render-time navigate isn't valid - use {@link Navigate}, which navigates in an effect). Stable across renders; resolves the browser navigate at call time (so it works as soon as `installHistory` has run,…
- **useNavigation** _(function)_ - `useNavigation: () => Navigation`
  Observe client navigation to drive loading UI (a top-bar spinner, dimmed content, a skeleton). nifra navigates imperatively - it fetches the next route's chunk + loader data while the current route stays on screen, then swaps - so `pending` is the signal for "a transition is in flight," not a Suspe…
- **usePageVisibility** _(function)_ - `usePageVisibility: () => boolean`
  Whether the page this component renders in is on screen. `false` while it is kept hidden behind another page; its effects have cleaned up by then (`Activity`), and run again when it is shown. Always `true` on the server and on a page that does not keep alive.
- **useParams** _(function)_ - `useParams: <K extends RouteFrom>(from: K) => ParamsOfFrom<K>`
  The matched route's decoded path params, typed from the generated route table: `useParams("/users/:id")` is `{ readonly id: string }`. The argument only names the route for the compiler (nothing is read from it at runtime), and a pattern the table does not hold is a compile error. SSR-correct: the …
- **usePending** _(function)_ - `usePending: () => boolean`
  Convenience boolean form of {@link useNavigation}: `true` while a client navigation is in flight.
- **useRouteSlot** _(function)_ - `useRouteSlot: (name: RouteSlotName) => RouteSlotController`
  Read or navigate one route slot without changing any sibling slot's URL state or component tree.
- **useSearch** _(function)_ - `useSearch: <K extends RouteFrom>(from: K) => SearchOfFrom<K>`
  The route's validated search params - the SAME value the loader received as `ctx.search`, typed from the generated route table: `useSearch("/reports")` is that route's `searchSchema` output. The argument only names the route for the compiler (nothing is read from it at runtime), and a pattern the t…
- **useSearchParams** _(function)_ - `useSearchParams: () => readonly [URLSearchParams, SetSearchParams]`
  The current query as a `URLSearchParams` (SSR-correct via the router context) plus a setter that navigates to the new query. Mirrors react-router's `useSearchParams` tuple.

### `@nifrajs/web-react/server-components`

- **ReactFlightRenderer** _(type)_ - `type ReactFlightRenderer = ( reference: string, props: unknown, context: ComponentRenderContext, ) => Promise<ReadableStream<Uint8Array>>`
- **reactServerComponents** _(function)_ - `reactServerComponents: (renderFlight: ReactFlightRenderer) => ServerComponentRenderAdapter`

### `@nifrajs/web-react/server-components/client`

- **reactComponentClient** _(function)_ - `reactComponentClient: () => ComponentClientAdapter`

### `@nifrajs/web-react/server-components/guard`

- **guardedClientElement** _(function)_ - `guardedClientElement: (type: unknown, raw: unknown, key?: unknown) => ReactNode | undefined`
- **guardedClientReference** _(function)_ - `guardedClientReference: (reference: unknown, schema: StandardSchemaV1, slots?: readonly string[]) => ComponentType<Record<string, unknown>>`
  Called by generated facades. The actual native reference stays private to this module.
- **guardedCloneElement** _(function)_ - `guardedCloneElement: (element: ReactElement, props?: unknown, ...children: ReactNode[]) => ReactNode`
- **guardedCreateElement** _(function)_ - `guardedCreateElement: (type: unknown, props?: unknown, ...children: ReactNode[]) => ReactNode`

### `@nifrajs/web-react/server-components/jsx-dev-runtime`

- **Fragment** _(const)_ - `Fragment: ExoticComponent<FragmentProps>`
  Lets you group elements without a wrapper node.
- **jsxDEV** _(function)_ - `jsxDEV: (type: unknown, props: unknown, key: unknown, isStaticChildren: boolean, source?: { fileName: string; lineNumber: number; columnNumber: number; }, self?: unknown) => unknown`

### `@nifrajs/web-react/server-components/jsx-runtime`

- **Fragment** _(const)_ - `Fragment: ExoticComponent<FragmentProps>`
  Lets you group elements without a wrapper node.
- **jsx** _(function)_ - `jsx: (type: unknown, props: unknown, key?: unknown) => unknown`
- **jsxs** _(function)_ - `jsxs: (type: unknown, props: unknown, key?: unknown) => unknown`

### `@nifrajs/web-react/server-components/nested`

- **NestedServerComponent** _(function)_ - `NestedServerComponent: ({ instance, html, }: { readonly instance: string; readonly html: string; }) => import("react").DOMElement<{ "data-nifra-component": string; dangerouslySetInnerHTML: { __html: string; }; }, Elemen…`
  The outer Flight root preserves this host; the controller owns the complete nested range.

### `@nifrajs/web-react/server-components/outlet`

- **ServerComponent** _(function)_ - `ServerComponent: <Input, Props, View>(props: ServerComponentProps<Input, Props, View>) => import("react").FunctionComponentElement<{ readonly state: ComponentState; readonly record: import("@nifrajs/web/server-component…`
- **ServerComponentProps** _(interface)_ - `interface ServerComponentProps<Input, Props, View>`

### `@nifrajs/web-react/server-components/rsc`

- **createReactComponentRenderer** _(function)_ - `createReactComponentRenderer: (components: readonly ServerComponentHandle[]) => (reference: string, props: unknown, context: ComponentRenderContext) => Promise<ReadableStream<Uint8Array>>`
  Export this renderer from the compiler's RSC entry, which owns React's server condition.

## @nifrajs/web-rust

### `@nifrajs/web-rust`

- **BridgeDocument** _(interface)_ - `interface BridgeDocument`
  Minimal Document factory surface (defaults to browser `document`; injectable for tests).
- **CanvasBackend** _(type)_ - `type CanvasBackend = "webgpu" | "webgl2" | "2d"`
- **CanvasSurfaceLike** _(interface)_ - `interface CanvasSurfaceLike`
- **DomBridge** _(interface)_ - `interface DomBridge`
- **EVT_CHANGE** _(const)_ - `EVT_CHANGE: 2`
- **EVT_CLICK** _(const)_ - `EVT_CLICK: 0`
- **EVT_FOCUSIN** _(const)_ - `EVT_FOCUSIN: 5`
- **EVT_FOCUSOUT** _(const)_ - `EVT_FOCUSOUT: 6`
- **EVT_INPUT** _(const)_ - `EVT_INPUT: 1`
- **EVT_KEYDOWN** _(const)_ - `EVT_KEYDOWN: 4`
- **EVT_NAMES** _(const)_ - `EVT_NAMES: readonly ["click", "input", "change", "submit", "keydown", "focusin", "focusout", "pointerdown"]`
- **EVT_POINTERDOWN** _(const)_ - `EVT_POINTERDOWN: 7`
- **EVT_SUBMIT** _(const)_ - `EVT_SUBMIT: 3`
- **HydrateCanvasesOptions** _(interface)_ - `interface HydrateCanvasesOptions`
- **HydrateIslandsOptions** _(interface)_ - `interface HydrateIslandsOptions`
- **JsonSchemaNode** _(interface)_ - `interface JsonSchemaNode`
  `@nifrajs/web-rust/contracts` — `@nifrajs/schema` (JSON Schema) to Rust `serde` struct codegen.
- **MountRustCanvasOptions** _(interface)_ - `interface MountRustCanvasOptions`
- **MountedRustCanvas** _(interface)_ - `interface MountedRustCanvas`
- **NODE_NULL** _(const)_ - `NODE_NULL: 0`
- **NODE_ROOT** _(const)_ - `NODE_ROOT: 1`
- **NamedSlot** _(class)_ - `class NamedSlot`
  Named `x-nifra-swap` slot wrapper captured by `renderSlot`.
- **OP_BIND_EVENT** _(const)_ - `OP_BIND_EVENT: 22`
- **OP_CLEAR_CHILDREN** _(const)_ - `OP_CLEAR_CHILDREN: 21`
- **OP_CLONE_1** _(const)_ - `OP_CLONE_1: 2`
- **OP_CLONE_N** _(const)_ - `OP_CLONE_N: 3`
- **OP_FOCUS** _(const)_ - `OP_FOCUS: 23`
- **OP_HYDRATE** _(const)_ - `OP_HYDRATE: 4`
- **OP_INSERT_BEFORE** _(const)_ - `OP_INSERT_BEFORE: 19`
- **OP_MASK** _(const)_ - `OP_MASK: 31`
  Binary opcode, template path bytecode, and delegated event constants.
- **OP_NOOP** _(const)_ - `OP_NOOP: 0`
- **OP_REG_TPL** _(const)_ - `OP_REG_TPL: 1`
- **OP_REMOVE** _(const)_ - `OP_REMOVE: 20`
- **OP_REMOVE_ATTR** _(const)_ - `OP_REMOVE_ATTR: 12`
- **OP_SET_ATTR_D** _(const)_ - `OP_SET_ATTR_D: 10`
- **OP_SET_ATTR_S** _(const)_ - `OP_SET_ATTR_S: 11`
- **OP_SET_BOOL_PROP** _(const)_ - `OP_SET_BOOL_PROP: 13`
- **OP_SET_CLASS_D** _(const)_ - `OP_SET_CLASS_D: 15`
- **OP_SET_CLASS_S** _(const)_ - `OP_SET_CLASS_S: 16`
- **OP_SET_STYLE_D** _(const)_ - `OP_SET_STYLE_D: 18`
- **OP_SET_TEXT_D** _(const)_ - `OP_SET_TEXT_D: 5`
- **OP_SET_TEXT_F64** _(const)_ - `OP_SET_TEXT_F64: 9`
- **OP_SET_TEXT_I32** _(const)_ - `OP_SET_TEXT_I32: 7`
- **OP_SET_TEXT_S** _(const)_ - `OP_SET_TEXT_S: 6`
- **OP_SET_TEXT_U32** _(const)_ - `OP_SET_TEXT_U32: 8`
- **OP_SET_VALUE_D** _(const)_ - `OP_SET_VALUE_D: 14`
- **OP_SHIFT** _(const)_ - `OP_SHIFT: 5`
- **OP_TOGGLE_CLASS** _(const)_ - `OP_TOGGLE_CLASS: 17`
- **PATH_FIRST_CHILD** _(const)_ - `PATH_FIRST_CHILD: 0`
- **PATH_NEXT_SIBLING** _(const)_ - `PATH_NEXT_SIBLING: 1`
- **PATH_PARENT** _(const)_ - `PATH_PARENT: 2`
- **PATH_SAVE_SLOT** _(const)_ - `PATH_SAVE_SLOT: 3`
- **POINTER_DOWN** _(const)_ - `POINTER_DOWN: 0`
- **POINTER_MOVE** _(const)_ - `POINTER_MOVE: 1`
- **POINTER_UP** _(const)_ - `POINTER_UP: 2`
- **POINTER_WHEEL** _(const)_ - `POINTER_WHEEL: 3`
- **RouteContractInput** _(interface)_ - `interface RouteContractInput`
- **RustAdapterOptions** _(interface)_ - `interface RustAdapterOptions`
- **RustCanvasExports** _(interface)_ - `interface RustCanvasExports`
  Minimal Rust/WASM exports for a high-FPS canvas island.
- **RustCanvasIslandOptions** _(interface)_ - `interface RustCanvasIslandOptions`
- **RustComponent** _(type)_ - `type RustComponent = (props: RustComponentProps) => RustRenderResult`
- **RustComponentProps** _(type)_ - `type RustComponentProps = RenderProps & { readonly children?: RustRenderResult }`
- **RustIslandOptions** _(interface)_ - `interface RustIslandOptions`
- **RustRenderResult** _(type)_ - `type RustRenderResult = | SafeHtml | NamedSlot | string | number | boolean | null | undefined | readonly RustRenderResult[]`
- **RustSsrEngine** _(interface)_ - `interface RustSsrEngine`
  Optional native N-API or WASM Rust SSR engine (`crates/nifra-ui-ssr`).
- **SafeHtml** _(class)_ - `class SafeHtml`
  Trusted pre-escaped HTML fragment produced by Rust SSR or `html` tagged templates.
- **SchemaInput** _(type)_ - `type SchemaInput = JsonSchemaNode | { readonly jsonSchema: JsonSchemaNode }`
  Accepts either a raw JSON Schema object or a `@nifrajs/schema` wrapper carrying `.jsonSchema`.
- **WasmBridgeExports** _(interface)_ - `interface WasmBridgeExports`
  Minimal WASM exports required by the root event delegation dispatcher.
- **createBridge** _(function)_ - `createBridge: (root: Element, memory: WebAssembly.Memory, exports: WasmBridgeExports, doc?: BridgeDocument) => DomBridge`
- **createRustAdapter** _(function)_ - `createRustAdapter: (config?: RustAdapterOptions) => RenderAdapter`
  Creates a `@nifrajs/web` `RenderAdapter` backed by `crates/nifra-ui-ssr` or the built-in composer.
- **decodeStrategy** _(function)_ - `decodeStrategy: (rawValue: string | null) => IslandStrategy`
- **escapeAttr** _(function)_ - `escapeAttr: (input: string) => string`
  Escapes an HTML attribute value (`&`, `"`, `'`, `<`, `>`).
- **escapeHtml** _(function)_ - `escapeHtml: (input: string) => string`
  Escapes HTML text (`&`, `<`, `>`).
- **generateRouteContracts** _(function)_ - `generateRouteContracts: (routes: readonly RouteContractInput[]) => string`
  Generates a complete `.nifra/rust-contracts/mod.rs` module for a set of Nifra routes.
- **html** _(function)_ - `html: (strings: TemplateStringsArray, ...values: readonly RustRenderResult[]) => SafeHtml`
  Auto-escaping HTML tagged template for Rust-adapter layouts and hybrid routes.
- **hydrateRustCanvases** _(function)_ - `hydrateRustCanvases: (root?: ParentNode, options?: HydrateCanvasesOptions) => () => void`
- **hydrateRustIslands** _(function)_ - `hydrateRustIslands: (root?: ParentNode, options?: HydrateIslandsOptions) => () => void`
  Finds all `<nifra-rust-island>` hosts inside `root` and schedules each one via `@nifrajs/island-trigger`. Returns a disposer cancelling any triggers that have not fired yet and disposing any mounted WASM bridges.
- **mountRustCanvas** _(function)_ - `mountRustCanvas: (canvas: CanvasSurfaceLike, exports: RustCanvasExports, options?: MountRustCanvasOptions) => MountedRustCanvas`
  Mounts a Rust/WASM canvas island with DPR scaling, `requestAnimationFrame` loop, and DPR-normalized pointer forwarding.
- **packHeader** _(function)_ - `packHeader: (arg0: number, op: number) => number`
- **raw** _(function)_ - `raw: (html: string) => SafeHtml`
  Marks a trusted, pre-escaped HTML string (for example output from `crates/nifra-ui-ssr`).
- **resolveCanvasBackend** _(function)_ - `resolveCanvasBackend: (canvas: CanvasSurfaceLike, preferred?: CanvasBackend) => CanvasBackend`
  Resolves the best available graphics backend, gracefully degrading WebGPU -> WebGL2 -> 2D.
- **rustAdapter** _(const)_ - `rustAdapter: RenderAdapter`
  Default `@nifrajs/web-rust` render adapter for `@nifrajs/web`'s `renderPage` / `createWebApp`.
- **rustCanvasIsland** _(function)_ - `rustCanvasIsland: (options: RustCanvasIslandOptions) => SafeHtml`
  Renders an accessible, zero-JS-fallback SSR `<nifra-rust-canvas>` island wrapper.
- **rustIsland** _(function)_ - `rustIsland: (options: RustIslandOptions) => SafeHtml`
  Renders a semantic, zero-JS-fallback SSR wrapper for a lazy-hydrated Rust/WASM island.
- **schemaToRust** _(function)_ - `schemaToRust: (name: string, input: SchemaInput) => string`
  Generates a Rust `serde` struct/type definition for a single schema.
- **slot** _(function)_ - `slot: (name: string, content: RustRenderResult) => NamedSlot`
  Marks a named `x-nifra-swap` slot inside a component render result.

### `@nifrajs/web-rust/bridge`

- **BridgeDocument** _(interface)_ - `interface BridgeDocument`
  Minimal Document factory surface (defaults to browser `document`; injectable for tests).
- **DomBridge** _(interface)_ - `interface DomBridge`
- **WasmBridgeExports** _(interface)_ - `interface WasmBridgeExports`
  Minimal WASM exports required by the root event delegation dispatcher.
- **createBridge** _(function)_ - `createBridge: (root: Element, memory: WebAssembly.Memory, exports: WasmBridgeExports, doc?: BridgeDocument) => DomBridge`

### `@nifrajs/web-rust/canvas`

- **CanvasBackend** _(type)_ - `type CanvasBackend = "webgpu" | "webgl2" | "2d"`
- **CanvasSurfaceLike** _(interface)_ - `interface CanvasSurfaceLike`
- **HydrateCanvasesOptions** _(interface)_ - `interface HydrateCanvasesOptions`
- **MountRustCanvasOptions** _(interface)_ - `interface MountRustCanvasOptions`
- **MountedRustCanvas** _(interface)_ - `interface MountedRustCanvas`
- **POINTER_DOWN** _(const)_ - `POINTER_DOWN: 0`
- **POINTER_MOVE** _(const)_ - `POINTER_MOVE: 1`
- **POINTER_UP** _(const)_ - `POINTER_UP: 2`
- **POINTER_WHEEL** _(const)_ - `POINTER_WHEEL: 3`
- **RustCanvasExports** _(interface)_ - `interface RustCanvasExports`
  Minimal Rust/WASM exports for a high-FPS canvas island.
- **RustCanvasIslandOptions** _(interface)_ - `interface RustCanvasIslandOptions`
- **hydrateRustCanvases** _(function)_ - `hydrateRustCanvases: (root?: ParentNode, options?: HydrateCanvasesOptions) => () => void`
- **mountRustCanvas** _(function)_ - `mountRustCanvas: (canvas: CanvasSurfaceLike, exports: RustCanvasExports, options?: MountRustCanvasOptions) => MountedRustCanvas`
  Mounts a Rust/WASM canvas island with DPR scaling, `requestAnimationFrame` loop, and DPR-normalized pointer forwarding.
- **resolveCanvasBackend** _(function)_ - `resolveCanvasBackend: (canvas: CanvasSurfaceLike, preferred?: CanvasBackend) => CanvasBackend`
  Resolves the best available graphics backend, gracefully degrading WebGPU -> WebGL2 -> 2D.
- **rustCanvasIsland** _(function)_ - `rustCanvasIsland: (options: RustCanvasIslandOptions) => SafeHtml`
  Renders an accessible, zero-JS-fallback SSR `<nifra-rust-canvas>` island wrapper.

### `@nifrajs/web-rust/client`

- **ErrorBoundaryElement** _(interface)_ - `interface ErrorBoundaryElement`
- **LoadWasmBridgeOptions** _(interface)_ - `interface LoadWasmBridgeOptions`
- **MountedRustRoute** _(interface)_ - `interface MountedRustRoute`
  Lifecycle handle returned by a mounted or hydrated Rust/WASM route root.
- **NifraWasmInstance** _(interface)_ - `interface NifraWasmInstance`
  Streaming WASM exports expected by `loadWasmBridge`.
- **RustClientEntry** _(interface)_ - `interface RustClientEntry`
  Client-side route entry contract produced by `@nifrajs/web-rust/plugin` or handwritten islands.
- **errorBoundary** _(function)_ - `errorBoundary: (fallback: unknown) => ErrorBoundaryElement`
  Builds an error-boundary chain element bound to `fallback` (a route's `_error` component). DOM-transparent when no error occurs so SSR hydration markers stay aligned.
- **hydrate** _(function)_ - `hydrate: (chain: readonly unknown[], props: RenderProps, container: Element) => MountedRustRoute`
  Hydrates a single server-rendered Rust layout `chain` inside `container`.
- **loadWasmBridge** _(function)_ - `loadWasmBridge: (root: Element, source: Response | Promise<Response> | BufferSource, docOrOptions?: BridgeDocument | LoadWasmBridgeOptions) => Promise<NifraWasmInstance>`
  Instantiates a compiled `@nifrajs/web-rust` WASM module (preferring `WebAssembly.instantiateStreaming`) and wires its `nifra_dom` imports to `createBridge`.
- **mountRouter** _(function)_ - `mountRouter: (options: MountRouterOptions) => () => void`
  Mounts the `@nifrajs/web-rust` client router driven by Nifra's agnostic router store.

### `@nifrajs/web-rust/contracts`

- **JsonSchemaNode** _(interface)_ - `interface JsonSchemaNode`
  `@nifrajs/web-rust/contracts` — `@nifrajs/schema` (JSON Schema) to Rust `serde` struct codegen.
- **RouteContractInput** _(interface)_ - `interface RouteContractInput`
- **SchemaInput** _(type)_ - `type SchemaInput = JsonSchemaNode | { readonly jsonSchema: JsonSchemaNode }`
  Accepts either a raw JSON Schema object or a `@nifrajs/schema` wrapper carrying `.jsonSchema`.
- **generateRouteContracts** _(function)_ - `generateRouteContracts: (routes: readonly RouteContractInput[]) => string`
  Generates a complete `.nifra/rust-contracts/mod.rs` module for a set of Nifra routes.
- **schemaToRust** _(function)_ - `schemaToRust: (name: string, input: SchemaInput) => string`
  Generates a Rust `serde` struct/type definition for a single schema.

### `@nifrajs/web-rust/islands`

- **HydrateIslandsOptions** _(interface)_ - `interface HydrateIslandsOptions`
- **RustIslandOptions** _(interface)_ - `interface RustIslandOptions`
- **decodeStrategy** _(function)_ - `decodeStrategy: (rawValue: string | null) => IslandStrategy`
- **hydrateRustIslands** _(function)_ - `hydrateRustIslands: (root?: ParentNode, options?: HydrateIslandsOptions) => () => void`
  Finds all `<nifra-rust-island>` hosts inside `root` and schedules each one via `@nifrajs/island-trigger`. Returns a disposer cancelling any triggers that have not fired yet and disposing any mounted WASM bridges.
- **rustIsland** _(function)_ - `rustIsland: (options: RustIslandOptions) => SafeHtml`
  Renders a semantic, zero-JS-fallback SSR wrapper for a lazy-hydrated Rust/WASM island.

### `@nifrajs/web-rust/opcodes`

- **EVT_CHANGE** _(const)_ - `EVT_CHANGE: 2`
- **EVT_CLICK** _(const)_ - `EVT_CLICK: 0`
- **EVT_FOCUSIN** _(const)_ - `EVT_FOCUSIN: 5`
- **EVT_FOCUSOUT** _(const)_ - `EVT_FOCUSOUT: 6`
- **EVT_INPUT** _(const)_ - `EVT_INPUT: 1`
- **EVT_KEYDOWN** _(const)_ - `EVT_KEYDOWN: 4`
- **EVT_NAMES** _(const)_ - `EVT_NAMES: readonly ["click", "input", "change", "submit", "keydown", "focusin", "focusout", "pointerdown"]`
- **EVT_POINTERDOWN** _(const)_ - `EVT_POINTERDOWN: 7`
- **EVT_SUBMIT** _(const)_ - `EVT_SUBMIT: 3`
- **NODE_NULL** _(const)_ - `NODE_NULL: 0`
- **NODE_ROOT** _(const)_ - `NODE_ROOT: 1`
- **OP_BIND_EVENT** _(const)_ - `OP_BIND_EVENT: 22`
- **OP_CLEAR_CHILDREN** _(const)_ - `OP_CLEAR_CHILDREN: 21`
- **OP_CLONE_1** _(const)_ - `OP_CLONE_1: 2`
- **OP_CLONE_N** _(const)_ - `OP_CLONE_N: 3`
- **OP_FOCUS** _(const)_ - `OP_FOCUS: 23`
- **OP_HYDRATE** _(const)_ - `OP_HYDRATE: 4`
- **OP_INSERT_BEFORE** _(const)_ - `OP_INSERT_BEFORE: 19`
- **OP_MASK** _(const)_ - `OP_MASK: 31`
  Binary opcode, template path bytecode, and delegated event constants.
- **OP_NOOP** _(const)_ - `OP_NOOP: 0`
- **OP_REG_TPL** _(const)_ - `OP_REG_TPL: 1`
- **OP_REMOVE** _(const)_ - `OP_REMOVE: 20`
- **OP_REMOVE_ATTR** _(const)_ - `OP_REMOVE_ATTR: 12`
- **OP_SET_ATTR_D** _(const)_ - `OP_SET_ATTR_D: 10`
- **OP_SET_ATTR_S** _(const)_ - `OP_SET_ATTR_S: 11`
- **OP_SET_BOOL_PROP** _(const)_ - `OP_SET_BOOL_PROP: 13`
- **OP_SET_CLASS_D** _(const)_ - `OP_SET_CLASS_D: 15`
- **OP_SET_CLASS_S** _(const)_ - `OP_SET_CLASS_S: 16`
- **OP_SET_STYLE_D** _(const)_ - `OP_SET_STYLE_D: 18`
- **OP_SET_TEXT_D** _(const)_ - `OP_SET_TEXT_D: 5`
- **OP_SET_TEXT_F64** _(const)_ - `OP_SET_TEXT_F64: 9`
- **OP_SET_TEXT_I32** _(const)_ - `OP_SET_TEXT_I32: 7`
- **OP_SET_TEXT_S** _(const)_ - `OP_SET_TEXT_S: 6`
- **OP_SET_TEXT_U32** _(const)_ - `OP_SET_TEXT_U32: 8`
- **OP_SET_VALUE_D** _(const)_ - `OP_SET_VALUE_D: 14`
- **OP_SHIFT** _(const)_ - `OP_SHIFT: 5`
- **OP_TOGGLE_CLASS** _(const)_ - `OP_TOGGLE_CLASS: 17`
- **PATH_FIRST_CHILD** _(const)_ - `PATH_FIRST_CHILD: 0`
- **PATH_NEXT_SIBLING** _(const)_ - `PATH_NEXT_SIBLING: 1`
- **PATH_PARENT** _(const)_ - `PATH_PARENT: 2`
- **PATH_SAVE_SLOT** _(const)_ - `PATH_SAVE_SLOT: 3`
- **packHeader** _(function)_ - `packHeader: (arg0: number, op: number) => number`

### `@nifrajs/web-rust/plugin`

- **NifraBunPlugin** _(interface)_ - `interface NifraBunPlugin`
  Minimal BunPlugin-compatible shape so this module typechecks without requiring global Bun types.
- **NifraVitePlugin** _(interface)_ - `interface NifraVitePlugin`
  Minimal Vite plugin shape compatible with `@nifrajs/web`'s Vite dev/build pipeline.
- **RustPluginOptions** _(interface)_ - `interface RustPluginOptions`
  `@nifrajs/web-rust/plugin` — Bun and Vite build/dev plugins for compiling Rust UI crates to `wasm32-unknown-unknown` (client) and native/WASM SSR (server).
- **WasmBuildPlan** _(interface)_ - `interface WasmBuildPlan`
- **buildWasmCommand** _(function)_ - `buildWasmCommand: (options: RustPluginOptions) => WasmBuildPlan`
  Pure, deterministic build command planner for `wasm32-unknown-unknown` + optional `wasm-opt`.
- **rustBunPlugin** _(function)_ - `rustBunPlugin: (generate: "dom" | "ssr", options: RustPluginOptions) => NifraBunPlugin`
  Bun build/runtime plugin for `@nifrajs/web-rust`. Pass `"dom"` for the browser bundle and `"ssr"` for the server bundle.
- **rustVitePlugin** _(function)_ - `rustVitePlugin: (options: RustPluginOptions, onRustChange?: (file: string) => void) => NifraVitePlugin`
  Vite plugin exposing `nifra-rust:<crate>` virtual modules and `.rs` file hot-update hooks.

## @nifrajs/web-solid

### `@nifrajs/web-solid`

- **solidAdapter** _(const)_ - `solidAdapter: RenderAdapter`
  The Solid server render adapter - pass to

### `@nifrajs/web-solid/await`

- **Await** _(function)_ - `Await: <T>(props: AwaitProps<T>) => JSX.Element`
  Render deferred loader data: show `fallback` until the `Deferred` settles (streamed in by the server), then `children(value)`. An already-resolved `resolve` (a client navigation awaited it) renders immediately. Pairs with a loader's `defer(...)`.
- **AwaitProps** _(interface)_ - `interface AwaitProps<T>`

### `@nifrajs/web-solid/client`

- **errorBoundary** _(function)_ - `errorBoundary: (fallback: unknown) => unknown`
  Build an error-boundary chain element bound to `fallback` (a route's `_error` component). nifra's client codegen inserts it before the page in the matched chain; a render error in the subtree renders `fallback` with `{ data: { name, message } }` (via Solid's `<Errored>`) instead of crashing. DOM-tr…
- **hydrate** _(function)_ - `hydrate: (chain: readonly unknown[], props: RenderProps, container: unknown) => void`
  Hydrate a server-rendered Solid layout `chain` (with the loader `props`) inside `container`.
- **mountRouter** _(function)_ - `mountRouter: (options: MountRouterOptions) => void`
  Mount a Solid Router driven by the agnostic store. The first render *hydrates* the SSR'd chain. The route's props are exposed as **getters over a signal** created inside the render root, so:

### `@nifrajs/web-solid/content`

- **Content** _(function)_ - `Content: (props: ContentProps) => JSX.Element`
  Render trusted HTML into a wrapper element. Extra props pass through reactively.
- **ContentProps** _(interface)_ - `interface ContentProps`

### `@nifrajs/web-solid/fetcher`

- **FetcherHandle** _(interface)_ - `interface FetcherHandle`
  A fetcher's reactive state accessor plus its imperative `load`/`submit`.
- **createFetcher** _(function)_ - `createFetcher: (key: string) => FetcherHandle`
  Bind the independent fetcher for `key` (created lazily, stable). Returns a reactive `state()` accessor + `load`/`submit`. Multiple `createFetcher` calls with different keys run concurrently without disturbing the active route or each other. Call inside a component (owns the subscription).
- **setMountedRouter** _(function)_ - `setMountedRouter: (router: ClientRouter | undefined) => void`
  Register (or clear) the router that owns fetchers - called by `mountRouter`. Not for app use.
- **useFetchers** _(function)_ - `useFetchers: () => Accessor<readonly Fetcher[]>`
  Bind the whole live fetcher collection - for a global busy view. Returns a reactive accessor; read each entry's `.snapshot()` for its state. Updates whenever any fetcher transitions or one is created.

### `@nifrajs/web-solid/fn`

- **ServerFnHandle** _(interface)_ - `interface ServerFnHandle<Input, Output>`
  A server function's state accessor plus the call itself.
- **useServerFn** _(function)_ - `useServerFn: <Input, Output>(fn: ServerFnReference<Input, Output>) => ServerFnHandle<Input, Output>`
  Track one server function's call state.

### `@nifrajs/web-solid/i18n`

- **I18nProvider** _(function)_ - `I18nProvider: (props: I18nProviderProps) => JSX.Element`
  Provide a {@link Formatter} (built from `locale` + `messages`, with the optional `fallback`, `onMissing`, `timeZone` and `numberingSystem` of `createFormatter`) to the subtree. Memoized on those props, so switching locale rebuilds it.
- **I18nProviderProps** _(interface)_ - `interface I18nProviderProps`
- **RichTags** _(type)_ - `type RichTags = Readonly<Record<string, (content: JSX.Element) => JSX.Element>>`
  Tag handlers for {@link rich}, by tag name: each receives its tag's content as one node.
- **rich** _(function)_ - `rich: <M extends object = import("@nifrajs/i18n").MessageTree>(formatter: Formatter<M>, key: MessageKey<M>, tags?: RichTags, vars?: Readonly<Record<string, unknown>>) => JSX.Element`
  The message at `key` with its tags rendered by `tags`, as Solid nodes - no HTML, no `innerHTML`. `"Read the <link>terms</link>"` with `{ link: (content) => <a href="/terms">{content}</a> }` renders the link around "terms"; a tag with no handler renders its content as text, `<br/>` is a `<br>`, and …
- **useLocale** _(function)_ - `useLocale: () => Accessor<string>`
  The page's locale key (`ur`, the URL segment), in an app that registers its locale routing (`i18n` in `backend/framework.ts`): from the request on the server, from the URL after each navigation. Without one, the nearest `<I18nProvider>`'s locale; with neither, reading it throws.
- **useT** _(function)_ - `useT: () => Formatter`
  Read the current {@link Formatter} (`{ locale, t, get, n, d }`). Throws if no `<I18nProvider>` is above. nifra switches locale by re-navigating, which re-runs the consuming component with the new catalog.

### `@nifrajs/web-solid/image`

- **Image** _(function)_ - `Image: (props: ImageComponentProps | StaticImageComponentProps) => JSX.Element`
  Render a responsive, CLS-safe `<img>`. String URLs require dimensions; asset imports infer them; `priority` marks the LCP image (`eager` + `fetchpriority="high"`). Extra DOM props pass through.
- **ImageComponentProps** _(interface)_ - `interface ImageComponentProps`
- **StaticImageComponentProps** _(type)_ - `type StaticImageComponentProps = StaticImageProps & Omit<ImageComponentProps, "src" | "width" | "height">`

### `@nifrajs/web-solid/keep-alive`

- **KeepAliveMountOptions** _(interface)_ - `interface KeepAliveMountOptions`
  `mountRouter`'s options in a keep-alive app: the generated entry adds where the wrappers go.
- **errorBoundary** _(function)_ - `errorBoundary: (fallback: unknown) => unknown`
  Build an error-boundary chain element bound to `fallback` (a route's `_error` component). nifra's client codegen inserts it before the page in the matched chain; a render error in the subtree renders `fallback` with `{ data: { name, message } }` (via Solid's `<Errored>`) instead of crashing. DOM-tr…
- **hydrate** _(function)_ - `hydrate: (chain: readonly unknown[], props: RenderProps, container: unknown) => void`
  Hydrate a server-rendered Solid layout `chain` (with the loader `props`) inside `container`.
- **mountRouter** _(function)_ - `mountRouter: (options: KeepAliveMountOptions) => void`
  Hydrate the keep-alive view. Its first render matches the server's (the same view, with the slot wrappers the server rendered), so hydration claims the document as it is.
- **onPageHide** _(function)_ - `onPageHide: (callback: () => void) => void`
  Run `callback` each time the `keepAlive` page this component renders in is hidden behind another page, before it leaves the document. The page keeps running while it is hidden: pause its timers, sockets and media here. Call it while the component sets up; it is removed with the component. A no-op o…
- **onPageShow** _(function)_ - `onPageShow: (callback: () => void) => void`
  Run `callback` each time the `keepAlive` page this component renders in is shown again.
- **usePageVisibility** _(function)_ - `usePageVisibility: () => Accessor<boolean>`
  Whether the page this component renders in is on screen, as an accessor: `false` while it is kept hidden behind another page, where it keeps running. Always `true` on the server and on a page that does not keep alive.

### `@nifrajs/web-solid/mdx`

- **solidMdxBunPlugin** _(function)_ - `solidMdxBunPlugin: (generate: "dom" | "ssr") => BunPlugin`
  Build a `Bun.build` plugin that loads `.mdx` files as Solid components. `generate`: `"ssr"` for the server build, `"dom"` for the client (matches `solidBunPlugin`).

### `@nifrajs/web-solid/mdx-runtime`

- **useMDXComponents** _(function)_ - `useMDXComponents: () => Record<string, (props: Record<string, unknown>) => JSX.Element>`
  Returns the intrinsic-element → Solid-component map MDX content uses. Merge in your own overrides by passing `components` to the MDX content component (they take precedence).

### `@nifrajs/web-solid/plugin`

- **solidBunPlugin** _(function)_ - `solidBunPlugin: (generate: "dom" | "ssr") => BunPlugin`
  Bun build/runtime plugin that compiles Solid components with Solid 2.0's native compiler - `generate: "ssr"` for the server, `"dom"` for the client, `hydratable` so SSR and hydrate align. Runs at build time, on `.tsx` files only. The compiler parses TypeScript but keeps its types, so Bun's own `ts`…

### `@nifrajs/web-solid/ppr`

- **Hole** _(function)_ - `Hole: <Data>(props: HoleProps<Data>) => JSX.Element`
  One `dynamic` or `shared` boundary of a partially prerendered page.
- **HoleDefinition** _(interface)_ - `interface HoleDefinition<Data>`
  The fields of a route's boundary declaration a hole renders from. `fallback` is a function: JSX evaluated at import is one DOM node, so every place that shows it would take it from the last.
- **HoleProps** _(interface)_ - `interface HoleProps<Data>`

### `@nifrajs/web-solid/query`

- **CreateInfiniteQueryOptions** _(interface)_ - `interface CreateInfiniteQueryOptions<T, P>`
  Options for a Solid infinite query.
- **CreateInfiniteQueryResult** _(interface)_ - `interface CreateInfiniteQueryResult<T, P>`
  Infinite-query state and page controls expressed as Solid accessors.
- **CreateMutationResult** _(interface)_ - `interface CreateMutationResult<TData, TVariables>`
  A mutation result expressed as Solid accessors and imperative controls.
- **CreateQueryResult** _(interface)_ - `interface CreateQueryResult<T>`
  A query's reactive state accessor plus `refetch`.
- **QueryClientProvider** _(function)_ - `QueryClientProvider: (props: { readonly client: QueryClient; readonly state?: DehydratedState; readonly children?: JSX.Element; }) => JSX.Element`
  Provide a request-scoped client and optionally seed it before descendants run.
- **createInfiniteQuery** _(function)_ - `createInfiniteQuery: <T, P>(key: unknown, fn: (pageParam: P) => Promise<T>, options: CreateInfiniteQueryOptions<T, P>) => CreateInfiniteQueryResult<T, P>`
  Bind a paged query to a Solid owner and fetch its first page on mount.
- **createMutation** _(function)_ - `createMutation: <TData, TVariables = void>(fn: (variables: TVariables, context: MutationContext) => Promise<TData>, callbacks?: MutationCallbacks<TData, TVariables>) => CreateMutationResult<TData, TVariables>`
  Bind a mutation to a Solid owner. Identity changes discard late results and callbacks.
- **createQuery** _(function)_ - `createQuery: { <T>(key: QueryKey<T>, fn: () => Promise<T>, options?: QueryOptions): CreateQueryResult<T>; <T, K = PlainKeyDefault>(key: PlainQueryKey<K>, fn: () => Promise<T>, options?: QueryOptions): CreateQueryResult<…`
  Bind the keyed query for `key`, fetched via `fn`. Returns a reactive `state()` accessor + `refetch`. Concurrent `createQuery`s with the same key share one cache entry + one in-flight fetch (dedup). Fetches on mount; SSR-idle. Call inside a component (owns the subscription). `options.live` names the…
- **useQueryClient** _(function)_ - `useQueryClient: () => Pick<QueryClient, "invalidateQueries">`
  Access the query client to imperatively `invalidateQueries(keyOrPrefix)` (e.g. after a mutation).

### `@nifrajs/web-solid/router`

- **Blocker** _(interface)_ - `interface Blocker`
  A navigation guard, mirroring react-router's shape. When `state` is `blocked`, `proceed()` lets the held navigation through and `reset()` cancels it (staying put); both are `undefined` otherwise. The pair is what a boolean `when` can't express - the app shows its OWN async confirmation UI, then cal…
- **BlockerFunction** _(type)_ - `type BlockerFunction = (args: { readonly currentLocation: BlockerLocation; readonly nextLocation: BlockerLocation; }) => boolean`
  Decide whether a navigation should be halted. Receives where the app is (`currentLocation`) and where it's heading (`nextLocation`), so a guard can allow same-section moves and block only real exits. A boolean form (`useBlocker(isDirty)`) is sugar for `() => isDirty`. Runs synchronously at navigati…
- **BlockerState** _(type)_ - `type BlockerState = "unblocked" | "blocked" | "proceeding"`
  The blocker's lifecycle. `unblocked` - idle, nothing intercepted. `blocked` - a navigation was halted and is awaiting the app's decision (`proceed`/`reset` are live). `proceeding` - the app called `proceed`; the held navigation is being replayed.
- **NavigateFunction** _(type)_ - `type NavigateFunction = (to: Href | number, options?: NavigateOptions) => void`
  A programmatic navigate, shared by every adapter's `useNavigate`. It takes an {@link Href}, built by `href({ to, params, search, hash })` or `rawHref(path)` (push, or replace with `{ replace: true }`), or a history delta (`-1` back, `1` forward). A plain string or a template literal is a compile er…
- **RenderPropsContext** _(const)_ - `RenderPropsContext: Context<RenderProps | null>`
- **SearchContext** _(const)_ - `SearchContext: Context<Accessor<Record<string, unknown>> | null>`
- **UIMatch** _(interface)_ - `interface UIMatch`
  One module of the rendered chain, as `useMatches` returns it.
- **href** _(function)_ - `href: <K extends Pattern>(options: HrefOptions<K>) => Href<K>`
  The in-app URL for a route: the pattern filled with `params` (each value encoded as one path segment), then `search` serialized as the router reads it, then the `hash`. `to` is a key of the generated route table, so a misspelt route, a missing or misspelt param and a `search` that breaks the route'…
- **onPageHide** _(function)_ - `onPageHide: (callback: () => void) => void`
  Run `callback` each time the `keepAlive` page this component renders in is hidden behind another page, before it leaves the document. The page keeps running while it is hidden: pause its timers, sockets and media here. Call it while the component sets up; it is removed with the component. A no-op o…
- **onPageShow** _(function)_ - `onPageShow: (callback: () => void) => void`
  Run `callback` each time the `keepAlive` page this component renders in is shown again.
- **rawHref** _(function)_ - `rawHref: (path: string) => Href`
  An {@link Href} for a same-origin path built elsewhere: a CMS link, a `@nifrajs/content` page, a public file such as `/llms.txt`. The path is returned as written, never encoded, after `isSameOriginPath` (the check `redirect()` makes) accepts it: one leading `/`, not `//`, no backslash and no contro…
- **useBlocker** _(function)_ - `useBlocker: (shouldBlock: boolean | BlockerFunction) => Accessor<Blocker>`
  Guard navigation away from a page with unsaved work, confirming with your OWN async UI. Mirrors react-router's `useBlocker`: pass a boolean or a `({ currentLocation, nextLocation }) => boolean` predicate, and get back a reactive {@link Blocker} accessor. When a navigation (an anchor click, `useNavi…
- **useMatches** _(function)_ - `useMatches: () => Accessor<readonly UIMatch[]>`
  The rendered chain - each layout, then the page - with the URL prefix, params and loader data each one owns, plus its `handle` export, as a reactive accessor. The same list on the server render and the client mount, so a layout can render breadcrumbs from its children's `handle`s without a hydratio…
- **useNavigate** _(function)_ - `useNavigate: () => NavigateFunction`
  Get the {@link NavigateFunction} (an `Href` from `href()` or `rawHref()`, or a history delta). Resolves the browser navigate at call time, so it works as soon as `installHistory` has run and no-ops before then / on the server.
- **usePageVisibility** _(function)_ - `usePageVisibility: () => Accessor<boolean>`
  Whether the page this component renders in is on screen, as an accessor: `false` while it is kept hidden behind another page, where it keeps running. Always `true` on the server and on a page that does not keep alive.
- **useParams** _(function)_ - `useParams: <K extends RouteFrom>(from: K) => Accessor<ParamsOfFrom<K>>`
  The matched route's decoded path params as a reactive accessor, typed from the generated route table: `useParams("/users/:id")` is `{ readonly id: string }`. The argument only names the route for the compiler (nothing is read from it at runtime), and a pattern the table does not hold is a compile e…
- **useSearch** _(function)_ - `useSearch: <K extends RouteFrom>(from: K) => Accessor<SearchOfFrom<K>>`
  The route's validated search params as a reactive accessor - the SAME value the loader received as `ctx.search`, typed from the generated route table: `useSearch("/reports")` is that route's `searchSchema` output. The argument only names the route for the compiler (nothing is read from it at runtim…

### `@nifrajs/web-solid/server-components`

- **solidServerComponents** _(const)_ - `solidServerComponents: () => ServerComponentRenderAdapter`

### `@nifrajs/web-solid/server-components/client`

- **solidComponentClient** _(function)_ - `solidComponentClient: (options: Omit<NativeRangeOptions, "adapter" | "runtime">) => import("@nifrajs/web/server-components/client").ComponentClientAdapter`

### `@nifrajs/web-solid/server-components/outlet`

- **ServerComponent** _(function)_ - `ServerComponent: <Input, Props, View>(props: { readonly state: ComponentState; readonly component: Handle<Input, Props, View>; readonly instanceKey: ComponentKey; readonly input: NoInfer<Input>; readonly parent?: string…`

### `@nifrajs/web-solid/svg`

- **solidSvgComponentBunPlugin** _(function)_ - `solidSvgComponentBunPlugin: (generate: "dom" | "ssr") => BunPlugin`
  The Solid SVG-component plugin. `generate` selects the Solid `"dom"`/`"ssr"` output, matching `solidBunPlugin`. A plain `import "./icon.svg"` (asset URL) is untouched - only `?component` matches.

## @nifrajs/web-svelte

### `@nifrajs/web-svelte`

- **svelteAdapter** _(const)_ - `svelteAdapter: RenderAdapter`
  The Svelte server render adapter - pass to

### `@nifrajs/web-svelte/client`

- **HydrationAssuranceOptions** _(interface)_ - `interface HydrationAssuranceOptions`
  Hydrate a server-rendered Svelte layout `chain` (with the loader `props`) inside `container`.
- **errorBoundary** _(function)_ - `errorBoundary: (fallback: unknown) => NifraSvelteErrorBoundary`
  Wrap a route's `_error` component as a boundary marker for `Chain.svelte` to render.
- **hydrate** _(function)_ - `hydrate: (chain: readonly unknown[], props: RenderProps, container: unknown, options?: HydrationAssuranceOptions) => void`
- **hydrationAssuranceHook** _(const)_ - `hydrationAssuranceHook: Readonly<{ framework: "svelte"; runtimeIdentity: () => object; }>`
  Testing hook used by verification runners to observe Svelte warnings and identity.
- **mountRouter** _(function)_ - `mountRouter: (options: MountRouterOptions) => void`
  Hydrate a stateful Svelte Router. The `Router` component holds the store snapshot in `$state` and re-renders the matched layout chain on each store change - so client navigations swap routes without a full reload. Its initial render matches the SSR markup (the server rendered `Chain` for the same m…

### `@nifrajs/web-svelte/fetcher`

- **FetcherStore** _(type)_ - `type FetcherStore = Readable<FetcherState> & { readonly load: (path: string) => Promise<void>; readonly submit: (action: string, body: NonNullable<RequestInit["body"]>) => Promise<void> }`
  A fetcher store: a `Readable<FetcherState>` (read via `$`) plus imperative `load`/`submit`.
- **setMountedRouter** _(function)_ - `setMountedRouter: (router: ClientRouter | undefined) => void`
  Register (or clear) the router that owns fetchers - called by `mountRouter`. Not for app use.
- **useFetcher** _(function)_ - `useFetcher: (key: string) => FetcherStore`
  Subscribe to the independent fetcher for `key` (created lazily, stable across renders). Returns a store of its state (`pending`/`data`/`actionData`/`submission`) augmented with `load`/`submit`. Multiple `useFetcher` calls with different keys run concurrently without disturbing the active route.
- **useFetchers** _(function)_ - `useFetchers: () => Readable<readonly Fetcher[]>`
  Subscribe to the whole live fetcher collection - for a global busy view (e.g. "3 saving…"). Read each entry's `.snapshot()` for its state. The store updates whenever any fetcher transitions or a new one is created.

### `@nifrajs/web-svelte/fn`

- **ServerFnHandle** _(interface)_ - `interface ServerFnHandle<Input, Output>`
  A server function's readable state plus the call itself.
- **useServerFn** _(function)_ - `useServerFn: <Input, Output>(fn: ServerFnReference<Input, Output>) => ServerFnHandle<Input, Output>`
  Track one server function's call state.

### `@nifrajs/web-svelte/i18n`

- **I18nProvider** _(const)_ - `I18nProvider: Component<I18nProviderProps, {}, string>`
- **I18nProviderProps** _(interface)_ - `interface I18nProviderProps`
  Hand-written types for `I18nProvider.svelte` (consumers resolve these via the `./i18n` re-export).
- **Rich** _(const)_ - `Rich: Component<RichProps, {}, string>`
- **RichChunks** _(type)_ - `type RichChunks<R> = readonly (string | R)[]`
  A tag's content, or a whole rich message: text, and whatever the tag handlers returned, in order. Adjacent text is merged.
- **RichProps** _(interface)_ - `interface RichProps`
  Hand-written types for `Rich.svelte` (consumers resolve these via the `./i18n` re-export).
- **RichTags** _(type)_ - `type RichTags<R> = Readonly<Record<string, (chunks: RichChunks<R>) => R>>`
  Handlers by tag name. Only own properties count, so `<constructor>` is never `Object.prototype`'s.
- **rich** _(function)_ - `rich: <R, M extends object = import("./format.js").MessageTree>(formatter: Formatter<M>, key: MessageKey<M>, tags: RichTags<R>, vars?: Readonly<Record<string, unknown>>) => (string | R)[]`
  The message at `key` as rich chunks: text, and what `tags` returned for each tag in it. Resolution, `fallback` catalogs, `onMissing` and number formatting are the formatter's, as for `t()`; a key no catalog has returns `[key]`.
- **useLocale** _(function)_ - `useLocale: () => () => string`
  The page's locale key (`ur`, the URL segment) as an accessor, in an app that registers its locale routing (`i18n` in `backend/framework.ts`): from the request on the server, from the URL after each navigation. Without one, the nearest `<I18nProvider>`'s locale; with neither, calling it throws. Call…
- **useT** _(function)_ - `useT: () => Formatter`
  Read the current {@link Formatter} (`{ locale, t, get, n, d }`). Throws if no `<I18nProvider>` is above. nifra switches locale by re-navigating, which re-runs the consuming component with the new catalog.

### `@nifrajs/web-svelte/keep-alive`

- **HydrationAssuranceOptions** _(interface)_ - `interface HydrationAssuranceOptions`
  Hydrate a server-rendered Svelte layout `chain` (with the loader `props`) inside `container`.
- **KeepAliveMount** _(interface)_ - `interface KeepAliveMount`
  What `KeepAlive.svelte` and `Slot.svelte` render with: one per mount, on the server or the client.
- **KeepAliveMountOptions** _(interface)_ - `interface KeepAliveMountOptions`
  `mountRouter`'s options in a keep-alive app: the generated entry adds where the wrappers go.
- **errorBoundary** _(function)_ - `errorBoundary: (fallback: unknown) => NifraSvelteErrorBoundary`
  Wrap a route's `_error` component as a boundary marker for `Chain.svelte` to render.
- **hydrate** _(function)_ - `hydrate: (chain: readonly unknown[], props: RenderProps, container: unknown, options?: HydrationAssuranceOptions) => void`
- **hydrationAssuranceHook** _(const)_ - `hydrationAssuranceHook: Readonly<{ framework: "svelte"; runtimeIdentity: () => object; }>`
  Testing hook used by verification runners to observe Svelte warnings and identity.
- **mountRouter** _(function)_ - `mountRouter: (options: KeepAliveMountOptions) => void`
  Hydrate the keep-alive view. Its first render matches the server's (the same `KeepAlive` root, with the slot wrappers the server rendered), so hydration reconciles the document as it is.
- **onPageHide** _(function)_ - `onPageHide: (callback: () => void) => () => void`
  Run `callback` each time the `keepAlive` page this component renders in is hidden behind another page. The page keeps running while it is hidden: pause its timers, sockets and media here. Call it while the component initializes; returns its removal. A no-op outside a kept page.
- **onPageShow** _(function)_ - `onPageShow: (callback: () => void) => () => void`
  Run `callback` each time the `keepAlive` page this component renders in is shown again.
- **usePageVisibility** _(function)_ - `usePageVisibility: () => () => boolean`
  Whether the page this component renders in is on screen, as a getter: `false` while it is kept hidden behind another page, where it keeps running. Always `true` on the server and on a page that does not keep alive. Call it while the component initializes; read it in markup or a `$derived`.

### `@nifrajs/web-svelte/mdx`

- **svelteMdxBunPlugin** _(function)_ - `svelteMdxBunPlugin: (generate: "dom" | "ssr") => BunPlugin`
  Build a `Bun.build` plugin that loads `.mdx` files as Svelte components via mdsvex. `generate`: `"ssr"` for the server build, `"dom"` for the client (matches `svelteBunPlugin`).

### `@nifrajs/web-svelte/plugin`

- **svelteBunPlugin** _(function)_ - `svelteBunPlugin: (generate: "dom" | "ssr") => BunPlugin`
- **svelteHmrBoundary** _(function)_ - `svelteHmrBoundary: ({ filename }: { filename: string; }) => { hmr: boolean; }`
  The same hot-patch boundary as the Bun pipeline's, in the shape `@sveltejs/vite-plugin-svelte` takes:

### `@nifrajs/web-svelte/ppr`

- **SvelteUI** _(interface)_ - `interface SvelteUI`
  What a Svelte boundary's `render` and `fallback` return: a component and the props it renders with. Svelte components compile from files, so a hole's output is this pair instead of a node.
- **isSvelteUI** _(const)_ - `isSvelteUI: (value: unknown) => value is SvelteUI`
- **ui** _(function)_ - `ui: <Props extends Record<string, unknown>>(component: Component<Props>, ...props: Record<string, never> extends Props ? [props?: Props] : [props: Props]) => SvelteUI`
  `component` rendered with `props`, for a partially prerendered hole.

### `@nifrajs/web-svelte/query`

- **InfiniteQuerySnapshot** _(interface)_ - `interface InfiniteQuerySnapshot<T, P>`
  Svelte's infinite-query snapshot includes page availability alongside the shared query state.
- **InfiniteQueryStore** _(type)_ - `type InfiniteQueryStore<T, P>`
  A Svelte readable infinite-query snapshot with page controls.
- **MutationStore** _(type)_ - `type MutationStore<TData, TVariables>`
  A Svelte readable mutation state, augmented with imperative controls.
- **QueryStore** _(type)_ - `type QueryStore<T> = Readable<QueryState<T>> & { readonly refetch: () => Promise<T> }`
  A query store: a `Readable<QueryState<T>>` (read via `$`) plus `refetch`.
- **UseInfiniteQueryOptions** _(interface)_ - `interface UseInfiniteQueryOptions<T, P>`
  Options for a Svelte infinite query.
- **provideQueryClient** _(function)_ - `provideQueryClient: (client: QueryClient, state?: DehydratedState) => void`
  Set the component-tree client and hydrate it before descendants subscribe to queries.
- **useInfiniteQuery** _(function)_ - `useInfiniteQuery: <T, P>(key: unknown, fn: (pageParam: P) => Promise<T>, options: UseInfiniteQueryOptions<T, P>) => InfiniteQueryStore<T, P>`
  Bind a paged query as a Svelte readable store. Fetching starts on the first browser subscription.
- **useMutation** _(function)_ - `useMutation: <TData, TVariables = void>(fn: (variables: TVariables, context: MutationContext) => Promise<TData>, callbacks?: MutationCallbacks<TData, TVariables>) => MutationStore<TData, TVariables>`
  Bind a mutation as a Svelte store. Identity changes discard late results and callbacks.
- **useQuery** _(function)_ - `useQuery: { <T>(key: QueryKey<T>, fn: () => Promise<T>, options?: QueryOptions): QueryStore<T>; <T, K = PlainKeyDefault>(key: PlainQueryKey<K>, fn: () => Promise<T>, options?: QueryOptions): QueryStore<T>; }`
  Subscribe to the keyed query for `key`, fetched via `fn`. Returns a store of `{ status, data, error, isFetching, updatedAt }` augmented with `refetch`. Fetches on mount (first `$`-subscription); SSR-idle. `options.live` names the live keys that refetch it.
- **useQueryClient** _(function)_ - `useQueryClient: () => Pick<QueryClient, "invalidateQueries">`
  Access the query client to imperatively `invalidateQueries(keyOrPrefix)` (e.g. after a mutation).

### `@nifrajs/web-svelte/router`

- **Blocker** _(interface)_ - `interface Blocker`
  A navigation guard, mirroring react-router's shape. When `state` is `blocked`, `proceed()` lets the held navigation through and `reset()` cancels it (staying put); both are `undefined` otherwise. The pair is what a boolean `when` can't express - the app shows its OWN async confirmation UI, then cal…
- **BlockerFunction** _(type)_ - `type BlockerFunction = (args: { readonly currentLocation: BlockerLocation; readonly nextLocation: BlockerLocation; }) => boolean`
  Decide whether a navigation should be halted. Receives where the app is (`currentLocation`) and where it's heading (`nextLocation`), so a guard can allow same-section moves and block only real exits. A boolean form (`useBlocker(isDirty)`) is sugar for `() => isDirty`. Runs synchronously at navigati…
- **BlockerState** _(type)_ - `type BlockerState = "unblocked" | "blocked" | "proceeding"`
  The blocker's lifecycle. `unblocked` - idle, nothing intercepted. `blocked` - a navigation was halted and is awaiting the app's decision (`proceed`/`reset` are live). `proceeding` - the app called `proceed`; the held navigation is being replayed.
- **NavigateFunction** _(type)_ - `type NavigateFunction = (to: Href | number, options?: NavigateOptions) => void`
  A programmatic navigate, shared by every adapter's `useNavigate`. It takes an {@link Href}, built by `href({ to, params, search, hash })` or `rawHref(path)` (push, or replace with `{ replace: true }`), or a history delta (`-1` back, `1` forward). A plain string or a template literal is a compile er…
- **RouteSlotController** _(interface)_ - `interface RouteSlotController`
- **UIMatch** _(interface)_ - `interface UIMatch`
  One module of the rendered chain, as `useMatches` returns it.
- **href** _(function)_ - `href: <K extends Pattern>(options: HrefOptions<K>) => Href<K>`
  The in-app URL for a route: the pattern filled with `params` (each value encoded as one path segment), then `search` serialized as the router reads it, then the `hash`. `to` is a key of the generated route table, so a misspelt route, a missing or misspelt param and a `search` that breaks the route'…
- **onPageHide** _(function)_ - `onPageHide: (callback: () => void) => () => void`
  Run `callback` each time the `keepAlive` page this component renders in is hidden behind another page. The page keeps running while it is hidden: pause its timers, sockets and media here. Call it while the component initializes; returns its removal. A no-op outside a kept page.
- **onPageShow** _(function)_ - `onPageShow: (callback: () => void) => () => void`
  Run `callback` each time the `keepAlive` page this component renders in is shown again.
- **rawHref** _(function)_ - `rawHref: (path: string) => Href`
  An {@link Href} for a same-origin path built elsewhere: a CMS link, a `@nifrajs/content` page, a public file such as `/llms.txt`. The path is returned as written, never encoded, after `isSameOriginPath` (the check `redirect()` makes) accepts it: one leading `/`, not `//`, no backslash and no contro…
- **useBlocker** _(function)_ - `useBlocker: (shouldBlock: boolean | BlockerFunction) => Readable<Blocker>`
  Guard navigation away from a page with unsaved work, confirming with your OWN async UI. Mirrors react-router's `useBlocker`: pass a boolean or a `({ currentLocation, nextLocation }) => boolean` predicate, and get back a {@link Blocker} store (read with `$blocker`). When a navigation (an anchor clic…
- **useMatches** _(function)_ - `useMatches: () => () => readonly UIMatch[]`
  The rendered chain - each layout, then the page - with the URL prefix, params and loader data each one owns, plus its `handle` export, as an accessor. The same list on the server render and the client mount, so a layout can render breadcrumbs from its children's `handle`s without a hydration mismat…
- **useNavigate** _(function)_ - `useNavigate: () => NavigateFunction`
  Get the {@link NavigateFunction} (an `Href` from `href()` or `rawHref()`, or a history delta). Resolves the browser navigate at call time, so it works as soon as `installHistory` has run and no-ops before then / on the server.
- **usePageVisibility** _(function)_ - `usePageVisibility: () => () => boolean`
  Whether the page this component renders in is on screen, as a getter: `false` while it is kept hidden behind another page, where it keeps running. Always `true` on the server and on a page that does not keep alive. Call it while the component initializes; read it in markup or a `$derived`.
- **useParams** _(function)_ - `useParams: <K extends RouteFrom>(from: K) => () => ParamsOfFrom<K>`
  The matched route's decoded path params as a reactive accessor, typed from the generated route table: `useParams("/users/:id")` is `{ readonly id: string }`. The argument only names the route for the compiler (nothing is read from it at runtime), and a pattern the table does not hold is a compile e…
- **useRouteSlot** _(function)_ - `useRouteSlot: (name: RouteSlotName) => RouteSlotController`
  Read or update the URL state for one slot while preserving every sibling slot.
- **useSearch** _(function)_ - `useSearch: <K extends RouteFrom>(from: K) => () => SearchOfFrom<K>`
  The route's validated search params as a reactive accessor - the SAME value the loader received as `ctx.search`, typed from the generated route table: `useSearch("/reports")` is that route's `searchSchema` output. The argument only names the route for the compiler (nothing is read from it at runtim…

### `@nifrajs/web-svelte/server-components`

- **svelteServerComponents** _(const)_ - `svelteServerComponents: () => ServerComponentRenderAdapter`

### `@nifrajs/web-svelte/server-components/client`

- **svelteComponentClient** _(function)_ - `svelteComponentClient: (options: Omit<NativeRangeOptions, "adapter" | "runtime">) => import("@nifrajs/web/server-components/client").ComponentClientAdapter`

### `@nifrajs/web-svelte/svg`

- **svelteSvgComponentBunPlugin** _(function)_ - `svelteSvgComponentBunPlugin: (generate: "dom" | "ssr") => BunPlugin`
  The Svelte SVG-component plugin. `generate` selects Svelte's `"client"`/`"server"` output, matching `svelteBunPlugin`.
- **svgToSvelte** _(function)_ - `svgToSvelte: (xml: string) => string`
  Wrap raw SVG XML in a Svelte 5 component: strip XML noise, spread props onto the root `<svg>`.

## @nifrajs/web-vanilla

- **HtmlValue** _(type)_ - `type HtmlValue = | string | number | bigint | boolean | null | undefined | Template | RawHtml | ReadonlyArray<HtmlValue>`
  What an interpolation may be: escaped primitives, nested templates/raw, arrays of the same. `null`/`undefined`/`false` render as nothing (conditional rendering: `cond && html\`…\``).
- **RawHtml** _(class)_ - `class RawHtml`
  Branded wrapper marking a string as pre-trusted markup. Construct only via {@link raw}.
- **Template** _(class)_ - `class Template`
  A rendered HTML fragment - what `html` returns and components produce. Stringified once.
- **VanillaComponent** _(type)_ - `type VanillaComponent = (props: RenderProps & { children?: Template }) => Template`
  A vanilla "component": a plain function from props to a {@link Template}. The page (innermost chain element) receives the loader {@link RenderProps}; a layout receives `{ children }` - the already-rendered inner fragment - plus the same render props, mirroring the React/Preact adapters' `children` …
- **compose** _(function)_ - `compose: (chain: readonly unknown[], props: RenderProps) => Template`
  Fold a layout chain (outermost layout → page) into one {@link Template}: render the page with the loader props, then wrap upward, each layout receiving the inner fragment as `children`.
- **html** _(function)_ - `html: (strings: TemplateStringsArray, ...values: HtmlValue[]) => Template`
  The tag: `` html`<p>${user.name}</p>` `` → an escaped {@link Template}.
- **raw** _(function)_ - `raw: (trusted: string) => RawHtml`
  Mark a string as trusted, pre-escaped markup - it is emitted verbatim. The deliberate escape hatch (CMS-sanitized HTML, pre-rendered markdown): every call site is greppable, exactly like React's dangerouslySetInnerHTML, without the JSX.
- **slot** _(function)_ - `slot: (name: string, content: HtmlValue) => Template`
  A region of the page that a `data-swap` link or form refreshes on its own. Place it as the only content of the element marked `data-swap-slot="<name>"`:
- **vanillaAdapter** _(const)_ - `vanillaAdapter: RenderAdapter`
  The zero-framework server render adapter - pass to

## @nifrajs/web-vue

### `@nifrajs/web-vue`

- **vueAdapter** _(const)_ - `vueAdapter: RenderAdapter`
  The Vue server render adapter - pass to

### `@nifrajs/web-vue/await`

- **Await** _(const)_ - `Await: import("vue").DefineComponent<import("vue").ExtractPropTypes<{ resolve: { required: true; }; }>, () => VNode | undefined, {}, {}, {}, import("vue").ComponentOptionsMixin, import("vue").ComponentOptionsMixin, {}, …`
  `<Await :resolve="deferredOrValue">` with scoped slots `default(value)`, `fallback()`, `error(err)`. An already-resolved `resolve` (a plain value, or a client navigation that awaited it) renders `default` immediately. A `Deferred` renders `fallback` until it settles on the client.

### `@nifrajs/web-vue/client`

- **HydrationAssuranceOptions** _(interface)_ - `interface HydrationAssuranceOptions`
  Hydrate a server-rendered Vue layout `chain` (with the loader `props`) inside `container`.
- **errorBoundary** _(function)_ - `errorBoundary: (fallback: unknown) => unknown`
  Build an error-boundary chain element bound to `fallback` (a route's `_error` component). nifra's client codegen inserts it before the page in the matched chain; a render error in the subtree is captured (`onErrorCaptured`) and renders `fallback` with `{ data: { name, message } }` instead of crashi…
- **hydrate** _(function)_ - `hydrate: (chain: readonly unknown[], props: RenderProps, container: unknown, options?: HydrationAssuranceOptions) => void`
- **hydrationAssuranceHook** _(const)_ - `hydrationAssuranceHook: Readonly<{ framework: "vue"; runtimeIdentity: () => object; }>`
  Testing hook used by verification runners to observe Vue warnings and identity.
- **mountRouter** _(function)_ - `mountRouter: (options: MountRouterOptions) => void`
  Hydrate a stateful Vue Router. A `shallowRef` holds the store snapshot; `router.subscribe` writes each new snapshot into it, so the root re-renders the matched layout chain on every store change - client navigations swap routes without a full reload. The initial snapshot matches the SSR markup.

### `@nifrajs/web-vue/content`

- **Content** _(const)_ - `Content: import("vue").DefineComponent<import("vue").ExtractPropTypes<{ html: { type: PropType<TrustedHtml>; required: true; }; as: { type: StringConstructor; default: string; }; }>, () => import("vue").VNode<import("vu…`
  Render trusted HTML into a wrapper element. `inheritAttrs: false` + manual attr spread so passthrough (`class`, `id`, `style`, …) lands on the wrapper exactly once.

### `@nifrajs/web-vue/fetcher`

- **FetcherHandle** _(interface)_ - `interface FetcherHandle`
  A fetcher's reactive {@link FetcherState} (read `.value`) plus its imperative `load`/`submit`.
- **setMountedRouter** _(function)_ - `setMountedRouter: (router: ClientRouter | undefined) => void`
  Register (or clear) the router that owns fetchers - called by `mountRouter`. Not for app use.
- **useFetcher** _(function)_ - `useFetcher: (key: string) => FetcherHandle`
  Subscribe to the independent fetcher for `key` (created lazily, stable across renders). Returns a reactive `state` ref (`pending`/`data`/`actionData`/`submission`) + `load`/`submit`. Multiple `useFetcher` calls with different keys run concurrently without disturbing the active route.
- **useFetchers** _(function)_ - `useFetchers: () => Readonly<ShallowRef<readonly Fetcher[]>>`
  Subscribe to the whole live fetcher collection - for a global busy view (e.g. "3 saving…"). Read each entry's `.snapshot()` for its state. The ref updates whenever any fetcher transitions or a new one is created.

### `@nifrajs/web-vue/fn`

- **ServerFnHandle** _(interface)_ - `interface ServerFnHandle<Input, Output>`
  A server function's state ref plus the call itself.
- **useServerFn** _(function)_ - `useServerFn: <Input, Output>(fn: ServerFnReference<Input, Output>) => ServerFnHandle<Input, Output>`
  Track one server function's call state.

### `@nifrajs/web-vue/i18n`

- **I18nProvider** _(const)_ - `I18nProvider: import("vue").DefineComponent<import("vue").ExtractPropTypes<{ locale: { type: StringConstructor; }; messages: { type: PropType<Translation>; required: true; }; fallback: { type: PropType<NonNullable<Forma…`
  Provide a {@link Formatter} (built from `locale` + `messages`, with the optional `fallback`, `onMissing`, `timeZone` and `numberingSystem` of `createFormatter`) to the subtree. Recomputes when any of them changes, so a locale switch re-renders consumers. Renders its default slot.
- **RichTags** _(type)_ - `type RichTags = Readonly<Record<string, (content: VNodeChild) => VNodeChild>>`
  Tag handlers for {@link rich}, by tag name: each receives its tag's content as one node.
- **rich** _(function)_ - `rich: <M extends object = import("@nifrajs/i18n").MessageTree>(formatter: Formatter<M>, key: MessageKey<M>, tags?: RichTags, vars?: Readonly<Record<string, unknown>>) => VNodeChild`
  The message at `key` with its tags rendered by `tags`, as Vue vnodes - no HTML, no `v-html`. `"Read the <link>terms</link>"` with `{ link: (content) => h("a", { href: "/terms" }, [content]) }` renders the link around "terms"; a tag with no handler renders its content as text, `<br/>` is a `<br>`, a…
- **useLocale** _(function)_ - `useLocale: () => ComputedRef<string>`
  The page's locale key (`ur`, the URL segment) as a computed ref, in an app that registers its locale routing (`i18n` in `backend/framework.ts`): from the request on the server, from the URL after each navigation. Without one, the nearest `<I18nProvider>`'s locale; with neither, reading it throws.
- **useT** _(function)_ - `useT: () => Formatter`
  Read the current {@link Formatter} (`{ locale, t, get, n, d }`). Throws if no `<I18nProvider>` is above.

### `@nifrajs/web-vue/image`

- **Image** _(const)_ - `Image: import("vue").DefineComponent<import("vue").ExtractPropTypes<{ src: { type: PropType<string | StaticImageData>; required: true; }; width: { type: NumberConstructor; required: false; default: undefined; }; height:…`

### `@nifrajs/web-vue/keep-alive`

- **HydrationAssuranceOptions** _(interface)_ - `interface HydrationAssuranceOptions`
  Hydrate a server-rendered Vue layout `chain` (with the loader `props`) inside `container`.
- **KeepAliveMountOptions** _(interface)_ - `interface KeepAliveMountOptions`
  `mountRouter`'s options in a keep-alive app: the generated entry adds which slots are kept.
- **errorBoundary** _(function)_ - `errorBoundary: (fallback: unknown) => unknown`
  Build an error-boundary chain element bound to `fallback` (a route's `_error` component). nifra's client codegen inserts it before the page in the matched chain; a render error in the subtree is captured (`onErrorCaptured`) and renders `fallback` with `{ data: { name, message } }` instead of crashi…
- **hydrate** _(function)_ - `hydrate: (chain: readonly unknown[], props: RenderProps, container: unknown, options?: HydrationAssuranceOptions) => void`
- **hydrationAssuranceHook** _(const)_ - `hydrationAssuranceHook: Readonly<{ framework: "vue"; runtimeIdentity: () => object; }>`
  Testing hook used by verification runners to observe Vue warnings and identity.
- **mountRouter** _(function)_ - `mountRouter: (options: KeepAliveMountOptions) => void`
  Hydrate the keep-alive view. Like `mountRouter` from `@nifrajs/web-vue/client`, it hydrates against the state the server rendered and then follows the store.
- **onPageHide** _(function)_ - `onPageHide: (callback: () => void) => void`
  Run `callback` each time the `keepAlive` page this component renders in is hidden behind another page, before it leaves the document (Vue's `onDeactivated` runs after). The page keeps running while it is hidden: pause its timers, sockets and media here. Call it in `setup`; it is removed with the co…
- **onPageShow** _(function)_ - `onPageShow: (callback: () => void) => void`
  Run `callback` each time the `keepAlive` page this component renders in is shown again, once it is back in the document with its scroll and focus. Unlike Vue's `onActivated`, not when it first mounts.
- **usePageVisibility** _(function)_ - `usePageVisibility: () => Readonly<Ref<boolean>>`
  Whether the page this component renders in is on screen, as a ref: `false` while it is kept hidden behind another page, where it keeps running. Always `true` on the server and on a page that does not keep alive.

### `@nifrajs/web-vue/plugin`

- **compileVue** _(function)_ - `compileVue: (source: string, filename: string, generate: "dom" | "ssr") => string`
  Compile a `.vue` SFC to a JS module: the component as the **default export**, plus the plain `<script>`'s named exports (`loader`/`action`/`meta` - nifra's route convention) preserved as-is. `<template>` compiles to a `render` (dom) or `ssrRender` (ssr) function bound onto the component.
- **compileVueStyles** _(function)_ - `compileVueStyles: (source: string, filename: string) => string`
  Compile a `.vue` SFC's `<style>` blocks to a single CSS string (scoped selectors rewritten to `[data-v-<id>]` when `scoped`). Returns `""` for a style-less SFC. The matching scope attribute is baked into the markup by {@link compileVue}.
- **vueBunPlugin** _(function)_ - `vueBunPlugin: (generate: "dom" | "ssr") => BunPlugin`
  The `.vue` compiler Bun plugin. `"dom"` → client-hydratable output; `"ssr"` → server render. On the `"dom"` build, a SFC's `<style>` CSS is emitted as a virtual `?vue-css` module that `Bun.build`'s CSS bundler folds into the app stylesheet (served as a `<link>`). The `"ssr"` build emits no CSS - th…

### `@nifrajs/web-vue/ppr`

- **Hole** _(const)_ - `Hole: new <Data>(props: HoleProps<Data> & {} & import("vue").VNodeProps & import("vue").AllowedComponentProps & import("vue").ComponentCustomProps) => import("vue").CreateComponentPublicInstanceWithMixins<HoleProps<Data…`
  One `dynamic` or `shared` boundary of a partially prerendered page.
- **HoleDefinition** _(interface)_ - `interface HoleDefinition<Data>`
  The fields of a route's boundary declaration a hole renders from: `h()` output, not templates. `render` is a method so a definition fits `h(Hole, ...)`, which cannot carry its data type.
- **HoleProps** _(interface)_ - `interface HoleProps<Data>`

### `@nifrajs/web-vue/query`

- **UseInfiniteQueryOptions** _(interface)_ - `interface UseInfiniteQueryOptions<T, P>`
  Options for a Vue infinite query.
- **UseInfiniteQueryResult** _(interface)_ - `interface UseInfiniteQueryResult<T, P>`
  Infinite-query state and page controls as Vue refs/computed values.
- **UseMutationResult** _(interface)_ - `interface UseMutationResult<TData, TVariables>`
  A Vue mutation result with reactive state and promise/fire-and-forget controls.
- **UseQueryResult** _(interface)_ - `interface UseQueryResult<T>`
  A query's reactive {@link QueryState} (read `.value`) plus `refetch`.
- **provideQueryClient** _(function)_ - `provideQueryClient: (client: QueryClient, state?: DehydratedState) => void`
  Provide a request-scoped client and optionally hydrate it before child setup runs.
- **useInfiniteQuery** _(function)_ - `useInfiniteQuery: <T, P>(key: unknown, fn: (pageParam: P) => Promise<T>, options: UseInfiniteQueryOptions<T, P>) => UseInfiniteQueryResult<T, P>`
  Bind a paged query to Vue's mount and effect-scope lifecycles.
- **useMutation** _(function)_ - `useMutation: <TData, TVariables = void>(fn: (variables: TVariables, context: MutationContext) => Promise<TData>, callbacks?: MutationCallbacks<TData, TVariables>) => UseMutationResult<TData, TVariables>`
  Bind a mutation to Vue's effect scope. Identity changes discard late results and callbacks.
- **useQuery** _(function)_ - `useQuery: { <T>(key: QueryKey<T>, fn: () => Promise<T>, options?: QueryOptions): UseQueryResult<T>; <T, K = PlainKeyDefault>(key: PlainQueryKey<K>, fn: () => Promise<T>, options?: QueryOptions): UseQueryResult<T>; }`
  Subscribe to the keyed query for `key`, fetched via `fn`. Returns a reactive `state` ref (`status`, `data`, `error`, `isFetching`, `updatedAt`) + `refetch`. Concurrent `useQuery`s with the same key share one cache entry + one in-flight fetch (dedup). Fetches on mount; SSR-idle. `options.live` names…
- **useQueryClient** _(function)_ - `useQueryClient: () => Pick<QueryClient, "invalidateQueries">`
  Access the query client to imperatively `invalidateQueries(keyOrPrefix)` (e.g. after a mutation).

### `@nifrajs/web-vue/router`

- **Blocker** _(interface)_ - `interface Blocker`
  A navigation guard, mirroring react-router's shape. When `state` is `blocked`, `proceed()` lets the held navigation through and `reset()` cancels it (staying put); both are `undefined` otherwise. The pair is what a boolean `when` can't express - the app shows its OWN async confirmation UI, then cal…
- **BlockerFunction** _(type)_ - `type BlockerFunction = (args: { readonly currentLocation: BlockerLocation; readonly nextLocation: BlockerLocation; }) => boolean`
  Decide whether a navigation should be halted. Receives where the app is (`currentLocation`) and where it's heading (`nextLocation`), so a guard can allow same-section moves and block only real exits. A boolean form (`useBlocker(isDirty)`) is sugar for `() => isDirty`. Runs synchronously at navigati…
- **BlockerState** _(type)_ - `type BlockerState = "unblocked" | "blocked" | "proceeding"`
  The blocker's lifecycle. `unblocked` - idle, nothing intercepted. `blocked` - a navigation was halted and is awaiting the app's decision (`proceed`/`reset` are live). `proceeding` - the app called `proceed`; the held navigation is being replayed.
- **NavigateFunction** _(type)_ - `type NavigateFunction = (to: Href | number, options?: NavigateOptions) => void`
  A programmatic navigate, shared by every adapter's `useNavigate`. It takes an {@link Href}, built by `href({ to, params, search, hash })` or `rawHref(path)` (push, or replace with `{ replace: true }`), or a history delta (`-1` back, `1` forward). A plain string or a template literal is a compile er…
- **RenderPropsProvider** _(const)_ - `RenderPropsProvider: import("vue").DefineComponent<import("vue").ExtractPropTypes<{ value: { type: ObjectConstructor; required: true; }; }>, () => import("vue").VNode<import("vue").RendererNode, import("vue").RendererEl…`
  Provides {@link useMatches}' render props to its subtree: a `computed` view of its `value` prop, so the injected ref follows each navigation's props. Renders its default slot. `compose` provides the same key through its single route-context component.
- **RouteSlot** _(const)_ - `RouteSlot: import("vue").DefineComponent<import("vue").ExtractPropTypes<{ name: { type: PropType<RouteSlotName>; required: true; }; }>, () => import("vue").VNode<import("vue").RendererNode, import("vue").RendererElement…`
- **RouteSlotController** _(interface)_ - `interface RouteSlotController`
- **SearchProvider** _(const)_ - `SearchProvider: import("vue").DefineComponent<import("vue").ExtractPropTypes<{ value: { type: ObjectConstructor; required: true; }; }>, () => import("vue").VNode<import("vue").RendererNode, import("vue").RendererElement…`
  Provides `useSearch`'s value to its subtree. It `provide`s a `computed` view of its `value` prop, so as the mount re-renders with each navigation's search the injected ref updates reactively (setup runs once, but the computed keeps tracking the prop). Renders its default slot. `compose` provides th…
- **UIMatch** _(interface)_ - `interface UIMatch`
  One module of the rendered chain, as `useMatches` returns it.
- **href** _(function)_ - `href: <K extends Pattern>(options: HrefOptions<K>) => Href<K>`
  The in-app URL for a route: the pattern filled with `params` (each value encoded as one path segment), then `search` serialized as the router reads it, then the `hash`. `to` is a key of the generated route table, so a misspelt route, a missing or misspelt param and a `search` that breaks the route'…
- **onPageHide** _(function)_ - `onPageHide: (callback: () => void) => void`
  Run `callback` each time the `keepAlive` page this component renders in is hidden behind another page, before it leaves the document (Vue's `onDeactivated` runs after). The page keeps running while it is hidden: pause its timers, sockets and media here. Call it in `setup`; it is removed with the co…
- **onPageShow** _(function)_ - `onPageShow: (callback: () => void) => void`
  Run `callback` each time the `keepAlive` page this component renders in is shown again, once it is back in the document with its scroll and focus. Unlike Vue's `onActivated`, not when it first mounts.
- **rawHref** _(function)_ - `rawHref: (path: string) => Href`
  An {@link Href} for a same-origin path built elsewhere: a CMS link, a `@nifrajs/content` page, a public file such as `/llms.txt`. The path is returned as written, never encoded, after `isSameOriginPath` (the check `redirect()` makes) accepts it: one leading `/`, not `//`, no backslash and no contro…
- **useBlocker** _(function)_ - `useBlocker: (shouldBlock: boolean | BlockerFunction) => Readonly<ShallowRef<Blocker>>`
  Guard navigation away from a page with unsaved work, confirming with your OWN async UI. Mirrors react-router's `useBlocker`: pass a boolean or a `({ currentLocation, nextLocation }) => boolean` predicate, and get back a reactive {@link Blocker} ref. When a navigation (an anchor click, `useNavigate`…
- **useMatches** _(function)_ - `useMatches: () => Readonly<Ref<readonly UIMatch[]>>`
  The rendered chain - each layout, then the page - with the URL prefix, params and loader data each one owns, plus its `handle` export, as a reactive ref. The same list on the server render and the client mount, so a layout can render breadcrumbs from its children's `handle`s without a hydration mis…
- **useNavigate** _(function)_ - `useNavigate: () => NavigateFunction`
  Get the {@link NavigateFunction} (an `Href` from `href()` or `rawHref()`, or a history delta). Resolves the browser navigate at call time, so it works as soon as `installHistory` has run and no-ops before then / on the server.
- **usePageVisibility** _(function)_ - `usePageVisibility: () => Readonly<Ref<boolean>>`
  Whether the page this component renders in is on screen, as a ref: `false` while it is kept hidden behind another page, where it keeps running. Always `true` on the server and on a page that does not keep alive.
- **useParams** _(function)_ - `useParams: <K extends RouteFrom>(from: K) => Readonly<Ref<ParamsOfFrom<K>>>`
  The matched route's decoded path params as a reactive ref, typed from the generated route table: `useParams("/users/:id")` is `{ readonly id: string }`. The argument only names the route for the compiler (nothing is read from it at runtime), and a pattern the table does not hold is a compile error.…
- **useRouteSlot** _(function)_ - `useRouteSlot: (name: RouteSlotName) => RouteSlotController`
  Read or navigate one route slot without changing any sibling slot's URL state or component tree.
- **useSearch** _(function)_ - `useSearch: <K extends RouteFrom>(from: K) => Readonly<Ref<SearchOfFrom<K>>>`
  The route's validated search params as a reactive ref - the SAME value the loader received as `ctx.search`, typed from the generated route table: `useSearch("/reports")` is that route's `searchSchema` output. The argument only names the route for the compiler (nothing is read from it at runtime), a…

### `@nifrajs/web-vue/server-components`

- **vueServerComponents** _(const)_ - `vueServerComponents: () => ServerComponentRenderAdapter`

### `@nifrajs/web-vue/server-components/client`

- **vueComponentClient** _(function)_ - `vueComponentClient: (options: Omit<NativeRangeOptions, "adapter" | "runtime">) => import("@nifrajs/web/server-components/client").ComponentClientAdapter`

### `@nifrajs/web-vue/server-components/outlet`

- **ServerComponent** _(function)_ - `ServerComponent: <Input, Props, View>(props: ServerComponentProps<Input, Props, View>) => VNode`
- **ServerComponentProps** _(interface)_ - `interface ServerComponentProps<Input, Props, View>`
- **createServerComponentOutlet** _(function)_ - `createServerComponentOutlet: <Input, Props, View>(component: Handle<Input, Props, View>) => FunctionalComponent<Omit<ServerComponentProps<Input, Props, View>, "component">>`
  Specialize the schema before Vue's h/template component-prop inference.

### `@nifrajs/web-vue/svg`

- **svgToVueSfc** _(function)_ - `svgToVueSfc: (xml: string) => string`
  Wrap raw SVG XML in a template-only Vue SFC (single root → Vue inherits attrs onto the `<svg>`).
- **vueSvgComponentBunPlugin** _(function)_ - `vueSvgComponentBunPlugin: (generate: "dom" | "ssr") => BunPlugin`
  The Vue SVG-component plugin. `generate` selects Vue's client/SSR render, matching `vueBunPlugin`.

## @nifrajs/webmcp

- **AgentCapability** _(interface)_ - `interface AgentCapability<Input, Output, State = unknown>`
- **AgentCapabilityReference** _(type)_ - `type AgentCapabilityReference`
  The erased, read-only handle accepted by capability registries.
- **AgentSurfaceAuthoritativeState** _(interface)_ - `interface AgentSurfaceAuthoritativeState<State>`
- **AgentSurfaceConformanceCase** _(interface)_ - `interface AgentSurfaceConformanceCase`
- **AgentSurfaceConformanceOptions** _(interface)_ - `interface AgentSurfaceConformanceOptions`
- **AgentSurfaceConformanceResult** _(interface)_ - `interface AgentSurfaceConformanceResult`
- **AgentSurfaceDescriptor** _(interface)_ - `interface AgentSurfaceDescriptor`
- **AgentSurfacePrediction** _(interface)_ - `interface AgentSurfacePrediction`
- **AgentSurfacePredictionContext** _(interface)_ - `interface AgentSurfacePredictionContext<State, Input>`
- **AgentSurfacePredictor** _(type)_ - `type AgentSurfacePredictor<Input, State> = ( context: AgentSurfacePredictionContext<State, Input>, ) => AgentSurfacePrediction | PromiseLike<AgentSurfacePrediction>`
- **AgentSurfaceReconcileContext** _(interface)_ - `interface AgentSurfaceReconcileContext<Input, Output, State>`
- **AgentSurfaceReconciler** _(type)_ - `type AgentSurfaceReconciler<Input, Output, State> = ( context: AgentSurfaceReconcileContext<Input, Output, State>, ) => AgentSurfaceAuthoritativeState<State> | PromiseLike<AgentSurfaceAuthoritativeState<State>>`
- **AgentSurfaceScope** _(type)_ - `type AgentSurfaceScope = "page" | "session" | "server"`
- **AgentSurfaceSnapshot** _(interface)_ - `interface AgentSurfaceSnapshot<State>`
- **DefineAgentCapabilityOptions** _(type)_ - `type DefineAgentCapabilityOptions<InputSchema extends StandardSchemaV1, OutputSchema extends StandardSchemaV1, State>`
- **ExecutePredictedOptions** _(interface)_ - `interface ExecutePredictedOptions`
- **PredictedExecutionResult** _(interface)_ - `interface PredictedExecutionResult<Output, State>`
- **PredictionCommitOptions** _(interface)_ - `interface PredictionCommitOptions`
- **PredictionPatchOperation** _(type)_ - `type PredictionPatchOperation = | { readonly op: "add" | "replace"; readonly path: string; readonly value: unknown } | { readonly op: "remove"; readonly path: string }`
  The safe RFC 6902 subset accepted for speculative UI updates.
- **PredictionStore** _(interface)_ - `interface PredictionStore<State>`
- **PredictionStoreEvent** _(type)_ - `type PredictionStoreEvent<State>`
- **PredictionStoreResult** _(type)_ - `type PredictionStoreResult<State>`
- **PredictionStoreSnapshot** _(interface)_ - `interface PredictionStoreSnapshot<State>`
- **ReconciliationMode** _(type)_ - `type ReconciliationMode = "accept-server-state" | "reload" | "manual"`
- **ToolApproval** _(type)_ - `type ToolApproval = | { readonly granted: true; readonly level?: number } | { readonly granted: false; readonly reason?: string }`
  Record the caller’s approval decision.
- **ToolCallOptions** _(interface)_ - `interface ToolCallOptions`
  Supply caller authority, resource limits and execution context.
- **ToolCallResult** _(type)_ - `type ToolCallResult<Output>`
  Return the outcome and evidence of a tool call.
- **ToolContract** _(interface)_ - `interface ToolContract<Input = unknown, Output = unknown>`
  Bind a typed executor to its validated contract.
- **ToolContractOptions** _(interface)_ - `interface ToolContractOptions<Input, Output, InputSchema extends StandardSchemaV1, OutputSchema extends StandardSchemaV1>`
  Describe a tool and its input and output validators.
- **ToolError** _(interface)_ - `interface ToolError`
  Describe a failed tool call with a stable code and stage.
- **ToolEvidence** _(interface)_ - `interface ToolEvidence`
  Record a stage outcome without its payload.
- **WebMcpExecuteContext** _(interface)_ - `interface WebMcpExecuteContext`
  What a WebMCP host passes as `execute`'s second argument; its `signal` cancels the call.
- **WebMcpExecutionOptions** _(interface)_ - `interface WebMcpExecutionOptions`
- **WebMcpModelContext** _(interface)_ - `interface WebMcpModelContext`
- **WebMcpReceipt** _(interface)_ - `interface WebMcpReceipt<Output = unknown>`
- **WebMcpRegistrationFailure** _(interface)_ - `interface WebMcpRegistrationFailure`
- **WebMcpRegistrationReport** _(interface)_ - `interface WebMcpRegistrationReport`
- **WebMcpTarget** _(interface)_ - `interface WebMcpTarget`
- **WebMcpToolDefinition** _(interface)_ - `interface WebMcpToolDefinition`
- **createPredictionStore** _(function)_ - `createPredictionStore: <State>(initial: AgentSurfaceAuthoritativeState<State>) => PredictionStore<State>`
  An atomic, defensive prediction store. Predictions are overlays over authoritative state; a server commit replaces the base and remaining overlays are replayed or conflict-dropped.
- **defineAgentCapability** _(function)_ - `defineAgentCapability: <InputSchema extends StandardSchemaV1, OutputSchema extends StandardSchemaV1, State = unknown>(options: DefineAgentCapabilityOptions<InputSchema, OutputSchema, State>) => AgentCapability<InferOutp…`
  Create a capability from the same core tool contract used by Nifra's other adapters.
- **executeAgentCapability** _(function)_ - `executeAgentCapability: <Input, Output, State>(capability: AgentCapability<Input, Output, State>, input: unknown, options?: ToolCallOptions) => Promise<ToolCallResult<Output>>`
  Execute through Nifra's existing validation, policy, approval, idempotency, and evidence path.
- **executePredicted** _(function)_ - `executePredicted: <Input, Output, State>(capability: AgentCapability<Input, Output, State>, input: unknown, store: PredictionStore<State>, options?: ExecutePredictedOptions) => Promise<PredictedExecutionResult<Output, S…`
  Apply a pure prediction, execute the core tool, then commit or roll it back atomically.
- **registerWebMcpTools** _(function)_ - `registerWebMcpTools: (capabilities: readonly AgentCapabilityReference[], target?: WebMcpTarget | undefined, options?: WebMcpExecutionOptions) => Promise<WebMcpRegistrationReport>`
  Register an explicit allowlist of capabilities, safely degrading on ordinary browsers.
- **runAgentSurfaceConformance** _(function)_ - `runAgentSurfaceConformance: (capabilities: readonly AgentCapabilityReference[], options?: AgentSurfaceConformanceOptions) => Promise<AgentSurfaceConformanceResult>`
  Run deterministic host-independent checks over the WebMCP projection and optional calls.
- **toWebMcpTool** _(function)_ - `toWebMcpTool: <Input, Output, State>(capability: AgentCapability<Input, Output, State>, options?: WebMcpExecutionOptions) => WebMcpToolDefinition`
  Adapt one canonical capability to the proposed WebMCP tool shape.

## @nifrajs/workers

- **WebSocketHubApp** _(interface)_ - `interface WebSocketHubApp<Env = unknown>`
  The nifra-app surface the hub needs - every `server()` app satisfies it.
- **WebSocketHubClass** _(type)_ - `type WebSocketHubClass<Env> = new ( state: DurableObjectStateLike, env: Env, ) => { fetch(request: Request): Promise<Response> }`
  The Durable Object class shape `createWebSocketHub` returns.
- **createWebSocketHub** _(function)_ - `createWebSocketHub: <Env = unknown>(app: WebSocketHubApp<Env>) => WebSocketHubClass<Env>`
  Build a Durable Object class that serves an app's `app.ws()` routes with **cross-connection broadcast**. Every WebSocket accepted here lives in the DO's isolate, and the app's `TopicRegistry` lives there too - so `ws.subscribe(topic)` and `app.publish(topic, data)` (called from the WS lifecycle) re…

## create-nifra

- **AGENTS_MD_PATH** _(const)_ - `AGENTS_MD_PATH: "AGENTS.md"`
- **AGENT_POINTERS** _(const)_ - `AGENT_POINTERS: readonly { readonly path: string; readonly content: () => string; }[]`
  Every agent's pointer to `AGENTS.md`, in the order they are written and reported.
- **AgentFileSpec** _(interface)_ - `interface AgentFileSpec`
  Identifies a generated agent-discovery file: where it goes (relative to the project root) and how to produce its content. `merge` is for files that augment an existing one (AGENTS.md) rather than own it.
- **CLAUDE_MD_PATH** _(const)_ - `CLAUDE_MD_PATH: "CLAUDE.md"`
- **COPILOT_INSTRUCTIONS_PATH** _(const)_ - `COPILOT_INSTRUCTIONS_PATH: ".github/copilot-instructions.md"`
- **CURSOR_MCP_JSON_PATH** _(const)_ - `CURSOR_MCP_JSON_PATH: ".cursor/mcp.json"`
- **CURSOR_RULE_PATH** _(const)_ - `CURSOR_RULE_PATH: ".cursor/rules/nifra.mdc"`
- **GEMINI_MD_PATH** _(const)_ - `GEMINI_MD_PATH: "GEMINI.md"`
- **MCP_CLI_VERSION** _(const)_ - `MCP_CLI_VERSION: string`
  The `@nifrajs/cli` version the launch command pins to - DERIVED at load time from this package's own `version`, never hardcoded. `fixed` changeset versioning ([["@nifrajs/*", "create-nifra", "nifra"]] in `.changeset/config.json`) bumps `create-nifra` and `@nifrajs/cli` in lockstep, so `create-nifra…
- **MCP_CONFIG** _(const)_ - `MCP_CONFIG: McpConfig`
  The config a scaffold writes: every scaffold declares the CLI, so its launch is unpinned.
- **MCP_JSON_PATH** _(const)_ - `MCP_JSON_PATH: ".mcp.json"`
  The standalone files this module fully owns (whole-file generators). AGENTS.md is handled separately because create-nifra builds it from `agents.ts` and the retrofit command appends sections to it.
- **MCP_SERVER_ARGS** _(const)_ - ``MCP_SERVER_ARGS: readonly [`@nifrajs/cli@${string}`, "mcp"]``
- **MCP_SERVER_ARGS_INSTALLED** _(const)_ - `MCP_SERVER_ARGS_INSTALLED: readonly ["@nifrajs/cli", "mcp"]`
  The launch args for a project that declares `@nifrajs/cli`: unpinned, so `bunx` runs its install.
- **MCP_SERVER_COMMAND** _(const)_ - `MCP_SERVER_COMMAND: "bunx"`
  The MCP launch command, shared by `.mcp.json` and `.cursor/mcp.json`. See the module header for why the package is named explicitly rather than relying on the bare `nifra` bin.
- **McpConfig** _(interface)_ - `interface McpConfig`
  Claude Code / Cursor MCP config shape: a map of server name → launch config.
- **McpServerConfig** _(interface)_ - `interface McpServerConfig`
  The server entry registered under the `nifra` key in both Claude Code's and Cursor's MCP config.
- **STRUCTURE_HEADING** _(const)_ - `STRUCTURE_HEADING: "## Project structure"`
  The heading `nifra init-agents` looks for before appending {@link agentsStructureSection}.
- **agentsMcpSection** _(function)_ - `agentsMcpSection: (pin?: string) => string`
  The "## MCP server" section appended to a scaffolded (or retrofitted) `AGENTS.md`, so non-Claude agents (Cursor, and anything that reads `AGENTS.md`) also learn the MCP exists and what to prefer. Mirrors the CLAUDE.md preamble's guidance without the Claude-specific `@import`.
- **agentsStructureSection** _(function)_ - `agentsStructureSection: () => string`
  The "## Project structure" section of a web app's `AGENTS.md`: the zones the build enforces. Shared so a scaffolded app and one `nifra init-agents` retrofits teach the same rules.
- **claudeMd** _(function)_ - `claudeMd: () => string`
  `CLAUDE.md`: Claude Code expands the `@AGENTS.md` import in place.
- **copilotInstructions** _(function)_ - `copilotInstructions: () => string`
  `.github/copilot-instructions.md`: Copilot has no import syntax, so this names the file.
- **cursorRule** _(function)_ - `cursorRule: () => string`
  `.cursor/rules/nifra.mdc`: an always-applied Cursor rule; `@AGENTS.md` attaches the file.
- **geminiMd** _(function)_ - `geminiMd: () => string`
  `GEMINI.md`: Gemini CLI expands `@./AGENTS.md` imports in its context files.
- **mcpConfig** _(function)_ - `mcpConfig: (pin?: string) => McpConfig`
  The one canonical MCP config both registries serialize - the anti-drift seam. `pin` is the `@nifrajs/cli` version to pin; without one the launch follows the project's install.
- **mcpJson** _(function)_ - `mcpJson: (pin?: string) => string`
  Serialize the canonical MCP config as the JSON written to `.mcp.json` and `.cursor/mcp.json`. Trailing newline so the file is POSIX-clean and diffs don't flag a missing EOL.

## nifra

- **AdmissionController** _(interface)_ - `interface AdmissionController`
  A capacity-admission gate. Decides, per request, whether the instance has capacity to run it now - bounding *concurrency*, which rate limits (frequency) and deadlines (duration) do not. Provide an implementation (see `@nifrajs/middleware`'s `createAdmissionController`) as {@link ServerOptions.admis…
- **AdmissionDecision** _(type)_ - `type AdmissionDecision = | { readonly admitted: true; release(): void } | { readonly admitted: false; readonly response: Response }`
  The outcome of a capacity-admission decision. `admitted` requests carry a `release` the server calls exactly once when the response is finalized; a shed request carries a ready `429` Response.
- **AnyServer** _(type)_ - `type AnyServer = Server<any, any, any>`
- **AuthHeaders** _(interface)_ - `interface AuthHeaders`
  The deliberately narrow header surface given to an authentication provider.
- **AuthMaybePromise** _(type)_ - `type AuthMaybePromise<T> = T | Promise<T>`
  A promise-or-value return used by authentication providers.
- **AuthenticationFailure** _(interface)_ - `interface AuthenticationFailure`
- **AuthenticationFailureReason** _(type)_ - `type AuthenticationFailureReason = "unauthenticated" | "forbidden" | "unavailable"`
- **AuthenticationInput** _(interface)_ - `interface AuthenticationInput<Env = unknown>`
  The authentication trust boundary. A stage runs before input validation, so everything here is untrusted: route parameters and the query select an identity policy or carry a credential, and stay unvalidated strings until the route's own validation completes.
- **AuthenticationResult** _(type)_ - `type AuthenticationResult<Principal> = | AuthenticationSuccess<Principal> | AuthenticationFailure`
- **AuthenticationStage** _(interface)_ - `interface AuthenticationStage<Principal = unknown, Env = unknown>`
  A dedicated authentication stage. Stages are captured by route scope at registration time and execute before input validation on required protected routes.
- **AuthenticationSuccess** _(interface)_ - `interface AuthenticationSuccess<Principal>`
- **Context** _(interface)_ - `interface Context<Path extends string = string, S extends RouteSchema = RouteSchema>`
  Handler context. `params` are inferred from the path; `body` and `query` are the validated outputs of their schemas when declared (else `undefined` / raw `URLSearchParams`).
- **ContextPlugin** _(type)_ - `type ContextPlugin<D extends object> = (<R extends Registry, Ctx>( app: Server<R, Ctx>, ) => Server<R, Ctx & D>) & { readonly pluginName?: string }`
  A named plugin built with `defineContextPlugin`: it adds the context `D` to every handler downstream while threading the caller's route registry and existing context UNCHANGED. This is the type `definePlugin` cannot express - `definePlugin` infers its parameter from an untyped `(app) => ...` arrow,…
- **CookieOptions** _(interface)_ - `interface CookieOptions`
  Attributes for a `Set-Cookie`. `expires` is a `Date`; `maxAge` is in **seconds**.
- **CookieSecret** _(type)_ - `type CookieSecret = string | readonly string[]`
  A signing secret, or a rotation list of them. With a list, **the first secret signs** and verification accepts **any** entry - so rotation is: prepend the new secret, keep the old one until every cookie signed by it has expired, then drop it. An empty list throws.
- **DeclaredMountRoute** _(interface)_ - `interface DeclaredMountRoute`
  One route an opaque mount serves, as the app states it.
- **DefinePluginResult** _(type)_ - `type DefinePluginResult<In extends PluginHost, Out extends PluginHost> = ServerTypeUnpinned<In> extends true ? PluginTypeCollapsed : NifraPlugin<In, Out>`
- **DurableObjectNamespaceLike** _(interface)_ - `interface DurableObjectNamespaceLike`
  Structural view of a Cloudflare Durable Object namespace binding - keeps `@cloudflare/workers-types` out of `@nifrajs/core`. The real `DurableObjectNamespace` satisfies it.
- **ExecutionContext** _(interface)_ - `interface ExecutionContext`
  A Cloudflare Workers-style execution context (the `fetch` 3rd arg). Structural - only `waitUntil` is used; declared here so `@nifrajs/core` needs no Workers type dependency.
- **FRAMEWORK_NAME** _(const)_ - `FRAMEWORK_NAME: "Nifra"`
  Shared brand for user-facing errors.
- **FetchApp** _(interface)_ - `interface FetchApp<Env = unknown>`
- **FrameworkError** _(class)_ - `class FrameworkError`
  A framework failure with a stable code for programmatic handling.
- **FrameworkName** _(type)_ - `type FrameworkName = typeof FRAMEWORK_NAME`
  The literal brand used in framework diagnostics.
- **Handler** _(type)_ - `type Handler<Path extends string, S extends RouteSchema = RouteSchema, Ctx = EmptyContext> = (ctx: Context<Path, S> & Ctx) => MaybePromise<ResponseOf<S>>`
- **IdentityPlugin** _(type)_ - `type IdentityPlugin<AddedHookOutput = never> = (<R extends Registry, Ctx, HookOutput>( app: Server<R, Ctx, HookOutput>, ) => Server<R, Ctx, HookOutput | AddedHookOutput>) & { readonly pluginName?: string }`
  A named type-identity plugin built with `defineIdentityPlugin`. It returns the same concrete server type it receives, preserving the caller's typed registry and context across `.use()` while still allowing the plugin to register runtime hooks or handlers.
- **InferInput** _(type)_ - `type InferInput<Schema extends StandardSchemaV1> = NonNullable< Schema["~standard"]["types"] >["input"]`
  Extract the accepted input type.
- **InferOutput** _(type)_ - `type InferOutput<Schema extends StandardSchemaV1> = NonNullable< Schema["~standard"]["types"] >["output"]`
  Extract the validated output type.
- **JoinRoutePath** _(type)_ - `` type JoinRoutePath<Prefix extends string, Path extends string> = Path extends "/" ? Prefix : `${Prefix}${Path}` ``
  Join a group prefix and a route path the way `Server.group` does at runtime: a group's `/` route serves the prefix itself (no trailing slash), every other path is appended verbatim.
- **LambdaEvent** _(type)_ - `type LambdaEvent = LambdaV2Event | LambdaV1Event`
- **LambdaHandler** _(type)_ - `type LambdaHandler = (event: LambdaEvent, context?: unknown) => Promise<LambdaResponse>`
- **LambdaResponse** _(type)_ - `type LambdaResponse = PlatformResponse`
- **LambdaV1Event** _(interface)_ - `interface LambdaV1Event`
- **LambdaV2Event** _(interface)_ - `interface LambdaV2Event`
- **ListenTlsOptions** _(interface)_ - `interface ListenTlsOptions`
  TLS for `listen()`: serve HTTPS from Bun itself, with no proxy in front. `cert` and `key` are PEM, as text or as the file's bytes (`readFileSync("cert.pem")`); `passphrase` unlocks an encrypted key.
- **LogFields** _(type)_ - `type LogFields = Record<string, unknown>`
  Structured, redacting logger. The framework logs through this interface so secrets/PII are scrubbed once, centrally (per the project's logging rule), not at each call site. Bring your own by passing `logger` to `server()`.
- **Logger** _(interface)_ - `interface Logger`
- **METHODS** _(const)_ - `METHODS: readonly ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS", "QUERY"]`
  The standard HTTP methods: the ones the typed registry and the typed client know. Each has a server builder except `QUERY` (RFC 9110's safe, idempotent read with a body), which `method()` registers.
- **McpPromptDescriptor** _(interface)_ - `interface McpPromptDescriptor`
  An app-declared MCP prompt - a reusable prompt template an agent can fetch through `nifra mcp`.
- **McpResourceDescriptor** _(interface)_ - `interface McpResourceDescriptor`
  An app-declared MCP resource - read-only data an agent can fetch through `nifra mcp`.
- **Method** _(type)_ - `type Method = (typeof METHODS)[number]`
  A built-in router method.
- **Middleware** _(type)_ - `type Middleware = WebMiddleware<Context>`
  A bundle of lifecycle hooks applied together via {@link Server.use} - the unit `@nifrajs/middleware` ships (cors, security headers, rate-limit). Every hook is optional and wired to its lifecycle point; the hooks of several bundles run in the order the bundles were applied. Middleware carrying a por…
- **MountFetchOptions** _(interface)_ - `interface MountFetchOptions`
  Options for a legacy fetch-handler mount.
- **MountOptions** _(interface)_ - `interface MountOptions<Env = unknown>`
  Options for a first-class composed mount.
- **MountableApp** _(interface)_ - `interface MountableApp<Env = unknown>`
  A fetch app that may also participate in adapter-owned WebSocket upgrades when mounted.
- **NetlifyEvent** _(interface)_ - `interface NetlifyEvent`
- **NetlifyHandler** _(type)_ - `type NetlifyHandler = (event: NetlifyEvent) => Promise<PlatformResponse>`
- **NifraFeatureVersion** _(type)_ - `type NifraFeatureVersion = FeatureVersionOf<Version>`
- **NifraPlugin** _(type)_ - `type NifraPlugin<In extends PluginHost = AnyServer, Out extends PluginHost = In> = (( app: In, ) => Out) & { readonly pluginName?: string }`
  A nifra **plugin**: a function that augments an app - calling `use`/`derive`/`decorate` and/or registering routes - and returns it. Because `derive`/`decorate` are type-threaded, an **inline** `app.use((a) => a.derive(...).decorate(...))` carries the added context to handlers defined after it (the …
- **NifraWebSocket** _(interface)_ - `interface NifraWebSocket<Data = unknown>`
  The portable socket handed to WS lifecycle callbacks. Each adapter wraps its native socket.
- **NodeRequestContext** _(interface)_ - `interface NodeRequestContext`
  Allocation-light request view used by portable and Node-native header middleware.
- **NodeRequestHook** _(type)_ - `type NodeRequestHook = ( request: NodeRequestContext, platform?: Platform, ) => MaybePromise<Response | undefined>`
  Native equivalent of a paired `onRequest` hook. It may short-circuit, but cannot rewrite a request.
- **NodeResponseBodyHook** _(type)_ - `type NodeResponseBodyHook = ( body: string | Uint8Array, response: NodeResponseContext, req: NodeRequestContext, status: number, ) => MaybePromise<string | Uint8Array | ResponseBodyReplacement | undefined>`
  Native equivalent of a paired `onResponseBody` hook.
- **NodeResponseContext** _(interface)_ - `interface NodeResponseContext`
  Response view used by Node-direct middleware.
- **NodeResponseHook** _(type)_ - `type NodeResponseHook = ( response: NodeResponseContext, req: NodeRequestContext, ) => MaybePromise<void>`
  Native equivalent of a paired `onResponse` hook. It must preserve the Web hook's header semantics.
- **NodeServeOutcome** _(type)_ - `type NodeServeOutcome`
  What {@link Server.resolveNode} returns: either a plain-data render the `@nifrajs/node` adapter writes to the socket directly (`kind: "json"` - status + headers + cookies + a pre-stringified body, **no** undici `Response` built or drained), a marked buffered response body (`kind: "body"` - e.g.
- **OnRequestResult** _(type)_ - `type OnRequestResult = Response | ResponseResult | Request | undefined`
- **OpaqueMountDeclaration** _(interface)_ - `interface OpaqueMountDeclaration`
  An opaque mount's reason plus the routes it serves. Assurance lists those routes as declared, not analyzed: their capabilities are the mount's word, checked against the policy but never proven.
- **Params** _(type)_ - `type Params<Path extends string>`
  The params a handler for `Path` reads. A parameter in a trailing optional run is optional, since the one handler serves the path with and without it: `/users/:id?` → `{ id?: string }`.
- **PlainRender** _(interface)_ - `interface PlainRender`
  A JSON response represented as plain data until the selected adapter writes it.
- **Platform** _(interface)_ - `interface Platform<Env = unknown>`
  Runtime bindings and request lifetime supplied by a platform adapter.
- **PlatformResponse** _(interface)_ - `interface PlatformResponse`
- **PluginTypeCollapsed** _(interface)_ - `interface PluginTypeCollapsed`
  What `definePlugin` returns when its `apply` argument never pinned the input server type - the `definePlugin("x", (app) => ...)` arrow, where `app` falls back to `AnyServer`.
- **PrefixRegistry** _(type)_ - `type PrefixRegistry<Prefix extends string, R extends Registry> = { [Path in keyof R & string as JoinRoutePath<Prefix, Path>]: R[Path] }`
  Re-key a registry under a static path prefix. Route info (params, schemas, responses) is carried unchanged: a prefix is static text, so it adds no params and cannot change any route's contract.
- **Prettify** _(type)_ - `type Prettify<T> = { [K in keyof T]: T[K] } & {}`
  Flattens an intersection into a single object type for readable hovers.
- **PromptArgument** _(interface)_ - `interface PromptArgument`
  One declared argument of an MCP prompt, surfaced in `prompts/list`.
- **PromptMessage** _(interface)_ - `interface PromptMessage`
  A message in an MCP prompt's rendered output (see {@link Server.prompt}).
- **ROUTE_PATTERN_OVERLAP_MAX_STATES** _(const)_ - `ROUTE_PATTERN_OVERLAP_MAX_STATES: 100000`
  Hard budget for the offline route-language intersection. Never use this on the request path.
- **RedactOptions** _(interface)_ - `interface RedactOptions`
  Tunes redaction. Key-name redaction always runs. - `keyParts` - extra case-insensitive key fragments, added to the built-in denylist. - `valuePatterns` - regexes matched against string **values** *and* the log message; each match is replaced with the placeholder. This is the value-scanning hook for…
- **Registry** _(type)_ - `type Registry = Record<string, Record<string, RouteInfo>>`
  The accumulated, type-level map of every route on a Server: path → method → RouteInfo.
- **RequestLocal** _(interface)_ - `interface RequestLocal<T>`
  One request-local slot from {@link requestLocal}.
- **RequestPath** _(type)_ - `type RequestPath<Path extends string> = string extends Path ? string : RoutePaths<Path> extends infer Form extends string ? Form extends unknown ? PathText<Form> : never : never`
  The text of a request a route path serves, as a template: `/users/:id` → `` `/users/${string}` ``, `/files/:name.json` → `` `/files/${string}.json` ``, `/files/*path` → `` `/files/${string}` ``. Literal text is kept, so a value has to carry it. A constraint is not checked - `/users/:id{[0-9]+}` is …
- **ResponseBodyHook** _(type)_ - `type ResponseBodyHook = ( body: string | Uint8Array, headers: ResponseHeadersView, req: NodeRequestContext, status: number, ) => MaybePromise<string | Uint8Array | ResponseBodyReplacement | undefined>`
  A portable post-serialization body hook.
- **ResponseBodyReplacement** _(interface)_ - `interface ResponseBodyReplacement`
  A body hook's structured replacement: new bytes (or `null` to drop the body) and/or a status.
- **ResponseControls** _(interface)_ - `interface ResponseControls`
  Mutable response controls a handler may write to before returning.
- **ResponseFinalization** _(interface)_ - `interface ResponseFinalization`
  The terminal response-pipeline outcome observed after every transforming `onResponse` hook.
- **ResponseHeadersHook** _(type)_ - `type ResponseHeadersHook = ( headers: ResponseHeadersView, req: NodeRequestContext, status: number, ) => MaybePromise<void>`
  A portable header-only response hook.
- **ResponseHeadersView** _(interface)_ - `interface ResponseHeadersView`
  The mutable, case-insensitive header surface a portable {@link ResponseHeadersHook} writes through.
- **ResponseMapFor** _(type)_ - `type ResponseMapFor<S extends RouteSchema, Output> = ResponseMap<S, Output>`
  Public type seam for build-time consumers that need the complete route response map.
- **ResponseResult** _(interface)_ - `interface ResponseResult`
  A renderable response with optional plain data for direct writers.
- **RouteConfigError** _(class)_ - `class RouteConfigError`
  A route that cannot be registered because its declaration conflicts with the route grammar or table.
- **RouteConfigErrorCode** _(type)_ - `type RouteConfigErrorCode`
  Stable codes for boot-time (L2) route configuration failures.
- **RouteDescriptor** _(interface)_ - `interface RouteDescriptor`
  A registered route's public descriptor - method, path, and input schemas. The router trie discards the original patterns, so this flat list is what lets tools (e.g. `toOpenAPI`) enumerate routes after registration.
- **RouteInfo** _(interface)_ - `interface RouteInfo`
  One route's input/output shape as the **client** will consume it. `query`/`body` are `never` when the route declares no schema for them, so the client can detect "this route takes no body" via `[body] extends [never]`. `output` is the handler's raw return type (the client applies `Jsonify` when rea…
- **RouteInfoFor** _(type)_ - `type RouteInfoFor<Path extends string, S extends RouteSchema, Output, HookOutput = never>`
  Build a {@link RouteInfo} from a route's path, schema, and handler output type.
- **RouteMethod** _(type)_ - `type RouteMethod = Method | (string & {})`
  A built-in or application-defined route method.
- **RoutePatternOverlapLimitError** _(class)_ - `class RoutePatternOverlapLimitError`
- **RouteSchema** _(interface)_ - `interface RouteSchema`
  Per-route input schemas. Each is any Standard Schema (zod/valibot/arktype/…).
- **Router** _(class)_ - `class Router<T>`
  Match registered routes by method and encoded path using a segment trie.
- **RouterMatch** _(type)_ - `type RouterMatch<T>`
  A method-specific route match or the reason dispatch must continue.
- **RunningServer** _(interface)_ - `interface RunningServer`
  The handle `listen()` returns - the slice of Bun's server nifra holds and exposes. Declared explicitly (rather than `ReturnType<typeof Bun.serve>`) so the public type surface doesn't leak the ambient `Bun` global into consumers' `.d.ts` resolution.
- **SSEContext** _(interface)_ - `interface SSEContext`
  Minimal context shape `sse` needs - the live request, for its client-disconnect signal.
- **SSEInit** _(interface)_ - `interface SSEInit`
- **SSEMessage** _(interface)_ - `interface SSEMessage`
  One SSE frame. Every field is optional; `data` may be multi-line (emitted as multiple `data:` lines).
- **SSEStream** _(interface)_ - `interface SSEStream`
  The stream handed to the `run` callback.
- **ScheduledController** _(interface)_ - `interface ScheduledController`
  A Cloudflare Workers-style scheduled (cron) controller. Structural - no Workers type dependency.
- **ScheduledHandler** _(type)_ - `type ScheduledHandler<Env = unknown> = ( controller: ScheduledController, context: { readonly env: Env; waitUntil(promise: Promise<unknown>): void }, ) => MaybePromise<void>`
  A nifra cron handler: the platform controller + the same typed `env`/`waitUntil` nifra threads into request handlers. Schedule background work with `waitUntil` so it outlives the trigger.
- **Server** _(class)_ - `class Server<R extends Registry = EmptyRegistry, Ctx = EmptyContext, HookOutput = never>`
- **ServerOptions** _(interface)_ - `interface ServerOptions`
- **StandardIssue** _(interface)_ - `interface StandardIssue`
  A validation issue with an optional path through the input.
- **StandardResult** _(type)_ - `type StandardResult<Output> = StandardSuccess<Output> | StandardFailure`
  Describe a validated value or a collection of issues.
- **StandardSchemaV1** _(interface)_ - `interface StandardSchemaV1<Input = unknown, Output = Input>`
  Standard Schema v1 validator contract (standardschema.dev, MIT).
- **StandardTypes** _(interface)_ - `interface StandardTypes<Input = unknown, Output = Input>`
  Associate schema input and output types.
- **StandardWebSocket** _(interface)_ - `interface StandardWebSocket`
  A server socket provided by the host runtime.
- **StatusResponse** _(interface)_ - `interface StatusResponse<Code extends number = number, Body = unknown>`
  A status-bearing response whose code and body remain visible to TypeScript.
- **ToolAnnotations** _(interface)_ - `interface ToolAnnotations`
  MCP tool safety hints, surfaced in `tools/list`, that tell an agent how risky a `.tool()` call is - so it can decide whether to auto-invoke or confirm first. All optional; an omitted hint means "unknown". Mirrors the MCP spec's tool `annotations`.
- **TopicAdapter** _(interface)_ - `interface TopicAdapter`
  Per-server topic membership and broadcast adapter. The default {@link TopicRegistry} keeps sockets in this process; a custom adapter can bridge those operations to a shared fan-out service. The membership methods are synchronous because socket callbacks are synchronous; `publish` may be asynchronou…
- **TypedSSEStream** _(interface)_ - `interface TypedSSEStream<Event>`
  The stream handed to an `app.sse()` handler: `send` takes the route's TYPED event payload and serializes it (JSON) into the SSE `data:` field - the compile-time half of the `sse` contract.
- **UrlParts** _(interface)_ - `interface UrlParts`
  The encoded path and search string, excluding the fragment.
- **VERSION** _(const)_ - `VERSION: "5.20.0"`
- **ValidationOutcome** _(type)_ - `type ValidationOutcome<Output> = | { readonly ok: true; readonly value: Output } | { readonly ok: false; readonly issues: ReadonlyArray<StandardIssue> }`
  Discriminate validated values from issues.
- **VercelHandler** _(type)_ - `type VercelHandler = (request: Request) => MaybePromise<Response>`
- **Version** _(type)_ - `type Version = typeof VERSION`
- **WebSocketContext** _(interface)_ - `interface WebSocketContext<Env = unknown>`
  The request-context subset the `upgrade()` guard sees - the same lazy accessors a route handler's `c` has (cookies/headers/env are read straight off the upgrade request). Structurally a slice of the core `RawContext`, so the real context object satisfies it.
- **WebSocketData** _(type)_ - `type WebSocketData = NifraWsData`
  A received frame, normalized across runtimes: text → `string`, binary → `Uint8Array`.
- **WebSocketHandler** _(interface)_ - `interface WebSocketHandler<Data = unknown, Env = unknown, Schema extends StandardSchemaV1 | undefined = undefined, Send extends StandardSchemaV1 | undefined = undefined, Extra = unknown>`
  A WebSocket route's lifecycle. All callbacks optional; only `message` is needed for an echo.
- **WebSocketUpgradeOutcome** _(type)_ - `type WebSocketUpgradeOutcome`
  The outcome of `app.resolveWebSocketUpgrade(req)` - for serving adapters: - `pass` - not a WS upgrade for a registered WS route; handle as a normal HTTP request. - `reject` - a WS route matched but `upgrade()` rejected (or the path was malformed); return `response`. - `upgrade` - perform the runtim…
- **authenticated** _(function)_ - `authenticated: <Principal>(principal: Principal) => AuthenticationSuccess<Principal>`
- **beforeHandler** _(function)_ - `beforeHandler: <H extends (context: Context) => unknown>(hook: H) => H`
  Mark a `beforeHandle` hook to run just before the handler: a guard registered after it in the same scope still goes ahead of it, so it only sees requests every guard admitted. A hook that answers from stored state (an idempotency replay) needs this, or it would answer ahead of a later guard.
- **carryRequestLocals** _(function)_ - `carryRequestLocals: (from: Request, to: Request) => void`
  Preserve the request scope when an adapter replaces a request.
- **commonSecretPatterns** _(const)_ - `commonSecretPatterns: readonly RegExp[]`
  A conservative, high-signal set of patterns for {@link RedactOptions.valuePatterns}. Covers bearer tokens, JWTs, emails, and a few well-known key formats (Stripe, GitHub, AWS access-key ids). Chosen to minimize false positives; add your own (e.g. internal id formats) as needed. Every pattern is glo…
- **cookieNamePrefix** _(function)_ - `cookieNamePrefix: (name: string) => "secure" | "host" | undefined`
  RFC 6265bis cookie-name prefix, matched **case-insensitively** the way browsers match it - `__secure-x` triggers the same enforcement as `__Secure-x`. `undefined` for unprefixed names. Writers (set AND delete) must satisfy the prefix contract or the user agent silently discards the whole `Set-Cooki…
- **defineContextPlugin** _(function)_ - `defineContextPlugin: <D extends object>(name: string, apply: <R extends Registry, Ctx>(app: Server<R, Ctx>) => Server<R, Ctx & D>) => ContextPlugin<D>`
  Define a named plugin that **adds typed context and nothing else** - the `derive` case - without collapsing the caller's types. `use` instantiates the generic signature against the concrete receiver, so `R` and `Ctx` come back unchanged with `D` intersected onto the context.
- **defineIdentityPlugin** _(function)_ - `defineIdentityPlugin: <AddedHookOutput = never>(name: string, apply: <S extends AnyServer>(app: S) => S | AnyServer) => IdentityPlugin<AddedHookOutput>`
  Define a type-**identity** plugin: it registers routes/hooks as a side effect but returns the app with its `Registry` + `Context` UNCHANGED. Use this (not `definePlugin`) for any plugin that doesn't add context types - e.g. one mounting an auth handler. It threads the caller's *concrete* server typ…
- **definePlugin** _(function)_ - `definePlugin: <In extends PluginHost = AnyServer, Out extends PluginHost = In, Apply extends (app: In) => Out = (app: In) => Out>(name: string, apply: Apply & ((app: In) => Out)) => Apply extends <Host extends PluginHos…`
- **defineRouterPlugin** _(const)_ - `defineRouterPlugin: <AddedHookOutput = never>(name: string, apply: <S extends AnyServer>(app: S) => S | AnyServer) => IdentityPlugin<AddedHookOutput>`
  Alias of `defineIdentityPlugin` with a name that says what it's FOR: a plugin that **mounts routes/hooks but adds no context type** (an auth router, an audit logger). Use this - not `definePlugin` - for any such plugin, or the typed client silently collapses to `any`. The "identity" in `defineIdent…
- **echoParam** _(function)_ - `echoParam: (path: string) => (context: { readonly params: Readonly<Record<string, string>>; readonly req: Request; }) => Response`
  Answer 200 with the route's final path parameter as plain text, exactly as the request spelled it: percent-escapes are left in, not decoded. Pass the route's own path:
- **hasDuplicateCookie** _(function)_ - `hasDuplicateCookie: (header: string | null | undefined, targetName: string) => boolean`
  True when a raw Cookie header contains the same exact cookie name more than once.
- **isAuthenticatedRequest** _(function)_ - `isAuthenticatedRequest: (request: Request) => boolean`
  Whether `request` passed an authentication stage or was marked with {@link markAuthenticatedRequest}. The server records the request object its response hooks receive, including one an `onRequest` hook replaced.
- **isSameOriginForm** _(function)_ - `isSameOriginForm: (origin: string | null, secFetchSite: string | null, request: { readonly url: string; }) => boolean`
  Check a browser form's origin and Fetch Metadata, including opaque origins.
- **isSameOriginPath** _(function)_ - `isSameOriginPath: (value: string) => boolean`
  Accept absolute paths that stay on the same origin after browser normalization.
- **isSameOriginRequest** _(function)_ - `isSameOriginRequest: (origin: string, request: { readonly url: string; }) => boolean`
  Compare hosts and allow TLS termination by an upstream proxy.
- **jsonLogger** _(function)_ - `jsonLogger: (write?: (line: string) => void, options?: RedactOptions) => Logger`
  The default logger: one redacted JSON object per line. `write` is injectable for tests or alternative sinks (defaults to stderr). `commonSecretPatterns` scrubs values and the log message by default. Pass `valuePatterns` to replace those patterns. Framework keys (`level`, `message`, `time`) always w…
- **markAuthenticatedRequest** _(function)_ - `markAuthenticatedRequest: (request: Request) => void`
  Record that `request` carries a verified credential, so a response-side store keyed without it - a response cache, an idempotency replay - treats the response as personalized whichever header carried the credential. The server records every request an authentication stage accepts; call this from an…
- **parseCookies** _(function)_ - `parseCookies: (header: string | null | undefined) => Record<string, string>`
  Parse a request `Cookie` header into a name→value map (values URL-decoded). Unparseable pairs are skipped rather than throwing - a junk `Cookie` header shouldn't fail the request.
- **pathnameOf** _(function)_ - `pathnameOf: (url: string) => string`
  Extract only the path for routing or logging.
- **redactLogFields** _(function)_ - `redactLogFields: (fields: LogFields, options?: RedactOptions) => LogFields`
  Deep-copy `fields`, replacing values under sensitive keys with the placeholder; cycle-safe. With `options.valuePatterns`, also scans string values for those patterns (opt-in). Without options, this is pure key-name redaction (the long-standing default).
- **rejected** _(function)_ - `rejected: (reason?: AuthenticationFailureReason, response?: Response | ResponseResult) => AuthenticationFailure`
- **replacedRequestOf** _(function)_ - `replacedRequestOf: (request: Request) => Request | undefined`
  The request an `onRequest` hook returned this one in place of, or `undefined` for the request the exchange began with. Response hooks receive the request the route ran with, so a middleware that keyed state on the request its `onRequest` saw walks back from there to find it.
- **requestLocal** _(function)_ - `requestLocal: <T>() => RequestLocal<T>`
  Create a typed slot shared by related request copies.
- **routePatternOverlap** _(function)_ - `routePatternOverlap: (left: string, right: string) => string | undefined`
  Return a deterministic path accepted by both patterns, or `undefined` when their path languages are disjoint. A pattern ending in optional params is every concrete path it serves, so `/users/:id?` overlaps `/users` as well as `/users/me`.
- **routeTemplateOf** _(function)_ - `routeTemplateOf: (app: { routes(): ReadonlyArray<RouteDescriptor>; }) => (method: string, path: string) => string | undefined`
  A request's matched route template (`/users/:id`, never `/users/42`), or `undefined` when no route serves it. The matcher is built on first use: by serving time every route is registered, so `app.routes()` is complete, where building it when a plugin is applied would miss later routes.
- **serializeCookie** _(function)_ - `serializeCookie: (name: string, value: string, options?: CookieOptions) => string`
  Serialize a `Set-Cookie` header value. Pure - applies **no** security defaults (the caller, e.g. `c.set.cookie`, layers `HttpOnly`/`Secure`/`SameSite` on). Throws on an invalid cookie name, a header-injecting `Path`/`Domain`, a non-integer `maxAge`, a `__Secure-`/`__Host-` name whose attributes vio…
- **server** _(function)_ - `server: <Env = unknown>(options?: ServerOptions) => Server<EmptyRegistry, { readonly env: Env; }>`
  Create a new `Server`. Pass an `Env` to type the platform bindings - `server<Env>()` makes `c.env: Env` in every handler + middleware, and types the `env` argument of `app.fetch` / `toFetchHandler`. Omit it and `c.env` is `unknown` (validate/cast before use).
- **sharedResponseCacheBypass** _(const)_ - `sharedResponseCacheBypass: RequestLocal<(request: Request) => boolean>`
  Early request policy for the shared response cache. The ISR cache applies its own route policy.
- **signCookie** _(function)_ - `signCookie: (name: string, value: string, secret: CookieSecret) => Promise<string>`
  Sign a cookie value for the cookie `name` → `value.signature`. The signature covers the name, so a value signed for one cookie does not verify as another that shares the secret. Verify with {@link unsignCookie}; {@link signValue} signatures are not interchangeable with these.
- **signValue** _(function)_ - `signValue: (value: string, secret: CookieSecret) => Promise<string>`
  Append an HMAC-SHA256 signature to a value → `value.signature` (base64url). With a {@link CookieSecret} rotation list, signs with the first secret. The signature covers the value alone; for a cookie use {@link signCookie}, which also covers the cookie name.
- **silentLogger** _(const)_ - `silentLogger: Logger`
  Discards everything - for tests, or when log output is handled elsewhere.
- **staticResponse** _(function)_ - `staticResponse: (init?: ResponseInit) => () => Response`
  Declare a bodyless response with fixed status and headers. Caller-supplied Content-Length and Transfer-Encoding are rejected.
- **status** _(function)_ - `status: { <const Code extends number>(code: Code, body?: undefined, init?: { readonly headers?: Readonly<Record<string, string>>; }): StatusResponse<Code, undefined>; <const Code extends number, const Body>(code: Code, …`
  Return an HTTP result that retains the status literal and body type for the client.
- **toFetchHandler** _(function)_ - `toFetchHandler: <Env = unknown>(app: { fetch(request: Request, platform?: Platform<Env>): MaybePromise<Response>; resolveWebSocketUpgrade?(request: Request, platform?: Platform<Env>): MaybePromise<WebSocketUpgradeOutcom…`
  Forward the platform bindings and installed WebSocket runtime to the shared adapter.
- **toLambdaHandler** _(function)_ - `toLambdaHandler: <Env = unknown>(app: FetchApp<Env>) => LambdaHandler`
  Adapt API Gateway HTTP API (v2) and REST API (v1) events to a Web-standard app.
- **toNetlifyHandler** _(function)_ - `toNetlifyHandler: <Env = unknown>(app: FetchApp<Env>) => NetlifyHandler`
  Adapt a Web-standard app to a Netlify Functions event handler.
- **toVercelHandler** _(function)_ - `toVercelHandler: <Env = unknown>(app: FetchApp<Env>) => VercelHandler`
  Adapt a Web-standard app to a Vercel Edge Function default export.
- **unsignCookie** _(function)_ - `unsignCookie: (name: string, signed: string, secret: CookieSecret) => Promise<string | null>`
  Verify a {@link signCookie} result read from the cookie `name` and return the value, or `null` if the signature is missing, malformed, signed for another name, or doesn't match. Secret rotation and constant-time verification behave as in {@link unsignValue}.
- **unsignValue** _(function)_ - `unsignValue: (signed: string, secret: CookieSecret) => Promise<string | null>`
  Verify a `value.signature` produced by {@link signValue} and return the value, or `null` if the signature is missing, malformed, or doesn't match. Verification is **constant-time** (`crypto.subtle.verify`), so a wrong signature can't be discovered byte-by-byte via timing.
- **urlPartsOf** _(function)_ - `urlPartsOf: (url: string) => UrlParts`
  Split a normalized request URL without constructing a URL object.
- **varyOn** _(function)_ - `varyOn: (value: string | null, names: readonly string[]) => string`
  Add missing Vary fields without changing an existing wildcard.
- **writableResponse** _(function)_ - `writableResponse: (response: Response, request?: Request) => Response`
  Reuse a response only when the current request can safely change its headers.
