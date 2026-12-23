// The app's single zustand store: wraps editor-core's EditorDocument/
// HistoryStack, ephemeral UI state (selection, panel sizes, dock/tab
// choice, theme override, testid overlay, session-only show-indices —
// DOC-030), and the StorageProvider instance persistence goes through
// (SP-001). See specs/document-model.md DOC-028..031 for which state lives
// where: graph-node positions in `json` (editor-core's concern, not this
// store's), panel layout/camera bookmarks in a per-project sidecar
// (persisted via StorageProvider, not implemented as an editable surface
// yet at M2 — no panel-layout-affecting UI beyond resize exists to save),
// and selection/hover/play-mode here, ephemeral, never written to `json`
// or the sidecar.
import { create } from "zustand";
import { getBufferBytes, parseContainer, validateGltf21, type Container } from "@gltfi/gltf";
import type { ExternalAssetsReport } from "@gltf-studio/engine-three";
import { resolveExternalFile } from "../lib/external-files.js";
import {
  applyCommand,
  applyPatches,
  combineCommandParts,
  createDocument,
  CycleReparentError,
  DocumentFrozenError,
  exportAsGltf20,
  exportAsGltf21,
  type ExportTarget,
  getIn,
  GraphEdit,
  HistoryStack,
  makeCommandId,
  save,
  SceneEdit,
  type Command,
  type EditorDocument
} from "@gltf-studio/editor-core";
import { isInterpolatableType, NOT_INTERPOLATABLE_REASON } from "../lib/pointer-vocab.js";
import { animationRefPointer, pointerScaffoldCommands, setPointerConfig } from "@gltf-studio/graph-canvas";
import {
  findEnclosingHandlerRoot,
  findGraphNodeIndexForPointer,
  graphNodeSceneRef,
  type UsageDocJson,
  type UsageGraphNode,
  type UsageInteractivityGraph,
  type UsageRef
} from "@gltf-studio/usage-index";
import { IndexedDBStorage } from "@gltf-studio/storage";
import { collectPointerWarnings, createPlayController, isInteractivityValidationError, PLAY_GRAPH_INDEX } from "@gltf-studio/play";
import { toPlayBlockedInfo, type PlayBlockedInfo } from "../lib/play-blocked";
import type { Graph as IrGraph } from "@gltfi/ir";
import { MockAgentProvider } from "@gltf-studio/agent-mock";
import { OpenAICompatibleAgentProvider, type LlmProviderConfig } from "@gltf-studio/agent-llm";
import type {
  AgentContextRef,
  AgentService,
  AudioHost,
  EngineKind,
  GizmoMode,
  JsonPatchOp,
  PlayController,
  Proposal,
  ProjectMeta,
  RenderHost,
  StorageProvider
} from "@gltf-studio/engine-api";
import { useSettingsState } from "../settings/settings-state.js";
import { triggerBrowserDownload, trySaveFilePicker } from "../lib/export.js";
import { packMultiFileGltf, type PackFileMap } from "../lib/pack-gltf.js";
import { extractBinaryChunk } from "../lib/audio-container.js";
import { sceneSourceOf } from "../lib/scene-source.js";
import type { ExternalFileMap } from "../lib/external-files.js";
import { resolveUrisFromDirectory, type DirectoryHandleLike } from "@gltf-studio/storage";
import { buildEmptySceneGlb } from "../lib/empty-scene.js";
import { createAutosaveScheduler, tryCaptureThumbnail, THUMBNAIL_MIN_INTERVAL_MS } from "../lib/autosave.js";
import { checkoutProject, readLastProjectId, rememberLastProjectId, type ProjectCheckout } from "../lib/project-lifecycle.js";
import { editLockMessage, isRecoveryPending, RECOVERY_LOCK_MESSAGE } from "../lib/edit-lock.js";
import { withSpecCorrectHandlers } from "../lib/legacy-export.js";
import { buildShareLink, decodeShareLink, readShareHash } from "../lib/share.js";
import { buildBreakpointEmitView, resolveBreakpointLine } from "../lib/script-breakpoints.js";

export type ThemeOverride = "light" | "dark" | null;
export type DockTab = "graph" | "audio-graph" | "script" | "audio-script" | "console" | "data";
export type RightTab = "inspector" | "copilot";
export type AssetTab = "meshes" | "materials" | "audio" | "animations" | "shapes" | "files" | "unique-ids";

export interface ConsoleLine {
  level: "info" | "warn" | "error";
  text: string;
  ts: string;
}

export interface ToastMessage {
  id: number;
  text: string;
}

export interface HistoryEntryView {
  index: number;
  label: string;
  isCurrent: boolean;
}

export interface PanelSizes {
  leftWidth: number;
  rightWidth: number;
  dockHeight: number;
}

/**
 * specs/ux-inspector.md UX-403/UX-409: a transient "you found it" pointer,
 * cleared automatically ~900ms after being set (matching the approved
 * mockup's `flashHighlight` timing) — ephemeral only (DOC-030), never
 * written to `json`/the sidecar. `inspector-section` drives the Inspector's
 * own section flash (UX-403's mesh/extensions identity chips); `asset-row`
 * drives the asset browser's row flash (UX-409's mesh-primitive material
 * link).
 */
export type FlashTarget = { kind: "inspector-section"; id: string } | { kind: "asset-row"; tab: AssetTab; index: number };

/**
 * specs/ux-pointer-picker.md: which graph node's `✎` icon (UX-505/UX-508)
 * opened the dialog, and (UX-907) what it's currently pointing at, if
 * anything, so the dialog can preselect that tree item/property/component.
 */
export interface PointerPickerRequest {
  nodeIndex: number;
  graphIndex: number;
  currentPath?: string;
  currentType?: string;
}

/** The minimal shape `importFiles`/`packMultiFileGltf` need from a selected/dropped/`showOpenFilePicker`-returned file — a real `File` satisfies it. */
export interface ImportFileLike {
  name: string;
  text(): Promise<string>;
  arrayBuffer(): Promise<ArrayBuffer>;
}

/**
 * specs/ux-shell.md UX-117: state for the missing-files dialog a single
 * `.gltf` pick (or drop) with unresolved `buffers[].uri`/`images[].uri`/
 * `KHR_audio_emitter.audio[].uri` references opens, alongside the existing
 * UX-116 toast — `gltfFile` and `otherFiles` are exactly what `importFiles`
 * already had in hand when `packMultiFileGltf` reported `missing`, kept
 * around so `grantFolderAndRetryImport` can re-run the same pack attempt
 * once the missing names resolve against a granted directory, with no need
 * to ask the user to reselect anything already provided.
 */
export interface MissingFilesDialogState {
  gltfFile: ImportFileLike;
  otherFiles: PackFileMap;
  missing: string[];
  /** True while a "Grant folder access…" attempt is in flight (disables the dialog's action button; distinct from the native picker's own modality). */
  resolving: boolean;
}

/**
 * specs/ux-copilot.md UX-1001/UX-1002: one removable, user-visible wrapper
 * per `AgentContextRef` currently attached as context for the NEXT request
 * (AG-013 — nothing reaches `AgentService.request` that isn't shown here
 * first). `id` is a locally-generated React key/removal handle, independent
 * of anything in `ref` itself. `label` is the chip's display text (e.g.
 * "Selection: Cube_003", "Graph 0", "Attached: /materials/0") — computed
 * once at attach time rather than re-derived from `ref` on every render, so
 * callers (inline `✦` affordances) control exactly what's shown.
 */
export interface CopilotContextChip {
  id: string;
  ref: AgentContextRef;
  label: string;
}

/**
 * specs/ux-copilot.md UX-1003..UX-1007: one entry in the Copilot thread.
 * "user"/"pending"/"refusal" are plain messages; "proposal" holds the
 * `Proposal` itself plus its own accept/reject/expand-collapse UI state
 * (AG-009: rejecting only ever flips `state` here — it never touches
 * `history`/`document`). A `pending` entry is replaced in place (same
 * `id`) by either a `proposal` or `refusal` entry once the request settles,
 * per UX-1003's "thinking… bubble replaced by the resulting card".
 */
export type CopilotThreadEntry =
  | { kind: "user"; id: string; text: string }
  | { kind: "pending"; id: string }
  | { kind: "refusal"; id: string; text: string }
  | { kind: "proposal"; id: string; proposal: Proposal; state: "pending" | "accepted" | "rejected"; expanded: boolean };

export const PANEL_BOUNDS = {
  left: { min: 190, max: 480, default: 260 },
  right: { min: 220, max: 480, default: 300 },
  dock: { min: 140, default: 300 } // max is 70vh, computed against window height where used
};

/** specs/ux-shell.md UX-123: the top bar's `topbar.save-status` indicator; superseded `projectDirty`'s bare `*`-suffix. */
export type SaveStatus = "saved" | "saving" | "unsaved";

/**
 * specs/ux-shell.md UX-125: everything a crash-recovery decision (Recover /
 * Discard) needs, captured once when the journal-ahead-of-save condition is
 * first detected so acting on it never has to re-read storage.
 */
export interface RecoveryOfferState {
  projectId: string;
  projectName: string;
  meta: ProjectMeta;
  container: Uint8Array;
  sidecar: unknown;
  patches: JsonPatchOp[];
}

/**
 * specs/ux-shell.md UX-126: the share dialog's own small state machine —
 * `"building"` while compressing/measuring, `"ready"` with a usable link,
 * `"too-large"` when the gzipped asset exceeds `SHARE_LINK_MAX_GZIPPED_BYTES`
 * (download-only, per UX-126's own fallback), `"error"` for anything that
 * threw (e.g. `editor-core`'s `save()` itself failing, same failure mode
 * `exportProject` already handles).
 */
export type ShareDialogState =
  | { status: "building"; filename: string }
  | { status: "ready"; filename: string; blob: Blob; url: string; gzippedBytes: number }
  | { status: "too-large"; filename: string; blob: Blob; gzippedBytes: number }
  | { status: "error"; filename: string; message: string };

export interface AppState {
  // -- project / document (SP-001, DOC-001..031) --
  storage: StorageProvider;
  projectId: string | null;
  projectName: string;
  /** The authoritative `ProjectMeta` for the current project (createdAt/thumbnail live here); `projectName` mirrors its `name` for convenient direct reads. `null` when no project is open. */
  projectMeta: ProjectMeta | null;
  projectDirty: boolean;
  /** specs/ux-shell.md UX-123: the `topbar.save-status` indicator. */
  saveStatus: SaveStatus;
  history: HistoryStack | null;
  document: EditorDocument | null;
  journalSinceRev: number;
  // -- project manager (specs/ux-shell.md UX-122) --
  projectManagerOpen: boolean;
  /** UX-138: the starter being fetched/imported right now (`lib/starters.ts`'s `loadStarter`), else `null`. */
  loadingStarter: string | null;
  /** `StorageProvider.listProjects()`'s result (SP-022 order), refreshed on open and after any action that changes it. */
  projects: ProjectMeta[];
  // -- crash recovery (specs/ux-shell.md UX-125) --
  recoveryOffer: RecoveryOfferState | null;
  // -- sharing (specs/ux-shell.md UX-126/UX-127) --
  shareDialog: ShareDialogState | null;
  // `HistoryStack.canUndo()`/`canRedo()` read a mutable class instance, not
  // reactive state on their own — mirrored into real store fields (updated
  // wherever `history` mutates: dispatchCommand/undo/redo) so a component
  // that doesn't otherwise re-render on that particular mutation (e.g.
  // TopBar, which doesn't subscribe to `document`, and whose `projectDirty`
  // may already be `true`) still sees the current value rather than a stale
  // one from its last unrelated re-render.
  canUndo: boolean;
  canRedo: boolean;

  // -- play mode (DOC-031/DOC-045, specs/ux-shell.md UX-106/UX-113,
  // specs/ux-viewport.md UX-309/UX-310) --
  playState: "stopped" | "playing" | "paused";
  /**
   * True for the (usually sub-second, but unbounded for a large compiled
   * graph — engine-host.ts's importGraph/checkModule/emit-ts/esbuild-wasm
   * pipeline) window between clicking Play and `startPlay()`'s awaited
   * `controller.start()` actually resolving. `playState` itself stays
   * `"stopped"` throughout that window (it only flips to `"playing"` once a
   * host is really running) — this flag is `startPlay()`'s OWN re-entrancy
   * guard against a second concurrent call (a fast double-click, or any
   * other overlapping trigger) reading that same `"stopped"` value and
   * building a SECOND engine host before the first one's promise settles.
   * Without it, the first engine becomes permanently orphaned the moment
   * the second one wins the `activePlayController` assignment: nothing ever
   * calls pause()/stop() on it again, so its own rAF loop keeps ticking and
   * fanning out pointer writes to the shared renderHost forever — Pause/
   * Stop/engine-switch all appear to silently do nothing because they only
   * ever reach the SECOND (tracked) controller (found via a real double-
   * click repro against the R4 Racer starter's compiled engine, whose
   * multi-hundred-node build time makes the race trivial to hit; the
   * default fixtures' near-instant construction almost never lands a click
   * inside this window, which is why this went uncaught until a real
   * user hit it). Also gates the TopBar's Play/engine-picker/Debug-toggle
   * `disabled` state so the window is visibly locked, not just internally
   * guarded.
   */
  playStarting: boolean;
  /**
   * UX-132/PC-012: set when the last Play attempt was REFUSED because the document's
   * KHR_interactivity graph is spec-invalid (load-time validation); `null` otherwise. A snapshot of
   * the diagnostics as of that attempt -- cleared by dismissing the panel, by the next Play attempt,
   * and when another document is opened. Ephemeral (never written to the document, DOC-030).
   */
  playBlocked: PlayBlockedInfo | null;
  /** Pending engine-picker selection; only meaningful/settable while `playState === "stopped"`. */
  playEngine: EngineKind;
  /**
   * `playbar.debug-toggle`'s checked state (specs/ux-shell.md UX-130,
   * specs/ux-debugger.md UX-1500): only meaningful/settable while
   * `playState === "stopped"`, same as `playEngine`. Session-only — an
   * in-memory store field, never persisted to `localStorage` or a
   * per-project setting (same tier as `testIdOverlay`), and unaffected by
   * `playEngine` switching away from `"compiled"` and back (UX-1500's own
   * "enablement, not the checked value, is what an engine switch clears").
   */
  playDebug: boolean;
  /**
   * D2 (specs/ux-debugger.md UX-1505): session breakpoints set via the
   * (interactivity) Script tab's Monaco gutter, keyed by
   * `extensions.KHR_interactivity.graphs[N]` index — 1-based line numbers
   * into that graph's OWN emitted flavor-TS text (`buildEmitView`'s `code`),
   * sorted ascending, no duplicates. Session-only (never persisted), like
   * `playDebug` above. Only `scriptBreakpoints[PLAY_GRAPH_INDEX]` (graph 0 —
   * `@gltf-studio/play`'s own "always resolves graphs[0]" scope) is ever
   * actually injected into a debug-play session (`startPlay` below); a
   * breakpoint set on a different graph is still shown (gutter dot, canvas
   * badge) but can never be hit by Play, same "graph 0 only" scope PC-009's
   * whole debug pipeline already has.
   */
  scriptBreakpoints: Record<number, number[]>;
  /**
   * D3 (specs/ux-debugger.md UX-1509): the Audio Script tab's own
   * breakpoint set, keyed by `extensions.KHR_audio_graph.graphs[N]` index —
   * same shape/semantics as `scriptBreakpoints` above, applied only by
   * `runAudioDebugAudition` (there is no "Play" for audio scripts to gate
   * this on — see that function's own header comment for why).
   */
  audioScriptBreakpoints: Record<number, number[]>;
  /**
   * D2 (specs/ux-debugger.md UX-1504 follow-on): the breakpoint count
   * ACTUALLY injected into the current debug-play session — captured once at
   * `startPlay()` (from `scriptBreakpoints[PLAY_GRAPH_INDEX]` at that exact
   * moment), not a live view of `scriptBreakpoints` itself, since toggling a
   * breakpoint mid-session has no effect on the session already running
   * (PC-010's own "applied at start" contract). `0` whenever `playState ===
   * "stopped"` or the session wasn't started in debug mode.
   */
  playDebugBreakpointCount: number;
  /** Registered by `Viewport.tsx` on mount so the store can build a `PlayController` without importing engine-three directly. */
  renderHost: RenderHost | null;
  // -- audio (M7, specs/engine-api.md AH-001/AH-002): registration side only
  // — the CURRENT project's AudioHost instance (real @gltf-studio/audio-
  // webaudio `WebAudioHost` once a document with KHR_audio_emitter is
  // loaded, per `registerAudioHost` below). Ephemeral (DOC-030-style, never
  // persisted): a fresh instance is created and re-registered on every new
  // `document`. Play mode's `SceneAdapter.applyPointer -> renderHost ‖
  // audioHost` fan-out (PC-001) reads this field; wiring that fan-out is
  // NOT this store's concern (see the `packages/play` PR).
  audioHost?: AudioHost;
  /**
   * Clip management (Track A audio task): a project folder the user has
   * granted read access to via `window.showDirectoryPicker()` (or a test
   * double structurally matching `DirectoryHandleLike`), backing LIVE
   * resolution of URI-REFERENCED `KHR_audio_emitter.audio[]` clips for
   * preview/playback — distinct from `missingFilesDialog`'s folder grant
   * (SP-004-adjacent, UX-117), which is a ONE-TIME import-time fixup that
   * gets consumed and discarded. This handle instead stays live for the
   * whole session (DOC-030: ephemeral, never persisted — re-granting is
   * required on reload, same as any other File System Access handle) so a
   * referenced clip added or discovered later in the session still
   * resolves without asking again. `App.tsx`'s `WebAudioHost` construction
   * reads this field lazily (a closure over `useAppStore.getState()`, not a
   * value captured once), so granting mid-session takes effect on the next
   * `loadEmitters` reload with no `WebAudioHost` reconstruction needed.
   */
  audioFolderHandle?: DirectoryHandleLike;
  /**
   * GTF-006 (specs/gltf-2-1.md): the sibling files that were selected/dropped
   * together with the current document (ephemeral, DOC-030) - what the render
   * host's external-asset resolver reads before falling back to the granted
   * folder. `externalFilesRev` bumps whenever the resolvable set changes
   * (files selected / folder granted) so the viewport reloads and the Assets
   * Files tab re-checks.
   */
  externalFiles?: ExternalFileMap;
  externalFilesRev: number;
  /** GTF-050: the render host's report of external-asset nodes (nested subtrees / unresolved), refreshed by the Viewport after every (re)load. */
  externalAssets: ExternalAssetsReport | null;
  setExternalAssets(report: ExternalAssetsReport | null): void;
  /** GTF-051: opens `files[fileIndex]` of the current document as its own (new) project; toasts when it cannot be resolved. */
  openReferencedAsset(fileIndex: number): Promise<void>;

  // -- selection (DOC-030: ephemeral only) --
  selectedNodeIndex: number | null;
  // -- behavior-graph canvas selection (specs/ux-graph-canvas.md UX-507; DOC-030: ephemeral, additive) --
  selectedGraphNodeIndex: number | null;
  /** Which `extensions.KHR_interactivity.graphs[N]` the canvas shows, when an asset has more than one. */
  selectedGraphIndex: number;
  /** specs/ux-audio-script.md UX-1400: the audio-graph canvas's OWN node selection (DOC-030: ephemeral) — a separate slot from `selectedGraphNodeIndex` (the BEHAVIOR graph's own selection; AudioGraphTabPanel.tsx's own doc comment explains why the two canvases must not share one), shared here (rather than kept local to AudioGraphTabPanel as it was before this tab existed) so the Audio Script tab — a separate mounted component — can cross-highlight the same node's emitted identifier. */
  selectedAudioGraphNodeIndex: number | null;
  // -- viewport hover + gizmo mode (DOC-030: ephemeral only; specs/ux-viewport.md UX-301/UX-304) --
  hoveredNodeIndex: number | null;
  gizmoMode: GizmoMode;

  // -- scene tree / asset browser ephemeral UI (UX-2xx) --
  collapsedNodes: Set<number>;
  showIndices: boolean; // UX-203/204: session-only, always starts off
  /** UX-1117 (specs/ux-usage-mapping.md): session-only, like `showIndices` above — but DEFAULT ON (the ambient ⚡ reference badge is meant to be discoverable, not opt-in). */
  showUsageBadges: boolean;
  activeAssetTab: AssetTab;
  selectedAsset: { tab: AssetTab; index: number } | null;

  // -- data tab (UX-8xx) --
  dataPointer: string; // e.g. "/nodes/0"; "" when nothing to show

  // -- pointer-picker dialog (specs/ux-pointer-picker.md UX-9xx; DOC-030: ephemeral only) --
  pointerPickerRequest: PointerPickerRequest | null;

  // -- missing-files dialog (specs/ux-shell.md UX-117; DOC-030: ephemeral only) --
  missingFilesDialog: MissingFilesDialogState | null;

  // -- inspector (UX-4xx: ephemeral only, DOC-030) --
  flashTarget: FlashTarget | null;

  // -- copilot (specs/ux-copilot.md UX-10xx, specs/agent-service.md AG-###;
  // DOC-030: ephemeral only -- a Proposal that hasn't been accepted is not
  // document state, and even once accepted it lives on as ordinary
  // history/document state, not here) --
  copilotContextChips: CopilotContextChip[];
  copilotThread: CopilotThreadEntry[];
  copilotPrompt: string;
  /**
   * Part B ("Try in play"): the live scratch-preview controller for AT MOST
   * one proposal at a time, and which thread entry it belongs to. Modeled
   * as its OWN small state machine, deliberately NOT `playState`/
   * `activePlayController` -- see `startTryInPlay`'s doc comment for the
   * full reasoning (short version: reusing real play-mode state would
   * freeze `history` via `dispatchCommand`'s `playState !== "stopped"`
   * guard, which would incorrectly also block accepting/rejecting a
   * DIFFERENT pending proposal while one is being previewed).
   */
  tryInPlayController: PlayController | null;
  tryInPlayEntryId: string | null;
  /**
   * Cross-component "do a thing in the viewport" signal (same pattern as
   * `flashTarget`/`triggerFlash` above): the scene-tree/viewport context
   * menu's "Frame" action (UX-207) lives outside `Viewport.tsx`'s own
   * `hostRef`, so it can't call `frameNode` directly like the viewport's own
   * toolbar button does. `Viewport.tsx` watches this field (by object
   * identity, bumped every request via `seq` so re-requesting the SAME
   * `nodeIndex` twice in a row still re-triggers the effect) and calls
   * `hostRef.current?.frameNode(nodeIndex)`.
   */
  frameRequest: { nodeIndex: number | null; seq: number } | null;
  /** UX-1107: same cross-component-signal pattern as `frameRequest` above, for the Behavior graph canvas instead of the viewport — `BehaviorGraphPanel.tsx` forwards it to `GraphCanvas`'s `focusRequest` prop. */
  graphNodeFocusRequest: { nodeIndex: number; seq: number } | null;
  /** UX-1108: see `requestScriptNodeFocus`'s doc comment — a durable (not fire-and-forget) version of the `graphNodeFocusRequest` pattern above, forwarded by `ScriptTabPanel.tsx` to `ScriptPanel`'s `focusRequest` prop. */
  scriptNodeFocusRequest: { graphIndex: number; nodeIndex: number; pointerPath: string | null; enclosingHandlerNodeIndex: number | null; seq: number } | null;
  /** Same cross-component-signal pattern: bumped by an inline "✦ Ask Copilot" affordance so `Copilot.tsx`'s composer can autofocus once the right panel switches to it. */
  copilotComposerFocusSeq: number;

  // -- shell chrome (UX-1xx) --
  themeOverride: ThemeOverride;
  testIdOverlay: boolean;
  activeDockTab: DockTab;
  activeRightTab: RightTab;
  historyDropdownOpen: boolean;
  panelSizes: PanelSizes;

  // -- console + toasts --
  consoleLines: ConsoleLine[];
  toasts: ToastMessage[];

  // -- actions --
  /**
   * M7 (registration side of specs/engine-api.md's AudioHost — see the
   * `audioHost` field's own doc comment above): sets the store's current
   * `AudioHost` instance. Called from the app's document-load effect once
   * per new `document` (with a freshly constructed `WebAudioHost`) — never
   * from this store itself, which has no document-loading side effects of
   * its own (that lives in `packages/app/src/App.tsx`'s audio-registration
   * effect, mirroring `Viewport.tsx`'s own RenderHost-per-document
   * lifecycle). Passing `undefined` clears it (e.g. on dispose).
   */
  registerAudioHost(host: AudioHost | undefined): void;
  /**
   * Clip management: grants `dirHandle` as the session's live audio-folder
   * resolver (see `audioFolderHandle`'s own doc comment) and, when a
   * document/audioHost is already live, immediately re-triggers a
   * `loadEmitters` reload so any clip that was `getUnresolvedAudioUris()`-
   * listed a moment ago gets retried right away rather than waiting for the
   * next unrelated document edit. The Assets > Audio Clips tab's "Grant
   * folder access" action (shown whenever at least one referenced clip is
   * unresolved).
   */
  grantAudioFolder(dirHandle: DirectoryHandleLike): void;
  /** GTF-006: supplies more sibling files for the current document's external assets (Files tab "Select files..."). */
  addExternalFiles(files: ImportFileLike[]): void;
  importGlb(file: { name: string; bytes: Uint8Array }, options?: { externalFiles?: ExternalFileMap }): Promise<void>;
  /**
   * Entry point for TopBar's (now multi-select/drag-drop-capable) import
   * control. A single `.glb` (or any lone file) goes straight through
   * `importGlb` unchanged. A `.gltf` among the selected/dropped files is
   * packed into one self-contained GLB first (`packMultiFileGltf`, resolving
   * `buffers[].uri`/`images[].uri`/`KHR_audio_emitter.audio[].uri` against
   * the OTHER selected files) before handing off to `importGlb` — so the
   * document editor-core ends up with is always a self-contained container,
   * never one with dangling external references. Any unresolved reference
   * fails the whole import with a toast naming every missing filename
   * (never a silent empty viewport) and leaves the current document
   * untouched.
   */
  importFiles(files: ImportFileLike[]): Promise<void>;
  /** specs/ux-shell.md UX-117: closes the missing-files dialog (Cancel/close-x/backdrop) without importing anything; the current document (if any) is untouched, same as the toast-only UX-116 path always was. */
  closeMissingFilesDialog(): void;
  /**
   * specs/ux-shell.md UX-117's primary action: given a directory handle from
   * `window.showDirectoryPicker()` (or a test double structurally matching
   * `DirectoryHandleLike`), resolves the dialog's current `missing` list
   * against it (`resolveUrisFromDirectory`), merges any resolved files into
   * `otherFiles`, and re-runs `packMultiFileGltf`. Success imports and closes
   * the dialog; a still-incomplete folder updates `missing` in place (the
   * dialog stays open) and surfaces a toast rather than failing silently.
   */
  grantFolderAndRetryImport(dirHandle: DirectoryHandleLike): Promise<void>;
  dispatchCommand(command: Command): void;
  undo(): void;
  redo(): void;
  historyEntries(): HistoryEntryView[];
  /** Registers/clears the live `RenderHost` (see `renderHost` field). */
  registerRenderHost(host: RenderHost | null): void;
  /** Only meaningful while `playState === "stopped"`; updates the engine-picker's pending selection. */
  setPlayEngine(engine: EngineKind): void;
  /** Only meaningful while `playState === "stopped"`; updates `playbar.debug-toggle`'s pending checked state (specs/ux-shell.md UX-130). */
  setPlayDebug(debug: boolean): void;
  /** D2 (specs/ux-debugger.md UX-1505): toggles a breakpoint at `line` (1-based, into `graphIndex`'s own emitted text) — adds it if absent, removes it if present. The Script tab's gutter-click callback. */
  toggleScriptBreakpoint(graphIndex: number, line: number): void;
  /** D2: idempotent ADD (never removes) — "Break here"'s own semantics, distinct from the gutter's toggle. */
  setScriptBreakpoint(graphIndex: number, line: number): void;
  /**
   * D2 (specs/ux-debugger.md UX-1507): the graph-canvas "Break here" action —
   * resolves `nodeIndex`'s emitted-script line (`lib/script-breakpoints.ts`'s
   * `resolveBreakpointLine`, the SAME lookup the badge/disabled-state wiring
   * uses) against the CURRENT `selectedGraphIndex`'s graph, and sets a
   * breakpoint there. A no-op (with a warning log, mirroring
   * `jumpUsageRefToScript`'s own "unresolvable -> log, don't throw" posture)
   * if the node has no resolvable line — NodeDetails' own `canBreakHere`
   * disabled state should already prevent this from firing in practice.
   */
  breakHereOnNode(nodeIndex: number): void;
  /** D3 (specs/ux-debugger.md UX-1509): the Audio Script tab's own gutter-toggle callback — see `toggleScriptBreakpoint`'s doc comment; same semantics, separate address space. */
  toggleAudioScriptBreakpoint(graphIndex: number, line: number): void;
  /** UX-310: starts play mode using the current `playEngine`, freezing the document (DOC-031). A spec-invalid graph refuses to start and sets `playBlocked` (UX-132/PC-012). */
  startPlay(): Promise<void>;
  /** UX-132: closes the "Play blocked" diagnostics panel. */
  dismissPlayBlocked(): void;
  /** UX-132: a "Play blocked" diagnostic row's jump -- opens the Graph tab on `graphIndex`, selects `nodeIndex` and requests the canvas pan/reveal (same path as the usage-chip jump, UX-518). */
  jumpPlayBlockedToGraphNode(graphIndex: number, nodeIndex: number): void;
  /** UX-310: suspends the running simulation without discarding variable values. */
  pausePlay(): void;
  /** Resumes a paused simulation from the same point (UX-311). */
  resumePlay(): void;
  /** Advances the simulation by one fixed tick; only meaningful while paused. */
  tickOncePlay(): void;
  /** UX-310: ends play mode, restoring the pre-play scene snapshot (PC-003/PC-007) and unfreezing the document. */
  stopPlay(): Promise<void>;
  selectNode(index: number | null): void;
  /** specs/ux-scene-tree.md UX-214 (DOC-048): deletes `nodeIndex` (and its whole subtree) as one undoable command, then moves selection to its former parent (or clears it for a scene-root). */
  deleteNode(nodeIndex: number): void;
  /**
   * specs/ux-scene-tree.md UX-215 (DOC-052, M8 part 2): moves `nodeIndex`
   * (and its whole subtree, implicitly — glTF's `children` arrays are the
   * only parent link) under `newParentIndex`, or to the current default
   * scene's root when `newParentIndex` is `null`, as one undoable
   * `SceneEdit.reparentNode` command — the scene tree's drag-and-drop
   * handler and its "Reparent to root" context-menu action both call this.
   * A cycle attempt (dropping a node onto itself or one of its own
   * descendants) is caught here and surfaced as a toast rather than
   * thrown through to either caller.
   */
  reparentNode(nodeIndex: number, newParentIndex: number | null, insertIndex?: number): void;
  /**
   * specs/ux-scene-tree.md UX-216 (DOC-053, M8 part 2): deep-copies
   * `nodeIndex` and its whole subtree as new, appended nodes (sharing every
   * mesh/material/accessor/etc reference, never auto-wired into any
   * interactivity graph) as one undoable `SceneEdit.duplicateNode` command,
   * then selects the new copy's root — the context menu's "Duplicate"
   * action and the Ctrl/Cmd+D keyboard shortcut both call this.
   */
  duplicateNode(nodeIndex: number): void;
  selectGraphNode(index: number | null): void;
  setSelectedGraphIndex(index: number): void;
  /** specs/ux-audio-script.md UX-1400: sets the audio-graph canvas's own node selection — see `selectedAudioGraphNodeIndex`'s own doc comment for why this is a separate slot from `selectGraphNode`. */
  selectAudioGraphNode(index: number | null): void;
  /** specs/ux-audio-script.md UX-1400: the Audio Script tab's "→ Audio graph" jump (a diagnostic/identifier naming a `graph.nodes[]` index) — switches to the Audio graph tab and selects that node. Cheap/direct (no focus-request queueing like `jumpUsageRefToGraph`'s `requestGraphNodeFocus`): the audio canvas has no analogous pan/reveal API yet, so this only sets selection — honest, bounded-effort reflection, not a full parity port. */
  jumpAudioScriptNodeToGraph(nodeIndex: number): void;
  /** UX-1107 (specs/ux-usage-mapping.md): requests the Behavior graph canvas center/pan to the given graph node — see `@gltf-studio/graph-canvas`'s `GraphView` `focusRequest` doc comment. Same cross-component-signal pattern as `requestFrame` below. */
  requestGraphNodeFocus(nodeIndex: number): void;
  /**
   * UX-1108 (specs/ux-usage-mapping.md): same cross-component-signal
   * pattern as `requestGraphNodeFocus`, for the Script tab instead of the
   * Behavior graph canvas — `ScriptTabPanel.tsx` forwards it to
   * `ScriptPanel`'s `focusRequest` prop. Unlike the graph canvas (always
   * mounted, just hidden — `BottomDock.tsx`), the Script tab is
   * `React.lazy`-mounted on first open and Monaco loads via its own inner
   * dynamic import, so the receiving end can't assume it's ready the
   * instant this is called: `scriptNodeFocusRequest` is a durable, seq-
   * bumped STORE field (not a one-shot event) precisely so a request fired
   * before the panel/editor exists yet is naturally still there — and still
   * acted on — once `ScriptPanel`'s own effect decides it's actually ready
   * (Monaco mounted AND the emit view current for this graph), rather than
   * being silently dropped by a component that wasn't listening yet.
   */
  requestScriptNodeFocus(request: { graphIndex: number; nodeIndex: number; pointerPath: string | null; enclosingHandlerNodeIndex: number | null }): void;
  /**
   * UX-1106..1108: the Inspector "Used in behavior" section's → Graph / →
   * Script row actions. Both switch to the ref's own owning graph first
   * (a no-op when it's already `selectedGraphIndex`), then select that
   * graph node — the SAME `selectedGraphNodeIndex` state the Behavior
   * graph canvas's own details card (`specs/ux-graph-canvas.md` UX-507)
   * and the Script tab's cross-highlight (`specs/ux-script.md` UX-712)
   * already react to, so neither jump needs its own bespoke open-details
   * or flash mechanism. → Graph additionally requests a canvas focus
   * (the target node may not already be on-screen); → Script requests its
   * own focus too (`requestScriptNodeFocus` above) — for a `kind: "pointer"`
   * ref (`pointer/set`/`pointer/interpolate`, which carries no
   * `sourceNodeIds` identifier at all — see `cross-highlight.ts`'s header
   * comment) this is the ONLY way the corresponding line ever gets found;
   * for an `event-handler`/`animation` ref it's a defense-in-depth
   * hardening of the same cross-highlight `selectedGraphNodeIndex` already
   * drives, removing reliance on effect-ordering timing alone.
   */
  jumpUsageRefToGraph(ref: UsageRef): void;
  jumpUsageRefToScript(ref: UsageRef): void;
  /**
   * UX-1110: derives the reference-highlight scene-node index from the
   * current Behavior-graph selection (`selectedGraphIndex`/
   * `selectedGraphNodeIndex`), via `@gltf-studio/usage-index`'s
   * `graphNodeSceneRef` — the exact same resolution rule the Inspector's
   * usage index (above) is built from, run forward. A plain getter (not
   * reactive state, same convention as `historyEntries()`) — callers
   * `useMemo` it themselves, keyed on the store fields it reads.
   */
  referenceHighlightSceneNodeIndex(): number | null;
  /** UX-1111: "Reveal in viewport" — frames the given scene node (reusing `requestFrame`'s cross-component signal) and confirms via a toast. */
  revealSceneNodeInViewport(nodeIndex: number): void;
  /**
   * UX-1119 (specs/ux-usage-mapping.md): the Script tab's Monaco pointer-
   * path link click — the reverse of UX-1108's Inspector → Script jump.
   * Resolves `pointerPath` back to the ONE `pointer/get|set|interpolate`
   * graph node that carries it (`@gltf-studio/usage-index`'s
   * `findGraphNodeIndexForPointer`), selects that graph node (driving the
   * SAME amber reference highlight `UX-1110` already shows off a graph-node
   * selection — no separate highlight mechanism needed), and, whenever that
   * graph node resolves to a real scene node (`referenceHighlightSceneNodeIndex`,
   * the `/nodes/*`/audio-emitter families UX-1100/UX-1103 cover), ALSO
   * selects that scene node outright (the ordinary blue selection +
   * Inspector, on top of the amber highlight) so the click reads as a real
   * "take me there," not merely a highlight. For a `/materials/*`/`/meshes/*`
   * pointer (UX-1115 — no scene node to select) falls back to selecting the
   * corresponding Asset Browser row instead. Deliberately does NOT switch
   * `activeDockTab` — the whole point is staying inside the Script tab
   * while the tree/viewport/inspector update around it.
   */
  jumpScriptPointerToScene(pointerPath: string, graphIndex: number): void;
  setHover(index: number | null): void;
  setGizmoMode(mode: GizmoMode): void;
  toggleCollapsed(nodeIndex: number): void;
  toggleShowIndices(): void;
  /** UX-1117: shows/hides every scene-tree/asset-browser ⚡ reference badge (UX-1116) — session-only, default ON. */
  toggleShowUsageBadges(): void;
  setActiveAssetTab(tab: AssetTab): void;
  selectAsset(tab: AssetTab, index: number, containerPointer: string): void;
  /** UX-805/UX-800: passive Data-tab update — never switches `activeDockTab` (unlike `selectAsset`). */
  navigateData(pointer: string): void;
  /** specs/ux-graph-canvas.md UX-509: clicking a pointer node's config TEXT — force-switches to the Data tab (UX-806), unlike `navigateData`'s passive update. */
  jumpToDataFromGraph(pointer: string): void;
  /** specs/ux-graph-canvas.md UX-509/UX-505: opens the pointer-picker dialog for the given graph node (UX-907 preselection via `currentPath`/`currentType`, when set). */
  openPointerPicker(info: { nodeIndex: number; currentPath?: string; currentType?: string }): void;
  /** specs/ux-pointer-picker.md UX-908: Cancel/close-x/backdrop/Escape — closes without writing any config change. */
  closePointerPicker(): void;
  /** specs/ux-pointer-picker.md UX-906: "Use pointer" — writes the assembled path+type into the requesting node's config (via `setPointerConfig`) as one undoable command, then closes. */
  confirmPointerPicker(path: string, signature: string): void;
  /** UX-409: switches the asset browser to Materials and briefly flashes that row — does NOT force-switch the bottom dock (unlike `selectAsset`/UX-211). */
  selectMaterialContext(materialIndex: number): void;
  /** UX-403/UX-409: sets a transient flash target, auto-clearing itself after ~900ms. */
  triggerFlash(target: FlashTarget): void;
  /** UX-402/UX-411: best-effort clipboard copy of a pointer path, confirmed via a toast (UX-109). */
  copyPointerPath(path: string): void;
  /**
   * UX-411/UX-412: creates a `pointer/set`/`pointer/interpolate` node in the
   * behavior graph pre-configured against `pointerPath`, scaffolding the
   * graph first if none exists yet (`GraphEdit.ensureGraph`, DOC-041), as one
   * undoable command; switches the bottom dock to the Behavior graph tab.
   */
  addPointerGraphNode(kind: "set" | "interpolate", pointerPath: string, signature: string): void;

  /**
   * UX-1118 (specs/ux-usage-mapping.md): the Inspector's zero-ref "Attach
   * behavior…" menu's "On select → Set property…"/"On select →
   * Interpolate…" entries — the FIRST entries that menu makes real (it was
   * a Phase-1 honest stub, `UX-1109`). Creates a real `event/onSelect`
   * (`configuration.nodeIndex: nodeIndex`) wired by ONE flow edge into a new
   * `pointer/set`/`pointer/interpolate` node defaulting to `nodeIndex`'s own
   * `/translation` (the same universal-default convention
   * `@gltf-studio/graph-canvas`'s scene-tree-drop menu already uses for a
   * fresh pointer node) — all as ONE undoable command (`combineCommandParts`),
   * never two separate history entries for what the user experiences as one
   * action. Switches to the Behavior graph tab, selects + focuses the new
   * pointer node (reusing `jumpUsageRefToGraph`'s own selection/focus
   * pattern), then immediately opens the pointer picker (`openPointerPicker`)
   * preset to that node so the user can retarget the default `/translation`
   * guess to whatever property they actually meant — the picker can only
   * ever retarget an EXISTING node (`PointerPickerRequest.nodeIndex`,
   * `specs/ux-pointer-picker.md`), which is exactly why the node is created
   * with a placeholder path FIRST.
   */
  attachOnSelectPointerNode(nodeIndex: number, kind: "set" | "interpolate"): void;
  /**
   * UX-1118: "On select → Play sound" — only ever offered (`UsageSection.tsx`
   * gates the menu item itself) when `nodeIndex`'s own
   * `extensions.KHR_audio_emitter` binds at least one emitter (singular
   * `.emitter` or PR #59's array-valued `.emitters`). Targets the FIRST
   * bound emitter when there's more than one (a v1 simplicity choice — no
   * chooser UI yet for a genuinely multi-emitter node). Wires an
   * `event/onSelect` into a `pointer/set` targeting that emitter's own first
   * `sources[]` entry's nonstandard-but-established one-shot trigger pointer,
   * `/extensions/KHR_audio_emitter/sources/{S}/playing`
   * (`specs/engine-api.md`'s `AH-pointer-value-tbd` resolution) — as one
   * undoable command, same shape as `attachOnSelectPointerNode` above. Presets
   * the pointer/set's boolean `value` literal to `true` (PC-012).
   */
  attachOnSelectPlaySound(nodeIndex: number): void;
  /**
   * UX-1118: "On select → Play animation…" — the menu's animation-clip
   * submenu (one entry per `json.animations[]`) commits by wiring an
   * `event/onSelect` into a new `animation/start` node whose `values.animation`
   * is a `ref`-typed literal naming `animationIndex` (the same
   * `values.animation`/`ref`-type convention `graph-canvas`'s own
   * `handleSetAnimationValue`/scene-tree-drop-menu animation branch already
   * establish) — one undoable command, same shape as the two actions above.
   */
  attachOnSelectPlayAnimation(nodeIndex: number, animationIndex: number): void;

  // -- copilot actions (specs/ux-copilot.md UX-10xx, AG-###) --
  /** UX-1001/UX-1002/AG-013: adds a context chip, de-duped by an equality key derived from `ref` (see `contextRefKey` — same selection/graph-node/pointer counts as "already attached", regardless of `label`). */
  addCopilotContextChip(ref: AgentContextRef, label: string): void;
  /** UX-1002: removes one chip by its local `id` -- it will not be sent with the next request. */
  removeCopilotContextChip(id: string): void;
  setCopilotPrompt(text: string): void;
  /**
   * UX-1011: appends the user message and clears the composer BEFORE the
   * response arrives; AG-012: auto-attaches a `{kind:"selection"}` chip for
   * the current `selectedNodeIndex` first (visibly, in `copilotContextChips`)
   * if one isn't already present, so the request's `context` is exactly
   * what's shown as chips (AG-013) at send time.
   */
  sendCopilotPrompt(): Promise<void>;
  /** AG-004/AG-006..008/UX-1006: applies as one `HistoryStack.transact`; no-op (with an explanatory toast) when the proposal isn't eligible for one-click acceptance or the document is locked by real play mode. */
  acceptCopilotProposal(entryId: string): void;
  /** AG-009/UX-1006: zero document/history/storage mutation -- only flips the card's own thread-entry state. */
  rejectCopilotProposal(entryId: string): void;
  toggleCopilotProposalExpanded(entryId: string): void;
  /** Part B: apply-scratch-play-discard preview -- see doc comment above the implementation for the full design note. */
  startTryInPlay(entryId: string): Promise<void>;
  stopTryInPlay(): Promise<void>;
  /** UX-207: requests the viewport frame the given node (or the whole scene, when `null`) — see `frameRequest`'s own doc comment. */
  requestFrame(nodeIndex: number | null): void;
  /** Bumps `copilotComposerFocusSeq` so the mounted Copilot composer autofocuses. */
  requestCopilotComposerFocus(): void;
  /**
   * M3: real export — `editor-core`'s byte-preserving `save()` -> a browser
   * download (or a File-System-Access save-to-handle when the current
   * `StorageProvider` reports `capabilities.fileHandles`); toasts a summary
   * of the save report (spliced roots / reserialized, DOC-026).
   */
  exportProject(): Promise<void>;
  /** GTF-043/GTF-044: "Export as..." dialog (target pick + lossy-items acknowledgement). */
  exportAsDialogOpen: boolean;
  openExportAsDialog(): void;
  closeExportAsDialog(): void;
  /** GTF-040: converts the current document into NEW bytes for `target` (never touching the open document) and delivers them as a file. */
  exportConverted(target: ExportTarget): Promise<void>;

  // -- project manager (specs/ux-shell.md UX-122) --
  openProjectManager(): void;
  closeProjectManager(): void;
  refreshProjects(): Promise<void>;
  /** UX-122's `project-manager.new`: the same `buildEmptySceneGlb` starter UX-120's gallery card uses, opened as the current project. */
  newProjectFromManager(): Promise<void>;
  /** UX-122's row Open action: `openProjectById` (UX-125's recovery check included), then closes the dialog. */
  openProjectFromManager(id: string): Promise<void>;
  /** UX-125: loads project `id` (last-saved state) and, when its journal is ahead of that (SP-015), sets `recoveryOffer` instead of silently discarding or silently replaying it. Also used by `bootstrapFromEnvironment`'s last-open-project resume. */
  openProjectById(id: string): Promise<void>;
  /** UX-122's row Rename action. */
  renameProject(id: string, name: string): Promise<void>;
  /** UX-122's row Duplicate action: a new project with the same container/sidecar, original untouched. */
  duplicateProject(id: string): Promise<void>;
  /** UX-122's row Delete action (caller is responsible for the confirm step, SP-021). */
  deleteProject(id: string): Promise<void>;
  /** UX-125's `recovery.recover`: replays `recoveryOffer.patches` on top of its base state and installs the result as the current (now dirty) project. */
  applyRecovery(): void;
  /** UX-125's `recovery.discard`: keeps the already-installed last-saved state and force-saves it as-is to clear the stale journal (SP-016). */
  discardRecovery(): Promise<void>;
  /**
   * Runs once at app start (`App.tsx`'s mount effect): UX-127's share-link
   * import takes priority over UX-125's last-open-project resume when a URL
   * carries both.
   */
  bootstrapFromEnvironment(): Promise<void>;

  // -- sharing (specs/ux-shell.md UX-126) --
  /** Builds the share dialog's download blob + (size-permitting) link from the current document's exported bytes. */
  openShareDialog(): Promise<void>;
  closeShareDialog(): void;
  /** Identical delivery to `exportProject`'s browser-download path, reusing the dialog's already-built blob. */
  downloadShareAsset(): Promise<void>;
  copyShareLink(): Promise<void>;

  setThemeOverride(theme: ThemeOverride): void;
  toggleThemeOverride(systemPrefersDark: boolean): void;
  toggleTestIdOverlay(): void;
  setActiveDockTab(tab: DockTab): void;
  setActiveRightTab(tab: RightTab): void;
  setHistoryDropdownOpen(open: boolean): void;
  setPanelSize(which: keyof PanelSizes, value: number): void;
  log(level: ConsoleLine["level"], text: string): void;
  pushToast(text: string): void;
  dismissToast(id: number): void;
}

let toastSeq = 0;

// Play mode's live `PlayController` instance and its diagnostic-handler
// unsubscribe, kept as plain module-level bookkeeping (not part of
// `AppState`/not reactive) — mirrors `toastSeq` above. Nothing outside this
// file needs the controller instance itself; components read `playState`/
// call the action methods, and `Viewport.tsx` reaches it only via
// `getActivePlayController()` below (for routing clicks/hover during play).
let activePlayController: PlayController | null = null;
let activePlayDiagnosticsUnsub: (() => void) | null = null;

/**
 * PC-008 routing seam: `Viewport.tsx` calls this inside its click/hover
 * handlers to reach the active `PlayController` without the controller
 * instance itself being exposed as reactive `AppState` (see the module-level
 * `activePlayController` above for why).
 */
export function getActivePlayController(): PlayController | null {
  return activePlayController;
}

/**
 * D2 discoverability fix (specs/ux-debugger.md UX-1505 block; found against
 * a real user bug report — see `toggleScriptBreakpoint`'s own call site):
 * `startPlay()` already toasts about an engine/Debug mismatch for
 * breakpoints that exist BEFORE a session starts (UX-1508), but toggling a
 * breakpoint on PLAY_GRAPH_INDEX WHILE a session is already
 * playing/paused previously gave the user no feedback at all beyond a
 * small gutter dot — easy to miss with attention on the viewport, not the
 * Script tab, and easily read as "breakpoints don't work". There is no live
 * CDP re-binding from inside the page itself (debug-breakpoints.ts), so a
 * mid-session breakpoint can only ever take effect the NEXT time Play
 * starts, regardless of the current engine/Debug state — this mirrors
 * `startPlay()`'s own three-way messaging so the two toasts read as one
 * consistent feature rather than two different features.
 */
/** Index of `signature` in `graph.types` (the caller has already ensured it exists). */
function typeIndexOf(json: unknown, graphIndex: number, signature: string): number {
  const types = (getIn(json, ["extensions", "KHR_interactivity", "graphs", graphIndex, "types"]) as Array<{ signature: string }> | undefined) ?? [];
  const index = types.findIndex((t) => t.signature === signature);
  if (index === -1) throw new Error(`graph ${graphIndex} has no "${signature}" type`);
  return index;
}

/** Clip length in seconds: the largest keyframe time (sampler input accessor `max`) of animation `animationIndex`; 1 when unknown. */
function animationDuration(json: unknown, animationIndex: number): number {
  const doc = json as { animations?: Array<{ samplers?: Array<{ input?: number }> }>; accessors?: Array<{ max?: number[] }> };
  const times = (doc.animations?.[animationIndex]?.samplers ?? []).map((sampler) => doc.accessors?.[sampler.input ?? -1]?.max?.[0]);
  const finite = times.filter((t): t is number => typeof t === "number" && Number.isFinite(t));
  return finite.length > 0 ? Math.max(...finite) : 1;
}

function midPlayBreakpointToastText(playEngine: EngineKind, playDebug: boolean): string {
  if (playEngine === "interpreter") {
    return "Breakpoint set — it won't hit this session. Switch to the compiled engine with Debug enabled, then restart Play.";
  }
  if (!playDebug) {
    return "Breakpoint set — it won't hit this session. Enable Debug, then restart Play.";
  }
  return "Breakpoint set — it won't hit this session (breakpoints only apply from the next Play start). Restart Play to hit it.";
}

// specs/agent-service.md AG-022: the currently-active AgentService provider
// -- Mock or a local OpenAI-compatible endpoint, per the user's choice in
// specs/ux-settings.md's settings dialog (`../settings/settings-state.ts`)
// -- wired up as a module-level singleton (mirrors `activePlayController`
// above) rather than reactive AppState -- nothing outside this file needs
// the provider INSTANCE, only its `request()` result. Constructed lazily,
// on first use, since both providers' constructors require a real
// `EditorDocument` (none exists before a project is imported);
// `syncAgentProviderDocument` below is called from every place
// `document`/`history` already gets updated elsewhere in this store, so the
// provider never sees a stale document by the time a request is made.
//
// This function is ALSO where a provider switch (or a local-provider config
// change -- base URL/model/API key edited in the settings dialog) takes
// effect: it re-reads `useSettingsState` on every call and, when the
// selected provider or its config differs from what's currently
// constructed, discards the stale instance and builds a fresh one --
// otherwise it reuses the existing instance and just threads the current
// document through (the original lazy-construction behavior, unchanged for
// the mock-only case). Every call site keeps calling
// `syncAgentProviderDocument(document)` exactly as before; none of them
// need to know which provider is active.
let agentProvider: AgentService | null = null;
let agentProviderKind: "mock" | "local" | null = null;
let agentProviderConfig: LlmProviderConfig | null = null;

function configsEqual(a: LlmProviderConfig | null, b: LlmProviderConfig): boolean {
  return a !== null && a.baseUrl === b.baseUrl && a.model === b.model && a.apiKey === b.apiKey;
}

function syncAgentProviderDocument(document: EditorDocument): AgentService {
  const settings = useSettingsState.getState();

  if (settings.provider === "mock") {
    if (agentProviderKind === "mock" && agentProvider) {
      (agentProvider as MockAgentProvider).setDocument(document);
    } else {
      agentProvider = new MockAgentProvider(document);
      agentProviderKind = "mock";
      agentProviderConfig = null;
    }
    return agentProvider;
  }

  const config: LlmProviderConfig = { baseUrl: settings.baseUrl, model: settings.model, apiKey: settings.apiKey || undefined };
  if (agentProviderKind === "local" && agentProvider) {
    const provider = agentProvider as OpenAICompatibleAgentProvider;
    provider.setDocument(document);
    if (!configsEqual(agentProviderConfig, config)) provider.setConfig(config);
  } else {
    agentProvider = new OpenAICompatibleAgentProvider(document, config);
    agentProviderKind = "local";
  }
  agentProviderConfig = config;
  return agentProvider;
}

/**
 * `RenderHost.loadScene`'s `{ json, binary }` input shape — every direct
 * `renderHost.loadScene(...)` call in this store must use this, never bare
 * `document.json`/a bare patched-json copy, or a document whose buffer(s)
 * aren't `data:`-URI-embedded (the normal glTF/GLB convention, and always
 * true of a `packMultiFileGltf`-packed import) silently renders with no
 * mesh data at all. `jsonOverride` lets a scratch/patched copy (e.g.
 * `startTryInPlay`'s Copilot-preview JSON) reuse the SAME document's binary
 * — proposal patches only ever touch JSON pointers, never raw buffer bytes.
 */

let localIdSeq = 0;
/** Local id generator for chips/thread entries -- same pattern as `toastSeq`/`makeCommandId`, just namespaced per call site so ids stay readable in devtools. */
function makeLocalId(prefix: string): string {
  localIdSeq += 1;
  return `${prefix}-${localIdSeq}`;
}

/**
 * UX-1001/AG-013 de-dupe key: two `AgentContextRef`s count as "the same
 * context already attached" when this key matches, regardless of the
 * chip's own `label` (a user could re-attach the same node under a
 * different label and it still shouldn't duplicate the underlying context
 * sent to the agent). Judgment call, documented here since AG-002 doesn't
 * pin down equality semantics: "selection" compares its full
 * `nodeIndices` array (order-sensitive -- simplest correct rule for the
 * single-index case every current call site produces); "graph-node"
 * compares `graphIndex`+`nodeId`; "explicit" compares `pointer` alone (two
 * explicit chips at the same pointer are the same context even if their
 * `label`s differ).
 */
function contextRefKey(ref: AgentContextRef): string {
  switch (ref.kind) {
    case "selection":
      return `selection:${ref.nodeIndices.join(",")}`;
    case "graph-node":
      return `graph-node:${ref.graphIndex}:${ref.nodeId}`;
    case "explicit":
      return `explicit:${ref.pointer}`;
  }
}

// Part B ("Try in play"): the scratch-preview PlayController's diagnostics
// unsubscribe -- mirrors `activePlayDiagnosticsUnsub` above, kept separate
// since it belongs to a wholly different controller/lifecycle.
let tryInPlayDiagnosticsUnsub: (() => void) | null = null;

/** SP-018/SP-021: narrows an unknown rejection to "this StorageError's kind is not-found" without importing the concrete `StorageErrorImpl` class (this package only depends on the `@gltf-studio/engine-api` interface, per SP-001). */
function isNotFoundStorageError(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as { kind?: unknown }).kind === "not-found";
}

/** specs/document-model.md's state-homes policy (SP-009's sidecar): defensively reads back the panel-size sidecar shape `runAutosave` below writes, tolerating an absent/malformed/pre-this-feature sidecar (e.g. `null`, or one from an older session) by simply not restoring anything. */
function sidecarPanelSizes(sidecar: unknown): Partial<PanelSizes> | undefined {
  if (!sidecar || typeof sidecar !== "object") return undefined;
  const panelSizes = (sidecar as { panelSizes?: unknown }).panelSizes;
  if (!panelSizes || typeof panelSizes !== "object") return undefined;
  const { leftWidth, rightWidth, dockHeight } = panelSizes as Record<string, unknown>;
  if (typeof leftWidth !== "number" || typeof rightWidth !== "number" || typeof dockHeight !== "number") return undefined;
  return { leftWidth, rightWidth, dockHeight };
}

/**
 * specs/ux-shell.md UX-123/UX-124: the debounced full-checkpoint autosave --
 * module-level like `activePlayController` above (nothing outside this file
 * needs the scheduler itself, only the `saveStatus`/`projectDirty` reactive
 * state it drives). `scheduleAutosave`/`runAutosave` are hoisted function
 * declarations specifically so their forward reference to `useAppStore`
 * (assigned further down this file) is unproblematic -- neither runs until a
 * real edit happens, long after module evaluation (and `useAppStore`'s own
 * assignment) has completed.
 */
let autosaveInFlight = false;
/** UX-137: deletions by project id, so an autosave that was already writing when one ran can undo its own re-creation. */
const deletions = new Map<string, Promise<boolean>>();
/** UX-140: the checkpoint being written right now, by project id, so reopening that project can wait for it. */
const autosaveWrites = new Map<string, Promise<void>>();
/** UX-143: renames in progress, by project id. A rename and a checkpoint each rewrite the whole record, so they take turns. */
const renames = new Map<string, Promise<void>>();
/** UX-144: per project, the whole-record write (checkpoint, rename, discard) that is running or queued last. */
const recordWrites = new Map<string, Promise<void>>();
function writeRecord<T>(id: string, write: () => Promise<T>): Promise<T> {
  const previous = recordWrites.get(id);
  const done = previous ? previous.then(write) : write();
  const release = (): void => {
    if (recordWrites.get(id) === settled) recordWrites.delete(id);
  };
  const settled: Promise<void> = done.then(release, release);
  recordWrites.set(id, settled);
  return done;
}
/** SP-004: journals an edit -- at once, unless a record write is running: its save() would clear the entry. */
function appendToJournal(storage: StorageProvider, id: string, sinceRev: number, patches: JsonPatchOp[]): void {
  const append = (): void => {
    storage.autosaveJournal(id, sinceRev, patches).catch((error: unknown) => {
      useAppStore.getState().log("error", `Autosave failed: ${error instanceof Error ? error.message : String(error)}`);
    });
  };
  const writing = recordWrites.get(id);
  if (writing) void writing.then(append);
  else append();
}
/** UX-145: per open document, the `json` that storage already holds; and when each project's thumbnail was last taken. */
const storedJson = new WeakMap<HistoryStack, unknown>();
const thumbnailTakenAt = new Map<string, number>();
const autosaveScheduler = createAutosaveScheduler(() => {
  void runAutosave();
});

function scheduleAutosave(): void {
  autosaveScheduler.schedule();
}

async function runAutosave(): Promise<void> {
  if (autosaveInFlight) {
    scheduleAutosave();
    return;
  }
  const { history, storage, projectId, projectMeta, projectName, panelSizes, renderHost } = useAppStore.getState();
  if (!history || !projectId || !projectMeta) return;
  // UX-146: a save() would clear the journal the user has not decided about yet.
  if (isRecoveryPending(useAppStore.getState())) return;
  if (renames.has(projectId)) {
    scheduleAutosave();
    return;
  }
  // UX-145: nothing is written (and `updatedAt` stays) while storage already holds this document.
  if (storedJson.get(history) === history.document.json) {
    useAppStore.setState({ saveStatus: "saved" });
    return;
  }

  autosaveInFlight = true;
  let written!: () => void;
  autosaveWrites.set(projectId, new Promise<void>((resolve) => (written = resolve)));
  useAppStore.setState({ saveStatus: "saving" });
  try {
    // UX-124: best-effort -- a missing RenderHost/a rejected snapshot leaves
    // the project's existing thumbnail untouched rather than failing the save.
    // UX-145: rate-limited; in between, `projectMeta` keeps the last one.
    const thumbnailDue = Date.now() - (thumbnailTakenAt.get(projectId) ?? -Infinity) >= THUMBNAIL_MIN_INTERVAL_MS;
    const captured = thumbnailDue ? await tryCaptureThumbnail(renderHost) : undefined;
    // UX-149: the viewport may be showing another project by the time the capture resolves.
    const thumbnail = useAppStore.getState().history === history ? captured : undefined;
    if (thumbnail) thumbnailTakenAt.set(projectId, Date.now());
    // UX-141: serialized only now, because storage.save() clears the whole journal: an edit made
    // during the capture has to be in these bytes or it exists nowhere once they are written.
    const serialized = history.document.json;
    const result = save(history.document);
    const meta: ProjectMeta = {
      ...projectMeta,
      name: projectName,
      updatedAt: new Date().toISOString(),
      ...(thumbnail ? { thumbnail } : {})
    };
    // UX-144: nothing is awaited between serializing and starting this, so an edit is either in these
    // bytes or journaled after the save has cleared the journal.
    await writeRecord(projectId, () => storage.save(projectId, { meta, container: result.report.bytes as Uint8Array, sidecar: { panelSizes } }));

    storedJson.set(history, serialized);

    // UX-137: the project may have been deleted, or another one opened, during the awaits above.
    // A deleted one was just written back, so delete it again; either way, state that now describes
    // a different project must not receive this save's metadata.
    if (await deletions.get(projectId)) await storage.delete(projectId);
    if (useAppStore.getState().projectId !== projectId) {
      if (useAppStore.getState().projectManagerOpen) void useAppStore.getState().refreshProjects();
      return;
    }

    // A newer edit may have landed while `save()`/the thumbnail capture were
    // in flight (both `await`); `saveStatus` would already read "unsaved"
    // for it (dispatchCommand/undo/redo set that synchronously) -- only
    // overwrite it with "saved" when nothing has, so a genuinely newer edit
    // never gets misreported as consolidated a beat before it actually is
    // (the `finally` block below reschedules another run for it regardless).
    const afterSave = useAppStore.getState();
    useAppStore.setState({
      saveStatus: afterSave.saveStatus === "saving" ? "saved" : afterSave.saveStatus,
      projectMeta: meta,
      // SP-016: this save just cleared the journal -- the document's CURRENT
      // rev (which may already be ahead of what `result` above captured)
      // becomes the new baseline a fresh journal window is measured from;
      // any edit that raced the save above is still safe because it lives
      // in `history.document` and the reschedule below will fold it into
      // the NEXT full save regardless of the journal's own bookkeeping.
      journalSinceRev: afterSave.history ? afterSave.history.document.rev : afterSave.journalSinceRev
    });
    if (afterSave.projectManagerOpen) void useAppStore.getState().refreshProjects();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (useAppStore.getState().projectId === projectId) useAppStore.setState({ saveStatus: "unsaved" });
    useAppStore.getState().log("error", `Autosave failed: ${message}`);
    useAppStore.getState().pushToast(`Autosave failed: ${message}`);
    autosaveScheduler.retry();
  } finally {
    autosaveInFlight = false;
    autosaveWrites.delete(projectId);
    written();
    // No re-arm here: every edit schedules its own checkpoint (UX-145).
  }
}

/**
 * GTF-002: runs `@gltfi/gltf`'s `validateGltf21` over a freshly parsed container and writes every
 * finding to the Console (error findings as errors, the rest as warnings). Import is NEVER blocked by
 * findings: the studio opens what it can and says honestly what is wrong with it.
 */
function logGltf21Diagnostics(log: (level: ConsoleLine["level"], text: string) => void, parsed: Container, name: string): void {
  let diagnostics: ReturnType<typeof validateGltf21>;
  try {
    diagnostics = validateGltf21(parsed.json, parsed);
  } catch (error) {
    log("warn", `glTF 2.1 validation of "${name}" could not run: ${error instanceof Error ? error.message : String(error)}`);
    return;
  }
  for (const d of diagnostics) {
    log(d.severity === "error" ? "error" : "warn", `${d.code} ${d.pointer || "/"}: ${d.message}`);
  }
}

export const useAppStore = create<AppState>((set, get) => {
  /**
   * Installs `container` (+ `meta`) as the CURRENT project, replacing
   * whatever was open before -- the one reset every entry point (a fresh
   * import, opening a saved project, applying a crash-recovery replay)
   * shares, so they can't drift from each other. `options.parsed` lets a
   * caller that already parsed the container (e.g. `importGlb`, which must
   * validate before persisting anything) skip a redundant re-parse.
   * `options.recoveredPatches` (UX-125's "Recover") are replayed on top of
   * the parsed container's own `json` before the document is installed, and
   * mark the result dirty so `UX-123`'s own debounce consolidates it.
   * `options.sidecar` restores whatever `runAutosave` last wrote for this
   * project (currently just panel sizes, `sidecarPanelSizes` above).
   */
  function installProject(
    meta: ProjectMeta,
    container: Uint8Array,
    options: { parsed?: Container; sidecar?: unknown; recoveredPatches?: JsonPatchOp[]; externalFiles?: ExternalFileMap } = {}
  ): void {
    const parsed = options.parsed ?? parseContainer(container);
    const baseDocument = createDocument(parsed);
    const recoveredPatches = options.recoveredPatches ?? [];
    // UX-139: replayed as a command, not by swapping `json` in: `save()` only writes what is marked
    // dirty, so an unmarked replay saved the pre-recovery bytes and cleared the journal.
    const document: EditorDocument =
      recoveredPatches.length > 0
        ? applyCommand(baseDocument, { id: "recovery", label: "Recover unsaved changes", patches: recoveredPatches, inverse: [] })
        : baseDocument;
    const history = new HistoryStack(document);
    const restoredPanelSizes = sidecarPanelSizes(options.sidecar);
    // UX-145: a replayed recovery is the one install whose document storage does not hold yet.
    if (recoveredPatches.length === 0) storedJson.set(history, document.json);

    // UX-140: a pending checkpoint was scheduled for the document being replaced. Left to fire, it
    // would save the one installed here and clear its journal, unrecovered edits included.
    autosaveScheduler.cancel();

    set({
      projectId: meta.id,
      projectName: meta.name,
      projectMeta: meta,
      projectDirty: recoveredPatches.length > 0,
      saveStatus: recoveredPatches.length > 0 ? "unsaved" : "saved",
      history,
      document,
      journalSinceRev: document.rev,
      ...(restoredPanelSizes ? { panelSizes: { ...get().panelSizes, ...restoredPanelSizes } } : {}),
      canUndo: false,
      canRedo: false,
      selectedNodeIndex: null,
      selectedGraphNodeIndex: null,
      selectedGraphIndex: 0,
      selectedAudioGraphNodeIndex: null,
      hoveredNodeIndex: null,
      selectedAsset: null,
      playBlocked: null,
      dataPointer: "",
      collapsedNodes: new Set(),
      // A new/reopened project is an unrelated document -- any in-flight
      // Copilot thread/proposal/preview from the previous one no longer
      // applies, same as the pre-existing importGlb reset this replaces.
      copilotContextChips: [],
      copilotThread: [],
      copilotPrompt: "",
      tryInPlayController: null,
      tryInPlayEntryId: null,
      missingFilesDialog: null,
      recoveryOffer: null,
      externalFiles: options.externalFiles,
      externalFilesRev: get().externalFilesRev + 1
    });
    syncAgentProviderDocument(document);
    rememberLastProjectId(meta.id);
    if (recoveredPatches.length > 0) scheduleAutosave();
  }

  /**
   * UX-136: replacing or dropping the open document is refused while playing or paused (and while
   * Play is starting), the same way Undo is -- otherwise the running session outlives its document.
   */
  function refuseWhilePlaying(): boolean {
    const { playState, playStarting, pushToast } = get();
    if (playState === "stopped" && !playStarting) return false;
    pushToast("Document locked while playing — Stop to edit.");
    return true;
  }

  /** UX-106/UX-146: refuses an edit of the open document, with the reason as a toast. */
  function refuseIfEditLocked(): boolean {
    const message = editLockMessage(get());
    if (message === null) return false;
    get().pushToast(message);
    return true;
  }

  /** UX-146: what would freeze, replace in place or delete the project awaiting a recovery decision. */
  function refuseWhileRecoveryPending(): boolean {
    if (!isRecoveryPending(get())) return false;
    get().pushToast(RECOVERY_LOCK_MESSAGE);
    return true;
  }

  /** UX-136: a Copilot "Try in play" preview is not a document lock; end it (engine stopped, scene restored) before the document goes. */
  async function endTryInPlay(): Promise<void> {
    if (get().tryInPlayEntryId !== null) await get().stopTryInPlay();
  }

  return {
  storage: new IndexedDBStorage(),
  projectId: null,
  projectName: "Untitled Project",
  projectMeta: null,
  projectDirty: false,
  saveStatus: "saved",
  history: null,
  document: null,
  journalSinceRev: 0,
  projectManagerOpen: false,
  loadingStarter: null,
  projects: [],
  recoveryOffer: null,
  shareDialog: null,
  canUndo: false,
  canRedo: false,
  audioHost: undefined,

  playState: "stopped",
  playStarting: false,
  playBlocked: null,
  playEngine: "interpreter",
  playDebug: false,
  scriptBreakpoints: {},
  audioScriptBreakpoints: {},
  playDebugBreakpointCount: 0,
  renderHost: null,

  selectedNodeIndex: null,
  selectedGraphNodeIndex: null,
  selectedGraphIndex: 0,
  selectedAudioGraphNodeIndex: null,
  hoveredNodeIndex: null,
  gizmoMode: "translate",

  collapsedNodes: new Set(),
  showIndices: false,
  showUsageBadges: true,
  activeAssetTab: "meshes",
  selectedAsset: null,

  dataPointer: "",
  pointerPickerRequest: null,
  missingFilesDialog: null,
  externalFiles: undefined,
  externalFilesRev: 0,
  externalAssets: null,
  flashTarget: null,

  copilotContextChips: [],
  copilotThread: [],
  copilotPrompt: "",
  tryInPlayController: null,
  tryInPlayEntryId: null,
  frameRequest: null,
  graphNodeFocusRequest: null,
  scriptNodeFocusRequest: null,
  copilotComposerFocusSeq: 0,

  themeOverride: null,
  testIdOverlay: false,
  activeDockTab: "graph",
  activeRightTab: "inspector",
  historyDropdownOpen: false,
  panelSizes: {
    leftWidth: PANEL_BOUNDS.left.default,
    rightWidth: PANEL_BOUNDS.right.default,
    dockHeight: PANEL_BOUNDS.dock.default
  },

  consoleLines: [],
  toasts: [],

  registerAudioHost(host) {
    set({ audioHost: host });
  },

  setExternalAssets(report) {
    set({ externalAssets: report });
  },

  async openReferencedAsset(fileIndex) {
    const { document, externalFiles, audioFolderHandle, importGlb, importFiles, pushToast, log } = get();
    const file = (document?.json as { files?: Array<{ uri?: string; bufferView?: number; mimeType?: string; name?: string }> } | undefined)?.files?.[fileIndex];
    if (!document || !file) {
      pushToast(`No file reference #${fileIndex} in this document.`);
      return;
    }
    let bytes: Uint8Array | null = null;
    let name = file.name ?? `file-${fileIndex}`;
    if (file.uri !== undefined) {
      name = file.uri.split("/").pop() || name;
      const resolved = await resolveExternalFile(file.uri, externalFiles, audioFolderHandle);
      bytes = resolved ? new Uint8Array(resolved) : null;
    } else if (file.bufferView !== undefined) {
      const view = (document.json as { bufferViews?: Array<{ buffer: number; byteOffset?: number; byteLength: number }> }).bufferViews?.[file.bufferView];
      const buffer = view ? getBufferBytes(document.container, view.buffer) : undefined;
      if (view && buffer) bytes = buffer.slice(view.byteOffset ?? 0, (view.byteOffset ?? 0) + view.byteLength);
      name = `${name}.${file.mimeType === "model/gltf+json" ? "gltf" : "glb"}`;
    }
    if (!bytes) {
      pushToast(`"${name}" is not available: select it together with the asset or grant folder access.`);
      log("warn", `Open referenced asset: "${name}" could not be resolved.`);
      return;
    }
    if (file.mimeType === "model/gltf+json" || /\.gltf$/i.test(name)) {
      const text = new TextDecoder().decode(bytes);
      const siblings = [...(externalFiles ?? new Map()).entries()].map(([n, f]) => ({
        name: n,
        text: async () => new TextDecoder().decode(await f.arrayBuffer()),
        arrayBuffer: () => f.arrayBuffer()
      }));
      await importFiles([{ name, text: async () => text, arrayBuffer: async () => bytes!.buffer.slice(bytes!.byteOffset, bytes!.byteOffset + bytes!.byteLength) as ArrayBuffer }, ...siblings]);
    } else {
      await importGlb({ name, bytes }, { externalFiles });
    }
  },

  addExternalFiles(files) {
    const next: ExternalFileMap = new Map(get().externalFiles ?? []);
    for (const file of files) next.set(file.name, file);
    set({ externalFiles: next, externalFilesRev: get().externalFilesRev + 1 });
  },

  grantAudioFolder(dirHandle) {
    set({ audioFolderHandle: dirHandle, externalFilesRev: get().externalFilesRev + 1 });
    const { history, audioHost } = get();
    if (history && audioHost) {
      const binary = extractBinaryChunk(history.document.container);
      void audioHost.loadEmitters({ json: history.document.json, binary });
    }
  },

  async importGlb(file, importOptions) {
    const { storage, log, pushToast } = get();
    if (refuseWhilePlaying()) return;
    try {
      // Validate BEFORE persisting anything -- a parse failure must leave
      // storage untouched (no phantom empty project), same guarantee the
      // pre-existing code had.
      const parsed = parseContainer(file.bytes);

      const now = new Date().toISOString();
      const name = file.name.replace(/\.(glb|gltf)$/i, "");
      const meta: ProjectMeta = await storage.create({ name, createdAt: now, updatedAt: now });
      await storage.save(meta.id, { meta, container: file.bytes, sidecar: null });

      await endTryInPlay();
      // Play may have started while the writes above were in flight; the new project stays saved, unopened.
      if (refuseWhilePlaying()) return;
      installProject(meta, file.bytes, { parsed, externalFiles: importOptions?.externalFiles });
      log("info", `Imported "${file.name}" (${file.bytes.byteLength.toLocaleString()} bytes).`);
      logGltf21Diagnostics(log, parsed, file.name);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      log("error", `Import failed: ${message}`);
      pushToast(`Import failed: ${message}`);
    }
  },

  async importFiles(files) {
    if (refuseWhilePlaying()) return;
    const { importGlb, log, pushToast } = get();
    if (files.length === 0) return;
    // A brand-new pick/drop attempt supersedes any still-open missing-files
    // dialog from a previous one (the dialog's own Cancel/close-x already
    // covers the explicit case; this covers "tried again without closing
    // it first").
    set({ missingFilesDialog: null });

    const gltfFile = files.find((f) => /\.gltf$/i.test(f.name));
    if (!gltfFile) {
      // No .gltf among the selection: a single-file .glb (or any other
      // single file) import, same behavior as before multi-select existed.
      // If several non-.gltf files were somehow selected together, the
      // first .glb (or otherwise just the first file) wins — there's no
      // multi-file shape to resolve without a .gltf driving it.
      const file = files.find((f) => /\.glb$/i.test(f.name)) ?? files[0];
      const bytes = new Uint8Array(await file.arrayBuffer());
      // GTF-006: the OTHER selected files are kept as the document's external-asset siblings.
      const siblings: ExternalFileMap = new Map(files.filter((f) => f !== file).map((f) => [f.name, f]));
      await importGlb({ name: file.name, bytes }, { externalFiles: siblings });
      return;
    }

    let gltfJson: unknown;
    try {
      gltfJson = JSON.parse(await gltfFile.text());
    } catch {
      log("error", `Import failed: "${gltfFile.name}" is not valid JSON.`);
      pushToast(`Import failed: "${gltfFile.name}" is not valid JSON.`);
      return;
    }

    const fileMap: PackFileMap = new Map(files.map((f) => [f.name, f]));
    const result = await packMultiFileGltf(gltfJson, fileMap);
    if (!result.ok) {
      const list = result.missing.join(", ");
      log("error", `Import failed: missing external file(s) referenced by "${gltfFile.name}": ${list}`);
      pushToast(`Import failed: select ${list} together with ${gltfFile.name}.`);
      // UX-117: alongside the UX-116 toast (kept verbatim -- still the only
      // signal in a non-visual/screen-reader context), open the
      // missing-files dialog so a Chromium user has a one-click way forward
      // (grant folder access) instead of having to re-pick everything by
      // hand. `otherFiles` excludes the .gltf itself -- `gltfFile` is kept
      // separately since `grantFolderAndRetryImport` re-reads its JSON.
      const otherFiles: PackFileMap = new Map(fileMap);
      otherFiles.delete(gltfFile.name);
      set({ missingFilesDialog: { gltfFile, otherFiles, missing: result.missing, resolving: false } });
      return;
    }

    for (const warning of result.warnings) log("warn", warning);
    // GTF-006: every OTHER selected file stays resolvable for `files[].uri` external assets.
    const siblings: ExternalFileMap = new Map(fileMap);
    siblings.delete(gltfFile.name);
    await importGlb({ name: gltfFile.name, bytes: result.bytes }, { externalFiles: siblings });
  },

  closeMissingFilesDialog() {
    set({ missingFilesDialog: null });
  },

  async grantFolderAndRetryImport(dirHandle) {
    const { missingFilesDialog, importGlb, pushToast, log } = get();
    if (!missingFilesDialog || refuseWhilePlaying()) return;
    set({ missingFilesDialog: { ...missingFilesDialog, resolving: true } });

    const { resolved, missing } = await resolveUrisFromDirectory(dirHandle, missingFilesDialog.missing);
    if (missing.length > 0) {
      // Granted the wrong folder, or an incomplete one -- update the list in
      // place (never silently drop the ones that WERE found) and keep the
      // dialog open rather than failing the whole attempt outright.
      const list = missing.join(", ");
      pushToast(`Still missing after folder access: ${list}.`);
      set((state) =>
        state.missingFilesDialog
          ? { missingFilesDialog: { ...state.missingFilesDialog, missing, resolving: false } }
          : {}
      );
      return;
    }

    const mergedFileMap: PackFileMap = new Map([...missingFilesDialog.otherFiles, ...resolved]);
    let gltfJson: unknown;
    try {
      gltfJson = JSON.parse(await missingFilesDialog.gltfFile.text());
    } catch {
      log("error", `Import failed: "${missingFilesDialog.gltfFile.name}" is not valid JSON.`);
      pushToast(`Import failed: "${missingFilesDialog.gltfFile.name}" is not valid JSON.`);
      set({ missingFilesDialog: null });
      return;
    }

    const result = await packMultiFileGltf(gltfJson, mergedFileMap);
    if (!result.ok) {
      // Shouldn't normally happen (every name `resolveUrisFromDirectory`
      // reported resolved should satisfy `packMultiFileGltf` too), but
      // handled the same way as the initial failure rather than assumed
      // impossible.
      const list = result.missing.join(", ");
      pushToast(`Import failed: select ${list} together with ${missingFilesDialog.gltfFile.name}.`);
      set((state) =>
        state.missingFilesDialog
          ? { missingFilesDialog: { ...state.missingFilesDialog, missing: result.missing, resolving: false } }
          : {}
      );
      return;
    }

    set({ audioFolderHandle: dirHandle });
    await importGlb({ name: missingFilesDialog.gltfFile.name, bytes: result.bytes }, { externalFiles: mergedFileMap });
  },

  dispatchCommand(command) {
    if (refuseWhileRecoveryPending()) return;
    const { history, storage, projectId, journalSinceRev, log, pushToast, playState } = get();
    if (!history || !projectId) return;
    // DOC-031/DOC-037: UI command dispatch must prevent commands from
    // reaching `applyCommand` while play is running, upstream of
    // `HistoryStack.push`'s own `DocumentFrozenError` throw — this is that
    // pre-check, not just a try/catch backstop.
    if (playState !== "stopped") {
      pushToast("Document locked while playing — Stop to edit.");
      log("warn", "Command rejected: EditorDocument is frozen during play mode (DOC-031).");
      return;
    }
    try {
      history.push(command);
    } catch (err) {
      if (err instanceof DocumentFrozenError) {
        pushToast("Document locked while playing — Stop to edit.");
        return;
      }
      throw err; // anything else is a real bug, don't swallow it
    }
    set({ document: history.document, projectDirty: true, saveStatus: "unsaved", canUndo: history.canUndo(), canRedo: history.canRedo() });
    syncAgentProviderDocument(history.document);
    // SP-004/SP-014: autosave journal wiring — every applied command's
    // forward patches are appended to the project's journal so a crash
    // mid-session can replay back to the same state (SP-015).
    appendToJournal(storage, projectId, journalSinceRev, command.patches);
    // UX-123: also schedules the debounced full-checkpoint save (a separate
    // concern from the immediate journal append above — this one eventually
    // consolidates the container/sidecar and clears the journal, SP-016).
    scheduleAutosave();
  },

  undo() {
    const { history, storage, projectId, journalSinceRev, playState, pushToast } = get();
    if (!history || !history.canUndo() || refuseWhileRecoveryPending()) return;
    if (playState !== "stopped") {
      pushToast("Document locked while playing — Stop to edit.");
      return;
    }
    let patches: JsonPatchOp[];
    try {
      patches = history.undo();
    } catch (err) {
      if (err instanceof DocumentFrozenError) {
        pushToast("Document locked while playing — Stop to edit.");
        return;
      }
      throw err;
    }
    set({ document: history.document, projectDirty: true, saveStatus: "unsaved", canUndo: history.canUndo(), canRedo: history.canRedo() });
    syncAgentProviderDocument(history.document);
    // Task #36 (closes the previously-documented SP-004 journal gap): undo
    // is an edit too (it changes `history.document`) — appended to the
    // journal the SAME way dispatchCommand appends a pushed command's
    // `patches`, using `history.undo()`'s own return value (DOC-013/DOC-040:
    // the inverse patches it just applied), not a separately recomputed
    // diff. Without this, a crash strictly between an undo and the next
    // debounced checkpoint (below) recovered to the PRE-undo state, since
    // `loadJournal` replay (SP-015) only ever saw forward commands.
    if (projectId) appendToJournal(storage, projectId, journalSinceRev, patches);
    scheduleAutosave();
  },

  redo() {
    const { history, storage, projectId, journalSinceRev, playState, pushToast } = get();
    if (!history || !history.canRedo() || refuseWhileRecoveryPending()) return;
    if (playState !== "stopped") {
      pushToast("Document locked while playing — Stop to edit.");
      return;
    }
    let patches: JsonPatchOp[];
    try {
      patches = history.redo();
    } catch (err) {
      if (err instanceof DocumentFrozenError) {
        pushToast("Document locked while playing — Stop to edit.");
        return;
      }
      throw err;
    }
    set({ document: history.document, projectDirty: true, saveStatus: "unsaved", canUndo: history.canUndo(), canRedo: history.canRedo() });
    syncAgentProviderDocument(history.document);
    // Task #36: same journal-gap fix as undo() above, redo side.
    if (projectId) appendToJournal(storage, projectId, journalSinceRev, patches);
    scheduleAutosave(); // see undo()'s own note on the journal-gap fix
  },

  historyEntries() {
    // DOC-039: HistoryStack.entries()/currentIndex() are real as of the M2
    // viewport-integration PR (gizmo commits, SceneEdit.setTransform, are
    // the first UI path that pushes a Command — UX-206's scene-tree
    // add-menu remains a stub deferred to M8's structural scene editing).
    const { history } = get();
    if (!history) return [];
    const current = history.currentIndex();
    return history.entries().map((entry) => ({ ...entry, isCurrent: entry.index === current }));
  },

  registerRenderHost(host) {
    set({ renderHost: host });
  },

  setPlayEngine(engine) {
    if (get().playState !== "stopped") return;
    set({ playEngine: engine });
  },

  setPlayDebug(debug) {
    if (get().playState !== "stopped") return;
    set({ playDebug: debug });
  },

  toggleScriptBreakpoint(graphIndex, line) {
    let added = false;
    set((state) => {
      const current = state.scriptBreakpoints[graphIndex] ?? [];
      added = !current.includes(line);
      const next = added ? [...current, line].sort((a, b) => a - b) : current.filter((l) => l !== line);
      return { scriptBreakpoints: { ...state.scriptBreakpoints, [graphIndex]: next } };
    });
    // Mid-play discoverability (see `midPlayBreakpointToastText`'s own doc
    // comment): only for an ADDED breakpoint (removing one needs no "won't
    // apply this session" messaging) on PLAY_GRAPH_INDEX specifically (the
    // only graph a running session can ever hit) while a session is
    // actually playing/paused (toggling before/after Play, or on any other
    // graph index, is covered by startPlay()'s own pre-session toast
    // instead, or never matters to Play at all).
    if (added && graphIndex === PLAY_GRAPH_INDEX && get().playState !== "stopped") {
      const { playEngine, playDebug, pushToast } = get();
      pushToast(midPlayBreakpointToastText(playEngine, playDebug));
    }
  },

  setScriptBreakpoint(graphIndex, line) {
    let added = false;
    set((state) => {
      const current = state.scriptBreakpoints[graphIndex] ?? [];
      if (current.includes(line)) return state;
      added = true;
      return { scriptBreakpoints: { ...state.scriptBreakpoints, [graphIndex]: [...current, line].sort((a, b) => a - b) } };
    });
    // Same mid-play discoverability as `toggleScriptBreakpoint` above (this
    // is "Break here"'s own setter, `breakHereOnNode` below — an equally
    // real way to add a breakpoint while a session is already running).
    if (added && graphIndex === PLAY_GRAPH_INDEX && get().playState !== "stopped") {
      const { playEngine, playDebug, pushToast } = get();
      pushToast(midPlayBreakpointToastText(playEngine, playDebug));
    }
  },

  breakHereOnNode(nodeIndex) {
    const { history, selectedGraphIndex, setScriptBreakpoint, log } = get();
    if (!history) return;
    const graph = getIn(history.document.json, ["extensions", "KHR_interactivity", "graphs", selectedGraphIndex]) as IrGraph | undefined;
    if (!graph) return;
    const view = buildBreakpointEmitView(graph, selectedGraphIndex);
    const line = resolveBreakpointLine(graph, view, nodeIndex);
    if (line === null) {
      log("warn", `Break here: no corresponding script line found for node ${nodeIndex} in graph ${selectedGraphIndex}.`);
      return;
    }
    setScriptBreakpoint(selectedGraphIndex, line);
  },

  toggleAudioScriptBreakpoint(graphIndex, line) {
    set((state) => {
      const current = state.audioScriptBreakpoints[graphIndex] ?? [];
      const next = current.includes(line) ? current.filter((l) => l !== line) : [...current, line].sort((a, b) => a - b);
      return { audioScriptBreakpoints: { ...state.audioScriptBreakpoints, [graphIndex]: next } };
    });
  },

  async startPlay() {
    // UX-146: Play freezes the document and Stop unfreezes it, which would lift the recovery lock.
    if (refuseWhileRecoveryPending()) return;
    const { renderHost, history, document, playEngine, playDebug, pushToast, log, scriptBreakpoints, audioHost } = get();
    // `playStarting` (not just `playState !== "stopped"`) is the re-entrancy
    // guard: `playState` itself doesn't flip to "playing" until AFTER the
    // `await controller.start(...)` below resolves, so without this a second
    // overlapping call (a fast double-click, or any other trigger racing
    // this one) would read the SAME "stopped" value and build a SECOND
    // engine host before the first call's promise settles. The loser of that
    // race then never gets assigned to `activePlayController` — nothing ever
    // calls pause()/stop() on it again, so its own rAF tick loop runs
    // forever, invisibly fighting the tracked engine over the same
    // renderHost (found via a real double-click repro against the R4 Racer
    // starter's compiled engine — its multi-hundred-node build time is long
    // enough to make the race trivial to hit; this is set+checked
    // synchronously, before any `await`, so two calls arriving in the same
    // microtask can't both slip through).
    if (!renderHost || !history || !document || get().playState !== "stopped" || get().playStarting) return;
    set({ playStarting: true, playBlocked: null });

    // UX-131/AH-001: the Play button's own click IS the user gesture — arm
    // (create-or-resume) the audio host's AudioContext right here, still
    // perfectly synchronous with that click (no `await` has happened yet in
    // this function, and `TopBar.tsx`'s onClick calls `startPlay()` directly,
    // not from inside some other already-async callback), so the browser's
    // autoplay-gesture check sees a real activation on the call stack.
    // `WebAudioHost.init()` is idempotent either way it's entered here: a
    // fresh host constructs+resumes a brand-new `AudioContext`; a host an
    // earlier Audition gesture already armed just re-resumes if somehow
    // suspended. Armed UNCONDITIONALLY, not just when the current document
    // happens to declare `KHR_audio_emitter` — a running-but-silent
    // AudioContext costs nothing, whereas cheaply detecting "this document
    // has audio" would still miss a KHR_interactivity-driven edit that adds
    // an emitter mid-session, and would need to be re-checked on every such
    // edit. `void`: init()'s promise resolving is not on `startPlay()`'s own
    // critical path — the engine below starts ticking regardless of whether
    // the AudioContext has finished (re)running by the time it does; a
    // trigger pointer fired before that resolves is exactly AH-003's
    // suspended-trigger diagnostic's job to catch instead of going silent.
    void audioHost?.init();

    try {
      // D2 (specs/ux-debugger.md UX-1505's discoverability item): only ever
      // graph 0's breakpoints (PLAY_GRAPH_INDEX — `@gltf-studio/play` only ever
      // resolves `graphs[0]`) can be hit by a play session, regardless of which
      // graph the Script tab currently shows.
      const breakpointLines = scriptBreakpoints[PLAY_GRAPH_INDEX] ?? [];
      if (breakpointLines.length > 0) {
        if (playEngine === "interpreter") {
          pushToast(`${breakpointLines.length} breakpoint${breakpointLines.length === 1 ? "" : "s"} set — switch to the compiled engine with Debug enabled to hit ${breakpointLines.length === 1 ? "it" : "them"}.`);
        } else if (!playDebug) {
          pushToast(`${breakpointLines.length} breakpoint${breakpointLines.length === 1 ? "" : "s"} set — enable Debug to hit ${breakpointLines.length === 1 ? "it" : "them"}.`);
        }
      }

      const controller = createPlayController({
        renderHost,
        getAudioHost: () => get().audioHost,
        getDocumentJson: () => get().document!.json,
        getBinary: () => {
          const container = get().document!.container;
          return container.kind === "glb" ? container.binaryChunk : undefined;
        }
      });

      activePlayDiagnosticsUnsub = controller.onDiagnostic((d) => {
        log(d.kind === "engine-error" ? "error" : "warn", `[play/${d.kind}]${d.pointer ? ` ${d.pointer}` : ""}: ${d.message}`);
      });

      try {
        // PC-009/PC-010/UX-1500: `debug`/`debugBreakpointLines` are only
        // meaningful for the compiled engine — gated here too (defense in
        // depth alongside the toggle's own
        // disabled-while-interpreter UI state, UX-1500) so a stale `playDebug`
        // checked value left over from a prior compiled session can never
        // silently activate under the interpreter engine.
        const isDebugSession = playEngine === "compiled" && playDebug;
        await controller.start({ engine: playEngine, debug: isDebugSession, debugBreakpointLines: isDebugSession ? breakpointLines : undefined });
      } catch (err) {
        activePlayDiagnosticsUnsub?.();
        activePlayDiagnosticsUnsub = null;
        if (isInteractivityValidationError(err)) {
          // UX-132/PC-012: a spec-invalid graph is refused (spec "Validation"), not crashed on and not
          // silently ignored -- the diagnostics go to the Console AND an on-screen panel with node jumps.
          const blocked = toPlayBlockedInfo(err);
          log("error", `[play/validation] Play refused: the ${err.scope === "extension" ? "KHR_interactivity extension" : "graph"} is invalid (${blocked.diagnostics.length} error${blocked.diagnostics.length === 1 ? "" : "s"}).`);
          for (const d of blocked.diagnostics) {
            log("error", `[play/validation] ${d.code}${d.nodeIndex !== undefined ? ` (node ${d.nodeIndex})` : ""}${d.path ? ` ${d.path}` : ""}: ${d.message}`);
          }
          set({ playBlocked: blocked });
          pushToast(`Play blocked: the behavior graph is not valid KHR_interactivity (${blocked.diagnostics.length} error${blocked.diagnostics.length === 1 ? "" : "s"}) — see the diagnostics panel.`);
          return;
        }
        log("error", `[play/start] ${err instanceof Error ? err.message : String(err)}`);
        pushToast(`Play failed to start: ${err instanceof Error ? err.message : String(err)}`);
        return;
      }

      // GTF-062: asset-aware pointer pass (GV170 gated 2.1 pointer below minVersion 2.1, GV171/GV172) - warnings only, never blocking.
      for (const w of collectPointerWarnings(get().document!.json)) {
        log(w.severity === "error" ? "error" : "warn", `[play/validation] ${w.code}${w.nodeIndex !== undefined ? ` (node ${w.nodeIndex})` : ""}${w.path ? ` ${w.path}` : ""}: ${w.message}`);
      }

      activePlayController = controller;
      history.freeze(); // DOC-031/DOC-045
      set({
        playState: "playing",
        document: history.document,
        selectedNodeIndex: null,
        hoveredNodeIndex: null,
        playDebugBreakpointCount: playEngine === "compiled" && playDebug ? breakpointLines.length : 0
      });
      syncAgentProviderDocument(history.document);
    } finally {
      set({ playStarting: false });
    }
  },

  dismissPlayBlocked() {
    set({ playBlocked: null });
  },

  jumpPlayBlockedToGraphNode(graphIndex, nodeIndex) {
    const { selectedGraphIndex, setActiveDockTab, setSelectedGraphIndex, selectGraphNode, requestGraphNodeFocus } = get();
    setActiveDockTab("graph");
    if (graphIndex !== selectedGraphIndex) setSelectedGraphIndex(graphIndex);
    selectGraphNode(nodeIndex);
    requestGraphNodeFocus(nodeIndex);
  },

  pausePlay() {
    if (get().playState !== "playing") return;
    activePlayController?.pause();
    set({ playState: "paused" });
  },

  resumePlay() {
    if (get().playState !== "paused") return;
    activePlayController?.resume();
    set({ playState: "playing" });
  },

  tickOncePlay() {
    activePlayController?.tickOnce();
  },

  async stopPlay() {
    const { history, log } = get();
    if (!activePlayController || !history) return;
    // try/finally: `PlayControllerImpl.stop()` already tears down its OWN
    // rAF loop and engine reference synchronously before awaiting the
    // renderHost restore (so a rejected restore can never leave the ENGINE
    // itself orphaned/ticking) — but this store-level cleanup used to run
    // only after that same await, unguarded. If `renderHost.loadScene()`
    // ever rejects (a malformed captured document, a transient asset-load
    // failure, ...), `stopPlay()` would throw right here and skip
    // everything below: `activePlayController` would stay non-null,
    // `history` would stay frozen, and `playState` would stay stuck at
    // "playing"/"paused" forever — Stop would look exactly like it "didn't
    // work" even though the underlying engine had, in fact, already
    // stopped. finally guarantees the store always reaches "stopped" and
    // always releases the frozen history, regardless of restore outcome.
    try {
      await activePlayController.stop();
    } catch (err) {
      log("error", `Stop: restoring the pre-play scene failed (play itself has still stopped): ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      activePlayDiagnosticsUnsub?.();
      activePlayDiagnosticsUnsub = null;
      activePlayController = null;
      history.unfreeze();
      // Clear selection/hover on stop, mirroring startPlay()'s own reset: a selection made via the
      // scene tree DURING play (allowed — it's not itself an edit, UX-113) is not a deliberate
      // post-play editing choice, and resurrecting it here would otherwise let the viewport's gizmo
      // silently reattach to that node the instant play ends (the gizmo-attach effect only checks
      // `selectedNodeIndex`/`playState`, not how old the selection is) — right where `stop()`'s own
      // `renderHost.loadScene()` restore (PC-007) just re-rendered that same node at its restored,
      // on-screen position. A real pointer click landing there (e.g. a test or user re-confirming the
      // restore by clicking the node again) can then be swallowed by TransformControls' own hit-testing
      // as a spurious micro-drag, pushing an unwanted no-op SceneEdit.setTransform onto history instead
      // of reaching the editor's own click-to-select handling.
      set({ playState: "stopped", document: history.document, selectedNodeIndex: null, hoveredNodeIndex: null, playDebugBreakpointCount: 0 });
      syncAgentProviderDocument(history.document);
    }
  },

  selectNode(index) {
    set({ selectedNodeIndex: index, selectedAsset: null });
    if (index !== null) {
      // UX-202/UX-805: passive update — does not force-switch the dock tab.
      get().navigateData(`/nodes/${index}`);
    }
  },

  /**
   * specs/ux-scene-tree.md UX-214 (DOC-048): deletes `nodeIndex` and its
   * entire descendant subtree as one undoable `SceneEdit.removeNode`
   * command, then moves selection to the node's former parent — or clears
   * it when the deleted node was a scene-root — per UX-214's
   * "selection-after-delete" policy. `dispatchCommand` already carries the
   * play-mode freeze guard (rejects + toasts while playing, DOC-031); this
   * shares it rather than duplicating the check. Shared by the scene-tree
   * context menu's "Delete" action and the app-level Delete/Backspace
   * keyboard shortcut (`App.tsx`).
   */
  deleteNode(nodeIndex) {
    if (refuseIfEditLocked()) return;
    const { history, dispatchCommand, selectNode } = get();
    if (!history) return;
    const { command, parentIndex } = SceneEdit.removeNode(history.document, nodeIndex);
    dispatchCommand(command);
    selectNode(parentIndex);
  },

  reparentNode(nodeIndex, newParentIndex, insertIndex) {
    const { history, dispatchCommand, pushToast } = get();
    if (!history) return;
    let command: Command;
    try {
      command = SceneEdit.reparentNode(history.document, nodeIndex, newParentIndex, insertIndex);
    } catch (err) {
      if (err instanceof CycleReparentError) {
        pushToast("Can't move a node into itself or one of its own children.");
        return;
      }
      throw err; // anything else is a real bug, don't swallow it
    }
    dispatchCommand(command);
  },

  duplicateNode(nodeIndex) {
    if (refuseIfEditLocked()) return;
    const { history, dispatchCommand, selectNode } = get();
    if (!history) return;
    const { command, index } = SceneEdit.duplicateNode(history.document, nodeIndex);
    dispatchCommand(command);
    selectNode(index); // UX-202/UX-216: the new copy is auto-selected.
  },

  selectGraphNode(index) {
    set({ selectedGraphNodeIndex: index });
  },

  setSelectedGraphIndex(index) {
    set({ selectedGraphIndex: index, selectedGraphNodeIndex: null });
  },

  selectAudioGraphNode(index) {
    set({ selectedAudioGraphNodeIndex: index });
  },

  jumpAudioScriptNodeToGraph(nodeIndex) {
    const { setActiveDockTab, selectAudioGraphNode } = get();
    setActiveDockTab("audio-graph");
    selectAudioGraphNode(nodeIndex);
  },

  requestGraphNodeFocus(nodeIndex) {
    set((state) => ({ graphNodeFocusRequest: { nodeIndex, seq: (state.graphNodeFocusRequest?.seq ?? 0) + 1 } }));
  },

  requestScriptNodeFocus(request) {
    set((state) => ({ scriptNodeFocusRequest: { ...request, seq: (state.scriptNodeFocusRequest?.seq ?? 0) + 1 } }));
  },

  jumpUsageRefToGraph(ref) {
    const { selectedGraphIndex, setActiveDockTab, setSelectedGraphIndex, selectGraphNode, requestGraphNodeFocus } = get();
    setActiveDockTab("graph");
    if (ref.graphIndex !== selectedGraphIndex) setSelectedGraphIndex(ref.graphIndex);
    selectGraphNode(ref.graphNodeIndex);
    requestGraphNodeFocus(ref.graphNodeIndex);
  },

  jumpUsageRefToScript(ref) {
    const { history, selectedGraphIndex, setActiveDockTab, setSelectedGraphIndex, selectGraphNode, requestScriptNodeFocus } = get();
    setActiveDockTab("script");
    if (ref.graphIndex !== selectedGraphIndex) setSelectedGraphIndex(ref.graphIndex);
    // specs/ux-script.md UX-712 already flashes the corresponding identifier
    // purely off this same `selectedGraphNodeIndex` field for handler/proc/
    // stateSlot-kind nodes — but a `kind: "pointer"` ref (pointer/set|
    // interpolate) carries no such identifier at all (cross-highlight.ts's
    // header comment), so its literal pointer path text is threaded through
    // as an explicit fallback needle, plus a cheap best-effort "which
    // handler does this trace back to" hint (`findEnclosingHandlerRoot`) for
    // disambiguating multiple identical-path occurrences in the same graph.
    selectGraphNode(ref.graphNodeIndex);
    let pointerPath: string | null = null;
    let enclosingHandlerNodeIndex: number | null = null;
    if (ref.kind === "pointer" && history) {
      pointerPath = ref.pathText;
      const graph = getIn(history.document.json, ["extensions", "KHR_interactivity", "graphs", ref.graphIndex]) as UsageInteractivityGraph | undefined;
      if (graph) enclosingHandlerNodeIndex = findEnclosingHandlerRoot(graph, ref.graphNodeIndex);
    }
    requestScriptNodeFocus({ graphIndex: ref.graphIndex, nodeIndex: ref.graphNodeIndex, pointerPath, enclosingHandlerNodeIndex });
  },

  referenceHighlightSceneNodeIndex() {
    const { history, selectedGraphIndex, selectedGraphNodeIndex } = get();
    if (!history || selectedGraphNodeIndex === null) return null;
    const json = history.document.json;
    const graph = getIn(json, ["extensions", "KHR_interactivity", "graphs", selectedGraphIndex]) as
      | { declarations?: Array<{ op: string }>; nodes?: UsageGraphNode[] }
      | undefined;
    const node = graph?.nodes?.[selectedGraphNodeIndex];
    const op = node ? graph?.declarations?.[node.declaration]?.op : undefined;
    if (!node || !op) return null;
    return graphNodeSceneRef(op, node, json as UsageDocJson);
  },

  revealSceneNodeInViewport(nodeIndex) {
    const { history, requestFrame, pushToast } = get();
    const json = history?.document.json as { nodes?: Array<{ name?: string }> } | undefined;
    const label = json?.nodes?.[nodeIndex]?.name ?? `Node #${nodeIndex}`;
    requestFrame(nodeIndex);
    pushToast(`Framed ${label} in viewport`);
  },

  jumpScriptPointerToScene(pointerPath, graphIndex) {
    const { history, selectedGraphIndex, setSelectedGraphIndex, selectGraphNode, selectNode, referenceHighlightSceneNodeIndex, pushToast } = get();
    if (!history) return;
    const graph = getIn(history.document.json, ["extensions", "KHR_interactivity", "graphs", graphIndex]) as UsageInteractivityGraph | undefined;
    const graphNodeIndex = graph ? findGraphNodeIndexForPointer(graph, pointerPath) : null;
    if (graphNodeIndex === null || graphNodeIndex === undefined) {
      pushToast(`No graph node found for "${pointerPath}".`);
      return;
    }
    if (graphIndex !== selectedGraphIndex) setSelectedGraphIndex(graphIndex);
    selectGraphNode(graphNodeIndex); // UX-1110: drives the amber reference highlight, when this resolves to a scene node.
    const sceneNodeIndex = referenceHighlightSceneNodeIndex();
    if (sceneNodeIndex !== null) {
      selectNode(sceneNodeIndex); // Real (blue) selection + Inspector, on top of the amber highlight above.
      return;
    }
    // UX-1115/UX-1119: a /materials/{M} or /meshes/{M} pointer has no scene
    // node to select — falls back to the Asset Browser row instead, WITHOUT
    // `selectAsset`'s own dock-tab-switching side effect (unlike a
    // deliberate "inspect this" action, this jump's whole point is staying
    // inside the Script tab while the tree/asset-browser update around it).
    const materialMatch = /^\/materials\/(\d+)(?:\/|$)/.exec(pointerPath);
    const meshMatch = /^\/meshes\/(\d+)(?:\/|$)/.exec(pointerPath);
    if (materialMatch) set({ selectedAsset: { tab: "materials", index: Number(materialMatch[1]) }, activeAssetTab: "materials" });
    else if (meshMatch) set({ selectedAsset: { tab: "meshes", index: Number(meshMatch[1]) }, activeAssetTab: "meshes" });
  },

  setHover(index) {
    set({ hoveredNodeIndex: index });
  },

  setGizmoMode(mode) {
    set({ gizmoMode: mode });
  },

  toggleCollapsed(nodeIndex) {
    set((state) => {
      const next = new Set(state.collapsedNodes);
      if (next.has(nodeIndex)) next.delete(nodeIndex);
      else next.add(nodeIndex);
      return { collapsedNodes: next };
    });
  },

  toggleShowIndices() {
    set((state) => ({ showIndices: !state.showIndices }));
  },

  toggleShowUsageBadges() {
    set((state) => ({ showUsageBadges: !state.showUsageBadges }));
  },

  setActiveAssetTab(tab) {
    set({ activeAssetTab: tab });
  },

  selectAsset(tab, index, containerPointer) {
    // UX-211/UX-806: a deliberate "inspect this" action — force-switches the dock to Data.
    set({ selectedAsset: { tab, index }, activeAssetTab: tab, activeDockTab: "data", dataPointer: containerPointer });
  },

  navigateData(pointer) {
    set({ dataPointer: pointer });
  },

  jumpToDataFromGraph(pointer) {
    // UX-509/UX-806: a deliberate "inspect this" action, unlike navigateData's passive update.
    set({ dataPointer: pointer, activeDockTab: "data" });
  },

  openPointerPicker(info) {
    set({ pointerPickerRequest: { graphIndex: get().selectedGraphIndex, ...info } });
  },

  closePointerPicker() {
    set({ pointerPickerRequest: null });
  },

  confirmPointerPicker(path, signature) {
    if (refuseIfEditLocked()) return;
    const { history, dispatchCommand, pointerPickerRequest, pushToast } = get();
    if (!history || !pointerPickerRequest) return;
    // pointer/interpolate only accepts float-family types (GV159); the dialog disables other properties, this is the backstop.
    const target = getIn(history.document.json, ["extensions", "KHR_interactivity", "graphs", pointerPickerRequest.graphIndex]) as
      | { declarations?: Array<{ op: string }>; nodes?: Array<{ declaration: number }> }
      | undefined;
    const targetNode = target?.nodes?.[pointerPickerRequest.nodeIndex];
    if (targetNode && target?.declarations?.[targetNode.declaration]?.op === "pointer/interpolate" && !isInterpolatableType(signature)) {
      pushToast(NOT_INTERPOLATABLE_REASON);
      return;
    }
    const command = setPointerConfig(history.document, pointerPickerRequest.graphIndex, pointerPickerRequest.nodeIndex, path, signature as Parameters<typeof setPointerConfig>[4]);
    dispatchCommand(command);
    set({ pointerPickerRequest: null });
    pushToast(`Pointer set: ${path}`);
  },

  selectMaterialContext(materialIndex) {
    set({ activeAssetTab: "materials" });
    get().triggerFlash({ kind: "asset-row", tab: "materials", index: materialIndex });
  },

  triggerFlash(target) {
    set({ flashTarget: target });
    setTimeout(() => {
      // Only clear if nothing newer has replaced it in the meantime.
      set((state) => (state.flashTarget === target ? { flashTarget: null } : {}));
    }, 900);
  },

  copyPointerPath(path) {
    try {
      void navigator.clipboard?.writeText(path);
    } catch {
      // Clipboard unavailable (permissions/insecure context) — still toast;
      // the toast is the user-visible confirmation either way.
    }
    get().pushToast(`Copied ${path}`);
  },

  addPointerGraphNode(kind, pointerPath, signature) {
    if (refuseIfEditLocked()) return;
    const { history, dispatchCommand, setActiveDockTab, pushToast } = get();
    if (!history) return;
    const addCmd = GraphEdit.addPointerNode(history.document, 0, kind, pointerPath, signature);
    // Neutral defaults (value = current property value, interpolate: duration/p1/p2) so Play accepts the node as-is.
    const docAfterAdd: EditorDocument = { ...history.document, json: applyPatches(history.document.json, addCmd.patches) };
    const addedIndex = ((getIn(docAfterAdd.json, ["extensions", "KHR_interactivity", "graphs", 0, "nodes"]) as unknown[] | undefined) ?? []).length - 1;
    const scaffold = pointerScaffoldCommands(docAfterAdd, 0, addedIndex, pointerPath, signature);
    const combined = combineCommandParts([addCmd, ...scaffold]);
    dispatchCommand({ id: addCmd.id, label: addCmd.label, patches: combined.patches, inverse: combined.inverse });
    setActiveDockTab("graph");
    pushToast(`Added ${kind === "set" ? "pointer/set" : "pointer/interpolate"} node for ${pointerPath} (neutral defaults; edit the value to change it).`);
  },

  attachOnSelectPointerNode(nodeIndex, kind) {
    if (refuseIfEditLocked()) return;
    const { history, dispatchCommand, setActiveDockTab, selectGraphNode, requestGraphNodeFocus, openPointerPicker, pushToast } = get();
    if (!history) return;
    const graphIndex = 0; // same hardcoded-graph-0 convention `addPointerGraphNode` already uses.
    const pointerPath = `/nodes/${nodeIndex}/translation`;
    const signature = "float3";

    const ensureGraphCmd = GraphEdit.ensureGraph(history.document, graphIndex);
    const jsonAfterGraph = ensureGraphCmd.patches.length > 0 ? applyPatches(history.document.json, ensureGraphCmd.patches) : history.document.json;
    const docAfterGraph: EditorDocument = { ...history.document, json: jsonAfterGraph };

    const onSelectIndex = ((getIn(jsonAfterGraph, ["extensions", "KHR_interactivity", "graphs", graphIndex, "nodes"]) as unknown[] | undefined) ?? []).length;
    const pointerNodeIndex = onSelectIndex + 1;

    const onSelectCmd = GraphEdit.addNode(docAfterGraph, graphIndex, "event/onSelect", {
      extension: "KHR_node_selectability",
      configuration: { nodeIndex: { value: [nodeIndex] } }
    });
    const jsonAfterOnSelect = applyPatches(jsonAfterGraph, onSelectCmd.patches);
    const docAfterOnSelect: EditorDocument = { ...history.document, json: jsonAfterOnSelect };

    const pointerCmd = GraphEdit.addPointerNode(docAfterOnSelect, graphIndex, kind, pointerPath, signature);
    const jsonAfterPointer = applyPatches(jsonAfterOnSelect, pointerCmd.patches);
    const docAfterPointer: EditorDocument = { ...history.document, json: jsonAfterPointer };

    const connectCmd = GraphEdit.connectFlow(docAfterPointer, graphIndex, onSelectIndex, "out", pointerNodeIndex, "in");
    // Neutral defaults so the graph validates and Play runs it straight away with no visible effect:
    // value = the node's current translation (a no-op write); interpolate adds duration 1, p1 [0,0], p2 [1,1].
    const scaffold = pointerScaffoldCommands(docAfterPointer, graphIndex, pointerNodeIndex, pointerPath, signature);

    const combined = combineCommandParts([ensureGraphCmd, onSelectCmd, pointerCmd, connectCmd, ...scaffold]);
    const label = `On select → ${kind === "set" ? "Set" : "Interpolate"} property`;
    dispatchCommand({ id: makeCommandId("attach-onselect-pointer"), label, patches: combined.patches, inverse: combined.inverse });

    setActiveDockTab("graph");
    selectGraphNode(pointerNodeIndex);
    requestGraphNodeFocus(pointerNodeIndex);
    pushToast(`${label} — added with neutral defaults; pick the exact property in the pointer picker.`);
    // UX-1118: the picker can only ever retarget an EXISTING node — this is
    // why the node above was created with a placeholder `/translation`
    // path FIRST, then immediately handed to the picker for retargeting.
    openPointerPicker({ nodeIndex: pointerNodeIndex, currentPath: pointerPath, currentType: signature });
  },

  attachOnSelectPlaySound(nodeIndex) {
    if (refuseIfEditLocked()) return;
    const { history, dispatchCommand, setActiveDockTab, selectGraphNode, requestGraphNodeFocus, pushToast } = get();
    if (!history) return;
    const json = history.document.json as {
      nodes?: Array<{ extensions?: { KHR_audio_emitter?: { emitter?: number; emitters?: number[] } } }>;
      extensions?: { KHR_audio_emitter?: { emitters?: Array<{ sources?: number[] }> } };
    };
    // Multi-emitter-aware (PR #59's `.emitters` array upgrade-on-second-add):
    // the FIRST bound emitter, singular `.emitter` or array `.emitters[0]` —
    // same normalization as `UsageSection.tsx`'s own `canPlaySound` gate,
    // which must agree with this resolution or the menu item could show up
    // enabled and then find nothing to trigger here.
    const emitterExt = json.nodes?.[nodeIndex]?.extensions?.KHR_audio_emitter;
    const emitterIndex = typeof emitterExt?.emitter === "number" ? emitterExt.emitter : emitterExt?.emitters?.[0];
    const sourceIndex = emitterIndex !== undefined ? json.extensions?.KHR_audio_emitter?.emitters?.[emitterIndex]?.sources?.[0] : undefined;
    if (sourceIndex === undefined) {
      pushToast("This node has no audio emitter source to trigger.");
      return;
    }
    const graphIndex = 0;
    const pointerPath = `/extensions/KHR_audio_emitter/sources/${sourceIndex}/playing`;
    const signature = "bool";

    const ensureGraphCmd = GraphEdit.ensureGraph(history.document, graphIndex);
    const jsonAfterGraph = ensureGraphCmd.patches.length > 0 ? applyPatches(history.document.json, ensureGraphCmd.patches) : history.document.json;
    const docAfterGraph: EditorDocument = { ...history.document, json: jsonAfterGraph };

    const onSelectIndex = ((getIn(jsonAfterGraph, ["extensions", "KHR_interactivity", "graphs", graphIndex, "nodes"]) as unknown[] | undefined) ?? []).length;
    const pointerNodeIndex = onSelectIndex + 1;

    const onSelectCmd = GraphEdit.addNode(docAfterGraph, graphIndex, "event/onSelect", {
      extension: "KHR_node_selectability",
      configuration: { nodeIndex: { value: [nodeIndex] } }
    });
    const jsonAfterOnSelect = applyPatches(jsonAfterGraph, onSelectCmd.patches);
    const docAfterOnSelect: EditorDocument = { ...history.document, json: jsonAfterOnSelect };

    const pointerCmd = GraphEdit.addPointerNode(docAfterOnSelect, graphIndex, "set", pointerPath, signature);
    const jsonAfterPointer = applyPatches(jsonAfterOnSelect, pointerCmd.patches);
    const docAfterPointer: EditorDocument = { ...history.document, json: jsonAfterPointer };

    const connectCmd = GraphEdit.connectFlow(docAfterPointer, graphIndex, onSelectIndex, "out", pointerNodeIndex, "in");
    // PC-012: pointer/set's required `value` input must be wired or Play refuses the graph; `true` is the "start playing" value.
    const boolType = typeIndexOf(jsonAfterPointer, graphIndex, signature);
    const valueCmd = GraphEdit.setLiteral(docAfterPointer, graphIndex, pointerNodeIndex, "value", { type: boolType, value: [true] });

    const combined = combineCommandParts([ensureGraphCmd, onSelectCmd, pointerCmd, connectCmd, valueCmd]);
    dispatchCommand({ id: makeCommandId("attach-onselect-play-sound"), label: "On select → Play sound", patches: combined.patches, inverse: combined.inverse });

    setActiveDockTab("graph");
    selectGraphNode(pointerNodeIndex);
    requestGraphNodeFocus(pointerNodeIndex);
    pushToast("Added On select → Play sound (sets playing = true).");
  },

  attachOnSelectPlayAnimation(nodeIndex, animationIndex) {
    if (refuseIfEditLocked()) return;
    const { history, dispatchCommand, setActiveDockTab, selectGraphNode, requestGraphNodeFocus, pushToast } = get();
    if (!history) return;
    const json = history.document.json as { animations?: Array<{ name?: string }> };
    const anim = json.animations?.[animationIndex];
    if (!anim) return;
    const graphIndex = 0;

    const ensureGraphCmd = GraphEdit.ensureGraph(history.document, graphIndex);
    const jsonAfterGraph = ensureGraphCmd.patches.length > 0 ? applyPatches(history.document.json, ensureGraphCmd.patches) : history.document.json;
    const docAfterGraph: EditorDocument = { ...history.document, json: jsonAfterGraph };

    const onSelectIndex = ((getIn(jsonAfterGraph, ["extensions", "KHR_interactivity", "graphs", graphIndex, "nodes"]) as unknown[] | undefined) ?? []).length;
    const animNodeIndex = onSelectIndex + 1;

    const onSelectCmd = GraphEdit.addNode(docAfterGraph, graphIndex, "event/onSelect", {
      extension: "KHR_node_selectability",
      configuration: { nodeIndex: { value: [nodeIndex] } }
    });
    const jsonAfterOnSelect = applyPatches(jsonAfterGraph, onSelectCmd.patches);
    const docAfterOnSelect: EditorDocument = { ...history.document, json: jsonAfterOnSelect };

    // UX-1118: `values.animation` is a `ref`-typed literal, the same
    // convention `@gltf-studio/graph-canvas`'s `handleSetAnimationValue`/
    // scene-tree-drop-menu "animation/start" branch already establish.
    const { command: ensureRefTypeCmd, index: refTypeIndex } = GraphEdit.ensureType(docAfterOnSelect, graphIndex, "ref");
    const jsonAfterRefType = ensureRefTypeCmd.patches.length > 0 ? applyPatches(jsonAfterOnSelect, ensureRefTypeCmd.patches) : jsonAfterOnSelect;
    const docAfterRefType: EditorDocument = { ...history.document, json: jsonAfterRefType };

    const animCmd = GraphEdit.addNode(docAfterRefType, graphIndex, "animation/start", {
      values: { animation: { type: refTypeIndex, value: [animationRefPointer(animationIndex)] } }
    });
    const jsonAfterAnim = applyPatches(jsonAfterRefType, animCmd.patches);
    const docAfterAnim: EditorDocument = { ...history.document, json: jsonAfterAnim };

    const connectCmd = GraphEdit.connectFlow(docAfterAnim, graphIndex, onSelectIndex, "out", animNodeIndex, "in");

    // PC-012: animation/start requires startTime/endTime/speed or Play refuses the graph. Defaults play
    // the whole clip once at normal speed; endTime is the clip's own duration (JSON cannot carry +Infinity).
    const { command: ensureFloatCmd, index: floatTypeIndex } = GraphEdit.ensureType(docAfterAnim, graphIndex, "float");
    let docAfterFloat: EditorDocument = { ...history.document, json: ensureFloatCmd.patches.length > 0 ? applyPatches(jsonAfterAnim, ensureFloatCmd.patches) : jsonAfterAnim };
    const timingCmds: Command[] = [ensureFloatCmd];
    for (const [socket, value] of [["startTime", 0], ["endTime", animationDuration(history.document.json, animationIndex)], ["speed", 1]] as const) {
      const cmd = GraphEdit.setLiteral(docAfterFloat, graphIndex, animNodeIndex, socket, { type: floatTypeIndex, value: [value] });
      timingCmds.push(cmd);
      docAfterFloat = { ...docAfterFloat, json: applyPatches(docAfterFloat.json, cmd.patches) };
    }

    const combined = combineCommandParts([ensureGraphCmd, onSelectCmd, ensureRefTypeCmd, animCmd, connectCmd, ...timingCmds]);
    const label = `On select → Play animation "${anim.name ?? `#${animationIndex}`}"`;
    dispatchCommand({ id: makeCommandId("attach-onselect-play-animation"), label, patches: combined.patches, inverse: combined.inverse });

    setActiveDockTab("graph");
    selectGraphNode(animNodeIndex);
    requestGraphNodeFocus(animNodeIndex);
    pushToast(label + ".");
  },

  addCopilotContextChip(ref, label) {
    const key = contextRefKey(ref);
    set((state) => {
      if (state.copilotContextChips.some((chip) => contextRefKey(chip.ref) === key)) return {};
      return { copilotContextChips: [...state.copilotContextChips, { id: makeLocalId("chip"), ref, label }] };
    });
  },

  removeCopilotContextChip(id) {
    set((state) => ({ copilotContextChips: state.copilotContextChips.filter((chip) => chip.id !== id) }));
  },

  setCopilotPrompt(text) {
    set({ copilotPrompt: text });
  },

  async sendCopilotPrompt() {
    const { copilotPrompt, document, selectedNodeIndex, addCopilotContextChip, pushToast } = get();
    const text = copilotPrompt.trim();
    if (!text || !document) return;

    // AG-012: the current selection auto-populates a context chip on every
    // request -- visibly, via the same `addCopilotContextChip` an inline
    // "✦" affordance uses, so it's indistinguishable from a manually
    // attached one and satisfies AG-013 ("nothing reaches request() that
    // wasn't shown as a chip") by construction. De-duped like any other
    // chip -- a manually-attached selection chip for the same node isn't
    // duplicated.
    if (selectedNodeIndex !== null) {
      addCopilotContextChip({ kind: "selection", nodeIndices: [selectedNodeIndex] }, `Selection: Node #${selectedNodeIndex}`);
    }

    const entryId = makeLocalId("thread");
    // UX-1011: the user message is appended and the composer cleared BEFORE
    // the request resolves -- both happen in this one synchronous `set`,
    // before `provider.request` is ever awaited below.
    set((state) => ({
      copilotThread: [...state.copilotThread, { kind: "user", id: makeLocalId("thread"), text }, { kind: "pending", id: entryId }],
      copilotPrompt: ""
    }));

    const context = get().copilotContextChips.map((chip) => chip.ref);
    const provider = syncAgentProviderDocument(document);

    try {
      const proposal = await provider.request(text, context);
      set((state) => ({
        copilotThread: state.copilotThread.map((e) =>
          e.id === entryId ? { kind: "proposal", id: entryId, proposal, state: "pending", expanded: false } : e
        )
      }));
    } catch (err) {
      // AgentRequestRefusedError (UnrecognizedPromptError/MissingSelectionError)
      // -- rendered as a plain assistant message, never a proposal card
      // (specs/ux-copilot.md has no "refusal card" concept). Anything else
      // is treated the same way rather than left as a permanent "thinking…"
      // bubble -- there is no other UI for a provider-level crash.
      const message = err instanceof Error ? err.message : String(err);
      set((state) => ({
        copilotThread: state.copilotThread.map((e) => (e.id === entryId ? { kind: "refusal", id: entryId, text: message } : e))
      }));
      pushToast("Copilot couldn't act on that request.");
    }
  },

  acceptCopilotProposal(entryId) {
    if (refuseWhileRecoveryPending()) return;
    const { history, storage, projectId, journalSinceRev, playState, pushToast, copilotThread } = get();
    if (!history || !projectId) return;
    const entry = copilotThread.find((e) => e.id === entryId);
    if (!entry || entry.kind !== "proposal" || entry.state !== "pending") return;

    // Mirrors dispatchCommand's own guard: a Proposal is not a separate
    // trust tier from a manual edit once it's being applied (docs/adr/0004)
    // -- real play mode locks the document for both the same way.
    if (playState !== "stopped") {
      pushToast("Document locked while playing — Stop to edit.");
      return;
    }

    const { proposal } = entry;
    // AG-007/AG-008: the exact "eligible for one-click acceptance" boolean
    // packages/contract-tests/src/agent-service.ts's own AG-007/AG-008
    // tests encode -- no error-level finding, AND (no behavior-neutral claim
    // OR at least one EQUIV result backing it).
    const hasErrorFinding = proposal.validationReport.findings.some((f) => f.severity === "error");
    const claimsBehaviorNeutral = /behavior-neutral/i.test(proposal.summary);
    const hasEquivCheck = (proposal.validationReport.equivChecks?.length ?? 0) > 0;
    const eligible = !hasErrorFinding && (!claimsBehaviorNeutral || hasEquivCheck);
    if (!eligible) {
      pushToast(
        hasErrorFinding
          ? "Copilot proposal has validation errors and can't be applied — see its command list."
          : "Copilot proposal claims a behavior-neutral change with no EQUIV check — not eligible for one-click acceptance."
      );
      return;
    }

    // DOC-009/UX-1008: relabel only the FIRST command so HistoryStack.entries()
    // (which surfaces an entry's first command's label) shows "Copilot: …" —
    // every other command keeps its own real label (UX-1004 already renders
    // the full per-command label list from `Command.label` when the card is
    // expanded, so those must stay accurate).
    const relabeled: Command[] = proposal.commands.map((command, i) => (i === 0 ? { ...command, label: `Copilot: ${proposal.summary}` } : { ...command }));

    // AG-004: exactly one HistoryStack.transact call regardless of how many
    // commands the proposal bundles.
    try {
      history.transact(() => {
        for (const command of relabeled) history.push(command);
      });
    } catch (err) {
      if (err instanceof DocumentFrozenError) {
        pushToast("Document locked while playing — Stop to edit.");
        return;
      }
      throw err;
    }

    set((state) => ({
      document: history.document,
      projectDirty: true,
      saveStatus: "unsaved",
      canUndo: history.canUndo(),
      canRedo: history.canRedo(),
      copilotThread: state.copilotThread.map((e) => (e.id === entryId && e.kind === "proposal" ? { ...e, state: "accepted" } : e))
    }));
    syncAgentProviderDocument(history.document);

    // AG-005: same autosave-journal call dispatchCommand makes, over the
    // flattened forward patches of every relabeled command, so an accepted
    // proposal's journal entry is byte-for-byte indistinguishable from a
    // manual multi-command edit's.
    const flattenedPatches = relabeled.flatMap((command) => command.patches);
    appendToJournal(storage, projectId, journalSinceRev, flattenedPatches);
    scheduleAutosave(); // UX-123, same debounced full-checkpoint dispatchCommand schedules
    pushToast(`Applied: ${proposal.summary}`);
  },

  rejectCopilotProposal(entryId) {
    // AG-009: zero calls into history/storage -- purely a thread-entry flag flip.
    set((state) => ({
      copilotThread: state.copilotThread.map((e) => (e.id === entryId && e.kind === "proposal" ? { ...e, state: "rejected" } : e))
    }));
  },

  toggleCopilotProposalExpanded(entryId) {
    set((state) => ({
      copilotThread: state.copilotThread.map((e) => (e.id === entryId && e.kind === "proposal" ? { ...e, expanded: !e.expanded } : e))
    }));
  },

  /**
   * Part B ("Try in play" -- specs/ux-copilot.md UX-1007): "apply-scratch-
   * play-discard". Resolves OPEN(AG-preview-render-tbd)/UX-1007's own open
   * question for THIS proposal-preview surface specifically (recorded in
   * specs/ux-copilot.md's Open Questions): a pending/accepted/rejected
   * proposal's commands are replayed onto a SCRATCH copy of the current
   * `json` (never `history`/`document` -- `history.document.rev` is
   * provably unchanged across this entire flow, since nothing here ever
   * calls `history.push`/`transact`), the viewport is pointed at that
   * scratch JSON, and a real `PlayController` runs against it exactly like
   * `startPlay()`'s, except `getDocumentJson` is a closed-over constant
   * instead of `() => get().document!.json`.
   *
   * Design call (per the parent task's brief -- documented here as
   * requested): this does NOT set `playState`/reuse `activePlayController`.
   * A separate `tryInPlayController`/`tryInPlayEntryId` pair models it
   * instead. Two reasons, not just one:
   *   1. `dispatchCommand`/`acceptCopilotProposal` both gate on
   *      `playState !== "stopped"` to lock the document during REAL play.
   *      UX-1007 requires Try-in-play to be available regardless of a
   *      card's state, and the parent brief explicitly calls for Accept on
   *      a DIFFERENT pending proposal to keep working while one proposal is
   *      being previewed -- only possible if previewing one proposal leaves
   *      `playState === "stopped"`.
   *   2. `specs/ux-shell.md`'s UX-106 locked banner ("Document locked while
   *      playing — Stop to edit.") would be actively misleading here: the
   *      document isn't locked because of this preview, and there's nothing
   *      the user would need to "Stop" editing to unlock (they can keep
   *      editing the real document the whole time).
   * The one real safety property real play mode has that IS worth keeping
   * for honesty (per the brief's own callout): TransformControls shouldn't
   * fight a running preview engine's own per-frame transform writes.
   * `Viewport.tsx`'s gizmo-attach effect additionally checks
   * `tryInPlayEntryId === null` for exactly this reason, and a small
   * viewport-level "Previewing Copilot proposal" strip (distinct from the
   * real locked-banner) gives the one honest visual cue that something is
   * being previewed.
   */
  async startTryInPlay(entryId) {
    const { renderHost, history, copilotThread, playEngine, tryInPlayController, log, pushToast } = get();
    if (!renderHost || !history) return;
    const entry = copilotThread.find((e) => e.id === entryId);
    if (!entry || entry.kind !== "proposal") return;

    if (tryInPlayController) {
      // Switching preview target (or re-previewing the same card): tear the
      // old one down cleanly first, same as `startPlay`'s own single-active-
      // controller invariant.
      await get().stopTryInPlay();
    }

    const flattenedPatches = entry.proposal.commands.flatMap((command) => command.patches);
    const scratchJson = applyPatches(history.document.json, flattenedPatches);

    await renderHost.loadScene(sceneSourceOf(history.document, scratchJson));

    const controller = createPlayController({
      renderHost,
      getAudioHost: () => get().audioHost,
      getDocumentJson: () => scratchJson, // a closed-over constant, NOT get().document!.json (history/document are never touched by this flow)
      getBinary: () => extractBinaryChunk(history.document.container) ?? undefined
    });

    tryInPlayDiagnosticsUnsub = controller.onDiagnostic((d) => {
      log(d.kind === "engine-error" ? "error" : "warn", `[copilot-preview/${d.kind}]${d.pointer ? ` ${d.pointer}` : ""}: ${d.message}`);
    });

    try {
      await controller.start({ engine: playEngine });
    } catch (err) {
      tryInPlayDiagnosticsUnsub?.();
      tryInPlayDiagnosticsUnsub = null;
      pushToast(`Try in play failed to start: ${err instanceof Error ? err.message : String(err)}`);
      // loadScene(scratchJson) already ran above -- restore the real
      // committed scene rather than leaving the viewport stuck on scratch.
      await renderHost.loadScene(sceneSourceOf(history.document));
      return;
    }

    set({ tryInPlayController: controller, tryInPlayEntryId: entryId });
  },

  async stopTryInPlay() {
    const { tryInPlayController, history, renderHost } = get();
    if (!tryInPlayController) {
      set({ tryInPlayController: null, tryInPlayEntryId: null });
      return;
    }
    await tryInPlayController.stop(); // PC-007: restores via renderHost.loadScene(scratchJson) -- a no-op-ish reload, it's already showing scratch
    tryInPlayDiagnosticsUnsub?.();
    tryInPlayDiagnosticsUnsub = null;
    // The "discard" half of "apply-scratch-play-discard": an EXPLICIT second
    // reload back to the real committed document/container -- without this
    // the viewport would stay showing the discarded scratch state forever.
    // `history`/`document`/`rev` were never touched anywhere in this flow.
    if (history && renderHost) {
      await renderHost.loadScene(sceneSourceOf(history.document));
    }
    set({ tryInPlayController: null, tryInPlayEntryId: null });
  },

  requestFrame(nodeIndex) {
    set((state) => ({ frameRequest: { nodeIndex, seq: (state.frameRequest?.seq ?? 0) + 1 } }));
  },

  requestCopilotComposerFocus() {
    set((state) => ({ copilotComposerFocusSeq: state.copilotComposerFocusSeq + 1 }));
  },

  exportAsDialogOpen: false,
  openExportAsDialog() {
    if (get().history) set({ exportAsDialogOpen: true });
  },
  closeExportAsDialog() {
    set({ exportAsDialogOpen: false });
  },
  async exportConverted(target) {
    const { history, storage, projectName, log, pushToast } = get();
    if (!history) return;
    if (target === "as-is") {
      set({ exportAsDialogOpen: false });
      await get().exportProject();
      return;
    }
    try {
      const result = target === "gltf-2.0-extensions" ? exportAsGltf20(withSpecCorrectHandlers(history.document)) : exportAsGltf21(withSpecCorrectHandlers(history.document));
      const base = (projectName || "untitled").trim() || "untitled";
      const filename = `${base}${result.suffix}.glb`;
      const blob = new Blob([result.bytes as BlobPart], { type: "model/gltf-binary" });
      const savedViaHandle = storage.capabilities.fileHandles ? await trySaveFilePicker(blob, filename) : "unsupported";
      if (savedViaHandle === "cancelled") return;
      if (savedViaHandle === "unsupported") await triggerBrowserDownload(blob, filename);
      set({ exportAsDialogOpen: false });
      pushToast(`Exported "${filename}" (${result.lossy.length} item${result.lossy.length === 1 ? "" : "s"} flagged).`);
      log("info", `Exported "${filename}" as ${target}; ${result.items.length} conversion item(s), ${result.lossy.length} flagged.`);
      for (const item of result.lossy) log("warn", `${item.code} ${item.pointer}: ${item.message}`);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      log("error", `Export failed: ${message}`);
      pushToast(`Export failed: ${message}`);
    }
  },

  async exportProject() {
    const { history, storage, projectName, log, pushToast } = get();
    if (!history) return;

    try {
      const result = save(withSpecCorrectHandlers(history.document));
      const isGlb = result.document.container.kind === "glb";
      const filename = `${(projectName || "untitled").trim() || "untitled"}.${isGlb ? "glb" : "gltf"}`;
      const blob = new Blob([result.report.bytes as BlobPart], { type: isGlb ? "model/gltf-binary" : "model/gltf+json" });

      const savedViaHandle = storage.capabilities.fileHandles ? await trySaveFilePicker(blob, filename) : "unsupported";
      if (savedViaHandle === "cancelled") return; // user backed out of the native picker — not a failure, no toast.
      if (savedViaHandle === "unsupported") {
        await triggerBrowserDownload(blob, filename);
      }

      set({ projectDirty: false });
      const report = result.report;
      const summary = report.reserialized
        ? "Export complete (full reserialize)."
        : report.splicedRoots.length > 0
          ? `Export complete (spliced ${report.splicedRoots.length} root${report.splicedRoots.length === 1 ? "" : "s"}).`
          : "Export complete (no changes since import).";
      pushToast(summary);
      log("info", `Exported "${filename}": ${JSON.stringify(report.splicedRoots)}, reserialized=${report.reserialized}.`);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      log("error", `Export failed: ${message}`);
      pushToast(`Export failed: ${message}`);
    }
  },

  // ---------------------------------------------------------------------
  // Project manager (specs/ux-shell.md UX-122)
  // ---------------------------------------------------------------------

  openProjectManager() {
    set({ projectManagerOpen: true });
    void get().refreshProjects();
  },

  closeProjectManager() {
    set({ projectManagerOpen: false });
  },

  async refreshProjects() {
    const { storage, log } = get();
    try {
      const projects = await storage.listProjects();
      set({ projects });
    } catch (error) {
      log("error", `Failed to list projects: ${error instanceof Error ? error.message : String(error)}`);
    }
  },

  async newProjectFromManager() {
    // UX-122: the identical starter UX-120's "Empty scene" gallery card
    // already produces -- one code path for "a brand new blank project",
    // not a second one.
    await get().importGlb({ name: "Untitled Project.glb", bytes: buildEmptySceneGlb() });
    set({ projectManagerOpen: false });
    void get().refreshProjects();
  },

  async openProjectFromManager(id) {
    await get().openProjectById(id);
    set({ projectManagerOpen: false });
  },

  async openProjectById(id) {
    const { storage, log, pushToast } = get();
    if (refuseWhilePlaying()) return;
    try {
      // UX-140: a checkpoint of this project still being written would make what is read here stale.
      let checkout: ProjectCheckout;
      do {
        await autosaveWrites.get(id);
        await recordWrites.get(id);
        checkout = await checkoutProject(storage, id);
      } while (autosaveWrites.has(id));
      const { data, pendingPatches } = checkout;
      await endTryInPlay();
      if (refuseWhilePlaying()) return;
      // UX-125: open at the last-SAVED state first -- never a blank/stuck UI
      // while the user decides -- then separately offer recovery when the
      // journal is ahead of it.
      installProject(data.meta, data.container, { sidecar: data.sidecar });
      if (pendingPatches.length > 0) {
        // UX-146: locked the way Play locks it (DOC-031) until Recover or Discard.
        const history = get().history!;
        history.freeze();
        set({
          document: history.document,
          recoveryOffer: {
            projectId: id,
            projectName: data.meta.name,
            meta: data.meta,
            container: data.container,
            sidecar: data.sidecar,
            patches: pendingPatches
          }
        });
      }
    } catch (error) {
      if (isNotFoundStorageError(error)) {
        // The remembered "last open project" (or a project-manager row built
        // from a listProjects() snapshot that's since gone stale) no longer
        // exists -- clear the bookmark so this doesn't keep failing on every
        // future app load, but this isn't a surprising failure worth a toast.
        rememberLastProjectId(null);
        log("warn", `Project "${id}" no longer exists; clearing last-open bookmark.`);
        return;
      }
      const message = error instanceof Error ? error.message : String(error);
      log("error", `Failed to open project: ${message}`);
      pushToast(`Failed to open project: ${message}`);
    }
  },

  async renameProject(id, name) {
    const trimmed = name.trim();
    if (!trimmed) return;
    const { storage, log, pushToast } = get();
    const previous = renames.get(id);
    const rename = (async (): Promise<void> => {
      try {
        // UX-143: after any earlier rename and any checkpoint already being written, so that neither
        // overwrites this name and this does not write an older document over that checkpoint.
        await previous;
        await autosaveWrites.get(id);
        const updatedMeta = await writeRecord(id, async () => {
          const data = await storage.load(id);
          const meta: ProjectMeta = { ...data.meta, name: trimmed, updatedAt: new Date().toISOString() };
          // UX-142/UX-147: a rename consolidates none of the journal, so the save must not clear it.
          await storage.save(id, { ...data, meta }, { keepJournal: true });
          return meta;
        });
        set((state) => ({
          projects: state.projects.map((p) => (p.id === id ? updatedMeta : p)),
          ...(id === state.projectId ? { projectName: trimmed, projectMeta: updatedMeta } : {}),
          // Recover and Discard both write the offer's meta back.
          ...(state.recoveryOffer?.projectId === id
            ? { recoveryOffer: { ...state.recoveryOffer, projectName: trimmed, meta: updatedMeta } }
            : {})
        }));
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        log("error", `Rename failed: ${message}`);
        pushToast(`Rename failed: ${message}`);
      }
    })();
    renames.set(id, rename);
    await rename;
    if (renames.get(id) === rename) renames.delete(id);
  },

  async duplicateProject(id) {
    const { storage, log, pushToast } = get();
    try {
      const data = await storage.load(id);
      const now = new Date().toISOString();
      const meta = await storage.create({ name: `${data.meta.name} copy`, createdAt: now, updatedAt: now });
      await storage.save(meta.id, { meta, container: data.container, sidecar: data.sidecar });
      void get().refreshProjects();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      log("error", `Duplicate failed: ${message}`);
      pushToast(`Duplicate failed: ${message}`);
    }
  },

  async deleteProject(id) {
    const { storage, projectId, log, pushToast } = get();
    if (id === projectId && (refuseWhilePlaying() || refuseWhileRecoveryPending())) return;
    try {
      if (id === projectId) await endTryInPlay();
      // UX-148: after a record write already running, which would otherwise put the project back.
      const deletion = writeRecord(id, () => storage.delete(id));
      deletions.set(id, deletion.then(() => true, () => false));
      await deletion;
      set((state) => ({ projects: state.projects.filter((p) => p.id !== id) }));
      if (id === projectId) {
        // The open project was just deleted out from under itself -- back
        // out to the same pre-project shape a fresh app load starts in.
        rememberLastProjectId(null);
        set({
          projectId: null,
          projectMeta: null,
          projectName: "Untitled Project",
          projectDirty: false,
          saveStatus: "saved",
          history: null,
          document: null
        });
      }
      pushToast("Project deleted.");
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      log("error", `Delete failed: ${message}`);
      pushToast(`Delete failed: ${message}`);
    }
  },

  // ---------------------------------------------------------------------
  // Crash recovery (specs/ux-shell.md UX-125)
  // ---------------------------------------------------------------------

  applyRecovery() {
    const { recoveryOffer, pushToast, tryInPlayEntryId } = get();
    if (!recoveryOffer || refuseWhilePlaying()) return;
    const apply = (): void => {
      installProject(recoveryOffer.meta, recoveryOffer.container, {
        sidecar: recoveryOffer.sidecar,
        recoveredPatches: recoveryOffer.patches
      });
      pushToast("Recovered unsaved changes.");
    };
    if (tryInPlayEntryId === null) apply();
    else void endTryInPlay().then(apply);
  },

  async discardRecovery() {
    const { recoveryOffer, storage, log } = get();
    if (!recoveryOffer) return;
    const { projectId: id } = recoveryOffer;
    try {
      // SP-016: any successful save clears the journal -- re-saving the
      // already-installed last-saved data as-is is enough to drop the stale
      // patches (without this, reopening the same project again would
      // re-offer the same recovery prompt for patches already declined).
      await writeRecord(id, () =>
        storage.save(id, {
          meta: recoveryOffer.meta,
          container: recoveryOffer.container,
          sidecar: recoveryOffer.sidecar
        })
      );
    } catch (error) {
      // UX-146: the journal is still there, so the prompt and the lock stay.
      const message = error instanceof Error ? error.message : String(error);
      log("error", `Failed to clear recovered journal: ${message}`);
      get().pushToast(`Discard failed: ${message}`);
      return;
    }
    // Dismiss the prompt only AFTER the save (and its journal clear) has committed. Hiding it
    // first made "prompt gone" a false durability signal: a reload right after Discard could beat
    // the IndexedDB write and re-offer the same stale journal (SP-016 flake). A second click while
    // the save is in flight just repeats the same idempotent save.
    if (get().recoveryOffer?.projectId !== id) return;
    const { history, projectId } = get();
    if (projectId === id && history) {
      history.unfreeze();
      set({ recoveryOffer: null, document: history.document });
    } else {
      set({ recoveryOffer: null });
    }
  },

  async bootstrapFromEnvironment() {
    const { pushToast, log } = get();
    // UX-127: a share link takes priority over UX-125's last-open-project
    // resume -- following an explicit link is the more specific intent.
    const shareEncoded = readShareHash(window.location.hash);
    if (shareEncoded) {
      const clearHash = () => window.history.replaceState(null, "", window.location.pathname + window.location.search);
      try {
        const bytes = await decodeShareLink(shareEncoded);
        clearHash();
        await get().importGlb({ name: "shared-project.glb", bytes });
        pushToast("Loaded shared project.");
      } catch (error) {
        clearHash();
        const message = error instanceof Error ? error.message : String(error);
        log("error", `Failed to load shared link: ${message}`);
        pushToast(`Couldn't load the shared link: ${message}`);
      }
      return;
    }

    const lastProjectId = readLastProjectId();
    if (lastProjectId) await get().openProjectById(lastProjectId);
  },

  // ---------------------------------------------------------------------
  // Sharing (specs/ux-shell.md UX-126)
  // ---------------------------------------------------------------------

  async openShareDialog() {
    const { history, projectName } = get();
    if (!history) return;
    const filename = `${(projectName || "untitled").trim() || "untitled"}.glb`;
    set({ shareDialog: { status: "building", filename } });
    try {
      const result = save(withSpecCorrectHandlers(history.document));
      const bytes = result.report.bytes as Uint8Array;
      const blob = new Blob([bytes as BlobPart], { type: "model/gltf-binary" });
      const link = await buildShareLink(bytes, window.location.href);
      set({
        shareDialog: link.ok
          ? { status: "ready", filename, blob, url: link.url, gzippedBytes: link.gzippedBytes }
          : { status: "too-large", filename, blob, gzippedBytes: link.gzippedBytes }
      });
    } catch (error) {
      set({ shareDialog: { status: "error", filename, message: error instanceof Error ? error.message : String(error) } });
    }
  },

  closeShareDialog() {
    set({ shareDialog: null });
  },

  async downloadShareAsset() {
    const { shareDialog } = get();
    if (!shareDialog || !("blob" in shareDialog)) return;
    await triggerBrowserDownload(shareDialog.blob, shareDialog.filename);
  },

  async copyShareLink() {
    const { shareDialog, pushToast } = get();
    if (!shareDialog || shareDialog.status !== "ready") return;
    try {
      await navigator.clipboard?.writeText(shareDialog.url);
      pushToast("Share link copied to clipboard.");
    } catch {
      pushToast("Couldn't copy the link — copy it manually from the field below.");
    }
  },

  setThemeOverride(theme) {
    set({ themeOverride: theme });
  },

  toggleThemeOverride(systemPrefersDark) {
    const { themeOverride } = get();
    const current = themeOverride ?? (systemPrefersDark ? "dark" : "light");
    set({ themeOverride: current === "dark" ? "light" : "dark" });
  },

  toggleTestIdOverlay() {
    set((state) => ({ testIdOverlay: !state.testIdOverlay }));
  },

  setActiveDockTab(tab) {
    set({ activeDockTab: tab });
  },

  setActiveRightTab(tab) {
    set({ activeRightTab: tab });
  },

  setHistoryDropdownOpen(open) {
    set({ historyDropdownOpen: open });
  },

  setPanelSize(which, value) {
    set((state) => ({ panelSizes: { ...state.panelSizes, [which]: value } }));
  },

  log(level, text) {
    set((state) => ({
      consoleLines: [...state.consoleLines, { level, text, ts: new Date().toLocaleTimeString() }]
    }));
  },

  pushToast(text) {
    const id = ++toastSeq;
    set((state) => ({ toasts: [...state.toasts, { id, text }] }));
  },

  dismissToast(id) {
    set((state) => ({ toasts: state.toasts.filter((t) => t.id !== id) }));
  }
  };
});
