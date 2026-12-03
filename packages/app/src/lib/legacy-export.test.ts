// UX-513 (legacy stopPropagation never exported), UX-112 (Export), UX-126 (Share bytes).
import { describe, expect, it } from "vitest";
import { parseContainer } from "@gltfi/gltf";
import { createDocument, exportAsGltf20, exportAsGltf21, save } from "@gltf-studio/editor-core";
import { withSpecCorrectHandlers } from "./legacy-export.js";

function legacyDocument() {
  const json = {
    asset: { version: "2.0" },
    nodes: [{ name: "A" }],
    extensionsUsed: ["KHR_interactivity"],
    extensions: {
      KHR_interactivity: {
        graph: 0,
        graphs: [
          {
            types: [],
            declarations: [{ op: "event/onSelect" }, { op: "event/onHoverIn" }],
            nodes: [
              { declaration: 0, configuration: { nodeIndex: { value: [0] }, stopPropagation: { value: [true] } } },
              { declaration: 1, configuration: { nodeIndex: { value: [0] }, stopPropagation: { value: [false] } } }
            ]
          }
        ]
      }
    }
  };
  const text = JSON.stringify(json);
  return createDocument(parseContainer(new TextEncoder().encode(text)) as never);
}

type G = { declarations: Array<{ op: string }>; nodes: Array<{ declaration: number; configuration?: Record<string, unknown>; values?: Record<string, unknown> }> };
const graphOf = (json: unknown) => (json as { extensions: { KHR_interactivity: { graphs: G[] } } }).extensions.KHR_interactivity.graphs[0]!;

function expectSpecCorrect(json: unknown) {
  const g = graphOf(json);
  expect(JSON.stringify(json)).not.toContain("stopPropagation\":{");
  const stops = g.nodes.filter((n) => g.declarations[n.declaration]!.op === "event/stopPropagation");
  expect(stops).toHaveLength(1);
  expect(stops[0]!.values!.event).toEqual({ node: 0, socket: "event" });
}

describe("export-time legacy stopPropagation normalisation (UX-513)", () => {
  it("does not mutate the open document", () => {
    const doc = legacyDocument();
    const before = JSON.stringify(doc.json);
    const out = withSpecCorrectHandlers(doc);
    expect(out).not.toBe(doc);
    expect(JSON.stringify(doc.json)).toBe(before);
    expect(doc.dirtyRoots.size).toBe(0);
  });

  it("returns the same document when there is nothing legacy", () => {
    const doc = createDocument(parseContainer(new TextEncoder().encode(JSON.stringify({ asset: { version: "2.0" } }))) as never);
    expect(withSpecCorrectHandlers(doc)).toBe(doc);
  });

  it("Export .glb/.gltf and Share (save) bytes carry the node form, never the config key", () => {
    const doc = legacyDocument();
    const bytes = save(withSpecCorrectHandlers(doc)).report.bytes;
    expectSpecCorrect(parseContainer(bytes).json);
  });

  it("Export as glTF 2.0 and 2.1 carry the node form, never the config key", () => {
    const doc = legacyDocument();
    expectSpecCorrect(parseContainer(exportAsGltf20(withSpecCorrectHandlers(doc)).bytes).json);
    expectSpecCorrect(parseContainer(exportAsGltf21(withSpecCorrectHandlers(doc)).bytes).json);
  });
});
