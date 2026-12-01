import { useEffect, useMemo, useState } from "react";
import { exportAsGltf20, exportAsGltf21, type ConversionResult, type ExportTarget } from "@gltf-studio/editor-core";
import { useAppStore } from "../../store/app-store";

const TARGETS: Array<{ key: ExportTarget; label: string; hint: string }> = [
  { key: "as-is", label: "As authored", hint: "The document's own format, byte-preserving (same as Export .glb)." },
  { key: "gltf-2.0-extensions", label: "glTF 2.0 (extensions)", hint: "Down-levels 2.1 core features to KHR_node_visibility / KHR_materials_emissive_strength etc. and writes a GLBv2." },
  { key: "gltf-2.1-core", label: "glTF 2.1 (core)", hint: "Upgrades KHR_node_visibility / emissive strength to the 2.1 core properties and sets asset.minVersion 2.1." }
];

/**
 * specs/gltf-2-1.md GTF-043/GTF-044 (UX adopted from the missing-files dialog
 * pattern, pending owner UX review): "Export as..." - pick a target format,
 * review the lossy-items list the conversion reports, acknowledge it, then
 * the converted bytes download as a NEW file. The open document is never
 * touched (GTF-040).
 */
export function ExportAsDialog(): JSX.Element | null {
  const open = useAppStore((s) => s.exportAsDialogOpen);
  const close = useAppStore((s) => s.closeExportAsDialog);
  const history = useAppStore((s) => s.history);
  const confirm = useAppStore((s) => s.exportConverted);
  const [target, setTarget] = useState<ExportTarget>("gltf-2.0-extensions");
  const [ack, setAck] = useState(false);

  useEffect(() => {
    if (!open) return;
    setAck(false);
    function onKeyDown(e: KeyboardEvent): void {
      if (e.key === "Escape") close();
    }
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [open, close]);

  const plan = useMemo<{ result?: ConversionResult; error?: string }>(() => {
    if (!open || !history || target === "as-is") return {};
    try {
      return { result: target === "gltf-2.0-extensions" ? exportAsGltf20(history.document) : exportAsGltf21(history.document) };
    } catch (error) {
      return { error: error instanceof Error ? error.message : String(error) };
    }
  }, [open, history, target]);

  if (!open) return null;
  const lossy = plan.result?.lossy ?? [];
  const converted = (plan.result?.items.length ?? 0) - lossy.length;
  const needsAck = lossy.length > 0;
  const canExport = !plan.error && (!needsAck || ack);

  return (
    <div
      className="modal-overlay open"
      data-testid="export-as.dialog"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) close();
      }}
    >
      <div className="mf-modal" role="dialog" aria-modal="true">
        <div className="modal-head">
          <h3>Export as…</h3>
          <button className="close-x" data-testid="export-as.close-x" onClick={close}>
            ✕
          </button>
        </div>
        <div className="modal-body mf-body">
          <div role="radiogroup" aria-label="Export target">
            {TARGETS.map((t) => (
              <label key={t.key} style={{ display: "block", marginBottom: 6 }}>
                <input
                  type="radio"
                  name="export-target"
                  checked={target === t.key}
                  data-testid={`export-as.target.${t.key}`}
                  onChange={() => {
                    setTarget(t.key);
                    setAck(false);
                  }}
                />{" "}
                {t.label}
                <div className="mf-hint">{t.hint}</div>
              </label>
            ))}
          </div>
          {plan.error && (
            <p className="mf-hint" role="alert" data-testid="export-as.blocked">
              This conversion is not possible: {plan.error}
            </p>
          )}
          {plan.result && (
            <>
              <p className="mf-hint" data-testid="export-as.summary">
                {converted} item{converted === 1 ? "" : "s"} converted automatically
                {lossy.length > 0 ? `; ${lossy.length} need your attention:` : "; nothing is lost."}
              </p>
              {lossy.length > 0 && (
                <ul className="mf-missing-list" data-testid="export-as.lossy-list">
                  {lossy.map((item, i) => (
                    <li key={i} data-testid={`export-as.lossy.${i}`}>
                      <strong>{item.kind}</strong> {item.code}
                      {item.pointer ? ` ${item.pointer}` : ""}: {item.message}
                    </li>
                  ))}
                </ul>
              )}
              {needsAck && (
                <label>
                  <input type="checkbox" checked={ack} data-testid="export-as.ack" onChange={(e) => setAck(e.target.checked)} /> I understand these items are
                  lost or may not work in other viewers.
                </label>
              )}
            </>
          )}
        </div>
        <div className="modal-foot">
          <button className="btn" data-testid="export-as.cancel" onClick={close}>
            Cancel
          </button>
          <div className="topbar-spacer" />
          <button className="btn primary" disabled={!canExport} data-testid="export-as.confirm" onClick={() => void confirm(target)}>
            Export
          </button>
        </div>
      </div>
    </div>
  );
}
