import { useEffect, useRef, useState } from "react";
import {
  Gltf21Edit,
  ShapeInUseError,
  UniqueIdError,
  listUniqueIds,
  type BuiltinShapeType,
  type Command,
  type EditorDocument
} from "@gltf-studio/editor-core";
import type { DirectoryHandleLike } from "@gltf-studio/storage";
import type { GltfJsonShape } from "../../lib/gltf-scene";
import { resolveExternalFile, type ExternalFileMap } from "../../lib/external-files.js";

/**
 * specs/gltf-2-1.md GTF-025 (UX adopted from existing patterns, pending owner
 * UX review): Assets > Shapes - every `shapes[]` entry with its parameters
 * editable in place, "+ Add shape", and delete (blocked while a bounding
 * volume uses it, like variables/audio clips). Parameter edits render live
 * through the bounding-volume helper of any node that uses the shape.
 */
export function ShapesPanel({
  document,
  dispatchCommand,
  pushToast
}: {
  document: EditorDocument;
  dispatchCommand: (command: Command) => void;
  pushToast: (text: string) => void;
}): JSX.Element {
  const json = document.json as GltfJsonShape;
  const shapes = json.shapes ?? [];
  const [kind, setKind] = useState<BuiltinShapeType>("box");

  function numberField(shapeIndex: number, type: string, param: string, value: number, step = 0.1): JSX.Element {
    return (
      <input
        key={param}
        className="field"
        type="number"
        step={step}
        min="0.001"
        value={value}
        data-testid={`asset-browser.shapes.${shapeIndex}.${param}`}
        onChange={(e) => {
          const v = Number(e.target.value);
          if (v > 0) dispatchCommand(Gltf21Edit.setShapeParam(document, shapeIndex, param, v));
        }}
        aria-label={`${type} ${param}`}
      />
    );
  }

  return (
    <div data-testid="asset-browser.shapes.panel">
      <div className="asset-list">
        {shapes.length === 0 && (
          <div className="empty-note" data-testid="asset-browser.shapes.empty">
            No shapes in this document.
          </div>
        )}
        {shapes.map((shape, i) => {
          const params = (shape[shape.type] ?? {}) as Record<string, unknown>;
          const users = Gltf21Edit.shapeUsage(json, i);
          return (
            <div key={i} className="asset-item" data-testid={`asset-browser.shapes.${i}`}>
              <span>
                #{i} {shape.name ?? shape.type} <span className="dim">({shape.type})</span>
                {users.length > 0 && <span className="dim"> · used by {users.length}</span>}
              </span>
              <span className="shape-params">
                {shape.type === "box" &&
                  [0, 1, 2].map((a) => (
                    <input
                      key={a}
                      className="field"
                      type="number"
                      step="0.1"
                      min="0.001"
                      value={((params.size as number[] | undefined) ?? [1, 1, 1])[a] ?? 1}
                      data-testid={`asset-browser.shapes.${i}.size-${"xyz"[a]}`}
                      onChange={(e) => {
                        const v = Number(e.target.value);
                        if (!(v > 0)) return;
                        const next = ((params.size as number[] | undefined) ?? [1, 1, 1]).slice();
                        next[a] = v;
                        dispatchCommand(Gltf21Edit.setShapeParam(document, i, "size", next));
                      }}
                    />
                  ))}
                {shape.type === "sphere" && numberField(i, shape.type, "radius", (params.radius as number | undefined) ?? 0.5)}
                {(shape.type === "capsule" || shape.type === "cylinder") && (
                  <>
                    {numberField(i, shape.type, "height", (params.height as number | undefined) ?? 1)}
                    {numberField(i, shape.type, "radiusTop", (params.radiusTop as number | undefined) ?? 0.5)}
                    {numberField(i, shape.type, "radiusBottom", (params.radiusBottom as number | undefined) ?? 0.5)}
                  </>
                )}
                {shape.type === "plane" && (
                  <>
                    {numberField(i, shape.type, "sizeX", (params.sizeX as number | undefined) ?? 1)}
                    {numberField(i, shape.type, "sizeZ", (params.sizeZ as number | undefined) ?? 1)}
                  </>
                )}
              </span>
              <button
                className="btn small icon-only"
                title={users.length > 0 ? "In use by a bounding volume" : "Delete shape"}
                data-testid={`asset-browser.shapes.${i}.delete`}
                onClick={() => {
                  try {
                    dispatchCommand(Gltf21Edit.removeShape(document, i));
                  } catch (error) {
                    pushToast(error instanceof ShapeInUseError ? error.message : String(error));
                  }
                }}
              >
                ×
              </button>
            </div>
          );
        })}
      </div>
      <div className="field-row">
        <select
          className="field"
          value={kind}
          data-testid="asset-browser.shapes.add-type"
          onChange={(e) => setKind(e.target.value as BuiltinShapeType)}
        >
          {(["box", "sphere", "capsule", "cylinder", "plane"] as const).map((t) => (
            <option key={t} value={t}>
              {t}
            </option>
          ))}
        </select>
        <button className="btn small" data-testid="asset-browser.shapes.add" onClick={() => dispatchCommand(Gltf21Edit.addShape(document, kind).command)}>
          + Add shape
        </button>
      </div>
    </div>
  );
}

/**
 * specs/gltf-2-1.md GTF-052: Assets > Files - the document's `files[]`
 * (uri / bufferView, mimeType, aliases) with an honest resolved/unresolved
 * state per entry, "Select files..." (siblings for external assets),
 * "Grant folder access..." and per-row "Open" for model files (GTF-051).
 */
export function FilesPanel({
  document,
  externalFiles,
  externalFilesRev,
  audioFolderHandle,
  grantAudioFolder,
  addExternalFiles,
  openReferencedAsset
}: {
  document: EditorDocument;
  externalFiles: ExternalFileMap | undefined;
  externalFilesRev: number;
  audioFolderHandle: DirectoryHandleLike | undefined;
  grantAudioFolder: (dirHandle: DirectoryHandleLike) => void;
  addExternalFiles: (files: Array<{ name: string; text(): Promise<string>; arrayBuffer(): Promise<ArrayBuffer> }>) => void;
  openReferencedAsset: (fileIndex: number) => Promise<void>;
}): JSX.Element {
  const json = document.json as GltfJsonShape;
  const files = json.files ?? [];
  const inputRef = useRef<HTMLInputElement>(null);
  const [resolved, setResolved] = useState<Record<number, boolean>>({});

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const next: Record<number, boolean> = {};
      for (let i = 0; i < files.length; i += 1) {
        const f = files[i]!;
        next[i] = f.uri === undefined ? f.bufferView !== undefined : (await resolveExternalFile(f.uri, externalFiles, audioFolderHandle)) !== null;
      }
      if (!cancelled) setResolved(next);
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [files.map((f) => f.uri ?? `bv${f.bufferView}`).join("|"), externalFilesRev, audioFolderHandle]);

  function grantFolder(): void {
    const picker = (window as unknown as { showDirectoryPicker?: (opts?: { mode?: string }) => Promise<DirectoryHandleLike> }).showDirectoryPicker;
    if (!picker) return;
    void picker({ mode: "read" }).then(grantAudioFolder, () => {});
  }

  return (
    <div data-testid="asset-browser.files.panel">
      <div className="asset-list">
        {files.length === 0 && (
          <div className="empty-note" data-testid="asset-browser.files.empty">
            No file references in this document.
          </div>
        )}
        {files.map((file, i) => {
          const isModel = file.mimeType === "model/gltf+json" || file.mimeType === "model/gltf-binary";
          const ok = resolved[i];
          return (
            <div key={i} className="asset-item" data-testid={`asset-browser.files.${i}`}>
              <span>
                #{i} <span className="mono">{file.uri ?? `bufferView ${file.bufferView}`}</span>{" "}
                <span className="dim">{file.mimeType ?? ""}</span>
                {(file.aliases?.length ?? 0) > 0 && (
                  <span className="dim" data-testid={`asset-browser.files.${i}.aliases`}>
                    {" "}
                    · aliases: {file.aliases!.map((a) => `${a.alias} → #${a.file}`).join(", ")}
                  </span>
                )}
              </span>
              <span
                className={`usage-badge${ok === false ? " unresolved" : ""}`}
                data-testid={`asset-browser.files.${i}.state`}
                title={ok === false ? "Not resolved: select the file with the asset or grant folder access." : "Resolved"}
              >
                {ok === undefined ? "…" : ok ? "resolved" : "unresolved"}
              </span>
              {isModel && (
                <button
                  className="btn small"
                  disabled={ok !== true}
                  data-testid={`asset-browser.files.${i}.open`}
                  title="Open referenced asset as its own document"
                  onClick={() => void openReferencedAsset(i)}
                >
                  Open
                </button>
              )}
            </div>
          );
        })}
      </div>
      <div className="field-row">
        <input
          ref={inputRef}
          type="file"
          multiple
          style={{ display: "none" }}
          data-testid="asset-browser.files.select-input"
          onChange={(e) => {
            const picked = Array.from(e.target.files ?? []);
            if (picked.length > 0) addExternalFiles(picked);
            e.target.value = "";
          }}
        />
        <button className="btn small" data-testid="asset-browser.files.select" onClick={() => inputRef.current?.click()}>
          Select files…
        </button>
        <button className="btn small" data-testid="asset-browser.files.grant" onClick={grantFolder}>
          Grant folder access…
        </button>
      </div>
    </div>
  );
}

/**
 * specs/gltf-2-1.md GTF-033: Assets > Unique IDs - list / add / rename /
 * remove `uniqueIds` with the spec's charset validated before anything is
 * written (the same validation `Gltf21Edit` enforces; messages shown inline).
 */
export function UniqueIdsPanel({
  document,
  dispatchCommand
}: {
  document: EditorDocument;
  dispatchCommand: (command: Command) => void;
}): JSX.Element {
  const entries = listUniqueIds(document.json);
  const [name, setName] = useState("");
  const [pointer, setPointer] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<{ from: string; to: string } | null>(null);

  function run(fn: () => Command): boolean {
    try {
      dispatchCommand(fn());
      setError(null);
      return true;
    } catch (e) {
      setError(e instanceof UniqueIdError || e instanceof Error ? e.message : String(e));
      return false;
    }
  }

  return (
    <div data-testid="asset-browser.unique-ids.panel">
      <div className="asset-list">
        {entries.length === 0 && (
          <div className="empty-note" data-testid="asset-browser.unique-ids.empty">
            No unique IDs in this document.
          </div>
        )}
        {entries.map((entry) => (
          <div key={entry.name} className="asset-item" data-testid={`asset-browser.unique-ids.row.${entry.name}`}>
            {renaming?.from === entry.name ? (
              <input
                className="field"
                autoFocus
                value={renaming.to}
                data-testid="asset-browser.unique-ids.rename-input"
                onChange={(e) => setRenaming({ from: entry.name, to: e.target.value })}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && run(() => Gltf21Edit.renameUniqueId(document, entry.name, renaming.to))) setRenaming(null);
                  if (e.key === "Escape") setRenaming(null);
                }}
              />
            ) : (
              <span className="mono" onDoubleClick={() => setRenaming({ from: entry.name, to: entry.name })} title="Double-click to rename">
                {entry.name}
              </span>
            )}
            <span className="dim mono">{entry.pointer}</span>
            <button
              className="btn small icon-only"
              title="Remove unique ID"
              data-testid={`asset-browser.unique-ids.remove.${entry.name}`}
              onClick={() => run(() => Gltf21Edit.removeUniqueId(document, entry.name))}
            >
              ×
            </button>
          </div>
        ))}
      </div>
      <div className="field-row">
        <input className="field" placeholder="unique ID" value={name} data-testid="asset-browser.unique-ids.name" onChange={(e) => setName(e.target.value)} />
        <input
          className="field"
          placeholder="/nodes/0"
          value={pointer}
          data-testid="asset-browser.unique-ids.pointer"
          onChange={(e) => setPointer(e.target.value)}
        />
        <button
          className="btn small"
          data-testid="asset-browser.unique-ids.add"
          onClick={() => {
            if (run(() => Gltf21Edit.addUniqueId(document, name.trim(), pointer.trim()))) {
              setName("");
              setPointer("");
            }
          }}
        >
          Add
        </button>
      </div>
      {error && (
        <div className="empty-note" role="alert" data-testid="asset-browser.unique-ids.error">
          {error}
        </div>
      )}
    </div>
  );
}
