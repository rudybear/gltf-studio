# samples/playground.glb

A small, generated (never hand-authored) glTF scene exercising every shipped `gltf-studio`
feature end to end: the viewport, inspector, behavior-graph editor, script tab, both play engines,
audio, and Copilot. It is the source `pnpm sample` (`scripts/make-sample.mjs`) builds and
verifies — that script is the source of truth; this file is a checked-in, deterministic build
artifact of running it.

**Test-only as of `specs/ux-shell.md` UX-120** (supersedes UX-119): this asset is no longer part
of the shipped app — it is not copied into `packages/app/public/` (see `copy-sample.mjs`) and the
starter gallery's old "Playground" card that used to fetch and load it is retired, replaced by an
"Empty scene" card that builds a blank document in memory instead (user feedback: the Playground
default was confusing on first run). `playground.glb` still exists purely as a committed,
deterministic e2e fixture — `e2e/golden-path.spec.ts` loads it directly off disk through the top
bar's Import control (`topbar.import-input`) rather than through any gallery card. You can still
drag/pick it through **Import** by hand if you want to explore it interactively; `pnpm sample`
still regenerates and verifies it exactly as before.

## What's in it

- **Scene**: a Ground plane, three distinct meshes with their own materials (a red
  **SpinningCube**, a green **ButtonSphere**, a blue **TogglePillar**), a point light (**Lamp**),
  and a camera (**Cam**) — all flat children of one **Root** node.
- **Audio**: a **Speaker** node carrying a positional `KHR_audio_emitter` whose one source plays
  an embedded, generated WAV beep, routed through a one-node `KHR_audio_graph` gain chain.
- **Behavior graph** (`KHR_interactivity`): 
  - `event/onStart` sets a `ready` variable.
  - `event/onTick` continuously rotates **SpinningCube** (a running `angle` variable driving
    `math/quatFromAxisAngle` into `pointer/set`).
  - `event/onSelect`, scoped to **ButtonSphere**, flips a `toggled` variable, animates
    **TogglePillar**'s height via `pointer/interpolate`, and re-triggers the beep via the
    audio-emitter "playing" trigger pointer.

## What to try

1. **Viewport + Inspector**: click **ButtonSphere** — the Inspector shows its identity and
   transform. Try the move/rotate/scale gizmo (`W`/`E`/`R`).
2. **Behavior graph** (bottom dock, "Behavior graph" tab): the graph above is all real, editable
   nodes — search the palette, add a node, drag a connection, click a `pointer/set`'s pointer icon
   to retarget it through the pointer picker.
3. **Script tab**: the same graph as real, readable/editable TypeScript-flavored code
   (`rt.onTick(...)`, `rt.onSelect(...)`) — edit it and hit Apply to write the change back to the
   graph, or watch the EQUIV/DIVERGED badge track whether your edit still matches the graph.
4. **Play** (top bar's play controls, either engine): press ▶ — **SpinningCube** keeps rotating
   (watch the `angle` variable in the live overlay), and clicking **ButtonSphere** in the viewport
   toggles **TogglePillar**'s height and re-plays the beep (Audition it once from the Inspector
   first, in the same session, so its `AudioContext` exists).
5. **Audio graph** (bottom dock, "Audio graph" tab): the Speaker's source → gain → emitter chain,
   read-only and lint-checked.
6. **Copilot** (right panel): select a node and try a prompt like "spin when clicked" or "add 2
   cubes" — review the proposed graph/scene changes before accepting.
7. **Export**: `Export .glb` writes the current document back out, byte-preserving wherever it can.

See `e2e/golden-path.spec.ts` for a scripted walk through this exact journey.

# samples/r4-racer.glb

A complete top-down racing game (26 scene nodes, a 366-node `KHR_interactivity` behavior graph,
15 variables) whose entire logic — steering, lap-checkpoint gating with anti-cheat, boost,
off-track slowdown, a 12-step finish celebration, and an AI rival — lives inside this one `.glb`.
Unlike `playground.glb`, this is **not built by this repo**: it's a vendored, unmodified copy of
`dist/r4.glb` from the sibling
[`gltf-interactivity-game`](https://github.com/rudybear/gltf-interactivity-game) repo's own
build pipeline (`pnpm release`, byte-reproducible there from `src/game.template.ts` — see that
repo's README for the full authoring/compile/splice story). Do not hand-edit this file; to pick
up a change, re-run that pipeline and re-copy `dist/r4.glb` here.

Open it via the app's empty-project starter gallery's "R4 Racer" card (`viewport.gallery.card.racer`,
specs/ux-shell.md UX-120, supersedes UX-119), which fetches and imports it the same way the
retired Playground card used to. The game is authored entirely against
`onSelect`/`onHoverIn`/`onHoverOut` on three on-screen pads
(no keyboard input) — in the editor, enter play mode and click the steer/boost pads in the
viewport the same way a player would.

See `e2e/racer.spec.ts` for scripted coverage of this asset (gallery card, scene tree, graph
canvas at its real 366-node scale, script-tab decompile, and play-mode pad interaction).

# samples/champagne.glb

A procedurally generated champagne bottle (12 scene nodes: Ground, Bottle, Cork, six foam-burst
spheres, a light, a camera) whose cork pops open on click. Built entirely in-process by
`scripts/make-champagne.mjs` (`pnpm champagne`) — hand-rolled ring-segment lathe geometry for the
bottle and cork profiles (a solid of revolution, smooth per-vertex normals), a synthesized
"cork pop" WAV (a ~5ms noise transient, a low thump, and a soft filtered-noise fizz tail — all
deterministic via a seeded PRNG, no `Math.random()`), and a `KHR_interactivity` graph authored as
real TypeScript ("GIscript") rather than hand-poked JSON — the ONE gallery asset that showcases the
transpiler pipeline itself: `@gltfi/parse-ts`'s `parseModule` compiles the source to IR,
`@gltfi/ir`'s `exportGraph` lowers that to the graph, `@gltfi/verify`'s `validateGraph` checks it
structurally, and a headless `@gltfi/runtime` interpreter run (firing `onSelect` on Cork twice —
pop, then reset) checks it behaviorally, all before the script ever writes bytes to disk.

The graph: a `popped`/`animating` variable pair gates a single `event/onSelect` on Cork (the only
selectable/hoverable node — Bottle, Ground, and the foam spheres all carry
`KHR_node_selectability`'s `selectable: false`, the same scenery convention `r4-racer.glb` uses).
First click: the audio-emitter "playing" trigger pointer fires the pop sound, six foam spheres
(initially hidden via `KHR_node_visibility`) reveal on a staggered `pointer/set` cadence, and Cork
launches on a two-phase `pointer/interpolate` arc — ease-out up-and-sideways chained (via its own
`done` continuation) into an ease-in down-and-further-sideways "fall" — with a matching two-phase
rotation tumble around one fixed axis, plus an independent small bottle recoil tilt-and-back. Second
click (once `animating` clears): Cork interpolates back to its exact authored rest pose and the foam
re-hides, `popped` clearing last — replayable indefinitely. Any click while `animating` is a no-op.

Open it via the app's empty-project starter gallery's "Champagne" card
(`viewport.gallery.card.champagne`, specs/ux-shell.md UX-120 r2), which fetches and imports it the
same way R4 Racer does. In the editor, open the Behavior graph or Script tab first — the whole
point of this asset is that its logic is small and readable enough to actually read start to
finish — then enter play mode and click the cork.

See `e2e/champagne.spec.ts` for scripted coverage of this asset (gallery card, scene tree, a real
viewport click on Cork under both the interpreter and compiled engines, graph canvas at its real
node count, and script-tab decompile).

## samples/gltf21-sample.glb

The "glTF 2.1 sample" starter-gallery card's asset (`specs/gltf-2-1.md` GTF-080): a GLBv3 whose
JSON is glTF 2.1 (`asset.minVersion` 2.1) — an orange emissive **Blinker** cube (core `visible`, a
`boundingVolume`, unique IDs), a green **Clicker** sphere and a ground. The graph pulses
`/materials/1/emissiveStrength` every tick and flips `/nodes/1/visible` when the Clicker is
selected in Play. Regenerate with `pnpm gltf21-sample` (`--check` exits 1 when the committed file is
stale); the generator validates it (graph, `validateGltf21`, GV170-free pointers, a headless runtime
run) before writing. `samples/gltf-2.1/` is a copy of `gltf-interactivity`'s `fixtures/gltf-2.1`
used by the unit/browser/e2e tests.

# samples/unwrapped.glb

"glTF 2026, unwrapped": a seven-scene interactive holiday story recapping the glTF year (glTF 2.0
binary, about 7.8 MB; a 1553-node `KHR_interactivity` graph, `KHR_node_visibility`,
`KHR_node_selectability`, `KHR_lights_punctual`, `KHR_materials_unlit`,
`KHR_materials_emissive_strength`, two sounds through the draft `KHR_audio_emitter`, and one
`KHR_gaussian_splatting` primitive - a trained Gaussian-splat snowman that this editor has no splat
renderer for, so it draws the point fallback). Like `r4-racer.glb`, it is **not built by this
repo**: it is a vendored, unmodified copy of `dist/unwrapped.glb` from the separate, unpublished
`gltf-unwrapped` generator. Do not hand-edit it.

Open it via the starter gallery's "glTF 2026, unwrapped" card (`viewport.gallery.card.unwrapped`,
specs/ux-shell.md UX-134), press **Play** and click the gold markers, the paper tags and the star on
each scene's tree (the star goes to the next scene). See `e2e/unwrapped.spec.ts`.

**Credits:** models are from the [Kenney Holiday Kit 2.0](https://kenney.nl/assets/holiday-kit),
CC0. Signs, markers, sounds and other pieces are generated by the story's own scripts.
