# ux-pointer-picker

Mockup snapshot: `docs/ux/mockups/mockup-v5.html` (approved at UX freeze U4 — see
`docs/ux/README.md`), the modal pointer-picker dialog (`#pointer-picker-overlay`). Specifies the
dialog every `✎` pointer-config affordance opens (from the Inspector, `specs/ux-inspector.md`'s
`UX-411`, and from graph nodes, `specs/ux-graph-canvas.md`'s `UX-509`) to choose or change a
`KHR_interactivity` pointer target.

Owns: no dedicated `specs/ownership.json` glob yet (see `specs/ux-shell.md`'s "Owns" note) — this
surface is governed indirectly via `packages/app/**`'s catch-all mapping until it earns its own
package.

Prefix: `UX`. This file owns the `UX-9xx` block.

## Requirements

### Dialog anatomy

- [UX-900] (active) The dialog is a modal with a content tree on the left and a properties panel on the right for the tree's current selection; its footer shows the currently-assembled pointer path, a type chip for that path's value type, a Cancel action, and a primary "Use pointer" action.
- [UX-901] (active) The content tree has exactly four sections, in this order: Nodes (the full scene hierarchy, indented, each with its type icon), Materials, Lights, Animations (listed by name), followed — for glTF 2.1 documents, `GTF-060` — by Shapes (one row per `shapes[]` entry) and Document (read-only `*.length` counts, present only when one of `shapes`/`files`/`externalAssets` exists); a target with a unique ID is labelled `name @uid` (`GTF-031`). (r2, full punctual-light control: adds the Lights section — one row per ROOT `extensions.KHR_lights_punctual.lights[]` registry entry, addressed by light index like Materials, never nested under whichever node(s) happen to reference it; previously three sections, Materials/Animations only.)

### Search

- [UX-902] (active) A search field filters all four tree sections and the current selection's property list simultaneously, by substring match against name/op-id.

### Property list and component expansion

- [UX-903] (active) Each animatable property row shows its name and a type chip (e.g. `float3`, `bool`, `float`); a property with more than one component (`float2`/`float3`/`float4`/`float[N]`) exposes a twisty that expands per-component rows (`/0`, `/1`, ...), each independently selectable and typed `float`.
- [UX-904] (active) Selecting a property row or one of its expanded component rows live-assembles the full pointer path and its type into the footer (`UX-900`); the "Use pointer" action stays disabled until a concrete path is selected.
- [UX-905] (active) Selecting an entry under Animations shows an explanatory note in place of a property list — animation clips are not themselves pointer targets; they are referenced from `animation/start`/`animation/stop` nodes instead.
- [UX-909] (active) Full punctual-light control: selecting an entry under Lights shows its property list gated by that light's CURRENT `type` — color and intensity always; `range` for point/spot only; `spot/innerConeAngle`/`spot/outerConeAngle` for spot only — mirroring `specs/ux-inspector.md`'s `UX-417` Light section's own field-visibility rule exactly (`lightPropsFor`, `packages/app/src/lib/pointer-vocab.ts`), so the dialog never offers a field meaningless for that light's current type. `color` is a real selectable `float3` row here (with per-component expansion, `UX-903`) even though the Inspector's own `◈` shortcut set deliberately excludes it (a native color-picker input already covers editing it there) — the pointer-picker's job is browsing every reachable property, not just the ones with a dedicated Inspector shortcut.
- [UX-910] (active) glTF 2.1 properties in the picker (adopted from existing patterns, pending owner UX review): nodes list `visible` (bool) and, when they carry a `boundingVolume`, `boundingVolume/translation|rotation|scale`; materials list `emissiveStrength`; Shapes entries list their per-type parameters; the Document entry lists the read-only counts. `visible` and `emissiveStrength` are shown DISABLED with a tooltip while the document is below `asset.minVersion` 2.1 (`GTF-061`).

### Confirming and preselection

- [UX-906] (active) Confirming "Use pointer" writes the assembled path (and its type) into the calling graph node's `config` and closes the dialog; it never applies any document mutation on its own — the written config only takes effect through whatever command/patch mechanism the surrounding node's own creation or edit already goes through.
- [UX-907] (active) Opening the dialog to retarget an existing pointer-config node preselects that pointer's tree item, property, and (if the current path addresses a specific component) its expanded component — the dialog never opens "blank" for a node that already has a pointer configured.

### Dismissal

- [UX-908] (active) Cancel, the `✕` close control, clicking the modal backdrop, and Escape all close the dialog without writing any config change, equivalently to each other.

## Open questions

_None at freeze time._

- Implementation note (2026-11-04, no requirement change): for a `pointer/interpolate` target node the picker disables non-float-family properties with a reason tooltip and `confirmPointerPicker` refuses them (GV159). See `specs/ux-shell.md`.
