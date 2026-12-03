// The Object Model rows of the DRAFT audio extensions Studio relies on, in ONE
// place. @gltfi/runtime (>= 0.3.0 with the strict Object Model gate) treats any
// pointer that is not in the glTF Object Model as invalid -- `pointer/get`
// reads `isValid` false and `pointer/set` takes `err` -- and KHR_audio_emitter
// / KHR_audio_graph are drafts, so they are not in the runtime's built-in
// table. Studio therefore registers them per runtime / engine / validator
// instance through the `objectModelExtensions` option (see
// specs/engine-api.md's "AUDIO-OM" notes). Every place that builds a
// runtime or runs the asset-aware pointer validator must pass
// AUDIO_OBJECT_MODEL_ROWS (packages/play's engine-host.ts and
// pointer-warnings.ts, scripts/make-*.mjs).
//
// Row shape == @gltfi/kernel's OmExtensionRow (declared structurally here so
// editor-core stays free of a runtime dependency): `template` uses `{}` for an
// array index, `type` is the Object Model type, `access` "rw" | "ro".
//
// Sources of truth:
//  - KHR_audio_emitter (draft, KhronosGroup/glTF PR #2137): emitters/{}/gain,
//    emitters/{}/positional/*, sources/{}/gain|playbackRate. All float, rw.
//  - `sources/{}/playing` is NOT part of any draft: it is this project's
//    one-shot playback trigger (bool, rw; any truthy write starts the source),
//    documented as nonstandard in specs/engine-api.md (AH-pointer-value-tbd).
//  - KHR_audio_graph (draft README section 12, "glTF Object Model"): graph
//    node params, `bypass`, the extended source properties and the read-only
//    `.length` pseudo-properties, copied verbatim from that table.
//  - KHR_audio_environment (this project's proposal, WebAudioHost's pointer
//    families): per-emitter directLevel/reverbLevel, environment reverb mix,
//    listener gain. All float, rw.

export type AudioObjectModelRow = {
  readonly template: string;
  readonly type: "bool" | "int" | "float";
  readonly access: "rw" | "ro";
  readonly extension: string;
};

const EMITTER = "KHR_audio_emitter";
const GRAPH = "KHR_audio_graph";
const ENVIRONMENT = "KHR_audio_environment";

function rw(extension: string, type: AudioObjectModelRow["type"], templates: readonly string[]): AudioObjectModelRow[] {
  return templates.map((template) => ({ template, type, access: "rw", extension }));
}

const EM = "/extensions/KHR_audio_emitter";
const AG = "/extensions/KHR_audio_graph";
const SRC_AG = `${EM}/sources/{}/extensions/KHR_audio_graph`;

export const AUDIO_OBJECT_MODEL_ROWS: readonly AudioObjectModelRow[] = Object.freeze([
  // KHR_audio_emitter (draft)
  ...rw(EMITTER, "float", [
    `${EM}/emitters/{}/gain`,
    `${EM}/emitters/{}/positional/coneInnerAngle`,
    `${EM}/emitters/{}/positional/coneOuterAngle`,
    `${EM}/emitters/{}/positional/coneOuterGain`,
    `${EM}/emitters/{}/positional/maxDistance`,
    `${EM}/emitters/{}/positional/refDistance`,
    `${EM}/emitters/{}/positional/rolloffFactor`,
    `${EM}/sources/{}/gain`,
    `${EM}/sources/{}/playbackRate`
  ]),
  // Nonstandard one-shot trigger (NOT in any draft; Studio's own prototype).
  ...rw(EMITTER, "bool", [`${EM}/sources/{}/playing`]),
  // KHR_audio_graph (draft README section 12)
  ...rw(GRAPH, "float", [
    `${AG}/graphs/{}/nodes/{}/params/gain`,
    `${AG}/graphs/{}/nodes/{}/params/delayTime`,
    `${AG}/graphs/{}/nodes/{}/params/frequency`,
    `${AG}/graphs/{}/nodes/{}/params/qualityFactor`,
    `${AG}/graphs/{}/nodes/{}/params/threshold`,
    `${AG}/graphs/{}/nodes/{}/params/knee`,
    `${AG}/graphs/{}/nodes/{}/params/ratio`,
    `${AG}/graphs/{}/nodes/{}/params/attack`,
    `${AG}/graphs/{}/nodes/{}/params/release`,
    `${SRC_AG}/loopStart`,
    `${SRC_AG}/loopEnd`,
    `${SRC_AG}/offset`,
    `${SRC_AG}/when`,
    `${SRC_AG}/duration`,
    `${SRC_AG}/oscillator/frequency`,
    `${SRC_AG}/oscillator/detune`
  ]),
  ...rw(GRAPH, "bool", [`${AG}/graphs/{}/nodes/{}/bypass`]),
  ...rw(GRAPH, "int", [`${SRC_AG}/priority`]),
  ...[`${AG}/graphs.length`, `${AG}/graphs/{}/nodes.length`, `${AG}/graphs/{}/connections.length`].map(
    (template): AudioObjectModelRow => ({ template, type: "int", access: "ro", extension: GRAPH })
  ),
  // KHR_audio_environment (project proposal; WebAudioHost's pointer families)
  ...rw(ENVIRONMENT, "float", [
    `${EM}/emitters/{}/extensions/KHR_audio_environment/directLevel`,
    `${EM}/emitters/{}/extensions/KHR_audio_environment/reverbLevel`,
    "/extensions/KHR_audio_environment/environments/{}/reverb/mix",
    "/extensions/KHR_audio_environment/listeners/{}/gain"
  ])
]);
