// PC-014: the interpreter runs in static graph mode, which does not notice an in-place edit of the
// graph it was given, and that graph is the document's own object. These tests run the REAL
// PlayController behind the store and make every document value immutable (deepFreeze), so an edit
// path that writes to a graph in place throws here instead of leaving the running engine stale.
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Container } from "@gltfi/gltf";
import { createDocument, GraphEdit, HistoryStack, type Command, type EditorDocument } from "@gltf-studio/editor-core";
import type { PlayController, Proposal, RenderHost } from "@gltf-studio/engine-api";

vi.mock("@gltf-studio/storage", () => ({
  IndexedDBStorage: class {
    capabilities = { fileHandles: false, remote: false };
    autosaveJournal = vi.fn(async () => {});
  }
}));

const { getActivePlayController, useAppStore } = await import("./app-store.js");

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}

/** `event/onTick` counts the variable "ticks" up; "spare", the event "ping" and node 4 are unused. */
function countingJson(): Record<string, unknown> {
  return {
    asset: { version: "2.0" },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ name: "Cube" }],
    extensionsUsed: ["KHR_interactivity"],
    extensions: {
      KHR_interactivity: {
        graph: 0,
        graphs: [
          {
            types: [{ signature: "float" }],
            variables: [
              { id: "ticks", type: 0, value: [0] },
              { id: "spare", type: 0, value: [0] }
            ],
            events: [{ id: "ping" }],
            declarations: [{ op: "event/onTick" }, { op: "variable/get" }, { op: "math/add" }, { op: "variable/set" }, { op: "event/onStart" }],
            nodes: [
              { declaration: 0, flows: { out: { node: 3, socket: "in" } } },
              { declaration: 1, configuration: { variable: { value: [0] } } },
              { declaration: 2, values: { a: { node: 1, socket: "value" }, b: { type: 0, value: [1] } } },
              { declaration: 3, configuration: { variables: { value: [0] } }, values: { "0": { node: 2, socket: "value" } } },
              { declaration: 4 }
            ]
          }
        ]
      }
    }
  };
}

const graphOf = (json: unknown) => (json as { extensions: { KHR_interactivity: { graphs: unknown[] } } }).extensions.KHR_interactivity.graphs[0];
type EditedGraph = Parameters<typeof GraphEdit.replaceGraph>[2];

/** One command per GraphEdit factory: the graph canvas, the variables panel, script Apply (`replaceGraph`) and Copilot tools all go through these. */
const GRAPH_EDITS: Record<keyof typeof GraphEdit, (doc: EditorDocument) => Command> = {
  ensureDeclaration: (doc) => GraphEdit.ensureDeclaration(doc, 0, "math/sub").command,
  addNode: (doc) => GraphEdit.addNode(doc, 0, "event/onTick", {}),
  removeNode: (doc) => GraphEdit.removeNode(doc, 0, 4),
  connectFlow: (doc) => GraphEdit.connectFlow(doc, 0, 4, "out", 3, "in"),
  connectValue: (doc) => GraphEdit.connectValue(doc, 0, 2, "b", 1, "value"),
  disconnect: (doc) => GraphEdit.disconnect(doc, 0, 0, "out", "flow"),
  setLiteral: (doc) => GraphEdit.setLiteral(doc, 0, 2, "b", { type: 0, value: [100] }),
  setNodePosition: (doc) => GraphEdit.setNodePosition(doc, 0, 0, 10, 20),
  addVariable: (doc) => GraphEdit.addVariable(doc, 0, { id: "added", type: 0, value: [0] }),
  addCustomEvent: (doc) => GraphEdit.addCustomEvent(doc, 0, { id: "added" }),
  renameVariable: (doc) => GraphEdit.renameVariable(doc, 0, 0, "renamed"),
  setVariableType: (doc) => GraphEdit.setVariableType(doc, 0, 1, "bool"),
  setVariableDefault: (doc) => GraphEdit.setVariableDefault(doc, 0, 0, [50]),
  removeVariable: (doc) => GraphEdit.removeVariable(doc, 0, 1),
  renameCustomEvent: (doc) => GraphEdit.renameCustomEvent(doc, 0, 0, "pong"),
  removeCustomEvent: (doc) => GraphEdit.removeCustomEvent(doc, 0, 0),
  setNodeConfig: (doc) => GraphEdit.setNodeConfig(doc, 0, 1, "variable", [1]),
  ensureGraph: (doc) => GraphEdit.ensureGraph(doc, 1),
  ensureType: (doc) => GraphEdit.ensureType(doc, 0, "float3").command,
  replaceGraph: (doc) => GraphEdit.replaceGraph(doc, 0, { types: [], declarations: [{ op: "event/onStart" }], nodes: [{ declaration: 0 }] } as unknown as EditedGraph),
  addPointerNode: (doc) => GraphEdit.addPointerNode(doc, 0, "get", "/nodes/0/translation", "float3")
};

function install(json: unknown): void {
  const container: Container = { kind: "glb", chunks: [], jsonChunkIndex: 0, jsonText: JSON.stringify(json), json: deepFreeze(json), binaryChunk: undefined };
  const document = createDocument(container);
  const renderHost = {
    loadScene: vi.fn(async () => {}),
    applyPointer: vi.fn(),
    getActiveCameraState: vi.fn(() => ({ position: [0, 0, 0], rotation: [0, 0, 0, 1], projection: { type: "perspective", aspectRatio: 1, yfov: 0.8, znear: 0.01, zfar: 1000 } }))
  } as unknown as RenderHost;
  useAppStore.setState({
    projectId: "proj-1",
    document,
    history: new HistoryStack(document),
    renderHost,
    playState: "stopped",
    playEngine: "interpreter",
    copilotThread: [],
    tryInPlayController: null,
    tryInPlayEntryId: null,
    toasts: [],
    consoleLines: []
  });
}

const proposal = (commands: Command[]): Proposal => ({ summary: "test", commands, validationReport: { findings: [] } }) as unknown as Proposal;
const currentGraph = () => graphOf(useAppStore.getState().document!.json);
const ticks = (controller: PlayController) => (controller.inspect().variables.ticks as { data: number[] }).data[0];

/** Starts a paused "Try in play" preview: the one state where an engine is live and the document is NOT locked (UX-1007). */
async function startPreview(): Promise<PlayController> {
  useAppStore.setState({ copilotThread: [{ kind: "proposal", id: "preview", proposal: proposal([]), state: "pending", expanded: false }] });
  await useAppStore.getState().startTryInPlay("preview");
  const controller = useAppStore.getState().tryInPlayController!;
  controller.pause();
  return controller;
}

beforeEach(() => {
  install(countingJson());
});

describe("no studio edit reaches the graph of a live engine (PC-014, DOC-002)", () => {
  it("lists every GraphEdit factory, so a new one has to be added here", () => {
    expect(Object.keys(GRAPH_EDITS).sort()).toEqual(Object.keys(GraphEdit).sort());
  });

  it.each(Object.keys(GRAPH_EDITS) as Array<keyof typeof GraphEdit>)("%s, undo and redo while an engine is live leave its graph alone", async (name) => {
    const controller = await startPreview();
    const played = currentGraph(); // the engine holds this very object (packages/play static-graph.test.ts)
    const before = JSON.stringify(played);
    const store = useAppStore.getState();

    store.dispatchCommand(GRAPH_EDITS[name](useAppStore.getState().history!.document));
    const edited = deepFreeze(useAppStore.getState().document!.json);
    if (name !== "ensureGraph") expect(graphOf(edited)).not.toBe(played);
    store.undo();
    deepFreeze(useAppStore.getState().document!.json);
    store.redo();
    expect(useAppStore.getState().document!.json).toEqual(edited);

    expect(JSON.stringify(played)).toBe(before);
    const count = ticks(controller);
    controller.tickOnce();
    expect(ticks(controller)).toBe(count + 1);
    await store.stopTryInPlay();
  });

  it("accepting a proposal and replacing the document while an engine is live leave its graph alone", async () => {
    const controller = await startPreview();
    const played = currentGraph();
    const before = JSON.stringify(played);
    const doc = useAppStore.getState().history!.document;
    useAppStore.setState((s) => ({ copilotThread: [...s.copilotThread, { kind: "proposal", id: "other", proposal: proposal([GRAPH_EDITS.setLiteral(doc)]), state: "pending", expanded: false }] }));
    useAppStore.getState().acceptCopilotProposal("other");
    expect(currentGraph()).not.toBe(played);

    const replaced = createDocument({ kind: "glb", chunks: [], jsonChunkIndex: 0, jsonText: "", json: deepFreeze(countingJson()), binaryChunk: undefined });
    useAppStore.setState({ document: replaced, history: new HistoryStack(replaced) });

    expect(JSON.stringify(played)).toBe(before);
    const count = ticks(controller);
    controller.tickOnce();
    expect(ticks(controller)).toBe(count + 1);
    await useAppStore.getState().stopTryInPlay();
  });

  it("Play refuses edits while it runs, and the next Play builds a new engine on the edited graph", async () => {
    const store = useAppStore.getState();
    const firstTicks = async () => {
      await store.startPlay();
      store.pausePlay();
      store.tickOncePlay();
      return ticks(getActivePlayController()!);
    };
    const first = currentGraph();
    expect(await firstTicks()).toBe(1);
    store.dispatchCommand(GRAPH_EDITS.setLiteral(useAppStore.getState().history!.document));
    expect(currentGraph()).toBe(first);
    await store.stopPlay();

    store.dispatchCommand(GRAPH_EDITS.setLiteral(useAppStore.getState().history!.document));
    expect(currentGraph()).not.toBe(first);
    expect(await firstTicks()).toBe(100); // setLiteral made the step 100
    await store.stopPlay();
  });
});
