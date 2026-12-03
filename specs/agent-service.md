# agent-service

Owns: `packages/engine-api/src/agent-service.ts`, `packages/contract-tests/src/agent-service.ts`
(see `specs/ownership.json`).

`AgentService` is the editor's agentic-authoring boundary (per user direction — see
`docs/adr/0004-agentic-authoring-as-command-producer.md`): creators drive creation via prompts and
other inputs **alongside**, never instead of, direct manipulation. v1's capability scope is the full
creative loop — wiring behavior (`GraphEdit.*`/`AudioGraphEdit.*`) and audio, scene arrangement
(`SceneEdit.*`), and asset generation (procedural meshes/materials/audio) are all promptable.

The core architectural commitment this spec encodes, normatively: **the agent is a command
producer, never a privileged writer.** `AgentService`'s output is a `Proposal` whose `commands` are
built via the same command factories (`GraphEdit.*`, `SceneEdit.*`, `AudioGraphEdit.*`, and
asset-generation command factories) the direct-manipulation UI uses to build `Command`s (see
`specs/document-model.md`'s `DOC-007..010`). Proposals apply as a single `HistoryStack.transact`
transaction, are previewable as a diff, rejectable, and undoable once accepted; they must pass the
same validation gates (`checkModule`/`validateGraph`, and `EQUIV` wherever a proposal's summary
claims a behavior-neutral change) before acceptance is even offered. There is no agent-only write
path: an accepted proposal's history entry, journal entry, and save behavior are indistinguishable
from a manually-authored command's.

LLM provisioning is deferred: v1 ships this interface plus a mock/offline provider only (`AG-010`).
Real providers (bring-your-own-key direct-from-browser, or a hosted proxy) arrive later as
additional implementations of the same interface (`AG-011`).

Prefix: `AG`.

## Requirements

### Request/response shape

- [AG-001] (active) `AgentService.request(prompt, context)` accepts a natural-language `prompt: string` plus `context: AgentContextRef[]` and returns `Promise<Proposal>`.
- [AG-002] (active) `AgentContextRef` covers at minimum three kinds of context an editor can attach to a request: the current selection, a reference into the interactivity-graph index (a specific graph/node), and an explicit user-attached chip (any object/asset the user manually attaches beyond the auto-populated selection).

### Commands are produced through existing factories, never a parallel path

- [AG-003] (active) `Proposal.commands` is a `CommandLike[]` (see `packages/engine-api/src/agent-service.ts`'s `CommandLike`; `editor-core`'s `Command`, `DOC-007..010`, is `CommandLike & { coalesceKey?: string }` per DOC-007..010's unification note) built exclusively via the same command factories (`GraphEdit.*`, `SceneEdit.*`, `AudioGraphEdit.*`, and the asset-generation command factories) the direct-manipulation UI uses — no distinct agent-only command type or agent-only patch shape exists anywhere in the stack.

### Transactional application

- [AG-004] (active) Accepting a `Proposal` applies its `commands` to the document via exactly one `HistoryStack.transact` call (`DOC-016`), producing a single undo/redo step regardless of how many individual commands the proposal bundles.
- [AG-005] (active) Once applied via `HistoryStack.transact` (`AG-004`), an agent-originated history entry is structurally indistinguishable from a manually-authored one: same `Command` shape (`DOC-007..010`), same autosave-journal format (`JsonPatchOp`, `SP-004`), and same save path (`DOC-024..026`) — no privileged or agent-only write path exists at any layer.

### Pre-acceptance validation

- [AG-006] (active) Before acceptance is offered, `AgentService` (or its caller, before invoking `HistoryStack.transact`) runs every proposal's `commands` through the same validation gates a manual edit of equivalent shape would be subject to — `checkModule`/`validateGraph` for interactivity-graph correctness — and attaches the result as `Proposal.validationReport`.
- [AG-007] (active) Wherever a `Proposal.summary` asserts that its change is behavior-neutral (e.g. a refactor-style proposal), `Proposal.validationReport` includes an `EQUIV` check result for that claim; a behavior-neutral claim with no corresponding `EQUIV` result is not eligible for one-click acceptance.
- [AG-008] (active) A `ValidationReport` containing any error-level finding is not eligible for one-click acceptance — the UI must surface the failing finding(s) before offering to apply the proposal.

### Reject/discard semantics

- [AG-009] (active) Rejecting or discarding a `Proposal` performs zero mutation of `EditorDocument` — no `commands` are applied and no `HistoryStack` entry (undo or redo) is created — so a rejected proposal never requires an explicit undo step to "clean up" after it.

### Mock provider and pluggability

- [AG-010] (active) v1 ships a mock/offline `AgentService` implementation that returns deterministic proposals (canned or rule-based) without making any network call, registered as a first-class, always-available provider — not a placeholder removed once a real provider lands.
- [AG-011] (active) `AgentService` is defined so that additional providers (a bring-your-own-key implementation calling an LLM directly from the browser, and/or a hosted-proxy implementation) can be registered later without changing `AgentService`'s request/response interface or requiring any caller of `request()` to change.

### Context assembly and visibility

- [AG-012] (active) The editor auto-populates `context` with an `AgentContextRef` for the current selection on every request, without requiring the user to manually re-attach what they've already selected.
- [AG-013] (active) Every element the editor assembles into a request's `context` — the current selection, relevant graph JSON excerpts, and the registry of operations offered to the prompt — is rendered as a user-visible chip in the Copilot panel before the request is sent; no context reaches `AgentService.request` that was not shown to the user as a chip.

### Asset generation

- [AG-014] (active) Asset-generation proposals (procedural mesh/material/audio) express their entire output as ordinary document patches — new `buffers`/`meshes`/`materials`/emitter entries added via the same `JsonPatchOp` mechanism (`DOC-007..010`) — never as a side-channel file write invisible to the save pipeline, so generated assets participate in save's dirty-root/reserialize-on-save path (`DOC-024..026`) like any other structural edit.

### Inline affordances

- [AG-015] (active) The Copilot panel and every inline "ask" affordance (right-click on a scene/graph object, a graph-node chip, an inspector-field chip) construct and send the identical `AgentRequest` shape defined by `AG-001`, differing only in which `AgentContextRef` they prefill — never in the request or response contract — and that prefilled chip remains editable or removable by the user before the request is sent.

### Proposal shape

- [AG-016] (active) A `Proposal` carries a `summary: string` (a human-readable description of what accepting it will do, never a substitute for `validationReport`) and an optional `generatedAssets` manifest listing each newly generated asset (its kind, the document pointer(s) it introduces, and a provenance note) separately from `commands`, so the UI can render asset-specific preview without re-deriving that information from raw patches.

### Local OpenAI-compatible provider (docs/adr/0005)

- [AG-017] (active) `packages/agent-llm`'s `OpenAICompatibleAgentProvider` implements `AgentService` (`AG-001`) by sending the assembled prompt and context to a locally-configured OpenAI-compatible `POST /v1/chat/completions` endpoint (e.g. Ollama, LM Studio) and resolving the response's `tool_calls` — never response text — into an operation list; it produces its `Proposal` through the same shared "operations → commands via `GraphEdit.*`/`SceneEdit.*`/`AudioGraphEdit.*` → validate on a scratch document" pipeline `packages/agent-mock` uses (extracted per `AG-003`/`AG-006` so neither provider forks validation logic), never a parallel command-building or validation path of its own.
- [AG-018] (active) The request sent to the endpoint includes a `tools` array of JSON-Schema function definitions — the operation schema — covering a curated subset of `editor-core` command factories; the model's only channel for proposing a change is a `tool_calls` entry naming one of these functions with arguments, never free-form response text interpreted as an edit.
- [AG-019] (active) A response containing no `tool_calls` (prose only, refusal, or an empty choice) is treated as `AgentService.request` rejecting with a refusal error (matching `packages/agent-mock`'s `AgentRequestRefusedError` contract), not as a resolved-but-empty `Proposal`.
- [AG-020] (active) A `tool_calls` entry whose `arguments` fail to parse as JSON, name a function outside the offered schema, or fail the corresponding command factory's own argument validation is dropped from the operation list rather than crashing the request; if zero operations in the batch resolve, the request is a refusal (`AG-019`), and if at least one resolves, the resulting `Proposal` is built (and validated, `AG-006`) from only the operations that did.
- [AG-021] (active) A request that fails at the network layer (connection refused, timeout) or is blocked by the browser as cross-origin (CORS) surfaces as a typed error distinguishable from a refusal (`AG-019`) or a validation failure (`AG-008`), carrying enough information for the UI to show which of the two networking failure modes occurred and the corresponding remediation (endpoint unreachable vs. CORS configuration needed).
- [AG-022] (active) Provider configuration (selected provider, local endpoint base URL, model name, optional API key) is persisted in the browser's own local storage and is read only by the configured provider to address its own requests — it is never transmitted anywhere other than the user-configured endpoint itself, and provider selection defaults to the mock provider (`AG-010`) on first load and in the absence of any stored selection.
- [AG-023] (active) The system prompt built for the endpoint always lists EVERY node in the document by index and name (plus whether it has a `KHR_audio_emitter`), regardless of what's selected or explicitly attached as context, alongside the known `KHR_interactivity` trigger-event declarations (`event/onStart`, `event/onTick`, `event/onSelect`, `event/onHoverIn`, `event/onHoverOut`) a tool's `eventOp` argument can name. Found live against real models (task: real-model validation, 2026-08): a prompt naming an object the user hasn't selected (e.g. "when the pillar is clicked...") got an honest clarification refusal from every tool-calling-capable model tested when the prompt only described the current selection — the model had no index to resolve "the pillar" to. This is the fix, not a parser/response change: `AG-019`'s "the model responded but gave us nothing usable" contract is unchanged, a live model's refusal when genuinely under-informed is still the correct outcome, not a bug to route around.
- Implementation note (real-model validation task, 2026-08): validated live against Ollama (`qwen3.5:122b-a10b`, `qwen3.6:latest`, `gemma4:26b`) via `scripts/ai-smoke.mjs`'s prompt matrix (env-gated, `GLTFI_LLM_LIVE=1`, not part of CI — no GPU there) and one real-browser proof (`e2e/copilot-live-model.spec.ts`, also env-gated). `gemma4:26b` is the recommended default among installed models: on the full matrix (spin/move/play-sound-with-and-without-emitter/add-cubes/multi-step/out-of-scope/ambiguous) it matched the larger `qwen3.5:122b-a10b`'s accept-when-answerable / refuse-when-not pattern exactly, while responding in ~0.5s once warm versus `qwen3.5:122b-a10b`'s 14-40s (its longer "reasoning" preamble adds both latency and token cost) — a `keep_alive`d small tool-calling model beats a slow, correct-but-sluggish large one for an interactive UI. One real per-model divergence worth naming (not a bug): `qwen3.6:latest`, once given `AG-023`'s full node list, became MORE willing to invent an interpretation of the genuinely ambiguous "make it interactive" prompt (spinning multiple untouched nodes) rather than asking for clarification, where `qwen3.5:122b-a10b` and `gemma4:26b` both still asked. Ambiguity handling is inherently a property of the underlying model's judgment, not something this provider enforces beyond `AG-006`'s validation gate and the human Accept step (`docs/adr/0004`) — user config choosing a different model is expected to shift this behavior, which is exactly why `AG-022` leaves model choice to the user rather than this spec hard-coding one. Also confirmed live: `deepseek-r1:32b` (this Ollama build) rejects tool-calling requests outright (`400 ... does not support tools`) — a model-capability mismatch surfaced as an ordinary HTTP failure, not a `NoPlanProducedError`; not every locally-installed model is a valid choice for this provider regardless of prompting.

## Implementation notes (2026-11-03, gltf-interactivity 0.4.0)

- `packages/agent-shared/src/validate.ts` (`validateProposalGraph`) now calls `importGraph(graph, { validate: false })`: a copilot proposal is judged by the structural `@gltfi/verify` `validateGraph` it already ran (which carries the same validation rules and reports them as findings), so the import step must not throw a second time on the same defects; import/`checkModule` diagnostics are still reported. The mock/LLM/shared test fixtures were normalised to the wire form (no empty `variables`/`events`, no empty `flows`) since the validator now rejects those. No requirement change.

- Note (2026-12-02): `validateProposalGraph` additionally runs `@gltfi/verify`'s `validateGraphPointers` with Studio's registered draft audio rows (`AUDIO_OBJECT_MODEL_ROWS`, specs/engine-api.md `AH-004`) so a proposal writing `sources/{}/playing` stays finding-free and a typo'd pointer surfaces as a `GV173` warning finding.

## Open questions

- OPEN(AG-preview-render-tbd): whether an accepted-but-not-yet-applied proposal's diff previews in the viewport as a "ghost" overlay of the resulting scene state, or only as a list/text diff alongside the Copilot panel, is deferred to UX freeze; this spec requires a diff be previewable and rejectable (per `docs/adr/0004`) but does not pin down its rendering.
- OPEN(AG-multiturn-tbd): multi-turn refinement semantics — whether a follow-up prompt on a still-pending (not yet accepted/rejected) proposal replaces it, amends it, or starts a new independent proposal, and whether prior turns' context persists — are not specified here.
- OPEN(AG-determinism-tbd): the mock provider (`AG-010`) is deterministic by construction, but a reproducibility/determinism policy for real providers (e.g. whether identical prompt+context must reproduce identical proposals, and how generation seeds for procedural assets are recorded for reproducibility) is not specified here.
- RESOLVED (M1, was OPEN(AG-commandlike-unification-tbd)): `CommandLike` (`packages/engine-api/src/agent-service.ts`) is unchanged — `editor-core`'s `Command` (`DOC-007..010`, `packages/editor-core/src/command.ts`) is defined as `CommandLike & { coalesceKey?: string }` rather than `CommandLike` becoming an alias, since `engine-api` stays dependency-free and cannot import `editor-core`'s type. Every `CommandLike` a `Proposal` builds is already a structurally valid `Command` (coalescing is optional).
- OPEN(AG-genprovider-tbd): the procedural-generation provider(s) that actually synthesize mesh/material/audio content behind `GeneratedAssetRef` — and whether that is itself a pluggable interface analogous to `AgentService` — is net-new scope not designed by this spec (see `docs/adr/0004`'s consequences).
- OPEN(AG-privacy-tbd): prompt/response logging, retention, and third-party data handling are properties of whichever concrete `AgentService` provider is wired up; the mock provider (`AG-010`) has no privacy surface (no network call), so this is deferred rather than resolved. Partially addressed by `docs/adr/0005` for the local-endpoint provider specifically (`AG-017`..`AG-022`): a local endpoint has no third party to disclose a retention policy for, since the request never leaves the user's machine — but this remains open for any future hosted-proxy provider, which would have a real privacy surface this spec still does not pin down.
- Implementation note (M8-copilot phase 1, `packages/agent-mock`): `@gltf-studio/agent-mock`'s `MockAgentProvider` now exists and is `AG-010`'s real mock/offline implementation — its four prompt templates (spin/rotate, move, play-sound-on-click, procedural add-cube) are built exclusively via `editor-core`'s `GraphEdit`/`SceneEdit` factories, per `AG-003`'s "no distinct agent-only command type" commitment. All 21 obligations in `packages/contract-tests/src/agent-service.ts` are now real assertions against it (via its own `contract.test.ts`), not an `it.todo` inventory; one obligation — "opening the panel from an inline affordance prefills a removable/editable `AgentContextRef` chip" (`AG-015`) — stays `it.todo`, since chip removability/editability is a Phase-2 UI concern this headless package cannot exercise until `packages/app` grows a Copilot panel.
- RESOLVED (M8-copilot phase 1, was OPEN(AG-validationfinding-shape-tbd) — the open note in `packages/engine-api/src/agent-service.ts`'s `ValidationFinding` doc comment, never promoted to a numbered entry here): `packages/agent-mock/src/validate.ts`'s `toFinding` maps `@gltfi/ir`'s `Diagnostic` (`{severity, code, message, nodeIndex?}`) onto `ValidationFinding` directly — `severity` passes through unchanged (`checkModule`/`validateGraph` already only ever emit `"error" | "warning" | "info"`, the same union `ValidationFinding.severity` declares), `code` is folded into `message` as `` `${code}: ${message}` `` rather than kept as a separate field, and `nodeIndex` (when present) is resolved into a document `pointer` (`/extensions/KHR_interactivity/graphs/{graphIndex}/nodes/{nodeIndex}`) rather than staying a bare graph-local index. This is `agent-mock`'s own informal resolution, not a widening of `ValidationFinding`'s declared type — a future non-mock `AgentService` implementation remains free to keep `code` as its own field instead.
