// [AH-004] [DOC-070] Studio's draft audio Object Model rows (editor-core's AUDIO_OBJECT_MODEL_ROWS):
// they register cleanly on the runtime's gate and make the pointers Studio
// relies on resolvable, while anything outside them stays invalid.
import { describe, expect, it } from "vitest";
import { createObjectModelRegistry, canWritePointer, validateGraphPointers } from "@gltfi/kernel";
import { AUDIO_OBJECT_MODEL_ROWS } from "@gltf-studio/editor-core";
import { InteractivityRuntime } from "@gltfi/runtime";

const DOC = {
  extensions: {
    KHR_audio_emitter: { sources: [{}], emitters: [{ type: "positional", positional: {} }] },
    KHR_audio_graph: { graphs: [{ nodes: [{ params: {} }], connections: [] }] }
  }
};
const walk = (pointer: string) => {
  let cur: unknown = DOC;
  for (const t of pointer.split("/").filter(Boolean)) cur = (cur as Record<string | number, unknown> | undefined)?.[/^\d+$/.test(t) ? Number(t) : t];
  return { value: cur, isValid: cur !== undefined };
};

describe("AUDIO_OBJECT_MODEL_ROWS", () => {
  const registry = createObjectModelRegistry([...AUDIO_OBJECT_MODEL_ROWS]);

  it("registers without conflicting with the built-in Object Model", () => {
    expect(registry.size).toBe(AUDIO_OBJECT_MODEL_ROWS.length);
  });

  it("makes Studio's play trigger and WebAudioHost's pointer families writable", () => {
    const writable: Array<[string, string]> = [
      ["/extensions/KHR_audio_emitter/sources/0/playing", "bool"],
      ["/extensions/KHR_audio_emitter/sources/0/gain", "float"],
      ["/extensions/KHR_audio_emitter/emitters/0/gain", "float"],
      ["/extensions/KHR_audio_emitter/emitters/0/positional/coneOuterGain", "float"],
      ["/extensions/KHR_audio_graph/graphs/0/nodes/0/params/gain", "float"],
      ["/extensions/KHR_audio_graph/graphs/0/nodes/0/bypass", "bool"]
    ];
    for (const [pointer, type] of writable) {
      expect(canWritePointer(pointer, type, walk, DOC, registry), pointer).toBe(true);
    }
  });

  it("keeps type checks, read-only rows and unknown pointers invalid", () => {
    expect(canWritePointer("/extensions/KHR_audio_emitter/sources/0/playing", "float", walk, DOC, registry)).toBe(false);
    expect(canWritePointer("/extensions/KHR_audio_graph/graphs.length", "int", walk, DOC, registry)).toBe(false);
    expect(canWritePointer("/extensions/KHR_audio_emitter/sources/0/nonsense", "bool", walk, DOC, registry)).toBe(false);
    expect(canWritePointer("/extensions/KHR_audio_emitter/sources/5/playing", "bool", walk, DOC, registry)).toBe(false);
  });

  it("the asset-aware validator accepts the play trigger and flags an unregistered pointer", () => {
    const node = (pointer: string) => ({ declaration: 0, configuration: { pointer: { value: [pointer] }, type: { value: [0] } } });
    const graph = {
      types: [{ signature: "bool" }],
      declarations: [{ op: "pointer/set" }],
      nodes: [node("/extensions/KHR_audio_emitter/sources/[i]/playing"), node("/extensions/KHR_audio_emitter/sources/[i]/typo")]
    };
    const codes = validateGraphPointers(graph, DOC, 0, { objectModelExtensions: [...AUDIO_OBJECT_MODEL_ROWS] }).map((d) => `${d.code}@${d.nodeIndex}`);
    expect(codes).toEqual(["GV173@1"]);
  });

  it("an InteractivityRuntime built with the rows runs the trigger graph; one without stays gated", () => {
    const graph = {
      types: [{ signature: "bool" }, { signature: "int" }],
      variables: [{ type: 0, value: [false] }],
      declarations: [{ op: "event/onStart" }, { op: "pointer/set" }, { op: "variable/set" }],
      nodes: [
        { declaration: 0, flows: { out: { node: 1, socket: "in" } } },
        {
          declaration: 1,
          configuration: { pointer: { value: ["/extensions/KHR_audio_emitter/sources/[i]/playing"] }, type: { value: [0] } },
          values: { value: { type: 0, value: [true] }, i: { type: 1, value: [0] } },
          flows: { err: { node: 2, socket: "in" } }
        },
        { declaration: 2, configuration: { variables: { value: [0] } }, values: { "0": { type: 0, value: [true] } } }
      ]
    };
    const run = (rows?: unknown) => {
      const writes: string[] = [];
      const rt = new InteractivityRuntime(graph as never, JSON.parse(JSON.stringify(DOC)), null, rows ? { objectModelExtensions: rows as never } : {});
      rt.bindAdapter({ applyPointer: (p) => void writes.push(p) });
      rt.start();
      return writes;
    };
    expect(run([...AUDIO_OBJECT_MODEL_ROWS])).toEqual(["/extensions/KHR_audio_emitter/sources/0/playing"]);
    expect(run()).toEqual([]);
  });
});
