// glTF 2.1 viewport helpers + external-asset reporting for ThreeRenderHost
// (specs/gltf-2-1.md GTF-023 / GTF-050; specs/render-host.md RH-037..RH-039).
import * as THREE from "three";
import type { ExternalAssetInstance, Gltf21Info, IndexTables } from "@gltfi/three-adapter";

/**
 * GTF-023: editor-only wireframe for one node's `boundingVolume` (box/sphere
 * shapes only, per spec). A sibling under `editorHelperGroup` (so RH-034's
 * snapshot-hide covers it) that follows its node's WORLD transform every
 * frame and reads the bounding volume's CURRENT data from the adapter's
 * tables, so a `patchScene` pointer write (translation/rotation/scale/shape
 * parameter) is visible on the next frame with no helper rebuild.
 */
export class BoundingVolumeHelperObject extends THREE.Group {
  private line: THREE.LineSegments | null = null;
  private signature = "";

  constructor(
    private readonly tables: IndexTables,
    private readonly nodeIndex: number,
    private readonly trackedNode: THREE.Object3D
  ) {
    super();
    this.name = "gltfi-bounding-volume-helper";
  }

  update(): void {
    const bv = this.tables.boundingVolumes.get(this.nodeIndex);
    const shape = bv?.shape;
    const signature = shape ? `${shape.type}:${JSON.stringify(shape.params)}` : "";
    if (signature !== this.signature) {
      this.signature = signature;
      this.disposeLine();
      const geometry = shape ? buildShapeGeometry(shape.type, shape.params) : undefined;
      if (geometry) {
        const wire = new THREE.WireframeGeometry(geometry);
        geometry.dispose();
        const material = new THREE.LineBasicMaterial({ color: 0x19e6a0, depthTest: false, transparent: true });
        this.line = new THREE.LineSegments(wire, material);
        this.line.renderOrder = 999;
        this.line.raycast = () => {};
        this.add(this.line);
      }
    }
    this.visible = this.line !== null;
    if (!this.line || !bv) return;
    this.trackedNode.updateWorldMatrix(true, false);
    this.trackedNode.matrixWorld.decompose(this.position, this.quaternion, this.scale);
    this.line.position.fromArray(bv.translation);
    this.line.quaternion.fromArray(bv.rotation);
    this.line.scale.fromArray(bv.scale);
  }

  private disposeLine(): void {
    if (!this.line) return;
    this.remove(this.line);
    this.line.geometry.dispose();
    (this.line.material as THREE.Material).dispose();
    this.line = null;
  }

  dispose(): void {
    this.disposeLine();
  }
}

function buildShapeGeometry(type: string, params: Record<string, unknown>): THREE.BufferGeometry | undefined {
  if (type === "box") {
    const [x = 1, y = 1, z = 1] = (params.size as number[] | undefined) ?? [1, 1, 1];
    return new THREE.BoxGeometry(x, y, z);
  }
  if (type === "sphere") {
    return new THREE.SphereGeometry((params.radius as number | undefined) ?? 0.5, 16, 12);
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// External assets (GTF-050)
// ---------------------------------------------------------------------------

/** One node of a nested (read-only) asset's default-scene subtree. */
export interface NestedNodeInfo {
  /** Index within the NESTED asset's own `nodes[]`. */
  nodeIndex: number;
  name: string;
  children: NestedNodeInfo[];
  /** Present when this nested node itself references an external asset. */
  external?: ExternalAssetNodeInfo;
}

export interface ExternalAssetNodeInfo {
  /** Index of the referencing node within the ASSET THAT DEFINES it (root asset: a document node index). */
  nodeIndex: number;
  externalAssetIndex: number;
  fileIndex: number;
  uri?: string;
  mimeType?: string;
  status: "loaded" | "unresolved";
  /** Why it is unresolved (resolver / parse error text). */
  message?: string;
  /** Default-scene root subtrees of the loaded nested asset (empty when unresolved). */
  tree: NestedNodeInfo[];
}

export interface ExternalAssetsReport {
  /** One entry per root-document node carrying `externalAsset`, in node order. */
  nodes: ExternalAssetNodeInfo[];
}

function nodeName(json: { nodes?: Array<{ name?: string }> }, index: number): string {
  const name = json.nodes?.[index]?.name;
  return typeof name === "string" && name.length > 0 ? name : `Node ${index}`;
}

function treeOf(info: Gltf21Info | undefined, children: ExternalAssetInstance[]): NestedNodeInfo[] {
  const json = info?.json as
    | { scene?: number; scenes?: Array<{ nodes?: number[] }>; nodes?: Array<{ name?: string; children?: number[]; externalAsset?: number }>; files?: Array<{ uri?: string; mimeType?: string }>; externalAssets?: Array<{ file?: number }> }
    | undefined;
  if (!json) return [];
  const roots = json.scenes?.[json.scene ?? 0]?.nodes ?? [];
  const build = (index: number, seen: Set<number>): NestedNodeInfo => {
    const def = json.nodes?.[index];
    const out: NestedNodeInfo = { nodeIndex: index, name: nodeName(json, index), children: [] };
    if (seen.has(index)) return out;
    const nextSeen = new Set(seen).add(index);
    for (const child of def?.children ?? []) out.children.push(build(child, nextSeen));
    if (def?.externalAsset !== undefined) {
      out.external = describe(json, index, def.externalAsset, children.find((c) => c.nodeIndex === index), info?.externalErrors);
    }
    return out;
  };
  return roots.map((r) => build(r, new Set()));
}

function describe(
  json: { files?: Array<{ uri?: string; mimeType?: string }>; externalAssets?: Array<{ file?: number }> },
  nodeIndex: number,
  externalAssetIndex: number,
  instance: ExternalAssetInstance | undefined,
  errors: Gltf21Info["externalErrors"] | undefined
): ExternalAssetNodeInfo {
  const fileIndex = json.externalAssets?.[externalAssetIndex]?.file ?? -1;
  const file = json.files?.[fileIndex];
  const base = { nodeIndex, externalAssetIndex, fileIndex, uri: file?.uri, mimeType: file?.mimeType };
  if (instance) {
    return { ...base, status: "loaded", tree: treeOf(instance.info, instance.children) };
  }
  const err = errors?.find((e) => e.nodeIndex === nodeIndex)?.error;
  return {
    ...base,
    status: "unresolved",
    message: err instanceof Error ? err.message : err !== undefined ? String(err) : "Not loaded (file not available).",
    tree: []
  };
}

/** GTF-050: the root document's external-asset nodes with their loaded nested subtrees (or an honest unresolved state). */
export function buildExternalAssetsReport(info: Gltf21Info | undefined): ExternalAssetsReport {
  const json = info?.json as { nodes?: Array<{ externalAsset?: number }> } | undefined;
  const out: ExternalAssetNodeInfo[] = [];
  json?.nodes?.forEach((node, nodeIndex) => {
    if (node?.externalAsset === undefined) return;
    out.push(
      describe(
        info!.json,
        nodeIndex,
        node.externalAsset,
        info!.externalAssets.find((c) => c.nodeIndex === nodeIndex),
        info!.externalErrors
      )
    );
  });
  return { nodes: out };
}
