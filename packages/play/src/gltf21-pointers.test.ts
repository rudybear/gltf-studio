// glTF 2.1 pointers through Play (specs/gltf-2-1.md GTF-062, GTF-070): the
// interpreter (runtime 0.3.0) writes the gated core pointers only when
// asset.minVersion >= 2.1, and `collectPointerWarnings` surfaces GV170 for a
// graph that uses them below that. (The compiled engine's parity run lives in
// test/gltf21-parity.test.ts - it needs a real browser, see engine-host.test.ts.)
import type { RenderHost } from "@gltf-studio/engine-api";
import { describe, expect, it } from "vitest";
import { createPlayController, collectPointerWarnings } from "./index.js";
import { onStartPointerSet21GltfJson } from "./test-fixtures.js";

function recordingHost(): { host: RenderHost; writes: Array<[string, unknown]> } {
  const writes: Array<[string, unknown]> = [];
  const host = {
    mount() {},
    loadScene: async () => {},
    dispose() {},
    patchScene: () => "applied",
    pick: () => null,
    getCameraPose: () => ({ position: [0, 0, 0], rotation: [0, 0, 0, 1] }),
    getActiveCameraState: () => ({ position: [0, 0, 0], rotation: [0, 0, 0, 1], projection: { type: "perspective", aspectRatio: 1, yfov: 0.8, znear: 0.01, zfar: 100 } }),
    setCameraPose() {},
    attachGizmo() {},
    detachGizmo() {},
    onGizmoChange: () => () => {},
    applyPointer: (pointer: string, value: unknown) => void writes.push([pointer, value]),
    setHighlight() {},
    setReferenceHighlight() {},
    setEditorHelpers() {},
    snapshot: async () => new Blob()
  } as unknown as RenderHost;
  return { host, writes };
}

const manual = () => ({ now: () => 0, requestFrame: () => 1, cancelFrame: () => {} }) as never;

describe("Play + glTF 2.1 pointers (GTF-062, GTF-070)", () => {
  it("interpreter: pointer/set /nodes/0/visible reaches the render host when minVersion >= 2.1 (GTF-070)", async () => {
    const { host, writes } = recordingHost();
    const controller = createPlayController({ renderHost: host, getDocumentJson: () => onStartPointerSet21GltfJson({ minVersion: "2.1" }), scheduler: manual() });
    await controller.start({ engine: "interpreter" });
    expect(writes).toContainEqual(["/nodes/0/visible", false]);
    await controller.stop();
  });

  it("interpreter: emissiveStrength set reaches the render host at 2.1 (GTF-070)", async () => {
    const { host, writes } = recordingHost();
    const doc = onStartPointerSet21GltfJson({ minVersion: "2.1", pointer: "/materials/0/emissiveStrength", signature: "float", value: [3] });
    const controller = createPlayController({ renderHost: host, getDocumentJson: () => doc, scheduler: manual() });
    await controller.start({ engine: "interpreter" });
    expect(writes).toContainEqual(["/materials/0/emissiveStrength", 3]);
    await controller.stop();
  });

  it("interpreter: the same graph below minVersion 2.1 does NOT write the gated pointer (forward-compat gating) (GTF-070)", async () => {
    const { host, writes } = recordingHost();
    const controller = createPlayController({ renderHost: host, getDocumentJson: () => onStartPointerSet21GltfJson(), scheduler: manual() });
    await controller.start({ engine: "interpreter" });
    expect(writes.filter(([p]) => p === "/nodes/0/visible")).toEqual([]);
    await controller.stop();
  });

  it("collectPointerWarnings reports GV170 only for a gated pointer in a < 2.1 asset (GTF-062)", () => {
    const below = collectPointerWarnings(onStartPointerSet21GltfJson());
    expect(below.map((w) => w.code)).toContain("GV170");
    expect(below.find((w) => w.code === "GV170")).toMatchObject({ severity: "warning", graphIndex: 0 });
    expect(collectPointerWarnings(onStartPointerSet21GltfJson({ minVersion: "2.1" }))).toEqual([]);
    expect(collectPointerWarnings({ asset: { version: "2.0" } })).toEqual([]);
  });

  it("collectPointerWarnings reports GV171 on a pointer/type mismatch and GV172 for writes to a read-only pointer (GTF-062)", () => {
    const mismatch = collectPointerWarnings(onStartPointerSet21GltfJson({ minVersion: "2.1", signature: "float", value: [1] }));
    expect(mismatch.map((w) => w.code)).toContain("GV171");
    const readOnly = collectPointerWarnings(
      onStartPointerSet21GltfJson({ minVersion: "2.1", pointer: "/shapes.length", signature: "int", value: [1] })
    );
    expect(readOnly.map((w) => w.code)).toContain("GV172");
  });
});
