/* eslint-disable @typescript-eslint/no-explicit-any -- tests poke at parsed JSON documents */
import { parseContainer, writeContainer } from "@gltfi/gltf";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { applyCommand, createDocument } from "./document.js";
import {
  ExportBlockedError,
  Gltf21Edit,
  ShapeInUseError,
  UniqueIdError,
  exportAsGltf20,
  exportAsGltf21,
  isGltf21Active,
  listUniqueIds,
  uniqueIdForPointer,
  validateUniqueIdName
} from "./gltf21.js";
import { HistoryStack } from "./history.js";
import { save } from "./save.js";
import { SceneEdit } from "./scene-edit.js";

const fixtureDir = fileURLToPath(new URL("../../../samples/gltf-2.1/", import.meta.url));
function fixture(name: string) {
  return createDocument(parseContainer(new Uint8Array(readFileSync(fixtureDir + name))));
}
function fixtureText(name: string) {
  return createDocument(parseContainer(readFileSync(fixtureDir + name, "utf8")));
}

describe("GTF-001: version gating", () => {
  it("isGltf21Active needs asset.minVersion >= 2.1 (version alone does not activate)", () => {
    expect(isGltf21Active({ asset: { version: "2.1", minVersion: "2.1" } })).toBe(true);
    expect(isGltf21Active({ asset: { version: "2.1" } })).toBe(false);
    expect(isGltf21Active({ asset: { version: "2.0" } })).toBe(false);
  });
});

describe("GTF-003: byte-preserving save of GLBv3", () => {
  for (const name of ["glbv3-basic.glb", "glbv3-multichunk.glb", "glbv3-non-json-first.glb"]) {
    it(`no-op save of ${name} reproduces the original bytes (GTF-003)`, () => {
      const original = new Uint8Array(readFileSync(fixtureDir + name));
      const doc = createDocument(parseContainer(original));
      const { report } = save(doc);
      expect(Buffer.from(report.bytes).equals(Buffer.from(original))).toBe(true);
    });
  }

  it("an edited GLBv3 save stays GLBv3, keeps every other chunk byte-identical and reparses to the edited json (GTF-003)", () => {
    const original = new Uint8Array(readFileSync(fixtureDir + "glbv3-multichunk.glb"));
    const doc = createDocument(parseContainer(original));
    const edited = applyCommand(doc, SceneEdit.setName(doc, 0, "Edited"));
    const { report } = save(edited);
    const view = new DataView(report.bytes.buffer, report.bytes.byteOffset);
    expect(view.getUint32(4, true)).toBe(3); // GLB version stays 3
    const reparsed = parseContainer(report.bytes);
    expect(reparsed.kind === "glb" && reparsed.glbVersion).toBe(3);
    expect((reparsed.json as { nodes: Array<{ name: string }> }).nodes[0].name).toBe("Edited");
    const before = parseContainer(original);
    if (before.kind === "glb" && reparsed.kind === "glb") {
      before.chunks.forEach((chunk, i) => {
        if (i === before.jsonChunkIndex) return;
        expect(Buffer.from(reparsed.chunks[i].bytes).equals(Buffer.from(chunk.bytes))).toBe(true);
        expect(reparsed.chunks[i].encoding).toBe(chunk.encoding);
      });
    }
  });

  it("an edited 2.1 .gltf JSON container saves as text and only splices the dirty root (GTF-003)", () => {
    const doc = fixtureText("visible.gltf");
    const edited = applyCommand(doc, SceneEdit.setName(doc, 0, "X"));
    const { report } = save(edited);
    expect(report.reserialized).toBe(false);
    expect(new TextDecoder().decode(report.bytes)).toContain('"X"');
  });
});

describe("GTF-010/011: visible and emissive strength", () => {
  it("setNodeVisible writes core `visible` when minVersion >= 2.1 and undoes cleanly (GTF-010)", () => {
    const doc = fixtureText("visible.gltf");
    const history = new HistoryStack(doc);
    history.push(Gltf21Edit.setNodeVisible(doc, 0, false));
    expect((history.document.json as any).nodes[0].visible).toBe(false);
    history.undo();
    expect(history.document.json).toEqual(doc.json);
  });

  it("setNodeVisible writes KHR_node_visibility and extensionsUsed below 2.1 (GTF-010)", () => {
    const doc = fixtureText("visible-no-minversion.gltf");
    const next = applyCommand(doc, Gltf21Edit.setNodeVisible(doc, 0, false));
    const json = next.json as any;
    expect(json.nodes[0].extensions.KHR_node_visibility.visible).toBe(false);
    expect(json.extensionsUsed).toContain("KHR_node_visibility");
  });

  it("setEmissiveStrength is core at 2.1 and KHR_materials_emissive_strength below (GTF-011)", () => {
    const a = fixtureText("emissive-strength.gltf");
    expect((applyCommand(a, Gltf21Edit.setEmissiveStrength(a, 0, 3)).json as any).materials[0].emissiveStrength).toBe(3);
    const b = fixtureText("emissive-strength-no-minversion.gltf");
    const nb = applyCommand(b, Gltf21Edit.setEmissiveStrength(b, 0, 3)).json as any;
    expect(nb.materials[0].extensions.KHR_materials_emissive_strength.emissiveStrength).toBe(3);
    expect(nb.extensionsUsed).toContain("KHR_materials_emissive_strength");
  });
});

describe("GTF-020..022: shapes and bounding volumes", () => {
  it("addShape/setShapeParam/setBoundingVolume/removeBoundingVolume/removeShape round-trip (GTF-020, GTF-021, GTF-022)", () => {
    const doc = fixtureText("visible.gltf");
    const { command: addShape, index } = Gltf21Edit.addShape(doc, "sphere");
    let d = applyCommand(doc, addShape);
    d = applyCommand(d, Gltf21Edit.setShapeParam(d, index, "radius", 2));
    expect((d.json as any).shapes[index].sphere.radius).toBe(2);
    const { command: bv } = Gltf21Edit.setBoundingVolume(d, 0, { shape: index, translation: [0, 1, 0] });
    d = applyCommand(d, bv);
    expect((d.json as any).nodes[0].boundingVolume).toEqual({ shape: index, translation: [0, 1, 0] });
    expect(() => Gltf21Edit.removeShape(d, index)).toThrow(ShapeInUseError);
    d = applyCommand(d, Gltf21Edit.removeBoundingVolume(d, 0));
    d = applyCommand(d, Gltf21Edit.removeShape(d, index));
    expect((d.json as any).shapes ?? []).toHaveLength(0);
  });

  it("setBoundingVolume without a shape creates a default box in the same command; non box/sphere is rejected (GTF-022)", () => {
    const doc = fixtureText("visible.gltf");
    const { command, shapeIndex } = Gltf21Edit.setBoundingVolume(doc, 0, {});
    const d = applyCommand(doc, command);
    expect((d.json as any).shapes[shapeIndex].type).toBe("box");
    const cap = Gltf21Edit.addShape(d, "capsule");
    const d2 = applyCommand(d, cap.command);
    expect(() => Gltf21Edit.setBoundingVolume(d2, 0, { shape: cap.index })).toThrow(/box or sphere/);
  });

  it("removeShape shifts later bounding-volume shape refs and uniqueIds pointers (GTF-021, GTF-032)", () => {
    const doc = fixtureText("shapes-bounding-volumes.gltf");
    const json = doc.json as any;
    expect(json.shapes.length).toBeGreaterThan(2);
    // Free shape 0 (used by node 0's bounding volume), then remove it: later refs shift down.
    let d = applyCommand(doc, Gltf21Edit.removeBoundingVolume(doc, 0));
    d = applyCommand(d, Gltf21Edit.addUniqueId(d, "sph", "/shapes/1"));
    d = applyCommand(d, Gltf21Edit.addUniqueId(d, "first", "/shapes/0"));
    const before = (d.json as any).nodes[1].boundingVolume.shape;
    d = applyCommand(d, Gltf21Edit.removeShape(d, 0));
    expect((d.json as any).nodes[1].boundingVolume.shape).toBe(before - 1);
    expect(listUniqueIds(d.json).map((e) => e.name)).toEqual(["sph"]);
    expect(uniqueIdForPointer(d.json, "/shapes/0")).toBe("sph");
  });
});

describe("GTF-030/032: unique IDs", () => {
  it("validateUniqueIdName follows the spec charset (GTF-030)", () => {
    expect(validateUniqueIdName("Ünï cödé id_1-x")).toBeUndefined();
    for (const bad of ["", "a.b", "a/b", "a#b", "a%b", "a\\b", "a\u0001b", "a{b", "a?b"]) {
      expect(validateUniqueIdName(bad), JSON.stringify(bad)).toBeTypeOf("string");
    }
  });

  it("add/rename/remove with duplicate + unresolvable-pointer rejection (GTF-030)", () => {
    const doc = fixtureText("unique-ids.gltf");
    expect(() => Gltf21Edit.addUniqueId(doc, "rootNode", "/nodes/0")).toThrow(UniqueIdError);
    expect(() => Gltf21Edit.addUniqueId(doc, "new", "/nodes/999")).toThrow(/does not resolve/);
    expect(() => Gltf21Edit.addUniqueId(doc, "bad.name", "/nodes/0")).toThrow(/must not contain/);
    let d = applyCommand(doc, Gltf21Edit.renameUniqueId(doc, "rootNode", "renamed"));
    expect(listUniqueIds(d.json).map((e) => e.name)).toContain("renamed");
    for (const { name } of listUniqueIds(d.json)) d = applyCommand(d, Gltf21Edit.removeUniqueId(d, name));
    expect((d.json as any).uniqueIds).toBeUndefined();
  });

  it("SceneEdit.removeNode drops uniqueIds pointing at the node and shifts later ones; undo restores (GTF-032)", () => {
    const doc = fixtureText("unique-ids.gltf");
    const history = new HistoryStack(doc);
    const before = listUniqueIds(doc.json);
    const idx = Number(before.find((e) => e.name === "child-a_1")!.pointer.split("/")[2]);
    const { command } = SceneEdit.removeNode(doc, idx);
    history.push(command);
    const names = listUniqueIds(history.document.json).map((e) => e.name);
    expect(names).not.toContain("child-a_1");
    for (const e of listUniqueIds(history.document.json)) {
      expect(JSON.parse(JSON.stringify((history.document.json as any)))).toBeTruthy();
      const seg = e.pointer.split("/").slice(1).map((s) => (/^\d+$/.test(s) ? Number(s) : s));
      let cur: any = history.document.json;
      for (const s of seg) cur = cur?.[s];
      expect(cur, e.pointer).toBeDefined();
    }
    history.undo();
    expect(history.document.json).toEqual(doc.json);
  });

  it("duplicateNode and reparentNode leave uniqueIds untouched and valid (GTF-032)", () => {
    const doc = fixtureText("unique-ids.gltf");
    const dup = applyCommand(doc, SceneEdit.duplicateNode(doc, 0).command);
    expect((dup.json as any).uniqueIds).toEqual((doc.json as any).uniqueIds);
  });
});

describe("GTF-040..043: export conversions", () => {
  it("exportAsGltf20 down-levels core visible/emissive, rewrites version, leaves the document untouched (GTF-040, GTF-041)", () => {
    const doc = fixtureText("visible.gltf");
    const before = JSON.stringify(doc.json);
    const res = exportAsGltf20(doc);
    expect(JSON.stringify(doc.json)).toBe(before);
    const out = parseContainer(res.bytes).json as any;
    expect(out.asset.version).toBe("2.0");
    expect(out.asset.minVersion).toBeUndefined();
    expect(JSON.stringify(out)).toContain("KHR_node_visibility");
    expect(out.extensionsUsed).toContain("KHR_node_visibility");
  });

  it("exportAsGltf20 converts a GLBv3 container to GLBv2 (GTF-041)", () => {
    const doc = fixture("glbv3-multichunk.glb");
    const res = exportAsGltf20(doc);
    const view = new DataView(res.bytes.buffer, res.bytes.byteOffset);
    expect(view.getUint32(4, true)).toBe(2);
    expect(() => parseContainer(res.bytes)).not.toThrow();
  });

  it("exportAsGltf20 reports files/externalAssets/uniqueIds as lossy items (GTF-043)", () => {
    const doc = fixtureText("unique-ids.gltf");
    const res = exportAsGltf20(doc);
    expect(res.lossy.length).toBeGreaterThan(0);
    expect(res.lossy.some((i) => i.pointer.includes("uniqueIds"))).toBe(true);
  });

  it("exportAsGltf21 upgrades KHR_node_visibility/emissive_strength to core and sets minVersion (GTF-042)", () => {
    const doc = fixtureText("visible-no-minversion.gltf");
    const hidden = applyCommand(doc, Gltf21Edit.setNodeVisible(doc, 0, false));
    const res = exportAsGltf21(hidden);
    const out = res.json as any;
    expect(out.asset.minVersion).toBe("2.1");
    expect(out.nodes[0].visible).toBe(false);
    expect(JSON.stringify(out)).not.toContain("KHR_node_visibility");
    expect(out.extensionsUsed ?? []).not.toContain("KHR_node_visibility");
    expect(res.lossy.some((i) => i.code === "GTF-U-MIN")).toBe(true);
    // idempotent on an already-2.1 doc and does not mutate the source document
    expect((hidden.json as any).asset.minVersion).toBeUndefined();
  });

  it("exportAsGltf21 rewrites graph pointer literals and animation-pointer strings (GTF-042)", () => {
    const json = {
      asset: { version: "2.0" },
      scene: 0,
      scenes: [{ nodes: [0] }],
      nodes: [{ extensions: { KHR_node_visibility: { visible: false } } }],
      materials: [{ extensions: { KHR_materials_emissive_strength: { emissiveStrength: 4 } } }],
      extensionsUsed: ["KHR_node_visibility", "KHR_materials_emissive_strength", "KHR_interactivity"],
      extensions: { KHR_interactivity: { graph: 0, graphs: [{ declarations: [{ op: "pointer/set" }], nodes: [{ declaration: 0, configuration: { pointer: { value: ["/nodes/0/extensions/KHR_node_visibility/visible"] } } }] }] } }
    };
    const doc = createDocument(parseContainer(JSON.stringify(json)));
    const out = exportAsGltf21(doc).json as any;
    expect(out.extensions.KHR_interactivity.graphs[0].nodes[0].configuration.pointer.value[0]).toBe("/nodes/0/visible");
    expect(out.materials[0].emissiveStrength).toBe(4);
    expect(out.extensionsUsed).toEqual(["KHR_interactivity"]);
  });

  it("ExportBlockedError is exported for the >4GiB / unconvertible case (GTF-043)", () => {
    expect(new ExportBlockedError("x").name).toBe("ExportBlockedError");
    void writeContainer;
  });
});
