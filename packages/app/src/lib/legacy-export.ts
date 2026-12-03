// UX-513 / UX-112 / UX-126: export-time normalisation of legacy handler data.
// KHR_node_selectability / KHR_node_hoverability define no `stopPropagation`
// configuration, but older Studio documents carry one. Every EXPORT path
// (Export .glb, Export as 2.0/2.1, Share/download) runs the document through
// `withSpecCorrectHandlers` first: it applies graph-canvas's
// `migrateLegacyStopPropagation` to a COPY, so the exported graph has a real
// wired `event/stopPropagation` node when the legacy value was true and never
// carries the key. The open document, its undo history and the autosaved
// project are never touched (autosave deliberately does NOT use this).
import { applyPatches, canonicalSpliceRoot, getIn, type EditorDocument } from "@gltf-studio/editor-core";
import { migrateLegacyStopPropagation } from "@gltf-studio/graph-canvas";

export function withSpecCorrectHandlers(document: EditorDocument): EditorDocument {
  const graphs = getIn(document.json, ["extensions", "KHR_interactivity", "graphs"]) as unknown[] | undefined;
  if (!Array.isArray(graphs) || graphs.length === 0) return document;
  let working = document;
  const roots = new Set(document.dirtyRoots);
  for (let graphIndex = 0; graphIndex < graphs.length; graphIndex++) {
    const command = migrateLegacyStopPropagation(working, graphIndex);
    if (!command) continue;
    for (const op of command.patches) roots.add(canonicalSpliceRoot(op.path));
    working = { ...working, json: applyPatches(working.json, command.patches) };
  }
  return working === document ? document : { ...working, dirtyRoots: roots };
}
