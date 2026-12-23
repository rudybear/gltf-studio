/// <reference types="@webgpu/types" />
// The renderer itself (docs/adr/0007): backend choice and fallback, output
// colour, live writes reaching the screen, recovery, and Gaussian splats. Every
// assertion is on rendered pixels. Runs on whichever backend `"auto"` picks (CI:
// WebGL 2); GLTF_STUDIO_WEBGPU=1 (vitest.config.ts) runs it on hardware WebGPU.
import { afterEach, describe, expect, it, vi } from "vitest";
import { createThreeRenderHost, type ThreeRenderHost, type ThreeRenderHostOptions } from "../src/index.js";
import { maxDifference, pixel, readFrame } from "./pixels.js";

declare const __GLTF_STUDIO_WEBGPU__: boolean;

const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
  vi.restoreAllMocks();
});

function mountHost(options?: ThreeRenderHostOptions): ThreeRenderHost {
  const container = document.createElement("div");
  container.style.cssText = "position:fixed;top:0;left:0;width:200px;height:200px";
  document.body.appendChild(container);
  const host = createThreeRenderHost(options);
  host.mount(container);
  cleanups.push(() => {
    host.dispose();
    container.remove();
  });
  return host;
}

const FRONT = { position: [0, 0, 2.2] as [number, number, number], rotation: [0, 0, 0, 1] as [number, number, number, number], target: [0, 0, 0] as [number, number, number] };

function dataUri(bytes: Uint8Array, mime = "application/octet-stream"): string {
  return `data:${mime};base64,${btoa(String.fromCharCode(...bytes))}`;
}

async function checkerPng(): Promise<string> {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 16;
  const context = canvas.getContext("2d")!;
  context.fillStyle = "rgb(60,90,200)";
  context.fillRect(0, 0, 16, 16);
  context.fillStyle = "rgb(230,190,60)";
  context.fillRect(0, 0, 8, 16);
  return canvas.toDataURL("image/png");
}

/** One 2x2 quad facing +Z with the given material, plus a red unlit quad behind it. */
async function quadDocument(material: Record<string, unknown>, extra: Record<string, unknown> = {}): Promise<unknown> {
  const floats = new Float32Array([
    -1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0, //
    0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, //
    0, 1, 1, 1, 1, 0, 0, 0
  ]);
  const bytes = new Uint8Array(floats.byteLength + 12);
  bytes.set(new Uint8Array(floats.buffer));
  bytes.set(new Uint8Array(new Uint16Array([0, 1, 2, 0, 2, 3]).buffer), floats.byteLength);
  const primitive = (m: number) => ({ primitives: [{ attributes: { POSITION: 0, NORMAL: 1, TEXCOORD_0: 2 }, indices: 3, material: m }] });
  return {
    asset: { version: "2.0" },
    scene: 0,
    scenes: [{ nodes: [0, 1] }],
    nodes: [{ mesh: 0 }, { mesh: 1, translation: [0, 0, -0.5], scale: [0.5, 0.5, 1] }],
    meshes: [primitive(0), primitive(1)],
    materials: [material, { extensions: { KHR_materials_unlit: {} }, pbrMetallicRoughness: { baseColorFactor: [1, 0, 0, 1] } }],
    textures: [{ source: 0 }],
    images: [{ uri: await checkerPng() }],
    buffers: [{ byteLength: bytes.length, uri: dataUri(bytes) }],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: 48 },
      { buffer: 0, byteOffset: 48, byteLength: 48 },
      { buffer: 0, byteOffset: 96, byteLength: 32 },
      { buffer: 0, byteOffset: 128, byteLength: 12 }
    ],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 4, type: "VEC3", min: [-1, -1, 0], max: [1, 1, 0] },
      { bufferView: 1, componentType: 5126, count: 4, type: "VEC3" },
      { bufferView: 2, componentType: 5126, count: 4, type: "VEC2" },
      { bufferView: 3, componentType: 5123, count: 6, type: "SCALAR" }
    ],
    extensionsUsed: ["KHR_materials_unlit"],
    ...extra
  };
}

const EXT = "KHR_gaussian_splatting";

/** One big Gaussian at the origin whose stored colour is `rgb` (0..1, in `colorSpace`). */
function splatDocument(rgb: [number, number, number], over: Record<string, unknown> = {}, nodes: unknown[] = [{ mesh: 0 }]): unknown {
  const sh0 = rgb.map((c) => (c - 0.5) / 0.2820947917738781);
  const floats = new Float32Array([0, 0, 0, 0.5, 0.5, 0.5, 0, 0, 0, 1, 1, ...sh0]);
  const view = (byteOffset: number, count: number) => ({ buffer: 0, byteOffset, byteLength: count * 4 });
  return {
    asset: { version: "2.0" },
    extensionsUsed: [EXT],
    scene: 0,
    scenes: [{ nodes: nodes.map((_, i) => i) }],
    nodes,
    meshes: [
      {
        primitives: [
          {
            mode: 0,
            attributes: { POSITION: 0, [`${EXT}:SCALE`]: 1, [`${EXT}:ROTATION`]: 2, [`${EXT}:OPACITY`]: 3, [`${EXT}:SH_DEGREE_0_COEF_0`]: 4 },
            extensions: { [EXT]: { kernel: "ellipse", colorSpace: "srgb_rec709_display", ...over } }
          }
        ]
      }
    ],
    buffers: [{ byteLength: floats.byteLength, uri: dataUri(new Uint8Array(floats.buffer)) }],
    bufferViews: [view(0, 3), view(12, 3), view(24, 4), view(40, 1), view(44, 3)],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 1, type: "VEC3", min: [0, 0, 0], max: [0, 0, 0] },
      { bufferView: 1, componentType: 5126, count: 1, type: "VEC3" },
      { bufferView: 2, componentType: 5126, count: 1, type: "VEC4" },
      { bufferView: 3, componentType: 5126, count: 1, type: "SCALAR" },
      { bufferView: 4, componentType: 5126, count: 1, type: "VEC3" }
    ]
  };
}

function expectColor(actual: number[], expected: number[], tolerance = 4): void {
  actual.forEach((channel, i) => expect(Math.abs(channel - expected[i]), `got ${actual}, expected ${expected}`).toBeLessThanOrEqual(tolerance));
}

const fakeGpu = (requestAdapter: () => Promise<unknown>): void => {
  vi.spyOn(navigator, "gpu", "get").mockReturnValue({ requestAdapter } as unknown as GPU);
};

describe("backend choice and fallback", () => {
  it.runIf(__GLTF_STUDIO_WEBGPU__)("draws with WebGPU when a hardware adapter exists (RH-040)", async () => {
    const host = mountHost();
    await host.loadScene(await quadDocument({}));
    expect(host.getRendererStatus()).toEqual({ state: "ready", backend: "webgpu", reason: null });
  });

  it("renderer: 'webgl' never asks for WebGPU (RH-041)", async () => {
    const requestAdapter = vi.fn(async () => null);
    fakeGpu(requestAdapter);
    const host = mountHost({ renderer: "webgl" });
    await host.loadScene(await quadDocument({}));
    expect(requestAdapter).not.toHaveBeenCalled();
    expect(host.getRendererStatus()).toMatchObject({ state: "ready", backend: "webgl" });
  });

  const failures: Array<[string, () => Promise<unknown>, RegExp]> = [
    ["no adapter", async () => null, /no WebGPU adapter/],
    ["a software adapter", async () => ({ info: { isFallbackAdapter: true } }), /software/],
    ["requestAdapter throwing", async () => Promise.reject(new Error("adapter boom")), /adapter boom/],
    ["requestDevice throwing", async () => ({ info: {}, features: new Set(), limits: {}, requestDevice: () => Promise.reject(new Error("device boom")) }), /device boom/],
    ["a device the canvas cannot use", async () => ({ info: {}, features: new Set(), limits: {}, requestDevice: async () => ({ destroy() {} }) }), /./]
  ];
  it.each(failures)("falls back to WebGL 2 and still renders with %s (RH-040)", async (_name, requestAdapter, reason) => {
    fakeGpu(requestAdapter);
    const host = mountHost();
    await host.loadScene(await quadDocument({ extensions: { KHR_materials_unlit: {} }, pbrMetallicRoughness: { baseColorFactor: [0, 1, 0, 1] } }));
    expect(host.getRendererStatus()).toMatchObject({ state: "ready", backend: "webgl", reason: expect.stringMatching(reason) });
    host.setCameraPose(FRONT);
    expectColor(pixel(await readFrame(host), 0.5, 0.45), [0, 255, 0]);
  });

  it("asks again when the first requestAdapter() of a session resolves to null (RH-040)", async () => {
    const requestAdapter = vi.fn(async () => (requestAdapter.mock.calls.length === 1 ? null : { info: { isFallbackAdapter: true } }));
    fakeGpu(requestAdapter);
    const host = mountHost();
    await host.loadScene(await quadDocument({}));
    expect(requestAdapter).toHaveBeenCalledTimes(2);
  });

  it("asks for a new adapter when the first one's requestDevice() fails (RH-040)", async () => {
    const stale = { info: {}, features: new Set(), limits: {}, requestDevice: () => Promise.reject(new Error("stale instance")) };
    const requestAdapter = vi.fn(async () => (requestAdapter.mock.calls.length === 1 ? stale : { info: { isFallbackAdapter: true } }));
    fakeGpu(requestAdapter);
    const host = mountHost();
    await host.loadScene(await quadDocument({}));
    expect(requestAdapter).toHaveBeenCalledTimes(2);
  });

  it("with no GPU API at all the document still loads and picks; the status says why (RH-040)", async () => {
    const document = await quadDocument({});
    fakeGpu(async () => null);
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
    const host = mountHost();
    await host.loadScene(document);
    expect(host.getRendererStatus()).toMatchObject({ state: "unavailable", backend: null, reason: expect.stringContaining("WebGL 2") });
    host.setCameraPose(FRONT);
    expect(host.pick(0, 0)?.nodeIndex).toBe(0);
    await expect(host.snapshot()).rejects.toThrow(/nothing to capture/);
  });

  it("an edit made while the backend is still starting is applied (RH-040)", async () => {
    let answer!: (adapter: null) => void;
    const requestAdapter = vi.fn(() => new Promise<null>((resolve) => (answer = resolve)));
    fakeGpu(requestAdapter);
    const host = mountHost();
    let loaded = false;
    const loading = host.loadScene(await quadDocument({})).then(() => (loaded = true));
    await vi.waitFor(() => host.patchScene([{ op: "replace", path: "/nodes/0/translation", value: [5, 0, 0] }]));
    expect(loaded).toBe(false);
    expect(host.isReady()).toBe(false);
    requestAdapter.mockResolvedValue(null);
    answer(null);
    await loading;
    host.setCameraPose(FRONT);
    expect(host.pick(0, 0)?.nodeIndex).toBe(1);
  });

  it("dispose() while the backend is starting leaves nothing behind, and mount() works again (RH-010, RH-040)", async () => {
    const container = document.createElement("div");
    const host = createThreeRenderHost();
    host.mount(container);
    host.dispose();
    host.mount(container);
    await host.loadScene(await quadDocument({}));
    expect(container.querySelectorAll("canvas")).toHaveLength(1);
    expect(host.getRendererStatus().state).toBe("ready");
    host.dispose();
    expect(container.childElementCount).toBe(0);
  });

  it("a lost device or context is replaced on a new canvas and the scene, splats included, is drawn again (RH-045)", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const host = mountHost();
    await host.loadScene(splatDocument([0.2, 0.6, 0.9]));
    host.setCameraPose(FRONT);
    const before = await readFrame(host);
    const internals = host as unknown as { renderer: { onDeviceLost(info: object): void }; canvas: HTMLCanvasElement; rendererReady: Promise<void> };
    const oldCanvas = internals.canvas;
    internals.renderer.onDeviceLost({ api: "test", message: "simulated loss", reason: null });
    await internals.rendererReady;
    expect(internals.canvas).not.toBe(oldCanvas);
    expect(oldCanvas.isConnected).toBe(false);
    expect(host.getRendererStatus()).toMatchObject({ state: "ready", backend: "webgl", reason: expect.stringContaining("simulated loss") });
    expectColor(pixel(await readFrame(host), 0.5, 0.5), pixel(before, 0.5, 0.5));
  });
});

describe("output colour", () => {
  it("a transparent surface blends in display space, as with WebGLRenderer (RH-042)", async () => {
    const host = mountHost();
    await host.loadScene(
      await quadDocument({ alphaMode: "BLEND", extensions: { KHR_materials_unlit: {} }, pbrMetallicRoughness: { baseColorFactor: [0, 0, 1, 0.5] } })
    );
    host.setCameraPose(FRONT);
    expectColor(pixel(await readFrame(host), 0.5, 0.45), [128, 0, 128]);
  });

  it("the background is a clear of the same colour on both blending paths, never drawn as geometry (RH-047)", async () => {
    const host = mountHost();
    // In one task: three also resets the counters on its own schedule.
    const trianglesPerFrame = () => {
      const internals = host as unknown as { renderFrame(): void; renderer: { info: { reset(): void; render: { triangles: number } } } };
      internals.renderer.info.reset();
      internals.renderFrame();
      return internals.renderer.info.render.triangles;
    };
    const background = [0x11, 0x14, 0x1a];
    const corner = async () => pixel(await readFrame(host), 0.02, 0.02);
    const glass = { extensions: { KHR_materials_transmission: { transmissionFactor: 0 } } };
    await host.loadScene(await quadDocument(glass, { extensionsUsed: ["KHR_materials_unlit", "KHR_materials_transmission"] }));
    host.setCameraPose({ ...FRONT, position: [0, 0, 6] });
    expectColor(await corner(), background, 0);
    expect(trianglesPerFrame()).toBe(4); // the document's two quads.
    host.applyPointer("/materials/0/extensions/KHR_materials_transmission/transmissionFactor", 1);
    expectColor(await corner(), background, 1);
  });

  it("switching transmission on live shows what is behind the surface (RH-042)", async () => {
    const host = mountHost();
    await host.loadScene(
      await quadDocument(
        { pbrMetallicRoughness: { roughnessFactor: 0, metallicFactor: 0 }, extensions: { KHR_materials_transmission: { transmissionFactor: 0 } } },
        { extensionsUsed: ["KHR_materials_unlit", "KHR_materials_transmission"] }
      )
    );
    host.setCameraPose(FRONT);
    const [, opaqueGreen] = pixel(await readFrame(host), 0.5, 0.45);
    host.applyPointer("/materials/0/extensions/KHR_materials_transmission/transmissionFactor", 1);
    await readFrame(host);
    const [red, green] = pixel(await readFrame(host), 0.5, 0.45);
    expect(red).toBeGreaterThan(200);
    expect(green).toBeLessThan(opaqueGreen - 60);
  });
});

describe("live pointer writes reach the screen on a mesh that does not move (RH-020)", () => {
  const texture = { index: 0, extensions: { KHR_texture_transform: { offset: [0, 0], rotation: 0, scale: [1, 1] } } };
  const lit = { pbrMetallicRoughness: { baseColorTexture: texture, metallicFactor: 0.2, roughnessFactor: 0.6 }, emissiveFactor: [0, 0, 0] };
  const base = "/materials/0/pbrMetallicRoughness";
  const transform = `${base}/baseColorTexture/extensions/KHR_texture_transform`;
  const used = { extensionsUsed: ["KHR_materials_unlit", "KHR_texture_transform", "KHR_materials_clearcoat", "KHR_node_visibility", "KHR_materials_emissive_strength"] };
  const cases: Array<[string, unknown, Record<string, unknown>?]> = [
    [`${base}/baseColorFactor`, [1, 0, 0, 1]],
    [`${base}/roughnessFactor`, 0.1],
    [`${base}/metallicFactor`, 1],
    ["/materials/0/emissiveFactor", [0, 1, 0]],
    [`${transform}/offset`, [0.5, 0]],
    [`${transform}/rotation`, 1.2],
    [`${transform}/scale`, [3, 3]],
    ["/materials/0/alphaCutoff", 1, { ...lit, alphaMode: "MASK", pbrMetallicRoughness: { ...lit.pbrMetallicRoughness, baseColorFactor: [1, 1, 1, 0.8] } }],
    ["/materials/0/extensions/KHR_materials_clearcoat/clearcoatFactor", 1, { ...lit, extensions: { KHR_materials_clearcoat: { clearcoatFactor: 0, clearcoatRoughnessFactor: 0.3 } } }],
    ["/nodes/0/extensions/KHR_node_visibility/visible", false],
    ["/nodes/0/scale", [0.3, 0.3, 1]]
  ];
  it.each(cases)("%s", async (pointer, value, material) => {
    const host = mountHost();
    await host.loadScene(await quadDocument(material ?? lit, used));
    host.setCameraPose(FRONT);
    for (let i = 0; i < 3; i++) await readFrame(host);
    const before = await readFrame(host);
    host.applyPointer(pointer, value);
    expect(maxDifference(before, await readFrame(host))).toBeGreaterThan(5);
  });
});

// The camera looks along the grid plane, so v = 0.5 is a grid line; sample just above it.
const OFF_GRID = 0.47;

describe("KHR_gaussian_splatting", () => {
  it("a srgb_rec709_display splat shows exactly its stored colour (RH-043)", async () => {
    const host = mountHost();
    await host.loadScene(splatDocument([0.2, 0.6, 0.9]));
    host.setCameraPose(FRONT);
    expectColor(pixel(await readFrame(host), 0.5, OFF_GRID), [51, 153, 230]);
    expect(host.getSplatReport()).toEqual({ splats: 1, shownAsPoints: [] });
  });

  it("a lin_rec709_display splat is encoded for the display (RH-043)", async () => {
    const host = mountHost();
    await host.loadScene(splatDocument([0.2, 0.6, 0.9], { colorSpace: "lin_rec709_display" }));
    host.setCameraPose(FRONT);
    expectColor(pixel(await readFrame(host), 0.5, OFF_GRID), [124, 203, 243]);
  });

  it("one splat mesh used by two nodes loads, draws and picks as both (RH-043)", async () => {
    const host = mountHost();
    await host.loadScene(splatDocument([0.2, 0.6, 0.9], {}, [{ mesh: 0, translation: [-0.5, 0, 0], scale: [0.4, 0.4, 0.4] }, { mesh: 0, translation: [0.5, 0, 0], scale: [0.4, 0.4, 0.4] }]));
    host.setCameraPose(FRONT);
    const frame = await readFrame(host);
    for (const x of [-0.5, 0.5]) {
      const ndc = x / (2.2 * Math.tan(Math.PI / 8));
      expectColor(pixel(frame, (ndc + 1) / 2, OFF_GRID), [51, 153, 230], 12);
      expect(host.pick(ndc, 0)?.nodeIndex).toBe(x < 0 ? 0 : 1);
    }
  });

  it("a splat three cannot draw becomes coloured points and is reported; the document still loads (RH-044)", async () => {
    const host = mountHost();
    await host.loadScene(splatDocument([0.2, 0.6, 0.9], { kernel: "somethingElse" }));
    const { splats, shownAsPoints } = host.getSplatReport();
    expect(splats).toBe(0);
    expect(shownAsPoints).toEqual([{ meshIndex: 0, reason: expect.stringContaining("kernel") }]);
    const root = (host as unknown as { modelRoot: import("three").Object3D }).modelRoot;
    let color: number[] | undefined;
    root.traverse((object) => {
      const points = object as import("three").Points;
      if (points.isPoints) color = [...points.geometry.getAttribute("color").array];
    });
    expect(color!.map((c) => Number(c.toFixed(3)))).toEqual([0.033, 0.319, 0.787, 1]);
  });

  it("reloading a splat document does not grow GPU memory (RH-008)", async () => {
    const host = mountHost();
    const counts: unknown[] = [];
    for (let i = 0; i < 3; i++) {
      await host.loadScene(splatDocument([0.2, 0.6, 0.9]));
      await readFrame(host);
      counts.push(host.getRendererStats());
    }
    expect(counts[2]).toEqual(counts[1]);
  });
});
