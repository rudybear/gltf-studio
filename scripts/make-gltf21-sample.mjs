#!/usr/bin/env node
// Regenerates samples/gltf21-sample.glb - the "glTF 2.1 sample" starter-gallery
// asset (specs/gltf-2-1.md GTF-080). Deterministic: built entirely in-process
// from the vendored @gltfi/* packages, byte-identical on every run
// (`pnpm gltf21-sample --check` exits 1 on drift, like gen-status).
//
// A GLBv3 container (glbVersion 3, plain-encoded JSON + BIN chunks) whose JSON
// is a glTF 2.1 asset (`asset.minVersion` "2.1") exercising the studio's 2.1
// surface:
//   nodes: 0 Root, 1 Blinker (orange emissive cube, core `visible`, a
//   boundingVolume, uniqueId "blinker"), 2 Clicker (green sphere), 3 Ground.
//   KHR_interactivity graph:
//     - event/onTick pulses /materials/1/emissiveStrength between 0.5 and 4
//       (core 2.1 pointer) with a sine of a running angle variable;
//     - event/onSelect(Clicker) flips a `shown` variable and writes it to
//       /nodes/1/visible (core 2.1 pointer): clicking the green sphere hides
//       / shows the orange cube.
// Verified before anything touches disk: @gltfi/verify validateGraph,
// @gltfi/gltf validateGltf21 (no errors), validateGraphPointers (no GV170),
// and a headless @gltfi/runtime run asserting the pointer writes above.
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { writeContainer, parseContainer, validateGltf21 } from "@gltfi/gltf";
import { validateGraph, validateGraphPointers } from "@gltfi/verify";
import { resolveGraph, InteractivityRuntime } from "@gltfi/runtime";
import { audioObjectModelRows } from "./audio-om-rows.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(here, "..", "samples", "gltf21-sample.glb");
const CHUNK_JSON = 0x4e4f534a;
const CHUNK_BIN = 0x004e4942;

export const BLINKER_NODE_INDEX = 1;
export const CLICKER_NODE_INDEX = 2;

function makeBox(hx, hy, hz) {
  // 6 faces * 4 verts, flat per-face normals -- standard "hard edges" box.
  const faces = [
    { n: [1, 0, 0], verts: [[hx, -hy, -hz], [hx, hy, -hz], [hx, hy, hz], [hx, -hy, hz]] },
    { n: [-1, 0, 0], verts: [[-hx, -hy, hz], [-hx, hy, hz], [-hx, hy, -hz], [-hx, -hy, -hz]] },
    { n: [0, 1, 0], verts: [[-hx, hy, -hz], [-hx, hy, hz], [hx, hy, hz], [hx, hy, -hz]] },
    { n: [0, -1, 0], verts: [[-hx, -hy, hz], [-hx, -hy, -hz], [hx, -hy, -hz], [hx, -hy, hz]] },
    { n: [0, 0, 1], verts: [[-hx, -hy, hz], [hx, -hy, hz], [hx, hy, hz], [-hx, hy, hz]] },
    { n: [0, 0, -1], verts: [[hx, -hy, -hz], [-hx, -hy, -hz], [-hx, hy, -hz], [hx, hy, -hz]] }
  ];
  const positions = [];
  const normals = [];
  const indices = [];
  for (const face of faces) {
    const base = positions.length / 3;
    for (const v of face.verts) {
      positions.push(...v);
      normals.push(...face.n);
    }
    indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
  return { positions, normals, indices };
}

function makeIcosahedron(radius) {
  const t = (1 + Math.sqrt(5)) / 2;
  const raw = [
    [-1, t, 0], [1, t, 0], [-1, -t, 0], [1, -t, 0],
    [0, -1, t], [0, 1, t], [0, -1, -t], [0, 1, -t],
    [t, 0, -1], [t, 0, 1], [-t, 0, -1], [-t, 0, 1]
  ];
  const indices = [
    0, 11, 5, 0, 5, 1, 0, 1, 7, 0, 7, 10, 0, 10, 11,
    1, 5, 9, 5, 11, 4, 11, 10, 2, 10, 7, 6, 7, 1, 8,
    3, 9, 4, 3, 4, 2, 3, 2, 6, 3, 6, 8, 3, 8, 9,
    4, 9, 5, 2, 4, 11, 6, 2, 10, 8, 6, 7, 9, 8, 1
  ];
  const positions = [];
  const normals = [];
  for (const [x, y, z] of raw) {
    const len = Math.hypot(x, y, z);
    positions.push((x / len) * radius, (y / len) * radius, (z / len) * radius);
    normals.push(x / len, y / len, z / len);
  }
  return { positions, normals, indices };
}

function f32(arr) {
  return new Uint8Array(new Float32Array(arr).buffer);
}
function u16(arr) {
  return new Uint8Array(new Uint16Array(arr).buffer);
}


function buildGraph() {
  const T_FLOAT = 0;
  const T_BOOL = 1;
  const VAR_ANGLE = 0;
  const VAR_SHOWN = 1;
  const D = { onTick: 0, onSelect: 1, varGet: 2, varSet: 3, add: 4, mul: 5, not: 6, sin: 7, isNaN: 8, select: 9, pointerSet: 10 };
  return {
    types: [{ signature: "float" }, { signature: "bool" }],
    variables: [
      { id: "angle", type: T_FLOAT, value: [0] },
      { id: "shown", type: T_BOOL, value: [true] }
    ],
    declarations: [
      { op: "event/onTick" },
      { op: "event/onSelect" },
      { op: "variable/get" },
      { op: "variable/set" },
      { op: "math/add" },
      { op: "math/mul" },
      { op: "math/not" },
      { op: "math/sin" },
      { op: "math/isNaN" },
      { op: "math/select" },
      { op: "pointer/set" }
    ],
    nodes: [
      /* 0 */ { declaration: D.onTick, flows: { out: { node: 5, socket: "in" } } },
      // timeSinceLastTick is NaN on the very first tick (see make-sample.mjs): clamp it to 0.
      /* 1 */ { declaration: D.isNaN, values: { a: { node: 0, socket: "timeSinceLastTick" } } },
      /* 2 */ {
        declaration: D.select,
        values: { condition: { node: 1, socket: "value" }, a: { type: T_FLOAT, value: [0] }, b: { node: 0, socket: "timeSinceLastTick" } }
      },
      /* 3 */ { declaration: D.varGet, configuration: { variable: { value: [VAR_ANGLE] } } },
      /* 4 */ { declaration: D.add, values: { a: { node: 3, socket: "value" }, b: { node: 2, socket: "value" } } },
      /* 5 */ {
        declaration: D.varSet,
        configuration: { variables: { value: [VAR_ANGLE] } },
        values: { [String(VAR_ANGLE)]: { node: 4, socket: "value" } },
        flows: { out: { node: 11, socket: "in" } }
      },
      // pulse = 2.25 + 1.75 * sin(2 * angle)  -> emissiveStrength in [0.5, 4]
      /* 6 */ { declaration: D.varGet, configuration: { variable: { value: [VAR_ANGLE] } } },
      /* 7 */ { declaration: D.mul, values: { a: { node: 6, socket: "value" }, b: { type: T_FLOAT, value: [2] } } },
      /* 8 */ { declaration: D.sin, values: { a: { node: 7, socket: "value" } } },
      /* 9 */ { declaration: D.mul, values: { a: { node: 8, socket: "value" }, b: { type: T_FLOAT, value: [1.75] } } },
      /* 10 */ { declaration: D.add, values: { a: { node: 9, socket: "value" }, b: { type: T_FLOAT, value: [2.25] } } },
      /* 11 */ {
        declaration: D.pointerSet,
        configuration: { pointer: { value: ["/materials/1/emissiveStrength"] }, type: { value: [T_FLOAT] } },
        values: { value: { node: 10, socket: "value" } }
      },

      // onSelect(Clicker): shown = !shown; /nodes/1/visible <- shown
      /* 12 */ {
        declaration: D.onSelect,
        configuration: { nodeIndex: { value: [CLICKER_NODE_INDEX] }, stopPropagation: { value: [false] } },
        flows: { out: { node: 15, socket: "in" } }
      },
      /* 13 */ { declaration: D.varGet, configuration: { variable: { value: [VAR_SHOWN] } } },
      /* 14 */ { declaration: D.not, values: { a: { node: 13, socket: "value" } } },
      /* 15 */ {
        declaration: D.varSet,
        configuration: { variables: { value: [VAR_SHOWN] } },
        values: { [String(VAR_SHOWN)]: { node: 14, socket: "value" } },
        flows: { out: { node: 17, socket: "in" } }
      },
      // a SECOND var/get (live, post-set) - see make-sample.mjs's node-15 note on re-evaluated pure nodes.
      /* 16 */ { declaration: D.varGet, configuration: { variable: { value: [VAR_SHOWN] } } },
      /* 17 */ {
        declaration: D.pointerSet,
        configuration: { pointer: { value: [`/nodes/${BLINKER_NODE_INDEX}/visible`] }, type: { value: [T_BOOL] } },
        values: { value: { node: 16, socket: "value" } }
      }
    ]
  };
}

function buildJson() {
  const ground = makeBox(4, 0.1, 4);
  const cube = makeBox(0.5, 0.5, 0.5);
  const sphere = makeIcosahedron(0.5);
  const defs = [
    { name: "GroundMesh", geo: ground },
    { name: "CubeMesh", geo: cube },
    { name: "SphereMesh", geo: sphere }
  ];
  const chunks = [];
  const accessors = [];
  const bufferViews = [];
  const meshes = [];
  let offset = 0;
  const push = (bytes) => {
    const at = offset;
    chunks.push(bytes);
    offset += bytes.byteLength;
    return at;
  };
  for (const { name, geo } of defs) {
    const posBytes = f32(geo.positions);
    const normBytes = f32(geo.normals);
    const idxBytes = u16(geo.indices);
    const posOffset = push(posBytes);
    const normOffset = push(normBytes);
    const idxOffset = push(idxBytes);
    const xs = geo.positions.filter((_, i) => i % 3 === 0);
    const ys = geo.positions.filter((_, i) => i % 3 === 1);
    const zs = geo.positions.filter((_, i) => i % 3 === 2);
    const posAcc = accessors.length;
    accessors.push({ bufferView: bufferViews.length, componentType: 5126, count: geo.positions.length / 3, type: "VEC3", min: [Math.min(...xs), Math.min(...ys), Math.min(...zs)], max: [Math.max(...xs), Math.max(...ys), Math.max(...zs)] });
    bufferViews.push({ buffer: 0, byteOffset: posOffset, byteLength: posBytes.byteLength });
    const normAcc = accessors.length;
    accessors.push({ bufferView: bufferViews.length, componentType: 5126, count: geo.normals.length / 3, type: "VEC3" });
    bufferViews.push({ buffer: 0, byteOffset: normOffset, byteLength: normBytes.byteLength });
    const idxAcc = accessors.length;
    accessors.push({ bufferView: bufferViews.length, componentType: 5123, count: geo.indices.length, type: "SCALAR" });
    bufferViews.push({ buffer: 0, byteOffset: idxOffset, byteLength: idxBytes.byteLength });
    meshes.push({ name, primitives: [{ attributes: { POSITION: posAcc, NORMAL: normAcc }, indices: idxAcc, material: meshes.length }] });
  }
  const bin = new Uint8Array(offset);
  let w = 0;
  for (const c of chunks) {
    bin.set(c, w);
    w += c.byteLength;
  }
  const json = {
    asset: { version: "2.1", minVersion: "2.1", generator: "gltf-studio scripts/make-gltf21-sample.mjs" },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [
      { name: "Root", children: [1, 2, 3] },
      { name: "Blinker", mesh: 1, translation: [-1.3, 0.5, 0], visible: true, boundingVolume: { shape: 0, translation: [0, 0, 0] } },
      { name: "Clicker", mesh: 2, translation: [1.3, 0.5, 0] },
      { name: "Ground", mesh: 0, translation: [0, -0.1, 0] }
    ],
    meshes,
    // order == mesh order (Ground, Cube, Sphere): primitives use `material: <mesh index>`.
    materials: [
      { name: "GroundMaterial", pbrMetallicRoughness: { baseColorFactor: [0.55, 0.55, 0.58, 1], metallicFactor: 0.05, roughnessFactor: 0.9 } },
      { name: "BlinkerMaterial", pbrMetallicRoughness: { baseColorFactor: [0.9, 0.35, 0.1, 1], metallicFactor: 0.1, roughnessFactor: 0.5 }, emissiveFactor: [1, 0.45, 0.1], emissiveStrength: 2.25 },
      { name: "ClickerMaterial", pbrMetallicRoughness: { baseColorFactor: [0.2, 0.75, 0.35, 1], metallicFactor: 0.1, roughnessFactor: 0.35 } }
    ],
    shapes: [{ name: "BlinkerBounds", type: "box", box: { size: [1.2, 1.2, 1.2] } }],
    uniqueIds: { blinker: { pointer: "/nodes/1" }, clicker: { pointer: "/nodes/2" } },
    accessors,
    bufferViews,
    buffers: [{ byteLength: bin.byteLength }],
    extensionsUsed: ["KHR_interactivity"],
    extensions: { KHR_interactivity: { graph: 0, graphs: [buildGraph()] } }
  };
  return { json, bin };
}

function buildGlbV3({ json, bin }) {
  const jsonText = JSON.stringify(json);
  const container = {
    kind: "glb",
    glbVersion: 3,
    chunks: [
      { type: CHUNK_JSON, bytes: new TextEncoder().encode(jsonText), encoding: 0 },
      { type: CHUNK_BIN, bytes: bin, encoding: 0 }
    ],
    jsonChunkIndex: 0,
    jsonText,
    json,
    binaryChunk: bin.buffer.slice(bin.byteOffset, bin.byteOffset + bin.byteLength)
  };
  return Buffer.from(writeContainer(container));
}

function assert(condition, message) {
  if (!condition) throw new Error(`[make-gltf21-sample] FAILED: ${message}`);
}

function verify(json, bytes) {
  const graph = json.extensions.KHR_interactivity.graphs[0];
  const structural = validateGraph(graph);
  assert(structural.ok, `validateGraph: ${JSON.stringify(structural.diagnostics)}`);
  const reparsed = parseContainer(new Uint8Array(bytes));
  assert(reparsed.kind === "glb" && reparsed.glbVersion === 3, "written bytes are not a GLBv3 container");
  const g21 = validateGltf21(reparsed.json, reparsed).filter((d) => d.severity === "error");
  assert(g21.length === 0, `validateGltf21 errors: ${JSON.stringify(g21)}`);
  const pointerDiagnostics = validateGraphPointers(graph, json, 0);
  assert(pointerDiagnostics.length === 0, `validateGraphPointers: ${JSON.stringify(pointerDiagnostics)}`);

  const runtime = new InteractivityRuntime(resolveGraph(json), json, null, { objectModelExtensions: audioObjectModelRows });
  const log = [];
  runtime.bindAdapter({ applyPointer: (pointer, value) => log.push({ pointer, value }) });
  runtime.start();
  for (let i = 0; i < 30; i += 1) runtime.tick(0.05);
  const pulses = log.filter((l) => l.pointer === "/materials/1/emissiveStrength").map((l) => l.value);
  assert(pulses.length >= 30, `emissiveStrength should be written every tick (got ${pulses.length})`);
  assert(Math.min(...pulses) >= 0.5 - 1e-6 && Math.max(...pulses) <= 4 + 1e-6, "emissiveStrength left [0.5, 4]");
  assert(Math.max(...pulses) - Math.min(...pulses) > 1, "emissiveStrength does not pulse");
  log.length = 0;
  const engine = runtime.asEngineLike();
  engine.fireSelect(CLICKER_NODE_INDEX, [0, 0.5, 0]);
  const first = log.filter((l) => l.pointer === `/nodes/${BLINKER_NODE_INDEX}/visible`);
  assert(first.length === 1 && first[0].value === false, "first click should hide the Blinker (visible=false)");
  engine.fireSelect(CLICKER_NODE_INDEX, [0, 0.5, 0]);
  const second = log.filter((l) => l.pointer === `/nodes/${BLINKER_NODE_INDEX}/visible`);
  assert(second.length === 2 && second[1].value === true, "second click should show the Blinker again");
  console.log("[make-gltf21-sample] verified: validateGraph, validateGltf21, validateGraphPointers, headless runtime run");
}

function main() {
  const built = buildJson();
  const bytes = buildGlbV3(built);
  verify(built.json, bytes);
  if (process.argv.includes("--check")) {
    const existing = readFileSync(OUT_PATH);
    if (!existing.equals(bytes)) {
      console.error(`[make-gltf21-sample] ${OUT_PATH} is stale; run \`pnpm gltf21-sample\`.`);
      process.exit(1);
    }
    console.log("[make-gltf21-sample] up to date");
    return;
  }
  mkdirSync(dirname(OUT_PATH), { recursive: true });
  writeFileSync(OUT_PATH, bytes);
  console.log(`[make-gltf21-sample] wrote ${OUT_PATH} (${bytes.byteLength} bytes)`);
}

main();
