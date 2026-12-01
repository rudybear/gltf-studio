// Synthetic KHR_interactivity documents shared by this package's own tests.
// Not exported from index.ts (test-only helper) and not itself a
// `*.test.ts` file, so vitest's `include` pattern never picks it up as a
// suite (see packages/editor-core/src/test-fixtures.ts for the identical
// convention this file follows).
//
// Both graphs below are handwritten directly against @gltfi/kernel's
// registry.ts op specs (event/onTick, event/onStart, variable/get,
// variable/set, math/add, pointer/set) — verified end-to-end against the
// real @gltfi/runtime interpreter before being trusted in a test (see this
// package's implementation notes: an out-of-range flow target node index
// reliably throws a TypeError from inside InteractivityRuntime.tick, which
// tickCounterGraph's error-variant fixture below exploits deliberately to
// exercise the "engine-error" diagnostic path).

/** onTick -> variable/get(counter) -> math/add(+1) -> variable/set(counter). Increments `counter` by 1 every tick. */
export function tickCounterGltfJson(): Record<string, unknown> {
  return wire({
    asset: { version: "2.0" },
    extensionsUsed: ["KHR_interactivity"],
    extensions: {
      KHR_interactivity: {
        graph: 0,
        graphs: [
          {
            types: [{ signature: "int" }],
            variables: [{ id: "counter", type: 0, value: [0] }],
            declarations: [
              { op: "event/onTick" },
              { op: "variable/get" },
              { op: "math/add" },
              { op: "variable/set" }
            ],
            nodes: [
              { declaration: 0, configuration: {}, values: {}, flows: { out: { node: 3, socket: "in" } } },
              { declaration: 1, configuration: { variable: { value: [0] } }, values: {}, flows: {} },
              {
                declaration: 2,
                configuration: {},
                values: { a: { node: 1, socket: "value" }, b: { type: 0, value: [1] } },
                flows: {}
              },
              {
                declaration: 3,
                configuration: { variables: { value: [0] } },
                values: { "0": { node: 2, socket: "value" } },
                flows: {}
              }
            ]
          }
        ]
      }
    }
  });
}

/** onStart -> pointer/set("/nodes/0/translation", float3 [1,2,3]) against a one-node document. Fires exactly once, synchronously, from InteractivityRuntime.start(). */
export function onStartPointerSetGltfJson(pointer = "/nodes/0/translation", value: number[] = [1, 2, 3]): Record<string, unknown> {
  return wire({
    asset: { version: "2.0" },
    nodes: [{ name: "target" }],
    extensionsUsed: ["KHR_interactivity"],
    extensions: {
      KHR_interactivity: {
        graph: 0,
        graphs: [
          {
            types: [{ signature: "float3" }],
            variables: [],
            declarations: [{ op: "event/onStart" }, { op: "pointer/set" }],
            nodes: [
              { declaration: 0, configuration: {}, values: {}, flows: { out: { node: 1, socket: "in" } } },
              {
                declaration: 1,
                configuration: { pointer: { value: [pointer] }, type: { value: [0] } },
                values: { value: { type: 0, value } },
                flows: {}
              }
            ]
          }
        ]
      }
    }
  });
}

/**
 * GTF-062/GTF-070: onStart -> pointer/set of a glTF 2.1 core pointer (default `/nodes/0/visible`, bool false) against
 * a one-node, one-material document whose `asset.minVersion` is configurable (the gating the Object Model pointers depend on).
 */
export function onStartPointerSet21GltfJson(opts: { minVersion?: string; pointer?: string; signature?: string; value?: unknown[] } = {}): Record<string, unknown> {
  const { minVersion, pointer = "/nodes/0/visible", signature = "bool", value = [false] } = opts;
  return wire({
    asset: { version: minVersion ? "2.1" : "2.0", ...(minVersion ? { minVersion } : {}) },
    nodes: [{ name: "target" }],
    materials: [{ name: "m" }],
    extensionsUsed: ["KHR_interactivity"],
    extensions: {
      KHR_interactivity: {
        graph: 0,
        graphs: [
          {
            types: [{ signature }],
            variables: [],
            declarations: [{ op: "event/onStart" }, { op: "pointer/set" }],
            nodes: [
              { declaration: 0, configuration: {}, values: {}, flows: { out: { node: 1, socket: "in" } } },
              {
                declaration: 1,
                configuration: { pointer: { value: [pointer] }, type: { value: [0] } },
                values: { value: { type: 0, value } },
                flows: {}
              }
            ]
          }
        ]
      }
    }
  });
}

/** onTick -> pointer/set("/nodes/0/translation", float3 [1,2,3]) against a one-node document. Fires on every tick (unlike onStartPointerSetGltfJson's once-only fire). */
export function onTickPointerSetGltfJson(pointer = "/nodes/0/translation", value: number[] = [1, 2, 3]): Record<string, unknown> {
  return wire({
    asset: { version: "2.0" },
    nodes: [{ name: "target" }],
    extensionsUsed: ["KHR_interactivity"],
    extensions: {
      KHR_interactivity: {
        graph: 0,
        graphs: [
          {
            types: [{ signature: "float3" }],
            variables: [],
            declarations: [{ op: "event/onTick" }, { op: "pointer/set" }],
            nodes: [
              { declaration: 0, configuration: {}, values: {}, flows: { out: { node: 1, socket: "in" } } },
              {
                declaration: 1,
                configuration: { pointer: { value: [pointer] }, type: { value: [0] } },
                values: { value: { type: 0, value } },
                flows: {}
              }
            ]
          }
        ]
      }
    }
  });
}

/** A document with no KHR_interactivity extension at all — start() should reject clearly. */
export function noGraphGltfJson(): Record<string, unknown> {
  return { asset: { version: "2.0" } };
}

/**
 * PC-011: onTick -> variable/set(camPos <- pointer/get(/extensions/KHR_interactivity/activeCamera/position)),
 * and (same chain) variable/set(camYfov <- pointer/get(.../activeCamera/perspective/yfov)). Both variables
 * start at their (NaN-for-float) default, so a value that is not NaN proves the camera was fed.
 */
export function activeCameraProbeGltfJson(): Record<string, unknown> {
  const AC = "/extensions/KHR_interactivity/activeCamera";
  return wire({
    asset: { version: "2.0" },
    nodes: [{ name: "target" }],
    extensionsUsed: ["KHR_interactivity"],
    extensions: {
      KHR_interactivity: {
        graph: 0,
        graphs: [
          {
            types: [{ signature: "float" }, { signature: "float3" }],
            variables: [
              { id: "camPos", type: 1 },
              { id: "camYfov", type: 0 }
            ],
            declarations: [{ op: "event/onTick" }, { op: "pointer/get" }, { op: "variable/set" }],
            nodes: [
              { declaration: 0, configuration: {}, values: {}, flows: { out: { node: 3, socket: "in" } } },
              { declaration: 1, configuration: { pointer: { value: [`${AC}/position`] }, type: { value: [1] } }, values: {}, flows: {} },
              { declaration: 1, configuration: { pointer: { value: [`${AC}/perspective/yfov`] }, type: { value: [0] } }, values: {}, flows: {} },
              {
                declaration: 2,
                configuration: { variables: { value: [0] } },
                values: { "0": { node: 1, socket: "value" } },
                flows: { out: { node: 4, socket: "in" } }
              },
              {
                declaration: 2,
                configuration: { variables: { value: [1] } },
                values: { "1": { node: 2, socket: "value" } },
                flows: {}
              }
            ]
          }
        ]
      }
    }
  });
}

/**
 * Load-time validation (spec "Validation"; @gltfi/runtime >= 0.2.0) rejects empty `variables`/`events`
 * arrays and empty node `configuration`/`values`/`flows` objects. Fixtures are written in the readable
 * "full shape" and normalised to the wire form here, so each reads like the graph it models.
 */
export function wire<T>(json: T): T {
  const graphs = ((json as { extensions?: { KHR_interactivity?: { graphs?: Array<Record<string, unknown>> } } }).extensions?.KHR_interactivity?.graphs) ?? [];
  for (const g of graphs) {
    for (const key of ["types", "declarations", "variables", "events"]) {
      if (Array.isArray(g[key]) && (g[key] as unknown[]).length === 0) delete g[key];
    }
    for (const n of (g.nodes as Array<Record<string, unknown>> | undefined) ?? []) {
      for (const key of ["configuration", "values", "flows"]) {
        const v = n[key];
        if (v && typeof v === "object" && Object.keys(v).length === 0) delete n[key];
      }
    }
  }
  return json;
}
