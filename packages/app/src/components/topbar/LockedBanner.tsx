import { useAppStore } from "../../store/app-store";
import { isRecoveryPending, PLAY_LOCK_MESSAGE, RECOVERY_LOCK_MESSAGE } from "../../lib/edit-lock.js";

/**
 * specs/ux-shell.md UX-100/UX-106/UX-107/UX-113: the play-state locked
 * banner, rendered in `App.tsx` between `<TopBar/>` and `<div id="workspace">`.
 * Renders nothing while `playState === "stopped"` (UX-107: shown for exactly
 * the states in which `DOC-031` forbids `Command` application, hidden
 * otherwise).
 */
export function LockedBanner(): JSX.Element | null {
  const playState = useAppStore((s) => s.playState);
  const recoveryPending = useAppStore(isRecoveryPending);

  if (playState === "stopped" && !recoveryPending) return null;

  // UX-146: the same banner for a pending recovery decision; Play is refused then, so never both.
  const text = playState === "paused" ? "Playback paused — Stop to edit." : playState === "playing" ? PLAY_LOCK_MESSAGE : RECOVERY_LOCK_MESSAGE;

  return (
    <div className="locked-banner" data-testid="locked-banner" data-play-state={playState}>
      {text}
    </div>
  );
}
