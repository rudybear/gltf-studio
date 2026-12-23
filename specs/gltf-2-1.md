# gltf-2-1

Owns: `packages/editor-core/src/gltf21.ts`, `packages/app/src/lib/scene-source.ts`,
`packages/app/src/lib/external-files.ts`, `packages/app/src/lib/pack-gltf.ts`,
`packages/engine-three/src/gltf21-helpers.ts`, `packages/play/src/pointer-warnings.ts` and the
glTF 2.1 UI files under `packages/app/src/components/` (see `specs/ownership.json`).

glTF 2.1 (draft) support: opening, viewing, editing, saving, exporting and playing glTF 2.1 assets
(`KhronosGroup/glTF` branch `draft-2.1`, pinned by `gltf-interactivity`'s `docs/design/gltf-2.1.md`).
Built on `@gltfi/gltf` (GLBv3 container, `validateGltf21`, `downlevelTo20`, `convertGlbV3ToV2`),
`@gltfi/runtime` 0.3.0 (2.1 Object Model pointers, `visible` animation channels, GV170) and
`@gltfi/three-adapter` 0.2.0 (`registerInteractivity` 2.1 front door, external assets, nested engines)
— both consumed from `vendor/` tarballs via `pnpm-workspace.yaml` overrides until published (see
`docs/adr/0003-vendored-gltfi-tarballs.md`). Fixtures: `samples/gltf-2.1/` (copy of
`gltf-interactivity/fixtures/gltf-2.1`).

UX note: this feature shipped without a mockup round. Every UX-flavoured requirement here (marked
"adopted from existing patterns, pending owner UX review") reuses an existing studio pattern exactly
(Inspector section, Assets tab, scene-tree badge, the missing-files dialog shape, the starter-gallery
card) and is expected to be re-reviewed by the owner.

Prefix: `GTF`. Core gating rule used throughout: glTF 2.1 core properties (`visible`,
`emissiveStrength`) are active only when `asset.minVersion >= 2.1` (`asset.version` alone never
activates them).

## Requirements

### Version gating

- [GTF-001] (active) `isGltf21Active(json)` (`packages/editor-core/src/gltf21.ts`) is true iff `asset.minVersion >= 2.1` (`@gltfi/gltf`'s `minVersionAtLeast`); every studio surface that writes or offers a 2.1 core property (node `visible`, material `emissiveStrength`, their pointers) consults it, so a document below 2.1 keeps getting the 2.0 extension forms (`KHR_node_visibility`, `KHR_materials_emissive_strength`).

### Open / import

- [GTF-002] (active) Every import path (file pick, drag-and-drop, multi-file selection, folder grant) accepts GLBv3 `.glb` files and 2.1 `.gltf` files: a GLBv3 container is stored and kept as GLBv3 (`Container.glbVersion === 3`), and `validateGltf21(json, container)` runs on every successful import, with each finding written to the Console (`error` severity as `error`, otherwise `warn`, as `<code> <pointer>: <message>`). Findings NEVER block the import — the studio opens what it can and says what is wrong with it.
- [GTF-003] (active) Saving is byte-preserving for GLBv3 and for 2.1 JSON: `withJson` (editor-core `save.ts`) rebuilds a container around new JSON text keeping `glbVersion`, every chunk's `encoding` and `padding` and every non-JSON chunk byte-identical (a stale JSON-chunk padding is recomputed by `writeContainer`), so a no-op save of a GLBv3 reproduces the input bytes and an edited save still parses as GLBv3.
- [GTF-004] (active) `packMultiFileGltf` keeps every 2.1 top-level member (`files`, `externalAssets`, `shapes`, `uniqueIds`, `asset.minVersion`, ...) untouched, does NOT embed `files[].uri` siblings (they stay external and are resolved at view time, GTF-006), and drops a `buffer.chunk` mapping (a packed import is a single-BIN GLBv2) with a warning in `PackResult.warnings` that the importer writes to the Console.
- [GTF-005] (active) The viewport renders 2.1 documents through `@gltfi/three-adapter`'s `registerInteractivity` front door (`gltf21` on, `validateGltf21: false` because GTF-002 owns diagnostics): a GLBv3 document is handed to `RenderHost.loadScene` as its re-serialized container bytes (`app/src/lib/scene-source.ts`, so every chunk and `buffer.chunk` survives), any other container keeps the `{json, binary}` shape; `ThreeRenderHost` keeps the adapter's SEMANTIC (original 2.1) JSON as its patch reference so core `visible`/`emissiveStrength`/`boundingVolume`/`shapes` patches classify and apply correctly.
- [GTF-006] (active) External assets (`files[].uri` referenced by `externalAssets[]` / `node.externalAsset`) resolve through the studio's own resolver — the sibling files selected/dropped together with the document, then `http(s)`, then the granted folder (`app/src/lib/external-files.ts`, same candidate-name rules as the missing-files flow). A file that cannot be resolved is skipped by the adapter (`onError: "warn"`) and reported as unresolved (GTF-050), never a fake success. Siblings and the folder grant are ephemeral (DOC-030): a reopened project shows unresolved until they are supplied again, and supplying them reloads the viewport.

### Inspector (adopted from existing patterns, pending owner UX review)

- [GTF-010] (active) `Gltf21Edit.setNodeVisible(document, node, visible)` writes core `nodes[i].visible` when minVersion >= 2.1, else `nodes[i].extensions.KHR_node_visibility.visible` (scaffolding `extensionsUsed`), always an explicit boolean (never a removal) so the render host's live-patch path has a pointer write to apply; coalesces per node.
- [GTF-011] (active) `Gltf21Edit.setEmissiveStrength(document, material, value)` writes core `materials[i].emissiveStrength` at minVersion >= 2.1, else `KHR_materials_emissive_strength.emissiveStrength` (scaffolding `extensionsUsed`); coalesces per material.
- [GTF-012] (active) The Inspector shows a "glTF 2.1" section for every selected node (`inspector.gltf21.section`) with a Visible checkbox (`inspector.node.visible`, with a `◈` pointer shortcut to the gated or extension path) that dispatches GTF-010 and renders live; its tooltip says which form (core vs extension) it writes.
- [GTF-013] (active) Every material section shows an Emissive Strength number field (`inspector.material.emissive-strength`, with `◈`) dispatching GTF-011, rendering live through the adapter's emissive-intensity pointer row.

### Shapes and bounding volumes

- [GTF-020] (active) `Gltf21Edit.addShape(document, type)` appends a built-in shape (`box|sphere|capsule|cylinder|plane`) with spec-default parameters and `Gltf21Edit.setShapeParam(document, shape, param, value)` sets one parameter inside the shape's `<type>` object (coalescing); parameters render live (the adapter's `/shapes/{}/<type>/<param>` pointer rows, mirrored into any bounding-volume helper).
- [GTF-021] (active) `Gltf21Edit.removeShape` is BLOCKED (throws `ShapeInUseError` carrying the usage count) while any node's `boundingVolume.shape` uses it (the DOC-055/DOC-066 block-don't-dangle policy); when unused it removes the shape and shifts every surviving `boundingVolume.shape`, `/shapes/N` pointer literal and `uniqueIds` pointer (GTF-032) in the same combined command.
- [GTF-022] (active) `Gltf21Edit.setBoundingVolume(document, node, {shape?, translation?, rotation?, scale?})` creates or updates `nodes[i].boundingVolume` (a missing shape creates a default box shape in the same command; only box/sphere shapes are legal and others throw) and `removeBoundingVolume` deletes it (the shape stays in `shapes[]`, DOC-050's no-GC policy).
- [GTF-023] (active) `ThreeRenderHost.setEditorHelpers` recognizes the `"bounding-volume"` helper kind: a wireframe box/sphere under the editor-overlay group (excluded from `snapshot()`, RH-034), following the node's world transform every frame and reading the adapter's live bounding-volume/shape tables so TRS and shape-parameter pointer writes show on the next frame. The Viewport sends it for every bounding-volume node when "Helpers" is on and always for the selected node.
- [GTF-024] (active) The Inspector's "glTF 2.1" section edits the node's bounding volume: `+ Add`/`Remove` (`inspector.bounding-volume.add|remove`), a Shape select over existing box/sphere shapes plus "new box/sphere", the shape's size/radius, and translation/rotation (Euler degrees)/scale rows, each with `◈`, every edit one undoable command rendering through GTF-023.
- [GTF-025] (active) Assets gains a Shapes tab (`asset-browser.tab.shapes`): every `shapes[]` entry with type, usage count and in-place parameter inputs, `+ Add shape` (`asset-browser.shapes.add`) and a delete button that is blocked with a toast for a used shape (GTF-021).

### Unique IDs

- [GTF-030] (active) `Gltf21Edit.addUniqueId/renameUniqueId/removeUniqueId` edit the root `uniqueIds` map; names are validated against the spec charset (non-empty; no `" # * , . : | ? @ < > { } [ ] / \ %` or control characters, `validateUniqueIdName`), duplicates are rejected and a pointer must resolve to an existing element outside `uniqueIds` (`UniqueIdError` otherwise); removing the last ID removes the `uniqueIds` member (an empty object is never authored).
- [GTF-031] (active) The pointer picker labels every target that has a unique ID as `name @uid` (searchable) — `uniqueIdForPointer` — for nodes, materials and shapes.
- [GTF-032] (active) Index-shifting commands keep `uniqueIds` valid (extends DOC-048..051): `SceneEdit.removeNode` and `Gltf21Edit.removeShape` DROP `uniqueIds` entries pointing at the removed element (or beneath it) — a unique ID must point at an existing element, so unlike a graph literal it is never left dangling — and shift later pointers via the existing `jsonPointerLiteral` kind (new `uniqueIdPointer` `ReferenceKind` handles the drop); `reparentNode`/`duplicateNode` change no index, so `uniqueIds` is untouched (duplicates do not inherit the original's ID). `externalAsset`/`boundingVolume.shape` indices are never node indices, so node removal needs no fixup for them, and shape removal shifts `boundingVolume.shape` (GTF-021).
- [GTF-033] (active) The Inspector's glTF 2.1 section lists/adds/removes the selected node's unique IDs (`inspector.unique-ids.*`, errors inline) and Assets gains an "IDs" tab (`asset-browser.tab.unique-ids`) listing every entry with add (name + pointer), double-click rename and remove, validation messages inline.

### Export conversions

- [GTF-040] (active) Export conversions (`exportAsGltf20`, `exportAsGltf21`) are PURE: they build NEW bytes/JSON from the open document and never mutate it, touch history or autosave; the result is delivered as a new file (`<project>-gltf2.0.glb` / `<project>-gltf2.1.glb`).
- [GTF-041] (active) `exportAsGltf20` ("glTF 2.0 (extensions)"): a GLBv3 is converted to GLBv2 with `convertGlbV3ToV2` (a conversion `@gltfi/gltf` refuses — e.g. >= 4 GiB — raises `ExportBlockedError`; unreferenced chunks are reported as dropped), then `downlevelTo20` rewrites core 2.1 properties into their 2.0 extension forms, and `asset.minVersion` is removed and `asset.version` set to 2.0. Every `downlevelTo20` report item (`converted|kept|dropped|unsupported`) is surfaced.
- [GTF-042] (active) `exportAsGltf21` ("glTF 2.1 (core)"): `KHR_node_visibility.visible` becomes `node.visible`, `KHR_materials_emissive_strength.emissiveStrength` becomes `material.emissiveStrength` (also inside graph `pointer/*` literals and animation pointer strings), `extensionsUsed`/`extensionsRequired` entries that nothing references any more are dropped, and `asset.version`/`asset.minVersion` are set to 2.1; the container (GLBv2/v3) is kept.
- [GTF-043] (active) Every conversion returns `items` and `lossy` (everything except `converted`): `files`/`externalAssets`/`uniqueIds`/`shapes`/`boundingVolume` kept-but-ignored-by-2.0-loaders, external-asset nodes `unsupported`, dropped chunks, and for the 2.1 upgrade a warning that 2.0-only viewers must refuse the file (`GTF-U-MIN`). A blocked conversion has no output.
- [GTF-044] (active) The top bar has an "Export as…" control (`topbar.export-as`, disabled without a document) opening a dialog (`export-as.dialog`, adopted from the missing-files dialog pattern, pending owner UX review): a target radio (As authored / glTF 2.0 (extensions) / glTF 2.1 (core)), the conversion summary, the lossy-items list (`export-as.lossy-list`) and — when there are lossy items — a required acknowledgement checkbox before Export (`export-as.confirm`) enables; a blocked conversion shows why and cannot be exported. Flagged items are also written to the Console.

### Scene tree and Files

- [GTF-050] (active) `ThreeRenderHost.getExternalAssets()` reports every root node carrying `externalAsset` with its loaded nested default-scene subtree (recursive, names from the nested JSON) or an honest `unresolved` state with the reason; the scene tree marks such a node with an `ext` badge (`scene-tree.row.N.external-badge`, a warning variant when unresolved) and shows the nested subtree read-only beneath it (`scene-tree.external.<node>.row.K`, not selectable or editable); an unresolved reference shows one explicit "not resolved" row.
- [GTF-051] (active) The external-asset node row has an "Open referenced asset" action (`scene-tree.row.N.open-external`) and the Files tab a per-file Open (`asset-browser.files.K.open`): the referenced file (sibling/folder/embedded `bufferView`) opens as its own new project (a `.gltf` with the other selected siblings, a `.glb` directly); when it cannot be resolved a toast says how to supply it.
- [GTF-052] (active) Assets gains a Files tab (`asset-browser.tab.files`) listing `files[]` (uri or bufferView, mimeType, aliases) with a resolved/unresolved state per entry (`asset-browser.files.K.state`), "Select files…" (siblings added to the session, viewport reloads) and "Grant folder access…" (the shared folder handle).

### Pointer vocabulary and Play

- [GTF-060] (active) The pointer vocabulary (`app/src/lib/pointer-vocab.ts`) lists the 2.1 pointers with their Object Model types: `/nodes/{}/visible` (bool, gated) and `/materials/{}/emissiveStrength` (float, gated), `/nodes/{}/boundingVolume/{translation float3, rotation float4, scale float3}` (offered for nodes that carry a bounding volume), per-shape `/shapes/{}/<type>/<param>` (box size float3; sphere radius; capsule/cylinder height, radiusBottom, radiusTop; plane sizeX/sizeZ), and read-only `/shapes.length`, `/files.length`, `/externalAssets.length` (int; offered only when the array exists), with reverse-parse for each.
- [GTF-061] (active) A gated 2.1 property (`visible`, `emissiveStrength`) is shown DISABLED with a tooltip (`GATED_21_REASON`) in the pointer picker while the document is below minVersion 2.1 (`isGatedOut`) and cannot be selected.
- [GTF-062] (active) Play surfaces the asset-aware pointer pass: `collectPointerWarnings(documentJson)` (`@gltfi/kernel` `validateGraphPointers` over every graph) yields GV170 (gated pointer below minVersion 2.1), GV171 (type mismatch) and GV172 (write to a read-only pointer); `startPlay` logs each to the Console as `[play/validation] <code> ...` WITHOUT blocking the run.
- [GTF-070] (active) Play runs 2.1 documents on runtime 0.3.0: the interpreter writes `/nodes/{}/visible` and `/materials/{}/emissiveStrength` to the render host only when minVersion >= 2.1, and the compiled engine (emit-ts + the re-vendored runtime-lib) behaves identically (covered end-to-end by the starter's Play e2e under both engines); nested external-asset graphs run as the adapter's per-instance nested engines on a shared event bus.

### Starter and templates

- [GTF-080] (active) The starter gallery has a fourth card "glTF 2.1 sample" (`viewport.gallery.card.gltf21`, adopted from the existing card pattern, pending owner UX review) loading `samples/gltf21-sample.glb`: a deterministic GLBv3 (`pnpm gltf21-sample`, `--check` fails on drift) whose graph pulses `/materials/1/emissiveStrength` every tick and toggles `/nodes/1/visible` when the Clicker sphere is selected, plus a bounding volume, a shape and unique IDs; the generator verifies it (`validateGraph`, `validateGltf21`, `validateGraphPointers`, a headless runtime run) before writing.
- [GTF-090] (active) Default assets and Copilot templates stay spec-valid and unchanged in behaviour: `default-assets.test.ts` (empty scene, mock-agent templates, Inspector "Attach behavior" actions) passes against runtime 0.3.0, and every starter asset (`samples/*.glb`, the 2.1 starter included) validates and runs in the interpreter (`sample-assets.test.ts`).

## Implementation notes

- DECISION: a `.gltf` import is still packed into one GLB (existing UX-115..117 flow); a 2.1 `.gltf` therefore becomes a GLBv2 carrying 2.1 JSON, and only a GLBv3 input stays GLBv3. `files[].uri` siblings are not embedded, to keep the spec's "relative URIs of an embedded file resolve against the parent" semantics intact.
- DECISION: validation findings never block import (GTF-002); viewing a structurally broken file may still fail in the loader, which the Console shows.
- DECISION: for a document that has BOTH `visible` and `KHR_node_visibility`, effective visibility is core AND extension (the runtime's rule); the Inspector toggle edits only the form matching minVersion.
- UNVERIFIED: converting animation `visible` channels / `KHR_animation_pointer` visibility targets between the two forms is limited to rewriting pointer strings (GTF-042); the accessor encoding (uint8 SCALAR) is kept unchanged, matching `downlevelTo20`'s own upstream open question.

- Note (2026-12-02): `collectPointerWarnings` (GTF-062) now also runs the Object Model table pass of `validateGraphPointers` against the built-in table plus Studio's registered draft audio rows (`AUDIO_OBJECT_MODEL_ROWS`, specs/engine-api.md `AH-004`): `GV173` (unknown pointer), `GV174` (type mismatch), `GV175` (write to a read-only pointer), all surfaced as Console warnings and never blocking Play.

Follow-up note (`specs/ux-shell.md` UX-146): the inspector's glTF 2.1 section is disabled while a recovery
decision is pending, as it already is during play.

## Open questions

- OPEN(GTF-sidecar-tbd): persisting the sibling files of an imported external-asset document (today ephemeral, GTF-006) would need a storage-provider addition.
