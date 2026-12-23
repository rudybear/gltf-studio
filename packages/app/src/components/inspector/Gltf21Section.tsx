import { useState } from "react";
import { Gltf21Edit, isGltf21Active, listUniqueIds, type EditorDocument } from "@gltf-studio/editor-core";
import { useAppStore } from "../../store/app-store";
import { isRecoveryPending } from "../../lib/edit-lock.js";
import type { GltfJsonShape, GltfNodeJson } from "../../lib/gltf-scene";
import { eulerDegToQuat, quatToEulerDeg, type EulerDeg, type Quat } from "../../lib/transform-math";
import { PointerButton } from "./PointerButton";

const AXES = ["x", "y", "z"] as const;

/**
 * specs/gltf-2-1.md GTF-012 / GTF-024 / GTF-033 (UX adopted from the existing
 * Inspector patterns, pending owner UX review): the per-node glTF 2.1
 * authoring surface - a Visible toggle (core `visible` at minVersion >= 2.1,
 * `KHR_node_visibility` below), the node's `boundingVolume` (shape + TRS,
 * add/remove) and the node's unique IDs. Every control writes through a
 * `Gltf21Edit` command (undoable) and renders live: `visible` through the
 * adapter's `/nodes/{}/visible` (or extension) pointer row, the bounding
 * volume through the editor-helper wireframe the Viewport draws for a
 * selected node (GTF-023).
 */
export function Gltf21Section({
  nodeIndex,
  node,
  json,
  document
}: {
  nodeIndex: number;
  node: GltfNodeJson;
  json: GltfJsonShape;
  document: EditorDocument;
}): JSX.Element {
  const dispatchCommand = useAppStore((s) => s.dispatchCommand);
  const playState = useAppStore((s) => s.playState);
  const recoveryPending = useAppStore(isRecoveryPending);
  const disabled = playState !== "stopped" || recoveryPending;
  const core = isGltf21Active(json);
  const visible = core ? (node.visible ?? true) : (node.extensions?.KHR_node_visibility?.visible ?? true);
  const bv = node.boundingVolume;
  const shapes = json.shapes ?? [];
  const shape = bv ? shapes[bv.shape] : undefined;
  const visiblePath = core ? `/nodes/${nodeIndex}/visible` : `/nodes/${nodeIndex}/extensions/KHR_node_visibility/visible`;

  const translation = (bv?.translation ?? [0, 0, 0]) as number[];
  const rotation = (bv?.rotation ?? [0, 0, 0, 1]) as Quat;
  const scale = (bv?.scale ?? [1, 1, 1]) as number[];
  const rotationDeg = quatToEulerDeg(rotation);

  function setVolume(volume: { shape?: number; translation?: number[]; rotation?: number[]; scale?: number[] }): void {
    try {
      dispatchCommand(Gltf21Edit.setBoundingVolume(document, nodeIndex, volume).command);
    } catch (error) {
      useAppStore.getState().pushToast(error instanceof Error ? error.message : String(error));
    }
  }
  function setVec(key: "translation" | "scale", axis: number, raw: string): void {
    const value = Number(raw);
    if (!Number.isFinite(value)) return;
    const next = (key === "translation" ? translation : scale).slice();
    next[axis] = value;
    setVolume({ [key]: next });
  }
  function setRotation(axis: number, raw: string): void {
    const value = Number(raw);
    if (!Number.isFinite(value)) return;
    const next = rotationDeg.slice() as EulerDeg;
    next[axis] = value;
    setVolume({ rotation: eulerDegToQuat(next) });
  }
  function addShapeAndAssign(type: "box" | "sphere"): void {
    const { command, index } = Gltf21Edit.addShape(document, type);
    dispatchCommand(command);
    // The shape add and the volume assignment are two history steps (shape first): the second is built against the
    // post-add document, which `dispatchCommand` has already applied to the history by now.
    const after = useAppStore.getState().history?.document;
    if (after) dispatchCommand(Gltf21Edit.setBoundingVolume(after, nodeIndex, { shape: index }).command);
  }

  const boxSize = ((shape?.box as { size?: number[] } | undefined)?.size ?? [1, 1, 1]) as number[];
  const sphereRadius = (shape?.sphere as { radius?: number } | undefined)?.radius ?? 0.5;

  return (
    <div className="inspector-section" data-testid="inspector.gltf21.section">
      <h4>glTF 2.1</h4>
      <div className="content">
        <div className="field-row">
          <label title={core ? "Core node.visible (asset.minVersion >= 2.1)" : "KHR_node_visibility (asset.minVersion < 2.1)"}>Visible</label>
          <input
            type="checkbox"
            checked={visible}
            disabled={disabled}
            data-testid="inspector.node.visible"
            onChange={(e) => dispatchCommand(Gltf21Edit.setNodeVisible(document, nodeIndex, e.target.checked))}
          />
          <PointerButton propKey="visible" path={visiblePath} signature="bool" />
        </div>

        {node.externalAsset !== undefined && (
          <div className="field-row" data-testid="inspector.external-asset">
            <label>External asset</label>
            <span className="mono">
              #{node.externalAsset} {json.files?.[json.externalAssets?.[node.externalAsset]?.file ?? -1]?.uri ?? "(embedded file)"}
            </span>
          </div>
        )}

        <div className="field-row">
          <label>Bounding volume</label>
          {bv ? (
            <button
              className="btn small"
              data-testid="inspector.bounding-volume.remove"
              disabled={disabled}
              onClick={() => dispatchCommand(Gltf21Edit.removeBoundingVolume(document, nodeIndex))}
            >
              Remove
            </button>
          ) : (
            <button
              className="btn small"
              data-testid="inspector.bounding-volume.add"
              disabled={disabled}
              onClick={() => setVolume({})}
            >
              + Add
            </button>
          )}
        </div>
        {bv && (
          <div data-testid="inspector.bounding-volume.section">
            <div className="field-row">
              <label>Shape</label>
              <select
                className="field"
                value={bv.shape}
                disabled={disabled}
                data-testid="inspector.bounding-volume.shape"
                onChange={(e) => {
                  const v = e.target.value;
                  if (v === "new-box") addShapeAndAssign("box");
                  else if (v === "new-sphere") addShapeAndAssign("sphere");
                  else setVolume({ shape: Number(v) });
                }}
              >
                {shapes.map((s, i) =>
                  s.type === "box" || s.type === "sphere" ? (
                    <option key={i} value={i}>
                      #{i} {s.name ?? s.type}
                    </option>
                  ) : null
                )}
                <option value="new-box">+ New box shape</option>
                <option value="new-sphere">+ New sphere shape</option>
              </select>
            </div>
            {shape?.type === "box" && (
              <div className="xyz-row">
                <span className="axis-label">Sz</span>
                {AXES.map((axis, i) => (
                  <input
                    key={axis}
                    className="field"
                    type="number"
                    step="0.1"
                    min="0.001"
                    value={boxSize[i] ?? 1}
                    disabled={disabled}
                    data-testid={`inspector.bounding-volume.size-${axis}`}
                    onChange={(e) => {
                      const v = Number(e.target.value);
                      if (!(v > 0)) return;
                      const next = boxSize.slice();
                      next[i] = v;
                      dispatchCommand(Gltf21Edit.setShapeParam(document, bv.shape, "size", next));
                    }}
                  />
                ))}
                <PointerButton propKey="bv-size" path={`/shapes/${bv.shape}/box/size`} signature="float3" />
              </div>
            )}
            {shape?.type === "sphere" && (
              <div className="field-row">
                <label>Radius</label>
                <input
                  type="number"
                  step="0.1"
                  min="0.001"
                  value={sphereRadius}
                  disabled={disabled}
                  data-testid="inspector.bounding-volume.radius"
                  onChange={(e) => {
                    const v = Number(e.target.value);
                    if (v > 0) dispatchCommand(Gltf21Edit.setShapeParam(document, bv.shape, "radius", v));
                  }}
                />
                <PointerButton propKey="bv-radius" path={`/shapes/${bv.shape}/sphere/radius`} signature="float" />
              </div>
            )}
            <div className="xyz-row">
              <span className="axis-label">P</span>
              {AXES.map((axis, i) => (
                <input
                  key={axis}
                  className="field"
                  type="number"
                  step="0.1"
                  value={Math.round((translation[i] ?? 0) * 1000) / 1000}
                  disabled={disabled}
                  data-testid={`inspector.bounding-volume.translation-${axis}`}
                  onChange={(e) => setVec("translation", i, e.target.value)}
                />
              ))}
              <PointerButton propKey="bv-translation" path={`/nodes/${nodeIndex}/boundingVolume/translation`} signature="float3" />
            </div>
            <div className="xyz-row">
              <span className="axis-label">R</span>
              {AXES.map((axis, i) => (
                <input
                  key={axis}
                  className="field"
                  type="number"
                  step="1"
                  value={Math.round(rotationDeg[i] * 1000) / 1000}
                  disabled={disabled}
                  data-testid={`inspector.bounding-volume.rotation-${axis}`}
                  onChange={(e) => setRotation(i, e.target.value)}
                />
              ))}
              <PointerButton propKey="bv-rotation" path={`/nodes/${nodeIndex}/boundingVolume/rotation`} signature="float4" />
            </div>
            <div className="xyz-row">
              <span className="axis-label">S</span>
              {AXES.map((axis, i) => (
                <input
                  key={axis}
                  className="field"
                  type="number"
                  step="0.1"
                  value={Math.round((scale[i] ?? 1) * 1000) / 1000}
                  disabled={disabled}
                  data-testid={`inspector.bounding-volume.scale-${axis}`}
                  onChange={(e) => setVec("scale", i, e.target.value)}
                />
              ))}
              <PointerButton propKey="bv-scale" path={`/nodes/${nodeIndex}/boundingVolume/scale`} signature="float3" />
            </div>
          </div>
        )}

        <NodeUniqueIds nodeIndex={nodeIndex} json={json} document={document} disabled={disabled} />
      </div>
    </div>
  );
}

function NodeUniqueIds({
  nodeIndex,
  json,
  document,
  disabled
}: {
  nodeIndex: number;
  json: GltfJsonShape;
  document: EditorDocument;
  disabled: boolean;
}): JSX.Element {
  const dispatchCommand = useAppStore((s) => s.dispatchCommand);
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<string | null>(null);
  const pointer = `/nodes/${nodeIndex}`;
  const mine = listUniqueIds(json).filter((e) => e.pointer === pointer);

  function add(): void {
    try {
      dispatchCommand(Gltf21Edit.addUniqueId(document, draft.trim(), pointer));
      setDraft("");
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  return (
    <div data-testid="inspector.unique-ids">
      <div className="field-row">
        <label>Unique IDs</label>
        <span>
          {mine.length === 0 && <span className="empty-note">none</span>}
          {mine.map((e) => (
            <span key={e.name} className="identity-chip" data-testid={`inspector.unique-ids.chip.${e.name}`}>
              {e.name}{" "}
              <button
                className="btn icon-only small"
                title="Remove unique ID"
                disabled={disabled}
                data-testid={`inspector.unique-ids.remove.${e.name}`}
                onClick={() => dispatchCommand(Gltf21Edit.removeUniqueId(document, e.name))}
              >
                ×
              </button>
            </span>
          ))}
        </span>
      </div>
      <div className="field-row">
        <input
          className="field"
          placeholder="new unique ID"
          value={draft}
          disabled={disabled}
          data-testid="inspector.unique-ids.input"
          onChange={(e) => {
            setDraft(e.target.value);
            setError(null);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") add();
          }}
        />
        <button className="btn small" disabled={disabled || draft.trim() === ""} data-testid="inspector.unique-ids.add" onClick={add}>
          Add
        </button>
      </div>
      {error && (
        <div className="empty-note" role="alert" data-testid="inspector.unique-ids.error">
          {error}
        </div>
      )}
    </div>
  );
}
