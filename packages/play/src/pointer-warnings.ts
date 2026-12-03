// GTF-062 (specs/gltf-2-1.md): the asset-aware pointer pass for Play. The plain
// graph validator behind PC-012 never sees the glTF asset, so a graph that
// reads/writes a glTF 2.1 core pointer (`/nodes/{}/visible`,
// `/materials/{}/emissiveStrength`) in an asset below `minVersion` 2.1 passes
// load-time validation yet the pointer never resolves at runtime. This runs
// `@gltfi/kernel`'s `validateGraphPointers` (GV170 gated-pointer warning,
// GV171 type mismatch, GV172 write to a read-only pointer, plus the table pass
// GV173 unknown pointer / GV174 type mismatch / GV175 read-only write, against
// the built-in Object Model AND the draft audio rows Studio registers, see
// editor-core's AUDIO_OBJECT_MODEL_ROWS) over every graph
// so Play can SURFACE them (Console) without blocking the run: they are
// warnings about asset/graph compatibility, not spec-invalid graphs.
import { validateGraphPointers } from "@gltfi/kernel";
import { AUDIO_OBJECT_MODEL_ROWS } from "@gltf-studio/editor-core";

export interface PointerWarning {
  severity: "error" | "warning" | "info";
  code: string;
  message: string;
  graphIndex?: number;
  nodeIndex?: number;
  path?: string;
}

export function collectPointerWarnings(documentJson: unknown): PointerWarning[] {
  const graphs = (documentJson as { extensions?: { KHR_interactivity?: { graphs?: unknown[] } } } | null)?.extensions?.KHR_interactivity?.graphs;
  if (!Array.isArray(graphs)) return [];
  return graphs.flatMap((graph, index) => {
    try {
      return validateGraphPointers(graph, documentJson, index, { objectModelExtensions: [...AUDIO_OBJECT_MODEL_ROWS] }) as PointerWarning[];
    } catch {
      return []; // an unusable graph is PC-012's concern, not this pass's
    }
  });
}
