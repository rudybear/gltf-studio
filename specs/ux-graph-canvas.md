# ux-graph-canvas

Mockup snapshot: `docs/ux/mockups/mockup-v5.html` (approved at UX freeze U4 — see
`docs/ux/README.md`), the bottom dock's Behavior graph tab (`#graph-palette`, `#graph-canvas`,
`#graph-details`). This file specifies the palette, node/edge rendering, validation surfacing,
drag-drop node creation, and the pointer-config affordances; `specs/ux-audio-graph.md` specifies
the second canvas that reuses this file's rendering contract for `KHR_audio_graph`.

Owns (`specs/ownership.json`): once scaffolded, `packages/graph-canvas/**`.

Prefix: `UX`. This file owns the `UX-5xx` block.

## Requirements

### Palette

- [UX-500] (active) The node palette lists exactly the nine `@gltfi/kernel` registry categories — `event`, `flow`, `variable`, `pointer`, `math`, `type`, `ref`, `animation`, `debug` — each as an independently collapsible group populated with that category's real op ids (e.g. `event/onSelect`, `math/add`).
- [UX-501] (active) The palette search field filters ops live (as-you-type) by op-id substring or category-name match; a category with zero matches after filtering is hidden, and any category with at least one match auto-expands while a query is active.
- [UX-502] (active) A palette toolbar control collapses the palette to a narrow icon rail and restores it, independent of the current search text or expansion state.

### Node and port rendering

- [UX-503] (active) Each graph node renders a header (op id, category name, category-colored left border) with input ports on the left and output ports on the right; a `flow`-typed port renders as a triangle, any value-typed port renders as a colored dot whose color is keyed by that port's value type (e.g. `bool`, `float`, `int`, `ref`, `audio` each have a distinct, consistent color across every node).
- [UX-504] (active) An unconnected value-typed input port that carries a literal default renders that literal inline as a small chip alongside its port dot.
- [UX-505] (active) A node with a `config` value shows it in a row below its ports; for `pointer` category nodes, that row's text renders visually distinct (underlined) from a plain label and is paired with a separate `✎` icon button — the text and the icon are always two distinct click targets (`UX-508`). A `pointer` node's row (and its `✎` icon) renders even before any pointer is configured yet (e.g. added blank from the palette, `UX-500`, which has no path to prefill unlike the Inspector `◈`/scene-tree-drag paths) — showing a `(no pointer set)` placeholder in the text's place — since the icon is that node's only route to ever getting one; the placeholder text itself is a no-op click target (nothing to jump to yet), keeping the two-click-target contract intact either way.

### Validation

- [UX-506] (active) A node with a validation finding shows a corner badge; hovering or focusing the badge reveals a tooltip with the finding's text. Badge presence and tooltip text are associated with a node by that node's id/index in the diagnostics list the validator returns — never by canvas position — so a node reflows or moves without losing or misattributing its badge.

### Node details card

- [UX-507] (active) Clicking a node (anywhere except its pointer-config text or `✎` icon, `UX-508`) opens a details card showing: category, config, and every input/output port with its resolved source/target node and port name, or an explicit "unconnected"/"literal" status when it has none; opening the card also marks that node selected on the canvas, and only one node/details-card pair is selected at a time.

### Drag-drop node creation

- [UX-508] (active) Dragging a scene-tree row or an Animations-tab clip onto the canvas and dropping it opens a drop-menu scoped to what was dragged: a scene node offers `pointer/get`, `pointer/set`, `pointer/interpolate`, `event/onSelect (this node)`; an animation clip offers `animation/start`, `animation/stop`. Choosing an option creates that node at the drop position, pre-configured (e.g. with the dragged node's pointer path, or the clip's name), and opens its details card (`UX-507`).
- [UX-509] (active) Clicking a `pointer`-category node's config **text** switches the bottom dock to the Data tab at that pointer path (a read-only jump, `specs/ux-data-tab.md`); clicking its separate `✎` icon instead opens the pointer-picker dialog (`specs/ux-pointer-picker.md`) to retarget it — these are never triggered by the same click target.

### Node position persistence

- [UX-510] (active) A node's canvas position is the authored `node.extras.gltfi.{x,y}` value (`DOC-027`): it is saved with the document, survives reload, and is undoable through the normal command/patch mechanism — the canvas never derives layout from an ephemeral, editor-only store.

### Inline Copilot affordance

- [UX-511] (active) A `✦` control in the palette header ("Ask Copilot about this graph") switches the right panel to the Copilot tab and adds exactly one context chip naming the current behavior graph, per `AG-015`'s inline-affordance contract (`specs/ux-copilot.md`'s `UX-1008`).

### Handler-node target legibility

- [UX-512] (active) An `event/onSelect`/`onHoverIn`/`onHoverOut` node's card renders a `target: <resolved name> (#N)` row below its ports/config, resolving `configuration.nodeIndex` against the document's actual scene nodes: the registry's own `-1` default renders `target: any node`; a `nodeIndex` that no longer addresses a real scene node (e.g. that scene node was deleted, `DOC-049`) renders `target: ⚠ missing (#N)`; when an `event/stopPropagation` node has its `event` input wired from the handler's `event` output (state DERIVED from the graph, never from configuration) the row additionally shows a small `stopPropagation` badge. The resolved-name half of this row is clickable exactly when it resolves to a real scene node — clicking it selects that scene node in the host's own scene-selection state (tree/inspector/viewport all react), complementary to (not a replacement for) the existing graph-node reference highlight (`specs/ux-usage-mapping.md` `UX-1110`), which continues to be driven purely by the current GRAPH-node selection.
- [UX-513] (active) The node-details config editor (`UX-507`) gains a "Target node" selector for `event/onSelect`/`onHoverIn`/`onHoverOut` nodes: a dropdown of every scene node (`name (#index)`, current value marked, plus an explicit "Any node" option for the `-1` sentinel and a disabled placeholder for a dangling current value) that writes the chosen index back as an ordinary undoable config-field command, and a `stopPropagation` checkbox alongside it. The checkbox is node-based, because KHR_node_selectability / KHR_node_hoverability define no `stopPropagation` configuration (propagation is stopped by an `event/stopPropagation` node, KHR_interactivity "Event Control Operations"): checking it inserts, as ONE undoable command, an `event/stopPropagation` node at the head of the handler's `out` chain (`handler.out -> stop.in`, `stop.out ->` the handler's former `out` target so the existing chain is preserved, `stop.event <- handler.event`, `stop.stopImmediate` = literal `false` so only transitive/bubbling activations are stopped); unchecking splices the node back out and deletes it, likewise as one command. A legacy non-spec `configuration.stopPropagation` raises the `GCANVAS-HANDLER-STOP-LEGACY` warning and the card offers a one-click undoable "Convert legacy config to node" migration (`true` becomes the node form; the key is stripped either way). All of this is immediately reflected by the card's `UX-512` row, and by graph validation (`UX-506`) if the new value is itself dangling.
- [UX-514] (active) Card-legibility audit: `variable/get`/`variable/set` and `event/send`/`event/receive` node subtitles (already resolved-name, not bare-index, since `M4`) additionally apply the `⚠ missing (...)` treatment when their configured index no longer resolves against the graph's own `variables[]`/`events[]` tables — distinct from a validly-indexed declaration that simply has no `id` set, which is not an error. `animation/start`/`stop`/`stopAt` nodes, which previously showed no card indication of their targeted clip at all, render a `clip: <resolved name> (#N)` row (or the same `⚠ missing` treatment for a dangling index) the same way `UX-512`'s handler-target row does, resolving against the document's `animations[]` list.

### Variables panel (task: "in the node graph there is no way to edit variables")

- [UX-515] (active) A collapsible **Variables panel** (`gcanvas.variables`, collapsed by default to a narrow expand-rail, `gcanvas.variables.expand`/`gcanvas.variables.collapse` — the same collapse/expand convention `UX-507`'s own details panel already establishes) sits in the graph-canvas layout between the node palette and the canvas. Expanded, it lists every `graph.variables[]` entry as one row: an inline-editable **name** (a plain text field, committing on blur — `GraphEdit.renameVariable`, `DOC-055`), a **type** dropdown (`bool`/`int`/`float`/`float2`/`float3`/`float4` — `GraphEdit.setVariableType`, `DOC-055`), a **default value** editor (the SAME typed/color-aware editor `UX-517` below defines, minus color detection — see that requirement's own note on why), a **usage count** (the number of distinct graph nodes referencing that variable, `GraphEdit.countVariableUsage`), and a **delete** button. A **"+ Add variable"** control appends a fresh, unreferenced `bool`-typed variable, immediately editable via its own row's name field.
- [UX-516] (active) Deleting a variable that is still referenced (usage count > 0, `DOC-055`'s block-when-used policy) is **prevented**: the row's delete button is disabled, with a title/tooltip stating the exact usage count, and clicking it anyway (were it not disabled — the same defense-in-depth `GraphEdit.removeVariable` itself throws `VariableInUseError` for) surfaces that error's message as a toast rather than silently failing or producing a dangling reference. Deleting an UNUSED variable removes it and shifts every surviving variable-index reference above it down by one, as a single undo/redo step. The Variables panel additionally renders a parallel, smaller **Custom events** section (`graph.events[]`: name + usage count + delete, `GraphEdit.renameCustomEvent`/`removeCustomEvent`, same block-when-used policy) directly below the variables table — declare/rename/delete only, since an event carries no type/default to edit.
- [UX-518] (active) Clicking a variable's or event's usage-count chip selects the first graph node referencing it (`onSelectNode`, the same single-selection state the canvas/details panel already share) — a minimal "jump to a reference" affordance, not a multi-node highlight-all (the existing single-selection contract has no such mode); the chip is inert (no click handler) when the count is zero.

### Typed literal editors incl. color pickers (task: "for such cases as input for material when we clearly know this is color, we can add color pickers")

- [UX-517] (active) Both `op-node.tsx`'s inline canvas-card editor (`UX-504`) and `node-details.tsx`'s side-panel `Ports` table (`UX-507`) gain a TYPE-AWARE `bool`/`int`/`float` editor — checkbox / integer-stepped number input / plain number input respectively — sharing one implementation (`literal-editors.tsx`'s `TypedLiteralEditor`) so the two surfaces can never disagree on which SCALAR types are editable (this part is behavior-preserving: it was already true before this task, just now backed by one shared component instead of two independent ones). The side panel ADDITIONALLY renders `float2`/`float3`/`float4` as that many grouped, `x`/`y`/`z`/`w`-labeled numeric inputs (previously these vector types had no editor at all in EITHER surface, only the compact `= [1, 2, 3]` text chip / `literal: [1, 2, 3]` status line) — the canvas card deliberately does NOT gain general vector editing (see `UX-519`'s own note on why: a specific, already-e2e-covered fixture depends on one vector socket still rendering as a plain chip there).
- [UX-519] (active) A `pointer/set`/`pointer/interpolate` node's "value" input socket renders a **color picker** (an `<input type="color">` swatch, plus an alpha slider for a `float4` target) instead of plain numeric display, in BOTH the canvas card and the side panel, WHEN that node's resolved pointer path names a known color property — `pbrMetallicRoughness/baseColorFactor` (RGBA), a material's `emissiveFactor` (RGB), or a `KHR_lights_punctual` light's `color` (RGB); detection is PATH-driven (`color-field.tsx`'s `colorKindForPointerPath`, mirroring `packages/app/src/lib/pointer-vocab.ts`'s canonical definition — see that pair's own doc comments for the cross-package-mirroring rationale and the exact, intentionally non-exhaustive path list), never type-driven alone. The canvas card's general vector editing is otherwise SCOPED TO COLOR ONLY (`UX-517`): a plain `float3`/`float4` target with no known color meaning (e.g. `translation`, `scale` — including `e2e/graph-canvas.spec.ts`'s own play-scene.glb pointer/set-to-translation fixture) keeps rendering the pre-existing `= [...]` text chip there, unchanged; the side panel has no such constraint and renders the full grouped-numeric-or-color editor for every vector socket regardless of color. A small toggle (`#`/`●` button alongside the field) switches between the color picker and the grouped-numeric fallback for the SAME socket, per this task's "with numeric fallback toggle" instruction. Every edit from either widget commits through the existing `setLiteral`-backed command (`graph-edit-ext.ts`'s `setLiteralValue`) — the same undo/redo step a plain numeric edit already produced, nothing new added to the command layer for color specifically.
- [UX-520] (active) The Variables panel's (`UX-515`) default-value editor reuses `UX-517`'s SAME `TypedLiteralEditor`, but NEVER shows a color picker: a declared variable has no pointer PATH for `colorKindForPointerPath` to resolve against (color detection is path-driven, `UX-519`) — a `float3`/`float4` variable's default value always renders as grouped numeric fields, even when that variable happens to be USED to drive a color-typed pointer/set elsewhere in the graph. This is a deliberate, documented limitation (not an oversight): inferring "this variable is semantically a color" from its downstream usage would require a cross-node data-flow analysis this feature does not attempt.

### Debugger integration (D2, specs/ux-debugger.md UX-1505 block)

- [UX-522] (active) A graph node whose resolved emitted-script line currently holds a session
  breakpoint (`specs/ux-debugger.md` `UX-1505`) shows a small red corner badge (`gcanvas.breakpoint-
  badge.{index}`) — a DIFFERENT corner from `UX-506`'s validation badge, so both can render on the
  same node at once. Full behavior contract (resolution, honest gaps) lives in `specs/ux-debugger.md`
  `UX-1506`, per this file's own "entry point here, content in the owning file" split (mirrors how
  `ux-debugger.md` itself already treats `specs/ux-shell.md` `UX-130`'s play-bar toggle).
- [UX-523] (active) The node-details card (`UX-507`) gains a "Break here" button (`gcanvas.details
  .break-here`) — disabled, with an explanatory tooltip, when the selected node has no corresponding
  script line. Full behavior contract in `specs/ux-debugger.md` `UX-1507`.
- [UX-524] (active) NaN literals are explicit and never silently become 0 (spec alignment: float-typed defaults are NaN — an omitted literal `value`, an unwired float input, a variable with no default). The shared typed literal editor (`UX-517`/`UX-519`/`UX-520`) renders a non-finite float/float2/float3/float4 component as an empty numeric field with a `NaN` (or `Infinity`/`-Infinity`) placeholder (`data-nan="true"`), never `0`; focusing and blurring a field without changing it commits NOTHING (previously a blank float field wrote `0` on blur); typing a number commits it (the other still-NaN components of a vector are kept as the string `"NaN"`, the encoding `@gltfi/kernel` decodes, not 0). A color-bearing `pointer/set|interpolate` value whose literal is wholly omitted keeps its picker (so a fresh node can be authored) but is badged `NaN` (`.nan-badge`) — the white swatch is only a starting point; one that is PARTLY NaN shows the numeric fields plus an explicit `.init-color` button (starts at opaque white) instead of a fake swatch, and `rgb01ToHex` clamps a non-finite channel to 0 rather than emitting an invalid CSS color. Non-editable literal chips and the node-details port status read `NaN` / `[NaN, NaN, NaN]` for an omitted float literal instead of `[]`. Byte-preserving export is unaffected: viewing/focusing never rewrites the document, so omitted `value`s stay omitted until the user types a number.
- [UX-525] (active) Flow edges are drawn dashed, and the dashes move only while the shown graph has at most 200 flow edges; above that they stay dashed but still, so an idle canvas runs no animation and costs no per-frame repaint in edit or play mode.

## Implementation notes (handler-node target legibility)

`UX-512`/`UX-513`/`UX-514` (bug report: handler nodes gave "no way to understand which [scene] node they attached to" — reproduced on the R4 Racer starter asset's pad `onSelect`/`onHoverIn`/`onHoverOut` handlers): `map-graph.ts`'s pure `mapGraph` stays pure over the graph object alone — it now additionally extracts `MappedNode.handlerTarget` (`{nodeIndex, stopPropagation}`, straight off `configuration`, no document access) and a `subtitleMissing` flag alongside the existing `subtitle`. Resolving `handlerTarget.nodeIndex`/an `animation/*` node's literal clip index against the document's REAL scene-node/animation lists is a render-time concern, threaded down as a small optional `docNames: { sceneNodeNames, animationNames }` prop (`op-node.tsx`, `graph-view.tsx`) rather than widening `mapGraph`'s own contract or giving it a `document.json` dependency — `graph-canvas.tsx` computes both name lists off `document.json` (same `name ?? "Node {i}"`/`"Animation {i}"` fallback convention `packages/app`'s `Viewport.tsx`/`revealSceneNodeInViewport` already use) the same way it already computed `animationNames` for the pre-existing animation-clip selector. The target chip's click handler is a new optional `GraphCanvasProps.onSelectSceneNode`, wired by `packages/app`'s `BehaviorGraphPanel.tsx` straight to the app store's existing `selectNode` action — no new store action needed. `@gltfi/verify`'s `validateGraph` only ever sees the isolated graph object, so it can never itself flag a dangling handler target (it has no way to know the document's scene-node count); `validation.ts`'s `validateInteractivityGraph` gained an optional second `sceneNodeCount` parameter (supplied by `graph-canvas.tsx`, omitted by `packages/agent-mock`'s isolated-graph caller) that runs one additional doc-level check (`GCANVAS-HANDLER-TARGET-MISSING`, `warning` severity) for exactly this case, joined into the same per-node diagnostics map `UX-506`'s badge already renders from. `@gltf-studio/audio-canvas`'s reuse of `GraphView`/`NodeDetails` (`specs/ux-audio-graph.md` `UX-600`) is unaffected — `docNames`/`onSelectSceneNode`/`sceneNodeNames` are all optional and that package's `KHR_audio_graph` nodes never set `handlerTarget` in the first place.

## Implementation notes (shared `MappedNode.configLine`, consumed by `@gltf-studio/audio-canvas`'s UX-620)

`map-graph.ts`'s `MappedNode` gained one more small, generic, OPTIONAL field alongside `handlerTarget`/`subtitleMissing` above: `configLine?: string` — an already-formatted single-line summary a caller wants rendered as its own card row, CSS-ellipsis-truncated with the full text in a hover title (the exact treatment `subtitle` already gets). `op-node.tsx` renders it unconditionally when set (a plain `<div className="gcanvas-op-config-line">`, no category/op gating — unlike `target`/`clip:` rows, which are gated to specific interactivity ops), and `elk-layout.ts`'s `estimateNodeSize`/`estimateWidth` account for the extra row/width so a card that sets it doesn't silently overflow its ELK-estimated box. No `KHR_interactivity` op sets this field today — it exists purely so `@gltf-studio/audio-canvas`'s card-legibility fix (`specs/ux-audio-graph.md`'s `UX-620` — audio-graph node cards previously showed ports only, never their `params`) has a generic row to populate `mapAudioGraph`'s own real nodes with, computed purely from each node's `kind`/`params` (no document-level lookup needed, unlike `handlerTarget`'s scene-node resolution). This package's own behavior is otherwise unchanged: every existing `graph-canvas.spec.ts` assertion (including the port-handle/label-overlap regression suite, which is sensitive to exactly this kind of card-height change) still passes untouched.

## Implementation notes (M4)

`packages/graph-canvas` (this file's owned package, per `specs/ownership.json`) first lands in M4
with the canvas itself plus editing (add/connect/disconnect/delete/drag/literal-edit, all real
`GraphEdit` commands) and the validation overlay. Coverage against this file's requirements:
`UX-500`, `UX-501`, `UX-503`, `UX-504`, `UX-506`, `UX-507`, and `UX-510` are implemented and
e2e-covered (`e2e/graph-canvas.spec.ts`). `UX-502` (palette rail toggle) is implemented but not yet
e2e-covered.

A follow-up M4 change (pointer picker + drag-to-graph + config editors) completes the rest:
`UX-505`'s two click targets now do real work — the `✎` icon calls `onOpenPointerPicker` (a new
`GraphCanvasProps` callback `packages/app`'s `BehaviorGraphPanel` wires to
`specs/ux-pointer-picker.md`'s dialog, preselecting via the resolved "value" port's type per
`UX-907`), and the pointer-config text calls `onJumpToData` (wired to the store's
`jumpToDataFromGraph`, `specs/ux-data-tab.md`'s `UX-806` force-switch). `UX-508`'s drop-menu is
implemented (`drop-menu.tsx`, driven by `graph-view.tsx`'s HTML5-drop handling of the
`application/x-scenenode`/`application/x-animclip` MIME types `packages/app`'s
`SceneTree.tsx`/`AssetBrowser.tsx` now set as drag sources) with a `simulateExternalDrop` test hook
(same rationale as `simulateConnect`) covering the drag gesture only — the drop-menu option click
stays real. `UX-509` is fully wired (both halves above). The node-details panel also gained a
config-field editor (variable/event dropdown selectors with "+ new…" flows, a pointer node's
"Retarget…" button routing through the same picker dialog, an animation-clip selector for
`animation/start|stop`'s `values.animation`, and a generic key/value fallback for every other
config field) — not itself a numbered requirement in this file, but the mechanism `UX-505`'s
pointer retarget and this drop-menu's created nodes both build on.

`UX-511` (inline Copilot affordance's context-chip half — the tab-switch half already worked) is now
also implemented, as of the M8/Phase 2 Copilot UI work: `packages/app/src/components/dock/
BehaviorGraphPanel.tsx`'s `onAskCopilot` callback (passed to `<GraphCanvas>`'s `onAskCopilot` prop,
which this package's own `palette-panel.tsx` invokes from its header `✦` control) now ALSO calls the
app store's `addCopilotContextChip` with an `{kind:"explicit", ...}` ref naming the current graph
(`Graph {selectedGraphIndex}`, pointing at `/extensions/KHR_interactivity/graphs/{graphIndex}`),
alongside the pre-existing `setActiveRightTab("copilot")` tab switch — entirely in `packages/app`,
with no change to this package's own `palette-panel.tsx`/`GraphCanvasProps` contract.

## Implementation notes (M7)

`specs/ux-audio-graph.md`'s `UX-600` requires the audio-graph canvas to reuse "the identical engine
and contract" this file specifies, rather than a second rendering implementation. To make that
literal (not just similar-looking), M7 widens three of this package's own internal types/exports
rather than duplicating them in `@gltf-studio/audio-canvas`:

- `MappedNode.category` (`map-graph.ts`) widened from `OpCategory | "unknown"` to a plain `string`
  — `@gltfi/kernel`'s `OpCategory` registry has no `"audio"` member, and never should (audio-graph
  nodes are not `KHR_interactivity` ops). Every existing `OpCategory` value is still a valid
  `string`, so this is source-compatible for this package's own `mapGraph` output.
- `MappedNode.raw` widened from `InteractivityNode` to `unknown` for the same reason (audio-graph's
  raw node shape is a `KHRGraphNodeSpec`, not an `InteractivityNode`); `node-details.tsx`'s one read
  of it now defends with a local cast instead of assuming the interactivity shape.
- `MappedEdge` gained an optional `invalid?: boolean` field, rendered as a dashed stroke by
  `graph-view.tsx` when set (`specs/ux-audio-graph.md`'s `UX-603`) — always `undefined`/falsy for
  this package's own `mapGraph` output, so no behavior-graph rendering changes. This does NOT
  resolve `OPEN(UX-graph-invalid-edge-tbd)` below (the plumbing now exists; nothing in this package
  sets the flag on a behavior-graph edge).
- `GraphView`/`NodeDetails` (previously internal to this package, used only by `graph-canvas.tsx`)
  are now exported from `index.ts` so `@gltf-studio/audio-canvas` can render its own mapped
  `KHR_audio_graph` output through the same two components, read-only (see
  `specs/ux-audio-graph.md`'s implementation notes for what "read-only" covers there).
- `palette.ts`'s `CATEGORY_COLORS`/`categoryColor` gained one new fixed entry (`"audio"`) plus a
  deterministic hash-based fallback color for any category string outside the fixed map, replacing
  the previous flat "anything unrecognized is gray" fallback.

M7 audio-graph EDITING (the follow-up milestone that makes `specs/ux-audio-graph.md`'s canvas
editable, not just read-only) widens two more things here, for the same "identical engine and
contract, not a second implementation" reason:

- `GraphViewProps` gained an optional `testHookKey` (default: `"__gltfStudioGraphCanvasTest"`, this
  package's existing e2e-only connect-simulation hook's global key). `specs/ux-shell.md`'s `UX-103`
  keeps the Behavior graph tab mounted-but-hidden while another dock tab is active, so this
  component's own two live instances (Behavior + Audio graph) would otherwise silently steal the one
  shared `window` key from each other; `@gltf-studio/audio-canvas`'s `AudioGraphCanvas` passes
  `"__gltfStudioAudioGraphCanvasTest"` so both keep working independently. `e2e/graph-canvas.spec.ts`
  needed no changes (the default preserves its existing behavior exactly).
- `DiagnosticSource` (`validation.ts`) gained one new member, `"audio-lint"`, so
  `@gltf-studio/audio-canvas`'s `audio-diagnostics.ts` can build real `GraphDiagnostic` values from
  `AudioGraphHost.lint()` results and feed them into this package's existing `diagnosticsByNode`
  per-node badge rendering (`UX-506`) — see `specs/ux-audio-graph.md`'s `UX-609`.

## Implementation notes (usage mapping)

`specs/ux-usage-mapping.md`'s `UX-1107`/`UX-1110`/`UX-1111` add two small, additive surfaces to
this package, both consumed by `packages/app` (the Inspector's "Used in behavior" section and the
viewport's reference highlight — this package has no Inspector/viewport of its own):

- `GraphView`/`GraphCanvas` gain an optional `focusRequest?: { nodeIndex: number; seq: number } |
  null` prop (`UX-1107`'s "programmatic focus API"): `graph-view.tsx` watches it and calls React
  Flow's own `fitView({ nodes: [{ id }], duration, maxZoom })`, panning/zooming the canvas to a
  node that may not already be on-screen — the same cross-component-signal shape (a bumped `seq`
  so re-requesting the same node twice still re-fires) `packages/app`'s own `frameRequest` already
  established for the viewport's "Frame" action. This is deliberately NOT selection — the caller
  (`packages/app`'s Inspector) calls the existing `onSelectNode` separately; `focusRequest` only
  solves the "isn't already visible" half selection state alone can't.
- `NodeDetails` gains an optional `sceneRef: number | null` + `onRevealInViewport?:
  (sceneNodeIndex: number) => void`: `graph-canvas.tsx` computes `sceneRef` for the selected node
  via `@gltf-studio/usage-index`'s `graphNodeSceneRef` (the exact same resolution rule
  `specs/ux-usage-mapping.md`'s reverse usage index is built from, run forward) and shows a "Reveal
  in viewport" button (`gcanvas.details.reveal`) whenever it resolves to a real scene node. This
  package owns none of the actual highlighting — the reference-highlight OUTLINE itself (`UX-1110`)
  is driven purely by `packages/app`'s existing `selectedGraphNodeIndex`/`selectedGraphIndex` store
  state one layer up (`Viewport.tsx`/`SceneTree.tsx` each derive the same `graphNodeSceneRef` result
  independently, via a shared `referenceHighlightSceneNodeIndex()` store getter — see
  `specs/ux-shell.md`'s own usage-mapping implementation note) — this button's own job is purely
  camera framing (`RenderHost.frameNode`/`UX-308`'s existing `frameRequest` mechanism) plus a
  confirmation toast, since the outline is already visible for as long as the details card is open.

## Implementation notes (bug fix)

Follow-up (hidden-mount `fitView`, found auditing `specs/ux-shell.md`'s M5 Script-tab sizing bug for
the same "measures 0 because the dock kept it mounted-but-hidden" class of bug across every dock
tab): `specs/ux-shell.md`'s M4 note above already establishes that `BottomDock` keeps this package's
whole canvas subtree permanently mounted, `display: none`-hiding it (not conditionally rendering it)
while another dock tab is active, specifically so `UX-103`'s "don't reset the tab being left" state
survives a tab switch. `<ReactFlow fitView>` (`graph-view.tsx`) only computes its initial fit ONCE,
on this component's first real layout pass — when a document is imported (or re-imported) while the
Behavior graph tab isn't the active one, that first pass lands against a `display: none` (0×0)
container, so the fit is computed from a degenerate box: nodes render pinned into one corner at the
wrong scale, and switching to the tab afterward does not self-correct (React Flow's own internal
pane `ResizeObserver` repositions the SVG viewBox on later size changes but never re-runs `fitView`
itself). Fixed with a `ResizeObserver` on the canvas's own root node that watches for its first-ever
non-zero size and calls `reactFlow.fitView()` at that point — gated to fire at most once per mount
(`didInitialRealFitRef`) so a later legitimate tab-away-and-back does NOT re-run `fitView` and wipe
the user's own pan/zoom, which would otherwise quietly violate `UX-103`'s own "graph canvas scroll
position" example of state a tab switch must preserve.

Follow-up (socket/label overlap, reported directly against the built app): every port row's Handle
(`op-node.tsx`'s `<Handle>`, a React Flow port) sat with its near half directly under the first
character of the label on input (west) rows and the last character on output (east) rows, in both
themes, at every zoom level, on every node checked (flow and value ports, plain labels and literal
chips) — a `<Handle>` is `position: absolute` (react-flow's own `.react-flow__handle-left`/`-right`
CSS pins it via `left: 0`/`right: 0` to its row's padding-box edge), so it was never part of the
row's flex flow and the row's own `gap` never applied to it; with no compensating padding on the row
itself, the label's in-flow content started flush at that same edge. Fixed by adding `padding-left`
(west) / `padding-right` (east) directly to `.gcanvas-op-row-west`/`-east` (`graph-canvas.css`) — 12px
leaves an 8px visible gap past the handle's 4px near-half. Padding on the SAME element the Handle is
positioned against only shifts the row's in-flow content, never the Handle's own anchor, so this
cannot move where an edge visually terminates (confirmed by capturing a connected edge's rendered
SVG path before and after the change: pixel-identical). Regression coverage in
`e2e/graph-canvas.spec.ts`'s "port handle/label overlap regression" describe block: real
`getBoundingClientRect()` non-intersection checks on an input row, an output row (including
`event/onSelect`'s `selectionRayOrigin`, the longest value-out socket name in the whole op registry),
and a literal-chip row (an unconnected non-editable-scalar value-in, e.g. `pointer/set`'s float3
`value`), at zoom 1 and 1.5, plus a pixel-level scan (`e2e/visual-assert.ts`'s
`assertHandleLabelPixelGap`) confirming a real background-colored gap exists between the handle and
the label in both themes — not just that their boxes are technically disjoint.

Follow-up (task #33, deflaking `e2e/graph-canvas.spec.ts`'s selection/connect tests): a freshly-
rendered op node is laid out at ELK's ESTIMATED width/height (`elk-layout.ts`'s `estimateNodeSize`,
a text/port-row-count heuristic ELK needs before the real DOM exists) and only corrected to its real
measured DOM size a tick later by React Flow's own internal `ResizeObserver` — this file's own tests
had carried widened timeouts (up to 180000ms) against this since M4/M8, on the theory that the click
-> `onSelectNode` -> re-render round trip was merely slow under heavy Playwright worker parallelism.
Reproduced offline instead (artificial CPU contention pinned to the same 4 cores as a `--workers=2`
Playwright run, matching CI's own 4-vCPU/2-worker budget): `.click()`'s default target (a node's
geometric center) computed against that resize cascade can land on a child element instead of the
node's own chrome — concretely `op-node.tsx`'s literal-input row, whose own `onClick={(e) =>
e.stopPropagation()}` (there so editing a literal doesn't ALSO reselect the node) then silently
swallows the click before it reaches React Flow's node-click delegation; separately, connecting
to/from a Handle on a still-settling node can leave that edge's rendered path permanently missing.
Neither is a timing issue a longer wait fixes — a swallowed click or a mis-measured Handle position
doesn't self-heal. Fixed with a new `nodesDimensionsSettled()` method on the existing
`__gltfStudioGraphCanvasTest` test-only seam (a debounced readiness check: true once no node's
measured size has changed for 300ms, not a fixed guess) the spec awaits before any bounding-box-
dependent interaction, plus clicking node headers (`.gcanvas-op-header`, a fixed content-independent
strip, `NODE_METRICS.headerHeight`) instead of a node's own testid for selection — closing the
geometry half the readiness wait alone doesn't. Verified stable across 190+ `--repeat-each` runs
under the same artificial contention with zero failures, after first confirming its absence reliably
reproduced the original flake.

Follow-up (task #35, a residual flake in `e2e/graph-canvas.spec.ts`'s "deleting a node" test found
AFTER task #33's fix above — same repeat-each-under-contention method, so this is a genuinely
different mechanism, not that fix regressing): `UX-507`'s details panel (`node-details.tsx`) is a
normal flex sibling of the react-flow pane, positioned side-by-side, never overlapping it in the
layout's steady state — but react-flow's own `.react-flow` wrapper clips node content with
`overflow: hidden` at THAT element's own (narrower-than-the-node, once the palette's 220px and this
panel's 260px are subtracted from the dock's own width) right edge, while `getBoundingClientRect()`
on a node (what `.click()`'s default target, the element's geometric CENTER, is computed from)
reports its full UNCLIPPED logical box regardless of that clip. A node ELK places (or that a narrow
dock/pane leaves) partially past the pane's clipped edge therefore has a geometric center that lands
past the pane entirely, directly on whatever real content occupies that same screen position one
flex item over — always this panel. Confirmed live (no synthetic delay, no CPU contention needed to
observe the geometry itself) via `document.elementFromPoint()` at a just-added node's header's own
computed center: it resolved to this panel's own Ports-table `<td>`, not the header — a standing
geometric fact of the current layout (palette 220px + this panel's 260px leaves the react-flow pane
under 220px wide against the default 1280px e2e viewport), not a rare timing artifact by itself. What
makes the resulting test FAILURE rare (~2-3% in CI; reproduced offline at a higher rate under the
same artificial-contention method task #33 used, since contention widens the window during which
Playwright's own actionability retry can land badly) is that most of the time either the click lands
on a still-genuinely-clickable part of the header, or a real form control in this panel happens to
sit at that point and merely eats the click harmlessly — but when a plain, non-interactive label cell
is what's there (e.g. a Ports-table `<td>`), the click is silently swallowed: nothing gets
(re)selected, so a subsequent `Delete` keypress has nothing to act on, and the node survives. Fixed
in `graph-canvas.css` (`.gcanvas-details-panel`, see that rule's own doc comment for the full
writeup): the panel's PASSIVE content (headings, labels, port-status text, the graph-summary counts)
never needs to be a click TARGET — only its real form controls do — so the panel gets `pointer-events:
none` with `auto` re-enabled on every actual control class `node-details.tsx` renders
(`button`/`input`/`select`/`a`), so a stray click that lands on the panel's passive surface falls
through to whatever's genuinely underneath instead of silently deselecting/no-op'ing, while every
real control (the collapse toggle, every declaration/target selector, config checkbox/generic field,
`TypedLiteralEditor`'s numeric/color inputs, "Retarget…"/"Reveal in viewport") keeps working exactly
as before, selected node or not. Deliberately broader than "only when nothing is selected" (the
initial hypothesis this task started from): the reproduction above landed with a node ALREADY
selected (this panel showing that node's own full details, not the empty graph-summary state), so
gating purely on selection state would have left the confirmed failure unfixed — gating on
interactivity per element instead covers both states, and the empty/graph-summary state (zero real
controls) ends up fully inert as a strict consequence, not a special case. Regression coverage:
`e2e/graph-canvas.spec.ts`'s "details panel's passive surface never intercepts pointer events" test
asserts the CSS contract directly (computed `pointer-events`, no timing dependency) — the pre-existing
"deleting a node" test's continued stability under the same repeat-each-under-contention method used
to reproduce this (0 failures across 100 repeats post-fix, vs. reproducible failures pre-fix at the
same contention level) is the behavioral proof the specific repro case stays fixed.

Follow-up (systemic e2e CI stability pass): the node-click/resize race task #33 (above) named and fixed
in `e2e/graph-canvas.spec.ts` itself turned out to be UNGUARDED in several other specs that also drive
`GraphView` — `e2e/graph-literal-editors.spec.ts`, `e2e/pointer-picker-dnd.spec.ts`,
`e2e/graph-variables.spec.ts`, `e2e/usage-mapping.spec.ts`, and (a different `GraphView` instance,
`specs/ux-audio-graph.md`'s canvas) `e2e/audio-graph-editing.spec.ts` — none of which called
`nodesDimensionsSettled()` before a bounding-box-dependent click. Reproduced two of these offline under
the same artificial-CPU-contention method task #33 used (multiple suspect spec files run together,
`--repeat-each` under a `taskset`-pinned Playwright run sharing 4 cores with real concurrent ELK-layout/
GPU work — the cross-file contention `playwright.config.ts`'s own `workers` comment documents CI
hitting): `e2e/graph-literal-editors.spec.ts`'s float3/color-picker tests failed with
`.gcanvas-root`/a neighboring row intercepting a `pointer-icon`/header click right after a
`pointer-picker.confirm` retarget resized the node's card; `e2e/pointer-picker-dnd.spec.ts`'s search-filter
test failed the same way right after a palette-add. A THIRD, previously-unknown mechanism also
reproduced in `e2e/graph-canvas.spec.ts` itself despite already having the guard: its "event/onSelect
target chip" test clicks a chip on node 2 immediately after adding it, but never called
`waitForNodesSettled` there — the failure was node 1's HEADER (an existing, unrelated node) intercepting
the click, not node 2's own geometry. Root cause: `GraphView`'s `elkPositions`-driven node-recompute
effect (`graph-view.tsx`, the `useEffect` that calls `setNodes(rfNodes)` on every `graph`/`elkPositions`
change) touches EVERY currently-rendered node's position/size on ANY graph-shape change, not just a
newly-added node's own — so a still-settling EXISTING node can shift too. Fixed by adding the same
`waitForNodesSettled` (and, where the click was on a node's own testid, switching to its header) call
to every one of the above call sites, factored into a new shared `e2e/graph-canvas-test-helpers.ts`
(`waitForNodesSettled`, parametrized by test-hook key for the audio canvas; `clickNodeHeader`) rather
than each file re-implementing its own local copy, and documented as the standing e2e convention (see
this repo's e2e testing note) so future canvas specs pick it up by default instead of rediscovering
task #33's finding piecemeal, file by file.

Follow-up (`GraphCanvasTestHook` gains `simulateMoveNode`, found building `@gltf-studio/audio-canvas`'s
own `e2e/audio-graph-gaps.spec.ts` terminal-node position-persistence coverage, M7 audio pass 1-2/3):
`<ReactFlow fitView minZoom={0.05}>` can zoom a small, widely-ELK-spaced graph out far enough (observed
~0.1x for a 3-node audio graph) that a node card collapses to a few CSS pixels tall on screen — a raw
pixel-coordinate `page.mouse` drag at that scale is unreliable regardless of how carefully a spec zooms
back in first, since react-flow's own internal zoom/pan-settled bookkeeping debounces independently of
when the rendered bounding box visibly stops moving. Same fix as `simulateConnect`'s own precedent
(`UX-509`'s implementation note above): `graph-view.tsx`'s `GraphCanvasTestHook` gained a
`simulateMoveNode(nodeId, x, y)` method that invokes the SAME `onMoveNode` handler a real node-header
drag triggers directly, bypassing raw pointer choreography and React Flow's own drag-gesture
recognition — every bit of REAL downstream application logic (`GraphEdit`/`AudioGraphEdit.
setNodePosition`, `dispatchCommand`) still runs. Available on both canvases (`__gltfStudioGraphCanvasTest`
and `__gltfStudioAudioGraphCanvasTest`) since it lives on the one shared `GraphView` component (`UX-600`).

Follow-up (task: zero the flake ledger — the "deleting a node" test's flake lineage: #28/#31/#33/#35/
#45/#64, this time root-caused all the way to a real product race rather than another test-side
geometry gap): with tasks #33/#35/#39/#47's guards all already in place (`waitForNodesSettled`, header
clicks, the details-panel `pointer-events` fix), the test could STILL occasionally fail — instrumenting
`graph-view.tsx`'s own click/delete path live (logging the click's real DOM target, `handleRemoveNodes`
call sites, and this canvas's own `selectedNodeIndex`) during a captured failure, then reading
`@xyflow/react`'s (v12.11.2) own source, found the actual mechanism: the click always lands correctly
and this canvas's own `selectedNodeIndex` prop updates correctly and immediately — the bug is
downstream of both. React Flow's BUILT-IN `deleteKeyCode` handling (`useGlobalKeyHandler`) does not
consult this canvas's controlled `selectedNodeIndex`/`selected` prop directly on a keypress; it reads
`.selected` off React Flow's OWN internal store, which `StoreUpdater` keeps in sync with the `nodes`
prop via a plain `useEffect` — flushed ONE COMMIT AFTER the click that changed `selectedNodeIndex`
lands, not synchronously with it. A `Delete`/`Backspace` keydown dispatched before that effect runs
(trivially fast for two back-to-back Playwright commands; equally plausible for a real user's fast
click-then-Delete) finds React Flow's internal store still showing nothing selected, so the built-in
handler silently deletes nothing — no exception, `onBeforeDelete` never even called, just a node that's
still there. A genuine latent product race, not a test-timing artifact or a wrong click target. Fixed
at the source: `graph-view.tsx` now disables the built-in handling (`deleteKeyCode={null}`) and
installs its own `Delete`/`Backspace` keydown handler driven entirely by this canvas's OWN
`selectedNodeIndex` (never stale, no intermediary to lag), calling `reactFlow.deleteElements({ nodes:
[{ id }] })` — the same imperative API `useGlobalKeyHandler` itself calls internally, so
`handleBeforeDelete`'s edge-cascade fixup (`DOC-019`) and every other delete side effect are reused
unchanged; only WHICH node id(s) to pass is now decided from authoritative state instead of a
possibly-stale internal mirror. Mirrors React Flow's own `isInputDOMNode` guard (ignore the keypress
while focus is inside a text field/contenteditable/`.nokey`-scoped element) so a literal-input's own
Backspace editing is unaffected. Verified: 90/90 clean across repeated runs (uncontended — the fix
removes the race by construction rather than narrowing a timing window, so no contention is needed to
demonstrate it holds) plus the pre-existing `--repeat-each`-under-contention regression coverage this
test already carries.

Follow-up (same task: graph-literal-editors.spec.ts's pointer-icon-click race, resurfaced in #64's
CI): a FOURTH variant of the SAME click/resize race class task #33/the "systemic e2e CI stability
pass" above already named twice, found via the same live-instrumentation method (logging every native
mousedown's `document.elementFromPoint` alongside `graph-view.tsx`'s own ELK-positions-driven
node-recompute effect runs) against a real repro: `elFromPoint` at mousedown correctly resolved to
`gcanvas.pointer-icon.2` — already-`waitForNodesSettled`-guarded, per task #39/#47's convention this
file already follows — yet the resulting click fired React Flow's `onPaneClick` instead of the
button's own handler (React Flow's own pane-click guard checks `event.target === paneEl` directly,
not a `stopPropagation` race — proof the click's REAL target drifted between mousedown and mouseup,
not that Playwright aimed at the wrong point). Root cause: that recompute effect's own `setNodes`
call — already known (task #33/the systemic pass) to be able to move a node's geometry after
`nodesDimensionsSettled()` reports quiet, when a late async ELK-layout-worker result lands — ALSO
calls `setNodes` with a brand-new array (fresh `data` object identities every run, unconditionally)
even on a run that changes NO node's numeric geometry at all; React Flow's `StoreUpdater` compares
that prop by reference, so it re-syncs its internal store (and re-renders every node) regardless. The
existing debounce (`lastDimensionsChangeAtRef`) only bumped on a run with an actual x/y/width/height
delta, so a late, geometry-neutral ELK result could still land in the "quiet" window
`nodesDimensionsSettled()` had already reported, unsettling the DOM out from under a click already in
flight. Fixed by bumping the SAME debounce on EVERY run of that effect, not only ones with a numeric
delta — this effect's `nodes` output reaching React Flow is always a fresh reference either way, so
any run is "still settling" from a caller's own perspective; no second readiness signal for callers to
juggle. Verified: 90/90 clean (interleaved with the delete-node regression above) across repeated
uncontended runs.

## Implementation notes (2026-11-03, gltf-interactivity 0.4.0)

- `validateInteractivityGraph` (`validation.ts`) keeps surfacing the structural `@gltfi/verify` `validateGraph` diagnostics per node (those now follow the spec's full Validation algorithm, including empty-array / backward-flow rules) and calls `importGraph(graph, { validate: false })` for the IR-import and `checkModule` sources, so an invalid graph yields diagnostics rather than a thrown `InteractivityValidationError` (which `safeRun` would have flattened into a `GCANVAS-VALIDATOR-THREW` entry). The Khronos corpus fixtures under `src/fixtures/` (used for mapping/layout only) contain backward flows the new rules reject; the validation test now asserts that GV156 is reported against the right node instead of expecting `ok: true`. No requirement change.

## Open questions

- OPEN(UX-palette-fold-tbd): the approved mockup shows all nine categories flat and unfolded —
  the adopted default for v1 — but whether low-traffic categories (candidates: `type`, `ref`,
  `debug`) should fold into an "advanced" disclosure to reduce palette scroll is an open
  presentation question for a later pass, not resolved by this freeze.
- OPEN(UX-graph-invalid-edge-tbd): the behavior-graph canvas has no example of an invalid/rejected
  edge in the approved mockup (unlike the audio graph, `specs/ux-audio-graph.md`'s `UX-603`);
  whether the same dashed-edge treatment applies here is not specified.

- Implementation note (2026-11-03): variable labels (subtitles, Variables panel, node-details picker) now read `id ?? name`, because `@gltfi/ir`'s `exportGraph` (gltf-interactivity 0.3.0) writes `name` for script-authored variables; renames/new variables still write `id`. Float literals/defaults can now be NaN upstream (spec corpus f99d9b6); the literal editors are unchanged and still default new floats to 0.

Follow-up note (e2e settle flake fix): rebuilding the React Flow node array (selection, diagnostics, a late ELK result) preserves each node's last `measured` size, so a rebuild never leaves a node unmeasured; `nodesDimensionsSettled()` can therefore always converge. No requirement change.

- Implementation note (2026-11-03, gltf-interactivity 0.4.0): `animation/start|stop`'s `values.animation` is a `ref`; the spec, `@gltfi/runtime` (`parseAnimationRef`) and the load-time validator (GV152) require the JSON Pointer string `"/animations/N"`. Studio used to write the bare clip index `N` (drop-menu `animation-start|stop`, the details-panel clip selector, the scene-tree "attach on select -> play animation" action), which the runtime could never resolve (the node always took `err`). All writers now emit `"/animations/N"` (`animation-ref.ts`: `animationRefPointer`); readers (`op-node.tsx` card label, `node-details.tsx` selector, `usage-index`) accept both the pointer and the legacy bare index so older documents still map. No requirement change; `e2e/play-validation.spec.ts` and `pointer-picker-dnd.spec.ts` show the editor-in-progress state (unwired inputs, GV164) is tolerated by `expectNoStructuralErrors`.

- Implementation note (2026-11-04, narrow layout): when the canvas root is narrower than 1100px (measured with a ResizeObserver on `gcanvas.root`, not the window) the palette (`UX-500`) and details panel (`UX-507`) start as their collapsed rails; expanded, they float over the pane as overlays (an in-flow rail-width spacer keeps the pane width fixed, so opening/closing/selecting never moves the canvas), selecting a node opens the details overlay, and the minimap shrinks to 110x74. Wider canvases keep the in-flow three-column layout. A later resize never overrides a user's explicit toggle. Covered by `e2e/graph-pane-width.spec.ts`.

- Implementation note (2026-11-04, no requirement change): `graph-edit-ext.ts` gains `pointerScaffoldCommands`/`neutralPointerValue`; the scene-tree drop of `pointer/set|interpolate` (UX-508) now seeds `value` (current property value), and for interpolate `duration` 1 / `p1` [0,0] / `p2` [1,1]; `setPointerConfig` (UX-906) re-seeds a type-mismatched `value` literal on retarget. See `specs/ux-shell.md`.

- Implementation note (2026-12-02, KHR_interactivity registry aligned to the spec): the vendored `@gltfi/kernel` registry no longer carries the non-spec `stopPropagation` configuration on `event/onSelect|onHoverIn|onHoverOut` nor `onSelect`'s `selectedNodeIndex` output (Studio never read the latter; the `selectedNodeIndex` identifiers in `graph-canvas`/`graph-view` are the canvas's own graph-node selection). `map-graph.ts`: custom-event payload ports (`event/send` inputs, `event/receive` outputs) come from the event declaration (`events[configuration.event].values`), and `MappedNode.handlerTarget.stopPropagation` is now derived from the graph (`stop-propagation-graph.ts`'s `findStopPropagationNodes`: an `event/stopPropagation` node whose `event` input refs the handler's `event` output) instead of read from configuration; `handlerTarget.legacyStopPropagation` flags a leftover legacy config key. Writers are `graph-edit-ext.ts`'s `setHandlerStopPropagation` (add/remove, one command) and `migrateLegacyStopPropagation` (legacy conversion, one command); the config-based path is gone. Legacy documents are handled like the `/animations/N` legacy-index note: readers tolerate the old data, a warning (`GCANVAS-HANDLER-STOP-LEGACY`) surfaces it, and the user converts it on demand (an undoable command, never a silent on-open rewrite that would dirty the document). Covered by `UX-512`/`UX-513` tests in `map-graph.test.ts`, `graph-edit-ext.test.ts`, `validation.test.ts` and `e2e/graph-canvas.spec.ts`.

- Implementation note (2026-12-02, export of legacy handlers): an unconverted legacy document never EXPORTS the non-spec `configuration.stopPropagation`. Every export path — Export .glb/.gltf (`UX-112`), Export as glTF 2.0 / 2.1, and Share/download (`UX-126`) — runs the document through `packages/app/src/lib/legacy-export.ts`'s `withSpecCorrectHandlers` first, which applies `migrateLegacyStopPropagation` to a COPY: the exported graph has a real wired `event/stopPropagation` node when the legacy value was `true` and never carries the key. The open document, its undo history and the autosaved project are untouched (autosave deliberately does not use it, so the on-demand "Convert legacy config to node" card action and its warning keep working). Covered by `UX-513` tests in `packages/app/src/lib/legacy-export.test.ts` and `e2e/export.spec.ts`.
