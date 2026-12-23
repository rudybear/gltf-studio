import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { useAppStore } from "../../store/app-store.js";

/**
 * specs/ux-shell.md UX-125: a non-blocking recovery prompt (deliberately NOT
 * a `.modal-overlay` — it must not block interaction with whatever the
 * project's last-saved state already put on screen while the user decides)
 * shown whenever `openProjectById` finds the project's journal ahead of its
 * last save. Mounted once at `App.tsx`'s top level, driven entirely by the
 * store's `recoveryOffer` (`null` = not rendered).
 */
export function RecoveryPrompt(): JSX.Element | null {
  const recoveryOffer = useAppStore((s) => s.recoveryOffer);
  const applyRecovery = useAppStore((s) => s.applyRecovery);
  const discardRecovery = useAppStore((s) => s.discardRecovery);

  const playLocked = useAppStore((s) => s.playState !== "stopped" || s.playStarting);

  // UX-146: a fullscreen element (UX-315) paints over everything outside it, so the prompt moves
  // inside it -- the lock must never leave the user without the two buttons that end it.
  const [fullscreenElement, setFullscreenElement] = useState<Element | null>(() => document.fullscreenElement);
  useEffect(() => {
    const onChange = (): void => setFullscreenElement(document.fullscreenElement);
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, []);

  if (!recoveryOffer) return null;

  const card = (
    <div className="recovery-card" data-testid="recovery.dialog" role="alertdialog">
      <p className="recovery-message" data-testid="recovery.message">
        &ldquo;{recoveryOffer.projectName}&rdquo; has unsaved changes from a previous session. Recover them?
      </p>
      {fullscreenElement && (
        // The banner that says so everywhere else is behind the fullscreen element.
        <p className="recovery-message" data-testid="recovery.lock-note">
          Editing is locked until you choose.
        </p>
      )}
      <div className="recovery-actions">
        <button
          className="btn small"
          data-testid="recovery.discard"
          onClick={() => {
            void discardRecovery();
          }}
        >
          Discard
        </button>
        <button
          className="btn small primary"
          data-testid="recovery.recover"
          disabled={playLocked}
          title={playLocked ? "Document locked while playing — Stop to edit." : undefined}
          onClick={applyRecovery}
        >
          Recover
        </button>
      </div>
    </div>
  );

  return fullscreenElement ? createPortal(card, fullscreenElement) : card;
}
