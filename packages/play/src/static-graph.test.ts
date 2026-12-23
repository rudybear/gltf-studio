// PC-014: the interpreter runs in @gltfi/runtime's static graph mode. That mode does not notice an
// unannounced in-place edit of the graph, so these tests also pin what the promise rests on inside
// this package: playing a document never writes to it.
import { readFileSync } from "node:fs";
import { InteractivityRuntime } from "@gltfi/runtime";
import { parseContainer } from "@gltfi/gltf";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createEngineHost } from "./engine-host.js";

/** Node 4 is an `event/onStart` that counts variable 1 up; node 0 is an `event/onTick` that counts variable 0 up. */
function countingDocument() {
  const count = (event: number, variable: number, first: number) => [
    { declaration: event, flows: { out: { node: first + 3, socket: "in" } } },
    { declaration: 2, configuration: { variable: { value: [variable] } } },
    { declaration: 3, values: { a: { node: first + 1, socket: "value" }, b: { type: 0, value: [1] } } },
    { declaration: 4, configuration: { variables: { value: [variable] } }, values: { [variable]: { node: first + 2, socket: "value" } } }
  ];
  const graph = {
    types: [{ signature: "float" }],
    variables: [
      { id: "ticks", type: 0, value: [0] },
      { id: "extra", type: 0, value: [0] }
    ],
    declarations: [{ op: "event/onTick" }, { op: "event/onStart" }, { op: "variable/get" }, { op: "math/add" }, { op: "variable/set" }],
    nodes: [...count(0, 0, 0), ...count(1, 1, 4)]
  };
  return { json: { asset: { version: "2.0" }, extensionsUsed: ["KHR_interactivity"], extensions: { KHR_interactivity: { graph: 0, graphs: [graph] } } }, graph };
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("static graph mode (PC-014)", () => {
  it("creates the interpreter in static mode: an unannounced in-place edit does not add an onTick node, notifyGraphChanged does", async () => {
    const { json, graph } = countingDocument();
    const runtimes: InteractivityRuntime[] = [];
    const bindAdapter = InteractivityRuntime.prototype.bindAdapter;
    vi.spyOn(InteractivityRuntime.prototype, "bindAdapter").mockImplementation(function (this: InteractivityRuntime, adapter) {
      runtimes.push(this);
      bindAdapter.call(this, adapter);
    });
    const { engine, graph: playedGraph } = await createEngineHost("interpreter", json, undefined, () => undefined);
    // The runtime gets the document's own graph object, not a copy: that is why DOC-002 matters here.
    expect(playedGraph).toBe(graph);

    const counts = () => [0, 1].map((i) => (engine.getVariableByIndex(i) as { data: number[] }).data[0]);
    engine.start();
    engine.advance(1 / 60);
    expect(counts()).toEqual([1, 1]);

    graph.nodes[4].declaration = 0; // the onStart node becomes an onTick node
    engine.advance(1 / 60);
    expect(counts()).toEqual([2, 1]); // [2, 2] in the default mode

    runtimes[0].notifyGraphChanged();
    engine.advance(1 / 60);
    expect(counts()).toEqual([3, 2]);
  });

  it.each(["playground.glb", "r4-racer.glb", "champagne.glb", "unwrapped.glb"])("playing %s never writes to the document it was given", async (name) => {
    const container = parseContainer(new Uint8Array(readFileSync(new URL(`../../../samples/${name}`, import.meta.url))));
    const json = deepFreeze(container.json); // a write to it would throw out of start() or advance()
    let writes = 0;
    const { engine } = await createEngineHost("interpreter", json, container.kind === "glb" ? container.binaryChunk : undefined, () => writes++);
    engine.start();
    for (let i = 0; i < 120; i += 1) engine.advance(1 / 60);
    (json as { nodes: unknown[] }).nodes.forEach((_, node) => engine.fireSelect(node, [0, 0, 0]));
    for (let i = 0; i < 120; i += 1) engine.advance(1 / 60);
    expect(writes).toBeGreaterThan(0);
  });
});
