// glTF 2.1 coverage for ThreeRenderHost (specs/gltf-2-1.md GTF-005, GTF-006,
// GTF-023, GTF-050; specs/render-host.md RH-037..RH-039): GLBv3 loading
// through the adapter's 2.1 front door, core `visible` live patches, the
// bounding-volume editor helper, and external-asset nesting/unresolved state.
import { describe, expect, it } from "vitest";
import { createThreeRenderHost, type ThreeRenderHost } from "../src/index.js";
import glbv3Basic from "../../../samples/gltf-2.1/glbv3-basic.glb?url";
import glbv3Multi from "../../../samples/gltf-2.1/glbv3-multichunk.glb?url";
import visibleGltf from "../../../samples/gltf-2.1/visible.gltf?raw";
import shapesGltf from "../../../samples/gltf-2.1/shapes-bounding-volumes.gltf?raw";
import assetAGltf from "../../../samples/gltf-2.1/external-assets/asset-a.gltf?raw";
import assetBGlb from "../../../samples/gltf-2.1/external-assets/asset-b.glb?url";
import assetCGlb from "../../../samples/gltf-2.1/external-assets/asset-c.glb?url";

async function bytesOfUrl(url: string): Promise<Uint8Array> {
  return new Uint8Array(await (await fetch(url)).arrayBuffer());
}

function mountHost(): { host: ThreeRenderHost; done: () => void } {
  const host = createThreeRenderHost();
  const container = document.createElement("div");
  container.style.cssText = "position:fixed;top:0;left:0;width:320px;height:240px";
  document.body.appendChild(container);
  host.mount(container);
  return {
    host,
    done: () => {
      host.dispose();
      container.remove();
    }
  };
}

type Internals = {
  tables: { nodeByIndex: Array<{ visible: boolean }>; boundingVolumes: Map<number, { shape?: { params: Record<string, unknown> } }> };
  editorHelperObjects: Map<string, { update?: () => void; children: Array<{ geometry?: { attributes: { position: { count: number } } } }> }>;
};
const internals = (h: ThreeRenderHost) => h as unknown as Internals;

describe("engine-three glTF 2.1 (GTF-005)", () => {
  it("loads GLBv3 containers (basic + multichunk) through the adapter's 2.1 front door (GTF-005)", async () => {
    for (const glb of [glbv3Basic, glbv3Multi]) {
      const { host, done } = mountHost();
      await host.loadScene(await bytesOfUrl(glb));
      expect(internals(host).tables.nodeByIndex.length).toBeGreaterThan(0);
      done();
    }
  });

  it("core node `visible` seeds Object3D.visible and a live `replace /nodes/N/visible` patch applies without reload (GTF-005)", async () => {
    const { host, done } = mountHost();
    await host.loadScene(JSON.parse(visibleGltf));
    const nodes = internals(host).tables.nodeByIndex;
    expect(nodes[0].visible).toBe(false); // HiddenParent: visible:false
    expect(nodes[2].visible).toBe(true);
    const outcome = host.patchScene([{ op: "replace", path: "/nodes/2/visible", value: false }]);
    expect(outcome).toBe("applied");
    expect(nodes[2].visible).toBe(false);
    done();
  });

  it("bounding-volume editor helper draws box/sphere wireframes, follows pointer writes, and clears (GTF-023)", async () => {
    const { host, done } = mountHost();
    await host.loadScene(JSON.parse(shapesGltf));
    host.setEditorHelpers([
      { kind: "bounding-volume", nodeIndex: 0 },
      { kind: "bounding-volume", nodeIndex: 1 }
    ]);
    expect(host.getEditorHelperCount()).toBe(2);
    const helper = internals(host).editorHelperObjects.get("bounding-volume:0")!;
    const countBefore = helper.children[0].geometry!.attributes.position.count;
    expect(countBefore).toBeGreaterThan(0);
    // sphere radius write on shape 1 -> the sphere helper's geometry signature changes on the next update()
    const sphereHelper = internals(host).editorHelperObjects.get("bounding-volume:1")!;
    const sphereBefore = sphereHelper.children[0];
    expect(host.patchScene([{ op: "replace", path: "/shapes/1/sphere/radius", value: 2 }])).toBe("applied");
    sphereHelper.update?.();
    expect(sphereHelper.children[0]).not.toBe(sphereBefore);
    host.setEditorHelpers([]);
    expect(host.getEditorHelperCount()).toBe(0);
    done();
  });

  it("external assets: nested subtree when the resolver supplies bytes, honest unresolved state without (GTF-006, GTF-050)", async () => {
    const files: Record<string, Uint8Array> = {
      "asset-b.glb": await bytesOfUrl(assetBGlb),
      "asset-c.glb": await bytesOfUrl(assetCGlb)
    };
    const loaded = mountHost();
    loaded.host.setExternalFileResolver(async (uri) => files[uri] ?? null);
    await loaded.host.loadScene(JSON.parse(assetAGltf));
    const report = loaded.host.getExternalAssets();
    expect(report.nodes.map((n) => [n.nodeIndex, n.status])).toEqual([
      [1, "loaded"],
      [2, "loaded"],
      [3, "loaded"]
    ]);
    expect(report.nodes[0].tree.map((t) => t.name)).toEqual(["Root Node B1"]);
    expect(report.nodes[0].tree[0].children.map((t) => t.name)).toEqual(["Node B1", "Node B2"]);
    expect(report.nodes[2].tree.map((t) => t.name)).toEqual(["Root Node C1", "Root Node C2"]);
    loaded.done();

    const missing = mountHost();
    missing.host.setExternalFileResolver(async () => null);
    await missing.host.loadScene(JSON.parse(assetAGltf));
    const unresolved = missing.host.getExternalAssets();
    expect(unresolved.nodes.every((n) => n.status === "unresolved")).toBe(true);
    expect(unresolved.nodes[0].uri).toBe("asset-b.glb");
    expect(unresolved.nodes[0].message).toMatch(/not available/);
    missing.done();
  });
});
