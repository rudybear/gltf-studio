# 3. Vendor @gltfi/* and the three.js adapter as tarballs, not npm ranges

Status: active

## Context

`gltf-studio` reuses substantial code from the `gltf-interactivity` transpiler monorepo
(`@gltfi/kernel`, `@gltfi/ir`, `@gltfi/gltf`, `@gltfi/emit-ts`, `@gltfi/parse-ts`, `@gltfi/verify`,
`@gltfi/runtime`, `@gltfi/runtime-lib`) and the `@gltfi/three-adapter` package from
`gltf-interactivity-three`. None of these are published to npm yet (blocked on an `npm login` step
outside this repo's control — see `gltf-interactivity-three`'s `INTEGRATION-NOTES.md` F7 for the
history). `gltf-interactivity-three` and `gltf-interactivity-vscode` already solved this exact
problem with a vendoring script; this ADR adopts the same pattern rather than inventing a new one.

## Decision

`scripts/refresh-vendor.mjs` builds the sibling monorepos (`../gltf-interactivity`,
`../gltf-interactivity-three`, assumed checked out next to this repo — the existing convention)
and `pnpm pack`s each vendored package into `vendor/*.tgz`, committed to git. `pnpm-workspace.yaml`
declares an `overrides` entry per vendored package name pointing at its tarball, so any
occurrence of that package name anywhere in the dependency graph — direct or transitive — resolves
to the exact committed bytes regardless of the semver range a consumer declares.

At M0, nothing in this workspace depends on the vendored packages yet (`engine-api` and
`contract-tests` are types-only/dependency-free per the program plan's M0 scope) — the overrides
are wired and inert. Running `refresh-vendor.mjs` against the real sibling monorepos and producing
valid, correctly-scoped tarballs is what "proves the pipeline" for M0; the packages doing real
`import`s of `@gltfi/*` (`engine-three`, `script-panel`, `play`, etc.) arrive in later milestones.

## Consequences

Zero registry dependency for these packages, and pinned exact bytes (no surprise upstream changes
mid-milestone). The tradeoff is a manual refresh step (`pnpm refresh:vendor`) whenever the sibling
monorepos' relevant packages change, and a larger git history from committed tarballs — accepted as
a one-line migration to ordinary npm ranges once publishing unblocks (no code changes needed, only
`pnpm-workspace.yaml`'s `overrides` and each consumer's declared range).

## Addendum (2026-11-02): `@gltfi/runtime` now comes from npm

`@gltfi/runtime@0.1.0` is published to npm (a self-contained, zero-dependency ES2020 bundle of the
reference interpreter). It is no longer vendored: `packages/play` and the root workspace declare
`"@gltfi/runtime": "^0.1.0"`, `vendor/gltfi-runtime-0.0.1.tgz` and its `GLTFI_PACKAGES` entry in
`scripts/refresh-vendor.mjs` are removed, and `pnpm-workspace.yaml` carries a `"^0.1.0"` range
override (not a tarball) so the vendored `@gltfi/three-adapter` and `@gltfi/parse-ts`, which still
declare the exact `0.0.1`, resolve to the registry release as well. All other packages named in
this ADR (including `@gltfi/runtime-lib`, also on npm) stay vendored; the Decision above is
otherwise unchanged.

2026-11-03: `@gltfi/runtime` bumped to `^0.1.1` (range override and `minimumReleaseAgeExclude` now `@gltfi/runtime@0.1.1`); the vendored `@gltfi/*` tarballs were re-packed from the monorepo at gltf-interactivity 0.3.0 (3b5c146). `@gltfi/runtime-lib@0.1.1` is on npm too but stays vendored so it remains byte-matched to the vendored `emit-ts` output.

2026-11-03 (gltf-interactivity 0.4.0 / `@gltfi/runtime` 0.2.0 / `@gltfi/runtime-lib` 0.2.0): `@gltfi/runtime` bumped to `^0.2.0` (`minimumReleaseAgeExclude` now `@gltfi/runtime@0.2.0`); the vendored `@gltfi/{kernel,ir,gltf,emit-ts,parse-ts,verify,runtime-lib}` tarballs were re-packed from the monorepo at bfef85f. `@gltfi/runtime-lib` stays vendored (byte-matched to `emit-ts`). `@gltfi/three-adapter` and the audio-graph tarballs were NOT touched. `SentEvent.payload` is widened in `@gltfi/runtime` too, so `engine-host.ts`'s cast is gone. New in this release and how studio handles it:

- **Load-time validation** (`InteractivityValidationError`, `{ validate: false }` opt-out). Play refuses a spec-invalid graph for both engines and shows the diagnostics (`PC-012`, `UX-132`). Per `importGraph`/`resolveGraph`/`createRuntime`/`createEngine` call site: `packages/play` `engine-host.ts` (`resolveGraph`, `new InteractivityRuntime`, `importGraph`, runtime-lib factory) VALIDATES (default) - running an invalid graph is exactly what the spec forbids; `script-panel` `buildEmitView` uses `{ validate: false }` (the Script tab renders in-progress graphs; the debug-play pipeline only calls it after `resolveGraph` validated); `graph-canvas` `validateInteractivityGraph` uses `{ validate: false }` (the canvas already shows `@gltfi/verify`'s per-node validation diagnostics; a throw would be flattened into `GCANVAS-VALIDATOR-THREW`); `agent-shared` `validateProposalGraph` (copilot proposals) uses `{ validate: false }` (structural `validateGraph` findings are already reported; import/`checkModule` still run); `script-panel` `exportGraph`/Apply and `equivalence.ts` only EXPORT (no validation: the user may Apply a work-in-progress script); Export (topbar) writes the document as authored - studio edits possibly-invalid graphs by design and surfaces validity at the canvas and at Play, it does not gate saving or exporting; `usage-index`, `cross-highlight` and `script-breakpoints` do not call `importGraph` themselves (they consume `buildEmitView`'s `validate:false` module); `scripts/make-sample.mjs` / `make-champagne.mjs` use `resolveGraph`/`InteractivityRuntime` with the default (generators fail fast on an invalid asset). Fixtures that are played were normalised to the wire form (no empty `variables`/`events`, no empty `configuration`/`values`/`flows`).
- **`exportGraph` omits empty arrays / `GraphJson` members are optional**: no studio code read those members off `exportGraph` output without a guard, so no code change was needed there. The editor now matches on the way in (`DOC-067`): `GraphEdit.ensureGraph` omits empty `variables`/`events` and removing the last variable/event drops the member.
- **`samples/champagne.glb`** carried `events: []` (rejected by validation) and was regenerated with `pnpm champagne`; `packages/play/src/sample-assets.test.ts` asserts playground, r4-racer and champagne all validate (`validateExtension`) and run in the interpreter; the e2e gallery tests run them under both engines.
- **`runtime-lib` `engine.setActiveCamera`**: the compiled engine is now fed the viewport camera every tick like the interpreter (`PC-011`); the snapshot-only limitation is gone.
- **`EventBus`** (inter-GLB event forwarding between joined runtimes): not used; studio is single-document.

2026-11-04 (`@gltfi/three-adapter` 0.1.0 from npm): `@gltfi/three-adapter` is no longer vendored. `packages/engine-three` depends on `"^0.1.0"` from the registry (peer `three >=0.180.0`; it depends on `@gltfi/runtime ^0.2.1` and no longer on `@gltfi/kernel`), `vendor/gltfi-three-adapter-0.0.1.tgz`, its `pnpm-workspace.yaml` override and its `refresh-vendor.mjs` step are removed, and `minimumReleaseAgeExclude` gains `@gltfi/three-adapter@0.1.0`. `pnpm why @gltfi/runtime` shows a single `0.2.1`. `@gltfi/runtime` 0.2.2 `@gltfi/runtime` is bumped to `^0.2.2` (override, root/app/play deps, `minimumReleaseAgeExclude` `@gltfi/runtime@0.2.2`; adds root exports `assertValidGraph`/`assertValidExtension`/`ActiveCameraProjection`, explicit error message, extension tags on exported declarations; no studio code change needed). `@gltfi/kernel` stays vendored: `packages/graph-canvas` and `usage-index` still import it. API changes and studio's choices:

- **`validate`**: studio only uses `registerInteractivity` (index tables for the edit viewport), never `ThreeInteractivityHost`. The plugin's `validate` option defaults to off and `render-host.ts` relies on that default (no explicit flag), so the edit viewport opens any document; validation is enforced at Play by `PlayController` (`PC-012`/`UX-132`, as above). The 2026-11-03 per-call-site validate-vs-`{validate:false}` choices are unchanged.
- **Active camera**: the adapter's new per-tick `setActiveCamera` feed only happens inside `ThreeInteractivityHost` when given a `camera`. Studio does not use that host, so `PlayController` remains the single feeder of the active camera (`PC-011`); there is no double feed. If studio ever adopts `ThreeInteractivityHost`, omit its `camera` option.
- `SentEvent` payload type and the re-exported `EngineLike` need no studio change.

## Addendum (2026-12-01): glTF 2.1 — `@gltfi/runtime` 0.3.0 and `@gltfi/three-adapter` 0.2.0 vendored again (TEMPORARY)

glTF 2.1 support (`specs/gltf-2-1.md`) needs `@gltfi/runtime` 0.3.0 (2.1 Object Model pointers, `visible` animation channels, `validateGraphPointers`) and `@gltfi/three-adapter` 0.2.0 (`registerInteractivity` 2.1 front door, external assets, nested engines), neither published yet. `vendor/gltfi-runtime-0.3.0.tgz` and `vendor/gltfi-three-adapter-0.2.0.tgz` are committed, `pnpm-workspace.yaml`'s `overrides` point `@gltfi/runtime` / `@gltfi/three-adapter` at them (commented TEMPORARY, with matching `minimumReleaseAgeExclude` entries), and the consumers declare `^0.3.0` / `^0.2.0`. **When both are published: revert the two overrides to the npm ranges (`"^0.3.0"`, `"^0.2.0"`), delete the two tarballs and the TEMPORARY comments; no code change is needed.** The other `@gltfi/*` tarballs (`kernel, ir, gltf, emit-ts, parse-ts, verify, runtime-lib`) were re-packed from `gltf-interactivity` at 4be07e4 (`pnpm pack` per package; `scripts/refresh-vendor.mjs` also rebuilds the audio tarballs, which were deliberately left untouched). No API drift needed code changes beyond the new `@gltfi/gltf` exports the studio now uses (`validateGltf21`, `convertGlbV3ToV2`, `downlevelTo20`, `getBufferBytes`) and the `@gltfi/kernel` import in `packages/play`.

### Addendum 2026-12-03: runtime 0.3.1 / three-adapter 0.2.1 / runtime-lib 0.3.1

Re-vendored from gltf-interactivity f7262ac (six KHR_interactivity spec deviations fixed: input flow socket names, unsupported operations no longer run `out`, absent `*.length` reads 0, matrix-only node translation/rotation/scale, escaped `~1`/`~0` template ids, simultaneous `variable/set`). `vendor/gltfi-runtime-0.3.1.tgz`, `vendor/gltfi-three-adapter-0.2.1.tgz` and `vendor/gltfi-runtime-lib-0.3.1.tgz` (renamed from `-0.0.1`; `packages/play` now pins `@gltfi/runtime-lib` 0.3.1) replace the previous tarballs; kernel/ir/parse-ts/verify were re-packed. `gltf`/`emit-ts` tarballs are unchanged (no source changes upstream). The "when published, revert the overrides" instruction above applies to the 0.3.1 / 0.2.1 versions.

Re-vendored `@gltfi/three-adapter` 0.2.2 (gltf-interactivity-three main): KHR_texture_transform pointer writes now rebuild `texture.matrix` in the glTF T*R*S order and set `matrixAutoUpdate = false`, matching three.js r186+ GLTFLoader (found by gltf-cts under three.js 0.187; also corrects rotation + non-uniform scale on 0.180). `vendor/gltfi-three-adapter-0.2.2.tgz` replaces 0.2.1.

Re-vendored `@gltfi/three-adapter` 0.2.3 (gltf-interactivity-three de759ee): glTF camera pointers (`/cameras/{}/perspective/{yfov,aspectRatio,znear,zfar}`, `/cameras/{}/orthographic/{xmag,ymag,znear,zfar}`) now drive the cameras GLTFLoader created instead of being recorded as unknown pointers (found by gltf-cts). `vendor/gltfi-three-adapter-0.2.3.tgz` replaces 0.2.2.

### Addendum 2026-12-23: runtime / runtime-lib / kernel / gltf / verify from gltf-interactivity 019cd69

Re-vendored from gltf-interactivity 019cd69 (`pnpm build && node scripts/pack-npm.mjs` there for `runtime` and `runtime-lib`, `pnpm pack` in `packages/{kernel,gltf,verify}`), in a clean clone. `vendor/gltfi-runtime-0.3.3.tgz` and `vendor/gltfi-runtime-lib-0.3.3.tgz` replace the 0.3.1 tarballs. `ir` and `emit-ts` pack to the same content as before and `parse-ts` differs only in the key order of its `package.json`, so those three tarballs are unchanged; `three-adapter` is not from that repo and is unchanged.

- **Version**: 0.3.3 is what 019cd69's `package.json` says; no number was invented here. The commit is ahead of the 0.3.3 changelog entry: the `staticGraph` option and `notifyGraphChanged` are listed under "Unreleased". So the "when published, revert the overrides" instruction above now needs a published release that contains `staticGraph`. An older one does not know the option: `packages/play` then fails to type-check, and `packages/play/src/static-graph.test.ts` fails.
- **What changed for the studio**: `pointer/interpolate` of a FLOAT `KHR_texture_transform/rotation` is linear; the texture-transform pointers of `KHR_materials_diffuse_transmission` and `KHR_materials_retroreflection` are in the Object Model; `spliceGraph` keeps a literal `-0`; `@gltfi/verify` compares sequence / multiGate outputs in the spec's socket order (the Script tab's equivalence check); the interpreter's write path, value cache and cycle guard are faster.
- **Static graph mode** is on for the interpreter: `PC-014` in `specs/engine-api.md`.
