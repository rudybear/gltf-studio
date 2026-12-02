// glTF 2.1 (draft) authoring + export conversions (specs/gltf-2-1.md, GTF-*).
//
// Everything here follows the same rules as SceneEdit/GraphEdit: factories
// return `Command`s (precomputed forward + inverse patches), nothing writes
// to the document outside `HistoryStack`; the two export conversions are PURE
// functions over a document that return NEW bytes/JSON (never mutate the open
// document - GTF-040).
import {
  convertGlbV3ToV2,
  downlevelTo20,
  minVersionAtLeast,
  parseContainer,
  writeContainer,
  type Container,
  type DownlevelItem
} from "@gltfi/gltf";
import { makeCommandId, combineCommandParts, type Command } from "./command.js";
import type { EditorDocument } from "./document.js";
import { appendFragment, deletePathFragment, setPathFragment, type PatchPair } from "./edit-fragments.js";
import { fixupReferences } from "./fixup-references.js";
import { deepCloneJson, formatPointer, getIn } from "./json-pointer.js";
import { applyPatches } from "./patch.js";
import { withJson } from "./save.js";

// ---------------------------------------------------------------------------
// Version helpers
// ---------------------------------------------------------------------------

/** GTF-001: the 2.1 core properties (`visible`, `emissiveStrength`, ...) are active only when `asset.minVersion >= 2.1`. */
export function isGltf21Active(json: unknown): boolean {
  return minVersionAtLeast(json, "2.1");
}

// ---------------------------------------------------------------------------
// Unique IDs
// ---------------------------------------------------------------------------

// Spec (Specification.adoc l.748): not empty; none of  " # * , . : | ? @ < > { } [ ] / \ %  or control chars.
const UNIQUE_ID_FORBIDDEN_CHARS = '"#*,.:|?@<>{}[]/\\%';

/** GTF-030: returns an error message when `name` is not a legal unique ID, else `undefined`. */
export function validateUniqueIdName(name: string): string | undefined {
  if (name.length === 0) return "A unique ID must not be empty.";
  for (const ch of name) {
    const code = ch.codePointAt(0)!;
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) return "A unique ID must not contain a control character.";
    if (UNIQUE_ID_FORBIDDEN_CHARS.includes(ch)) return `A unique ID must not contain "${ch}".`;
  }
  return undefined;
}

export class UniqueIdError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UniqueIdError";
  }
}

export interface UniqueIdEntry {
  name: string;
  pointer: string;
}

/** GTF-030: lists `uniqueIds` in document order. */
export function listUniqueIds(json: unknown): UniqueIdEntry[] {
  const ids = getIn(json, ["uniqueIds"]);
  if (ids === null || typeof ids !== "object" || Array.isArray(ids)) return [];
  return Object.entries(ids as Record<string, { pointer?: unknown }>).flatMap(([name, entry]) =>
    typeof entry?.pointer === "string" ? [{ name, pointer: entry.pointer }] : []
  );
}

/** GTF-031: the first UID that points exactly at `pointer`, if any (pointer-picker labels). */
export function uniqueIdForPointer(json: unknown, pointer: string): string | undefined {
  return listUniqueIds(json).find((entry) => entry.pointer === pointer)?.name;
}

function checkPointerResolves(json: unknown, pointer: string): void {
  if (pointer === "" || !pointer.startsWith("/")) throw new UniqueIdError("A unique ID pointer must be a non-empty JSON pointer.");
  if (pointer === "/uniqueIds" || pointer.startsWith("/uniqueIds/")) {
    throw new UniqueIdError("A unique ID pointer must not point into uniqueIds.");
  }
  const segments = pointer
    .slice(1)
    .split("/")
    .map((s) => s.replace(/~1/g, "/").replace(/~0/g, "~"));
  if (getIn(json, segments) === undefined) throw new UniqueIdError(`Pointer ${pointer} does not resolve to an element of this asset.`);
}

export const Gltf21Edit = {
  // -------------------------------------------------------------------------
  // Visibility / emissive strength (GTF-010, GTF-011)
  // -------------------------------------------------------------------------

  /**
   * GTF-010: sets node visibility. minVersion >= 2.1 writes the core
   * `nodes[i].visible`; otherwise `KHR_node_visibility` (scaffolding
   * `extensionsUsed`). Always writes an explicit boolean (never removes), so
   * the render host's live-patch path always has something to apply.
   */
  setNodeVisible(document: EditorDocument, nodeIndex: number, visible: boolean): Command {
    if (getIn(document.json, ["nodes", nodeIndex]) === undefined) throw new Error(`Gltf21Edit.setNodeVisible: no node ${nodeIndex}.`);
    const core = isGltf21Active(document.json);
    const parts: PatchPair[] = [];
    if (core) {
      parts.push(setPathFragment(document.json, ["nodes", nodeIndex, "visible"], visible));
    } else {
      let json = document.json;
      const used = ensureUsed(json, "KHR_node_visibility");
      parts.push(used);
      json = applyPatches(json, used.patches);
      parts.push(setPathFragment(json, ["nodes", nodeIndex, "extensions", "KHR_node_visibility", "visible"], visible));
    }
    const combined = combineCommandParts(parts);
    return {
      id: makeCommandId("set-node-visible"),
      label: `${visible ? "Show" : "Hide"} node ${nodeIndex}`,
      coalesceKey: `node-visible:${nodeIndex}`,
      patches: combined.patches,
      inverse: combined.inverse
    };
  },

  /** GTF-011: sets material emissive strength: core `emissiveStrength` (2.1) or `KHR_materials_emissive_strength`. */
  setEmissiveStrength(document: EditorDocument, materialIndex: number, value: number): Command {
    if (getIn(document.json, ["materials", materialIndex]) === undefined) {
      throw new Error(`Gltf21Edit.setEmissiveStrength: no material ${materialIndex}.`);
    }
    const core = isGltf21Active(document.json);
    const parts: PatchPair[] = [];
    if (core) {
      parts.push(setPathFragment(document.json, ["materials", materialIndex, "emissiveStrength"], value));
    } else {
      const used = ensureUsed(document.json, "KHR_materials_emissive_strength");
      parts.push(used);
      const json = applyPatches(document.json, used.patches);
      parts.push(
        setPathFragment(json, ["materials", materialIndex, "extensions", "KHR_materials_emissive_strength", "emissiveStrength"], value)
      );
    }
    const combined = combineCommandParts(parts);
    return {
      id: makeCommandId("set-emissive-strength"),
      label: `Set material ${materialIndex} emissive strength`,
      coalesceKey: `emissive-strength:${materialIndex}`,
      patches: combined.patches,
      inverse: combined.inverse
    };
  },

  // -------------------------------------------------------------------------
  // Shapes + bounding volumes (GTF-020..023)
  // -------------------------------------------------------------------------

  /** GTF-020: appends a built-in shape (`box|sphere|capsule|cylinder|plane`) with spec-default parameters. */
  addShape(document: EditorDocument, type: BuiltinShapeType, name?: string): { command: Command; index: number } {
    const shape: Record<string, unknown> = { type, [type]: defaultShapeParams(type) };
    if (name !== undefined) shape.name = name;
    const fragment = appendFragment(document.json, ["shapes"], shape);
    return {
      index: fragment.index,
      command: { id: makeCommandId("add-shape"), label: `Add ${type} shape`, patches: fragment.patches, inverse: fragment.inverse }
    };
  },

  /** GTF-020: sets one shape parameter, e.g. `("box","size",[1,2,3])` or `("sphere","radius",0.7)`. */
  setShapeParam(document: EditorDocument, shapeIndex: number, param: string, value: unknown): Command {
    const type = getIn(document.json, ["shapes", shapeIndex, "type"]);
    if (typeof type !== "string") throw new Error(`Gltf21Edit.setShapeParam: no shape ${shapeIndex}.`);
    const fragment = setPathFragment(document.json, ["shapes", shapeIndex, type, param], value);
    return {
      id: makeCommandId("set-shape-param"),
      label: `Set shape ${shapeIndex} ${type}.${param}`,
      coalesceKey: `shape-param:${shapeIndex}:${param}`,
      patches: fragment.patches,
      inverse: fragment.inverse
    };
  },

  /** GTF-021: nodes whose `boundingVolume.shape` is `shapeIndex`. */
  shapeUsage(json: unknown, shapeIndex: number): number[] {
    const nodes = (getIn(json, ["nodes"]) as Array<{ boundingVolume?: { shape?: number } }> | undefined) ?? [];
    return nodes.flatMap((node, i) => (node.boundingVolume?.shape === shapeIndex ? [i] : []));
  },

  /**
   * GTF-021: removes a shape. BLOCKED (throws `ShapeInUseError`) while any
   * node's `boundingVolume` uses it (block-don't-dangle, like DOC-055's
   * variable removal); otherwise shifts every surviving `boundingVolume.shape`,
   * `/shapes/N` pointer literal (graphs, animation pointers) down by one and
   * drops `uniqueIds` entries pointing at the removed shape (GTF-032).
   */
  removeShape(document: EditorDocument, shapeIndex: number): Command {
    const shapes = getIn(document.json, ["shapes"]) as unknown[] | undefined;
    if (!shapes || shapes[shapeIndex] === undefined) throw new Error(`Gltf21Edit.removeShape: no shape ${shapeIndex}.`);
    const users = Gltf21Edit.shapeUsage(document.json, shapeIndex);
    if (users.length > 0) throw new ShapeInUseError(shapeIndex, users.length);

    const nodes = (getIn(document.json, ["nodes"]) as unknown[] | undefined) ?? [];
    const refKinds: Parameters<typeof fixupReferences>[2] = [
      ...nodes.map((_, i) => ({ kind: "indexScalar" as const, path: ["nodes", i, "boundingVolume", "shape"] })),
      { kind: "jsonPointerLiteral", arrayName: "shapes" },
      { kind: "uniqueIdPointer", arrayName: "shapes" }
    ];
    const fixup = fixupReferences(document.json, shapeIndex, refKinds);
    const remove: PatchPair = {
      patches: [{ op: "remove", path: formatPointer(["shapes", shapeIndex]) }],
      inverse: [{ op: "add", path: formatPointer(["shapes", shapeIndex]), value: shapes[shapeIndex] }]
    };
    const combined = combineCommandParts([fixup, remove]);
    return { id: makeCommandId("remove-shape"), label: `Remove shape ${shapeIndex}`, patches: combined.patches, inverse: combined.inverse };
  },

  /**
   * GTF-022: gives `nodeIndex` a bounding volume. `shapeIndex` omitted
   * creates a default box shape in the same command. Only box/sphere shapes
   * are legal for a bounding volume (spec); other shapes throw.
   */
  setBoundingVolume(
    document: EditorDocument,
    nodeIndex: number,
    volume: { shape?: number; translation?: number[]; rotation?: number[]; scale?: number[] }
  ): { command: Command; shapeIndex: number } {
    if (getIn(document.json, ["nodes", nodeIndex]) === undefined) throw new Error(`Gltf21Edit.setBoundingVolume: no node ${nodeIndex}.`);
    const parts: PatchPair[] = [];
    let json = document.json;
    let shapeIndex = volume.shape;
    if (shapeIndex === undefined) {
      const existing = getIn(json, ["nodes", nodeIndex, "boundingVolume", "shape"]);
      if (typeof existing === "number") {
        shapeIndex = existing;
      } else {
        const created = appendFragment(json, ["shapes"], { type: "box", box: defaultShapeParams("box") });
        parts.push(created);
        json = applyPatches(json, created.patches);
        shapeIndex = created.index;
      }
    }
    const type = getIn(json, ["shapes", shapeIndex, "type"]);
    if (type !== "box" && type !== "sphere") {
      throw new Error(`Gltf21Edit.setBoundingVolume: shape ${shapeIndex} is "${String(type)}"; a bounding volume must use a box or sphere shape.`);
    }
    const current = (getIn(json, ["nodes", nodeIndex, "boundingVolume"]) as Record<string, unknown> | undefined) ?? {};
    const next: Record<string, unknown> = { ...current, shape: shapeIndex };
    for (const key of ["translation", "rotation", "scale"] as const) {
      if (volume[key] !== undefined) next[key] = volume[key];
    }
    parts.push(setPathFragment(json, ["nodes", nodeIndex, "boundingVolume"], next));
    const combined = combineCommandParts(parts);
    return {
      shapeIndex,
      command: {
        id: makeCommandId("set-bounding-volume"),
        label: `Set bounding volume on node ${nodeIndex}`,
        coalesceKey: `bounding-volume:${nodeIndex}`,
        patches: combined.patches,
        inverse: combined.inverse
      }
    };
  },

  /** GTF-022: removes `nodes[i].boundingVolume` (the shape stays in `shapes[]`, DOC-050's no-GC policy). */
  removeBoundingVolume(document: EditorDocument, nodeIndex: number): Command {
    const fragment = deletePathFragment(document.json, ["nodes", nodeIndex, "boundingVolume"]);
    return { id: makeCommandId("remove-bounding-volume"), label: `Remove bounding volume from node ${nodeIndex}`, patches: fragment.patches, inverse: fragment.inverse };
  },

  // -------------------------------------------------------------------------
  // Unique IDs (GTF-030..032)
  // -------------------------------------------------------------------------

  /** GTF-030: adds `uniqueIds[name] = { pointer }`; throws `UniqueIdError` on bad charset, duplicate, or unresolvable pointer. */
  addUniqueId(document: EditorDocument, name: string, pointer: string): Command {
    const nameError = validateUniqueIdName(name);
    if (nameError) throw new UniqueIdError(nameError);
    if (getIn(document.json, ["uniqueIds", name]) !== undefined) throw new UniqueIdError(`Unique ID "${name}" already exists.`);
    checkPointerResolves(document.json, pointer);
    const fragment = setPathFragment(document.json, ["uniqueIds", name], { pointer });
    return { id: makeCommandId("add-unique-id"), label: `Add unique ID ${name}`, patches: fragment.patches, inverse: fragment.inverse };
  },

  /** GTF-030: renames a unique ID, preserving key order is NOT attempted (remove + add). */
  renameUniqueId(document: EditorDocument, oldName: string, newName: string): Command {
    const entry = getIn(document.json, ["uniqueIds", oldName]);
    if (entry === undefined) throw new UniqueIdError(`Unique ID "${oldName}" does not exist.`);
    const nameError = validateUniqueIdName(newName);
    if (nameError) throw new UniqueIdError(nameError);
    if (newName !== oldName && getIn(document.json, ["uniqueIds", newName]) !== undefined) {
      throw new UniqueIdError(`Unique ID "${newName}" already exists.`);
    }
    if (newName === oldName) return { id: makeCommandId("rename-unique-id"), label: "Rename unique ID", patches: [], inverse: [] };
    const removal = deletePathFragment(document.json, ["uniqueIds", oldName]);
    const after = applyPatches(document.json, removal.patches);
    const add = setPathFragment(after, ["uniqueIds", newName], entry);
    const combined = combineCommandParts([removal, add]);
    return { id: makeCommandId("rename-unique-id"), label: `Rename unique ID ${oldName} to ${newName}`, patches: combined.patches, inverse: combined.inverse };
  },

  /** GTF-030: removes a unique ID (and the `uniqueIds` member itself once empty - an empty `uniqueIds` object is not authored). */
  removeUniqueId(document: EditorDocument, name: string): Command {
    const ids = getIn(document.json, ["uniqueIds"]) as Record<string, unknown> | undefined;
    if (!ids || ids[name] === undefined) throw new UniqueIdError(`Unique ID "${name}" does not exist.`);
    const fragment =
      Object.keys(ids).length === 1 ? deletePathFragment(document.json, ["uniqueIds"]) : deletePathFragment(document.json, ["uniqueIds", name]);
    return { id: makeCommandId("remove-unique-id"), label: `Remove unique ID ${name}`, patches: fragment.patches, inverse: fragment.inverse };
  }
};

export class ShapeInUseError extends Error {
  readonly shapeIndex: number;
  readonly usageCount: number;
  constructor(shapeIndex: number, usageCount: number) {
    super(`Shape ${shapeIndex} is used by ${usageCount} bounding volume(s); remove those first.`);
    this.name = "ShapeInUseError";
    this.shapeIndex = shapeIndex;
    this.usageCount = usageCount;
  }
}

export type BuiltinShapeType = "box" | "sphere" | "capsule" | "cylinder" | "plane";

function defaultShapeParams(type: BuiltinShapeType): Record<string, unknown> {
  switch (type) {
    case "box":
      return { size: [1, 1, 1] };
    case "sphere":
      return { radius: 0.5 };
    case "capsule":
      return { height: 1, radiusBottom: 0.5, radiusTop: 0.5 };
    case "cylinder":
      return { height: 2, radiusBottom: 0.5, radiusTop: 0.5 };
    case "plane":
      return { sizeX: 1, sizeZ: 1 };
  }
}

function ensureUsed(json: unknown, name: string): PatchPair {
  const used = (getIn(json, ["extensionsUsed"]) as string[] | undefined) ?? [];
  return used.includes(name) ? { patches: [], inverse: [] } : appendFragment(json, ["extensionsUsed"], name);
}

// ---------------------------------------------------------------------------
// Export conversions (GTF-040..044): pure, never mutate the open document.
// ---------------------------------------------------------------------------

export type ExportTarget = "as-is" | "gltf-2.0-extensions" | "gltf-2.1-core";

export interface ConversionItem {
  code: string;
  /** "converted" is informational; every other kind is a lossy/risk item the warning dialog lists. */
  kind: "converted" | "kept" | "dropped" | "unsupported" | "warning";
  pointer: string;
  message: string;
}

export interface ConversionResult {
  /** Output file bytes (`.glb`). */
  bytes: Uint8Array;
  json: unknown;
  items: ConversionItem[];
  /** Items needing the user's explicit acknowledgement (everything except "converted"). */
  lossy: ConversionItem[];
  /** Suggested file name suffix, e.g. "-gltf2.0". */
  suffix: string;
}

export class ExportBlockedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ExportBlockedError";
  }
}

function asItems(items: DownlevelItem[]): ConversionItem[] {
  return items.map((i) => ({ code: i.code, kind: i.kind, pointer: i.pointer, message: i.message }));
}

/** The current in-memory document as a container (edited JSON spliced into the pristine container's chunks). */
export function currentContainer(document: EditorDocument): Container {
  return withJson(document.container, JSON.stringify(document.json));
}

/**
 * GTF-040/041: "glTF 2.0 (extensions)". GLBv3 -> GLBv2 (`convertGlbV3ToV2`,
 * which throws for >= 4 GiB: surfaced as `ExportBlockedError`), then
 * `downlevelTo20` rewrites core 2.1 properties into their 2.0 extension
 * equivalents and `asset.version`/`minVersion` are rewritten to 2.0.
 */
export function exportAsGltf20(document: EditorDocument): ConversionResult {
  let container = currentContainer(document);
  const extra: ConversionItem[] = [];
  if (container.kind === "glb" && container.glbVersion === 3) {
    try {
      const converted = convertGlbV3ToV2(container);
      container = parseContainer(converted.bytes);
      for (const chunk of converted.droppedChunks) {
        extra.push({ code: "GTF-V3-CHUNK", kind: "dropped", pointer: "", message: `GLB chunk ${chunk} is not referenced by any buffer and was dropped.` });
      }
    } catch (error) {
      throw new ExportBlockedError(`Cannot convert this GLBv3 container to GLBv2: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  const result = downlevelTo20(container.json, { container });
  const json = result.json as Record<string, unknown>;
  const asset = { ...((json.asset as Record<string, unknown>) ?? {}) };
  delete asset.minVersion;
  asset.version = "2.0";
  const outJson = { ...json, asset };
  const out = withJson(container, JSON.stringify(outJson));
  const items = [...extra, ...asItems(result.items)];
  const bytes = toBytes(writeContainer(out));
  return {
    bytes,
    json: outJson,
    items,
    lossy: items.filter((i) => i.kind !== "converted"),
    suffix: "-gltf2.0"
  };
}

function toBytes(written: Uint8Array | string): Uint8Array {
  return typeof written === "string" ? new TextEncoder().encode(written) : written;
}

const VIS_EXT = "KHR_node_visibility";
const EMISSIVE_EXT = "KHR_materials_emissive_strength";

/**
 * GTF-042/043: "glTF 2.1 (core)" upgrade. Rewrites `KHR_node_visibility` ->
 * `node.visible` and `KHR_materials_emissive_strength` -> `emissiveStrength`
 * (also inside graph `pointer/*` literals and animation pointers), sets
 * `asset.version`/`minVersion` to 2.1 and drops now-redundant
 * `extensionsUsed`/`extensionsRequired` entries. A container is kept as it is.
 */
export function exportAsGltf21(document: EditorDocument): ConversionResult {
  const json = deepCloneJson(document.json) as JsonObject;
  const items: ConversionItem[] = [];
  const nodes = asObjectArray(json.nodes);
  nodes.forEach((node, i) => {
    const extensions = asObject(node.extensions);
    const ext = asObject(extensions?.[VIS_EXT]);
    if (extensions && ext) {
      if (typeof ext.visible === "boolean") node.visible = ext.visible;
      delete extensions[VIS_EXT];
      if (Object.keys(extensions).length === 0) delete node.extensions;
      items.push({ code: "GTF-U-VIS", kind: "converted", pointer: `/nodes/${i}`, message: `${VIS_EXT} converted to core visible.` });
    }
  });
  asObjectArray(json.materials).forEach((material, i) => {
    const extensions = asObject(material.extensions);
    const ext = asObject(extensions?.[EMISSIVE_EXT]);
    if (extensions && ext) {
      if (typeof ext.emissiveStrength === "number") material.emissiveStrength = ext.emissiveStrength;
      delete extensions[EMISSIVE_EXT];
      if (Object.keys(extensions).length === 0) delete material.extensions;
      items.push({ code: "GTF-U-EMI", kind: "converted", pointer: `/materials/${i}`, message: `${EMISSIVE_EXT} converted to core emissiveStrength.` });
    }
  });
  rewritePointerStrings(json, items);

  // Drop now-redundant extension declarations only if nothing still uses them.
  for (const name of [VIS_EXT, EMISSIVE_EXT]) {
    if (jsonMentionsExtension(json, name)) continue;
    for (const key of ["extensionsUsed", "extensionsRequired"] as const) {
      const list = json[key];
      if (Array.isArray(list) && list.includes(name)) {
        const next = list.filter((e) => e !== name);
        if (next.length === 0) delete json[key];
        else json[key] = next;
        items.push({ code: "GTF-U-EXT", kind: "converted", pointer: `/${key}`, message: `${name} removed from ${key} (now core).` });
      }
    }
  }
  json.asset = { ...(asObject(json.asset) ?? {}), version: "2.1", minVersion: "2.1" };
  items.push({
    code: "GTF-U-MIN",
    kind: "warning",
    pointer: "/asset/minVersion",
    message: "asset.minVersion is now 2.1: glTF 2.0-only viewers must refuse to load this file."
  });
  if (nodes.some((n) => n.externalAsset !== undefined) || Array.isArray(json.files)) {
    items.push({ code: "GTF-U-FILES", kind: "kept", pointer: "/files", message: "files / externalAssets are kept as authored." });
  }
  const out = withJson(document.container, JSON.stringify(json));
  const lossy = items.filter((i) => i.kind !== "converted");
  return { bytes: toBytes(writeContainer(out)), json, items, lossy, suffix: "-gltf2.1" };
}

type JsonObject = Record<string, unknown>;
function asObject(value: unknown): JsonObject | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? (value as JsonObject) : undefined;
}
function asObjectArray(value: unknown): JsonObject[] {
  return Array.isArray(value) ? value.map((v) => asObject(v) ?? {}) : [];
}

const POINTER_REWRITES: Array<[RegExp, string]> = [
  [/\/nodes\/(\d+)\/extensions\/KHR_node_visibility\/visible/g, "/nodes/$1/visible"],
  [/\/materials\/(\d+)\/extensions\/KHR_materials_emissive_strength\/emissiveStrength/g, "/materials/$1/emissiveStrength"]
];

function rewritePointerStrings(root: unknown, items: ConversionItem[]): void {
  const walk = (value: unknown, path: string): unknown => {
    if (typeof value === "string") {
      let out = value;
      for (const [re, rep] of POINTER_REWRITES) out = out.replace(re, rep);
      if (out !== value) {
        items.push({ code: "GTF-U-PTR", kind: "converted", pointer: path, message: `Pointer rewritten: ${value} -> ${out}.` });
      }
      return out;
    }
    if (Array.isArray(value)) {
      value.forEach((v, i) => {
        value[i] = walk(v, `${path}/${i}`);
      });
    } else if (value && typeof value === "object") {
      const record = value as Record<string, unknown>;
      for (const key of Object.keys(record)) record[key] = walk(record[key], `${path}/${key.replace(/~/g, "~0").replace(/\//g, "~1")}`);
    }
    return value;
  };
  walk(root, "");
}

function jsonMentionsExtension(root: unknown, name: string): boolean {
  const seen = (value: unknown): boolean => {
    if (typeof value === "string") return value.includes(name);
    if (Array.isArray(value)) return value.some((v) => seen(v));
    if (value && typeof value === "object") {
      return Object.entries(value as Record<string, unknown>).some(([k, v]) => k === name || seen(v));
    }
    return false;
  };
  // Ignore the two declaration arrays themselves.
  const { extensionsUsed: _u, extensionsRequired: _r, ...rest } = root as Record<string, unknown>;
  void _u;
  void _r;
  return seen(rest);
}
