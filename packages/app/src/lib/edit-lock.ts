// Why the open document cannot be edited right now, shared by the store's guards and the controls
// that disable themselves. specs/ux-shell.md UX-106/UX-136 (play) and UX-146 (recovery).

export const PLAY_LOCK_MESSAGE = "Document locked while playing — Stop to edit.";
export const RECOVERY_LOCK_MESSAGE = "Document locked until recovery is decided — Recover or Discard to edit.";

export interface EditLockState {
  playState: "stopped" | "playing" | "paused";
  projectId: string | null;
  recoveryOffer: { projectId: string } | null;
}

/** UX-146: the open project has journaled edits the user has not yet recovered or discarded. */
export function isRecoveryPending(state: EditLockState): boolean {
  return state.recoveryOffer !== null && state.recoveryOffer.projectId === state.projectId;
}

export function editLockMessage(state: EditLockState): string | null {
  if (state.playState !== "stopped") return PLAY_LOCK_MESSAGE;
  return isRecoveryPending(state) ? RECOVERY_LOCK_MESSAGE : null;
}
