import { describe, expect, it } from "vitest";
import { applyPatches, type EditorDocument } from "@gltf-studio/editor-core";
import { validateInteractivityGraph } from "./validation.js";
import { ensureTypeIndex, migrateLegacyStopPropagation, setHandlerStopPropagation, setLiteralValue, setPointerConfig } from "./graph-edit-ext.js";

function makeDocument(graph: unknown): EditorDocument {
  const json = { asset: { version: "2.0" }, extensions: { KHR_interactivity: { graphs: [graph] } } };
  // `container` is never read by GraphEdit/graph-edit-ext — only `.json` is.
  return { container: {} as never, json, rev: 0, dirtyRoots: new Set(), frozen: false };
}

describe("ensureTypeIndex", () => {
  it("appends a new types[] entry and returns its index", () => {
    const document = makeDocument({ types: [{ signature: "bool" }], declarations: [], nodes: [] });
    const { command, index } = ensureTypeIndex(document, 0, "float");
    expect(index).toBe(1);
    expect(command.patches).toHaveLength(1);
    const next = applyPatches(document.json, command.patches) as { extensions: { KHR_interactivity: { graphs: [{ types: Array<{ signature: string }> }] } } };
    expect(next.extensions.KHR_interactivity.graphs[0].types).toEqual([{ signature: "bool" }, { signature: "float" }]);
  });

  it("returns the existing index with a no-op command when the signature is already present", () => {
    const document = makeDocument({ types: [{ signature: "bool" }, { signature: "float" }], declarations: [], nodes: [] });
    const { command, index } = ensureTypeIndex(document, 0, "float");
    expect(index).toBe(1);
    expect(command.patches).toEqual([]);
    expect(command.inverse).toEqual([]);
  });
});

describe("setLiteralValue", () => {
  it("ensures the type entry and sets a literal in one undoable command", () => {
    const document = makeDocument({
      types: [],
      declarations: [{ op: "math/add" }],
      nodes: [{ declaration: 0 }]
    });
    const command = setLiteralValue(document, 0, 0, "a", "float", [2.5]);
    const after = applyPatches(document.json, command.patches) as {
      extensions: { KHR_interactivity: { graphs: [{ types: Array<{ signature: string }>; nodes: Array<{ values?: Record<string, unknown> }> }] } };
    };
    const graph = after.extensions.KHR_interactivity.graphs[0];
    expect(graph.types).toEqual([{ signature: "float" }]);
    expect(graph.nodes[0].values).toEqual({ a: { type: 0, value: [2.5] } });

    // Undo restores the original graph (no types[], no values) exactly.
    const restored = applyPatches(after, command.inverse) as typeof document.json;
    expect(restored).toEqual(document.json);
  });

  it("reuses an existing type index across two literals of the same signature (no duplicate types[] entries)", () => {
    let document = makeDocument({
      types: [],
      declarations: [{ op: "math/add" }],
      nodes: [{ declaration: 0 }]
    });
    const first = setLiteralValue(document, 0, 0, "a", "float", [1]);
    document = { ...document, json: applyPatches(document.json, first.patches) };
    const second = setLiteralValue(document, 0, 0, "b", "float", [2]);
    document = { ...document, json: applyPatches(document.json, second.patches) };

    const graph = (document.json as { extensions: { KHR_interactivity: { graphs: unknown[] } } }).extensions.KHR_interactivity.graphs[0] as {
      types: Array<{ signature: string }>;
      nodes: Array<{ values: Record<string, { type: number; value: number[] }> }>;
    };
    expect(graph.types).toEqual([{ signature: "float" }]);
    expect(graph.nodes[0].values.a).toEqual({ type: 0, value: [1] });
    expect(graph.nodes[0].values.b).toEqual({ type: 0, value: [2] });
  });
});

describe("setPointerConfig (UX-906)", () => {
  it("retargets an existing pointer node's pointer+type config in one command, reusing an already-declared type", () => {
    const document = makeDocument({
      types: [{ signature: "float3" }],
      declarations: [{ op: "pointer/set" }],
      nodes: [{ declaration: 0, configuration: { pointer: { value: ["/nodes/0/translation"] }, type: { value: [0] } } }]
    });
    const command = setPointerConfig(document, 0, 0, "/nodes/1/translation", "float3");
    const after = applyPatches(document.json, command.patches) as {
      extensions: { KHR_interactivity: { graphs: [{ types: Array<{ signature: string }>; nodes: Array<{ configuration: { pointer: { value: string[] }; type: { value: number[] } } }> }] } };
    };
    const graph = after.extensions.KHR_interactivity.graphs[0];
    expect(graph.types).toEqual([{ signature: "float3" }]); // no duplicate types[] entry
    expect(graph.nodes[0].configuration.pointer.value).toEqual(["/nodes/1/translation"]);
    expect(graph.nodes[0].configuration.type.value).toEqual([0]);

    const restored = applyPatches(after, command.inverse);
    expect(restored).toEqual(document.json);
  });

  it("appends a fresh types[] entry when retargeting to a NEW signature", () => {
    const document = makeDocument({
      types: [{ signature: "float3" }],
      declarations: [{ op: "pointer/set" }],
      nodes: [{ declaration: 0, configuration: { pointer: { value: ["/nodes/0/translation"] }, type: { value: [0] } } }]
    });
    const command = setPointerConfig(document, 0, 0, "/materials/0/pbrMetallicRoughness/metallicFactor", "float");
    const after = applyPatches(document.json, command.patches) as {
      extensions: { KHR_interactivity: { graphs: [{ types: Array<{ signature: string }>; nodes: Array<{ configuration: { pointer: { value: string[] }; type: { value: number[] } } }> }] } };
    };
    const graph = after.extensions.KHR_interactivity.graphs[0];
    expect(graph.types).toEqual([{ signature: "float3" }, { signature: "float" }]);
    expect(graph.nodes[0].configuration.pointer.value).toEqual(["/materials/0/pbrMetallicRoughness/metallicFactor"]);
    expect(graph.nodes[0].configuration.type.value).toEqual([1]);
  });
});

describe("setHandlerStopPropagation / migrateLegacyStopPropagation (UX-513)", () => {
  type G = { types: Array<{ signature: string }>; declarations: Array<{ op: string }>; nodes: Array<Record<string, unknown>> };
  const graphOf = (json: unknown) => (json as { extensions: { KHR_interactivity: { graphs: G[] } } }).extensions.KHR_interactivity.graphs[0]!;
  const withChain = () =>
    makeDocument({
      types: [],
      declarations: [{ op: "event/onSelect" }, { op: "debug/log" }],
      nodes: [
        { declaration: 0, configuration: { nodeIndex: { value: [1] } }, flows: { out: { node: 1, socket: "in" } }, extras: { gltfi: { x: 10, y: 20 } } },
        { declaration: 1 }
      ]
    });

  it("adds ONE wired event/stopPropagation node inserted at the head of an existing out chain, and undo restores the document", () => {
    const document = withChain();
    const command = setHandlerStopPropagation(document, 0, 0, true)!;
    expect(command).not.toBeNull();
    const after = graphOf(applyPatches(document.json, command.patches));
    expect(after.declarations.map((d) => d.op)).toEqual(["event/onSelect", "debug/log", "event/stopPropagation"]);
    expect(after.nodes).toHaveLength(3);
    const stop = after.nodes[2] as { declaration: number; values: Record<string, unknown>; flows: unknown; extras: unknown };
    expect(stop.declaration).toBe(2);
    expect(stop.values.event).toEqual({ node: 0, socket: "event" });
    expect(stop.values.stopImmediate).toEqual({ type: 0, value: [false] });
    expect(after.types).toEqual([{ signature: "bool" }]);
    expect((after.nodes[0] as { flows: unknown }).flows).toEqual({ out: { node: 2, socket: "in" } });
    expect(stop.flows).toEqual({ out: { node: 1, socket: "in" } });
    expect(stop.extras).toEqual({ gltfi: { x: 290, y: 20 } });
    // one command: its inverse restores the original exactly
    expect(applyPatches(applyPatches(document.json, command.patches), command.inverse)).toEqual(document.json);
  });

  it("produces a graph the structural validator accepts (no errors on the inserted node)", () => {
    const document = makeDocument({
      types: [],
      // Declared the way Studio's own palette declares it (no `extension` -> registry sockets, incl. `event`).
      declarations: [{ op: "event/onSelect" }],
      nodes: [{ declaration: 0, configuration: { nodeIndex: { value: [0] } } }]
    });
    const command = setHandlerStopPropagation(document, 0, 0, true)!;
    const result = validateInteractivityGraph(graphOf(applyPatches(document.json, command.patches)), 1);
    expect(result.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
  });

  it("works on a handler with no out flow, and is a no-op when already enabled", () => {
    const document = makeDocument({ types: [], declarations: [{ op: "event/onHoverIn" }], nodes: [{ declaration: 0 }] });
    const command = setHandlerStopPropagation(document, 0, 0, true)!;
    const json = applyPatches(document.json, command.patches);
    const after = graphOf(json);
    expect((after.nodes[0] as { flows: unknown }).flows).toEqual({ out: { node: 1, socket: "in" } });
    expect((after.nodes[1] as { flows?: unknown }).flows).toBeUndefined();
    expect(setHandlerStopPropagation({ ...document, json }, 0, 0, true)).toBeNull();
    expect(setHandlerStopPropagation(document, 0, 0, false)).toBeNull();
  });

  it("removes the node and re-links the chain so the handler's original out target is preserved; undo restores", () => {
    const document = withChain();
    const added = setHandlerStopPropagation(document, 0, 0, true)!;
    const withStop: EditorDocument = { ...document, json: applyPatches(document.json, added.patches) };
    const removed = setHandlerStopPropagation(withStop, 0, 0, false)!;
    const after = graphOf(applyPatches(withStop.json, removed.patches));
    expect(after.nodes).toHaveLength(2);
    expect((after.nodes[0] as { flows: unknown }).flows).toEqual({ out: { node: 1, socket: "in" } });
    expect(applyPatches(applyPatches(withStop.json, removed.patches), removed.inverse)).toEqual(withStop.json);
  });

  it("removing from a handler whose chain ended at the stop node deletes the dangling out flow", () => {
    const document = makeDocument({ types: [], declarations: [{ op: "event/onSelect" }], nodes: [{ declaration: 0 }] });
    const added = setHandlerStopPropagation(document, 0, 0, true)!;
    const withStop: EditorDocument = { ...document, json: applyPatches(document.json, added.patches) };
    const removed = setHandlerStopPropagation(withStop, 0, 0, false)!;
    const after = graphOf(applyPatches(withStop.json, removed.patches));
    expect(after.nodes).toHaveLength(1);
    expect((after.nodes[0] as { flows?: Record<string, unknown> }).flows ?? {}).toEqual({});
  });

  it("migrates legacy configuration.stopPropagation: true -> node form + strips the key, in one undoable command", () => {
    const document = makeDocument({
      types: [],
      declarations: [{ op: "event/onSelect" }, { op: "event/onHoverIn" }],
      nodes: [
        { declaration: 0, configuration: { nodeIndex: { value: [1] }, stopPropagation: { value: [true] } } },
        { declaration: 1, configuration: { nodeIndex: { value: [2] }, stopPropagation: { value: [false] } } }
      ]
    });
    const command = migrateLegacyStopPropagation(document, 0)!;
    const after = graphOf(applyPatches(document.json, command.patches));
    expect(after.nodes).toHaveLength(3); // only the `true` handler gets a node
    expect((after.nodes[0] as { configuration: unknown }).configuration).toEqual({ nodeIndex: { value: [1] } });
    expect((after.nodes[1] as { configuration: unknown }).configuration).toEqual({ nodeIndex: { value: [2] } });
    expect((after.nodes[2] as { values: Record<string, unknown> }).values.event).toEqual({ node: 0, socket: "event" });
    expect(applyPatches(applyPatches(document.json, command.patches), command.inverse)).toEqual(document.json);
    // idempotent: nothing left to migrate
    expect(migrateLegacyStopPropagation({ ...document, json: applyPatches(document.json, command.patches) }, 0)).toBeNull();
  });
});
