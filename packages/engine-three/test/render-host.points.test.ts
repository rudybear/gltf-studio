// glTF POINTS on screen (RH-046): one CSS pixel wide, whatever the screen's
// density, on whichever backend `"auto"` picks (see render-host.renderer.test.ts
// for how to run this on hardware WebGPU) and on the WebGL 2 one.
import * as THREE from "three";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createThreeRenderHost, type RendererPreference, type ThreeRenderHost } from "../src/index.js";
import { maxDifference, readFrame, type Frame } from "./pixels.js";

type Vec3 = [number, number, number];
type Rgb = [number, number, number];

const SIZE = 200;
const DISTANCE = 2.2;
const BACKGROUND: Rgb = [0x11, 0x14, 0x1a];
const FRONT = { position: [0, 0, DISTANCE] as Vec3, rotation: [0, 0, 0, 1] as [number, number, number, number], target: [0, 0, 0] as Vec3 };

const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
  vi.restoreAllMocks();
});

function mountHost(devicePixelRatio: number, renderer: RendererPreference = "auto"): ThreeRenderHost {
  vi.spyOn(window, "devicePixelRatio", "get").mockReturnValue(devicePixelRatio);
  const container = document.createElement("div");
  container.style.cssText = `position:fixed;top:0;left:0;width:${SIZE}px;height:${SIZE}px`;
  document.body.appendChild(container);
  const host = createThreeRenderHost({ renderer });
  host.mount(container);
  cleanups.push(() => {
    host.dispose();
    container.remove();
  });
  return host;
}

const ndcOf = (cssX: number, cssY: number): [number, number] => [(2 * (cssX + 0.5)) / SIZE - 1, 1 - (2 * (cssY + 0.5)) / SIZE];

/** The world position (z = 0) that FRONT shows at the centre of CSS pixel (x, y). */
function at(cssX: number, cssY: number): Vec3 {
  const [x, y] = ndcOf(cssX, cssY);
  const half = DISTANCE * Math.tan(Math.PI / 8);
  return [x * half, y * half, 0];
}

interface PointsSpec {
  positions: Vec3[];
  attributes?: Record<string, { type: string; componentType: number; normalized?: boolean; data: Float32Array | Uint8Array }>;
  indices?: number[];
  material?: Record<string, unknown>;
  primitive?: Record<string, unknown>;
  node?: Record<string, unknown>;
}

function pointsDocument({ positions, attributes = {}, indices, material, primitive, node }: PointsSpec): unknown {
  const chunks: Uint8Array[] = [];
  const bufferViews: unknown[] = [];
  const accessors: unknown[] = [];
  let byteLength = 0;
  const add = (data: Float32Array | Uint8Array | Uint16Array, count: number, accessor: Record<string, unknown>): number => {
    const bytes = new Uint8Array(Math.ceil(data.byteLength / 4) * 4);
    bytes.set(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
    bufferViews.push({ buffer: 0, byteOffset: byteLength, byteLength: data.byteLength });
    chunks.push(bytes);
    byteLength += bytes.length;
    return accessors.push({ bufferView: bufferViews.length - 1, count, ...accessor }) - 1;
  };
  const axis = (pick: (...values: number[]) => number) => [0, 1, 2].map((i) => Math.fround(pick(...positions.map((p) => p[i]))));
  const accessorOf: Record<string, number> = {
    POSITION: add(new Float32Array(positions.flat()), positions.length, { type: "VEC3", componentType: 5126, min: axis(Math.min), max: axis(Math.max) })
  };
  for (const [name, { data, ...accessor }] of Object.entries(attributes)) {
    accessorOf[name] = add(data, positions.length, accessor);
  }
  const indexed = indices ? { indices: add(new Uint16Array(indices), indices.length, { type: "SCALAR", componentType: 5123 }) } : {};
  const all = new Uint8Array(byteLength);
  let offset = 0;
  for (const chunk of chunks) {
    all.set(chunk, offset);
    offset += chunk.length;
  }
  return {
    asset: { version: "2.0" },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0, ...node }],
    meshes: [{ primitives: [{ mode: 0, attributes: accessorOf, ...indexed, ...(material ? { material: 0 } : {}), ...primitive }] }],
    ...(material ? { materials: [material] } : {}),
    buffers: [{ byteLength, uri: `data:application/octet-stream;base64,${btoa(String.fromCharCode(...all))}` }],
    bufferViews,
    accessors
  };
}

const float = (type: string, ...data: number[]) => ({ type, componentType: 5126, data: new Float32Array(data) });

/** Asserts that CSS pixel (x, y) is filled with `rgb` edge to edge, and that the ring of device pixels around it is background. */
function expectPoint(frame: Frame, cssX: number, cssY: number, rgb: Rgb): void {
  const scale = frame.width / SIZE;
  for (let y = cssY * scale - 1; y <= (cssY + 1) * scale; y++) {
    for (let x = cssX * scale - 1; x <= (cssX + 1) * scale; x++) {
      const inside = x >= cssX * scale && x < (cssX + 1) * scale && y >= cssY * scale && y < (cssY + 1) * scale;
      const i = (y * frame.width + x) * 4;
      const got = [...frame.data.slice(i, i + 3)];
      const want = inside ? rgb : BACKGROUND;
      got.forEach((channel, c) => expect(Math.abs(channel - want[c]), `device pixel ${x},${y}: got ${got}, expected ${want}`).toBeLessThanOrEqual(3));
    }
  }
}

const mix = (rgb: Rgb, alpha: number): Rgb => rgb.map((channel, i) => channel * alpha + BACKGROUND[i] * (1 - alpha)) as Rgb;

// Above the horizon line of the grid, so nothing else is drawn there.
const A: [number, number] = [60, 40];
const B: [number, number] = [130, 70];
const GREEN = { pbrMetallicRoughness: { baseColorFactor: [0, 1, 0, 1] } };
const WHITE = { pbrMetallicRoughness: {} };
const EXT = "KHR_gaussian_splatting";
const SH_C0 = 0.2820947917738781;

const cases: Array<[string, PointsSpec, Rgb, Rgb]> = [
  ["material colour only", { positions: [at(...A), at(...B)], material: GREEN }, [0, 255, 0], [0, 255, 0]],
  ["COLOR_0 as float VEC3", { positions: [at(...A), at(...B)], material: WHITE, attributes: { COLOR_0: float("VEC3", 1, 0, 0, 0, 0, 1) } }, [255, 0, 0], [0, 0, 255]],
  [
    "COLOR_0 as normalized bytes",
    { positions: [at(...A), at(...B)], material: WHITE, attributes: { COLOR_0: { type: "VEC4", componentType: 5121, normalized: true, data: new Uint8Array([255, 0, 0, 255, 0, 255, 255, 255]) } } },
    [255, 0, 0],
    [0, 255, 255]
  ],
  [
    "vertex alpha with alphaMode BLEND",
    { positions: [at(...A), at(...B)], material: { ...WHITE, alphaMode: "BLEND" }, attributes: { COLOR_0: float("VEC4", 1, 0, 0, 0.5, 1, 1, 1, 0.25) } },
    mix([255, 0, 0], 0.5),
    mix([255, 255, 255], 0.25)
  ],
  ["vertex alpha is ignored when OPAQUE", { positions: [at(...A), at(...B)], material: WHITE, attributes: { COLOR_0: float("VEC4", 1, 0, 0, 0.5, 0, 1, 0, 0) } }, [255, 0, 0], [0, 255, 0]],
  [
    "indexed points",
    { positions: [at(100, 20), at(...B), at(...A)], indices: [2, 1], material: WHITE, attributes: { COLOR_0: float("VEC3", 1, 1, 1, 0, 0, 1, 1, 0, 0) } },
    [255, 0, 0],
    [0, 0, 255]
  ],
  [
    "the stand-in for a splat that cannot be drawn (RH-044)",
    {
      positions: [at(...A), at(...B)],
      attributes: {
        [`${EXT}:SCALE`]: float("VEC3", 0, 0, 0, 0, 0, 0),
        [`${EXT}:ROTATION`]: float("VEC4", 0, 0, 0, 1, 0, 0, 0, 1),
        [`${EXT}:OPACITY`]: float("SCALAR", 1, 1),
        [`${EXT}:SH_DEGREE_0_COEF_0`]: float("VEC3", ...[0.2, 0.6, 0.9, 1, 0.4, 0].map((c) => (c - 0.5) / SH_C0))
      },
      primitive: { extensions: { [EXT]: { kernel: "somethingElse", colorSpace: "srgb_rec709_display" } } }
    },
    [51, 153, 230],
    [255, 102, 0]
  ]
];

describe.each<RendererPreference>(["auto", "webgl"])("glTF POINTS, renderer %s", (renderer) => {
  describe.each([1, 2])("at device pixel ratio %i", (dpr) => {
    it.each(cases)("%s: one CSS pixel, in the right colour (RH-046)", async (_name, spec, first, second) => {
      const host = mountHost(dpr, renderer);
      await host.loadScene(pointsDocument(spec));
      host.setCameraPose(FRONT);
      const frame = await readFrame(host);
      expect(frame.width).toBe(SIZE * dpr);
      expectPoint(frame, ...A, first);
      expectPoint(frame, ...B, second);
    });
  });

  it("move, hide, show, pick and outline as the node they belong to (RH-046, RH-015, RH-020, RH-022)", async () => {
    const host = mountHost(2, renderer);
    // The cloud is far from its node's origin, where the quads' own geometry sits.
    await host.loadScene(pointsDocument({ positions: [at(...A), at(...B)], material: GREEN, node: { extensions: { KHR_node_visibility: { visible: true } } } }));
    host.setCameraPose(FRONT);
    expect(host.pick(...ndcOf(...A), { ignoreEligibility: true })?.nodeIndex).toBe(0);

    const step = at(...A).map((v, i) => at(A[0] + 20, A[1] + 10)[i] - v);
    host.applyPointer("/nodes/0/translation", step);
    const moved = await readFrame(host);
    expectPoint(moved, A[0] + 20, A[1] + 10, [0, 255, 0]);
    expectPoint(moved, ...A, BACKGROUND);

    host.applyPointer("/nodes/0/extensions/KHR_node_visibility/visible", false);
    expectPoint(await readFrame(host), A[0] + 20, A[1] + 10, BACKGROUND);
    expect(host.pick(...ndcOf(A[0] + 20, A[1] + 10))).toBeNull();
    host.applyPointer("/nodes/0/extensions/KHR_node_visibility/visible", true);
    expect(maxDifference(moved, await readFrame(host))).toBe(0);

    host.setHighlight([0]);
    const [outline] = (host as unknown as { highlightHelpers: THREE.BoxHelper[] }).highlightHelpers;
    outline.geometry.computeBoundingBox();
    const { min, max } = outline.geometry.boundingBox!;
    const expected = new THREE.Box3().setFromPoints([at(...A), at(...B)].map((p) => new THREE.Vector3(...p).add(new THREE.Vector3(...step))));
    expect(min.distanceTo(expected.min)).toBeLessThan(1e-5);
    expect(max.distanceTo(expected.max)).toBeLessThan(1e-5);
  });

  it("reloading a points document does not grow GPU memory (RH-008)", async () => {
    const host = mountHost(2, renderer);
    const counts: unknown[] = [];
    for (let i = 0; i < 3; i++) {
      await host.loadScene(pointsDocument({ positions: [at(...A), at(...B)], material: GREEN }));
      await readFrame(host);
      counts.push(host.getRendererStats());
    }
    expect(counts[2]).toEqual(counts[0]);
  });

  it("are drawn again after the device or context is lost (RH-045)", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const host = mountHost(2, renderer);
    await host.loadScene(pointsDocument({ positions: [at(...A), at(...B)], material: GREEN }));
    host.setCameraPose(FRONT);
    await readFrame(host);
    const internals = host as unknown as { renderer: { onDeviceLost(info: object): void }; rendererReady: Promise<void> };
    internals.renderer.onDeviceLost({ api: "test", message: "simulated loss", reason: null });
    await internals.rendererReady;
    expectPoint(await readFrame(host), ...A, [0, 255, 0]);
  });
});

it("a snapshot shows points at their size (RH-024, RH-046)", async () => {
  // WebGL 2 only: headless Chrome can return black from toBlob() on a WebGPU canvas (see pixels.ts).
  const host = mountHost(2, "webgl");
  await host.loadScene(pointsDocument({ positions: [at(...A), at(...B)], material: GREEN }));
  host.setCameraPose(FRONT);
  const image = await createImageBitmap(await host.snapshot());
  const canvas = document.createElement("canvas");
  canvas.width = image.width;
  canvas.height = image.height;
  const context = canvas.getContext("2d")!;
  context.drawImage(image, 0, 0);
  const { width, height, data } = context.getImageData(0, 0, image.width, image.height);
  expectPoint({ width, height, data }, ...A, [0, 255, 0]);
});
