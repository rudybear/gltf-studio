// RenderHost.loadScene input for a document (specs/gltf-2-1.md GTF-005).
//
// A GLBv3 container cannot go through the `{ json, binary }` shape (that
// re-wraps the JSON in a GLBv2 with ONE binary chunk, which drops every other
// chunk and every `buffer.chunk` mapping), so a v3 document is fed to the
// render host as its own re-serialized container bytes - the current edited
// JSON spliced into the pristine container's chunks (`withJson`), which the
// adapter's 2.1 front door then reads. Everything else keeps the pre-2.1
// `{ json, binary }` shape.
import { writeContainer } from "@gltfi/gltf";
import { withJson, type EditorDocument } from "@gltf-studio/editor-core";
import { extractBinaryChunk } from "./audio-container.js";

export type SceneSource = { json: unknown; binary: ArrayBuffer | null } | Uint8Array;

export function sceneSourceOf(document: EditorDocument, jsonOverride?: unknown): SceneSource {
  const json = jsonOverride ?? document.json;
  const container = document.container;
  if (container.kind === "glb" && container.glbVersion === 3) {
    const written = writeContainer(withJson(container, JSON.stringify(json)));
    return typeof written === "string" ? new TextEncoder().encode(written) : written;
  }
  return { json, binary: extractBinaryChunk(container) };
}
