// specs/ux-shell.md UX-123/UX-124: the debounced full-checkpoint scheduler
// and best-effort thumbnail capture. Kept as small, framework-free helpers
// (no zustand/store import) so they're unit-testable without a store harness
// -- app-store.ts wires the actual `run` callback and `RenderHost` lookup.
import type { RenderHost } from "@gltf-studio/engine-api";

/** UX-123: 1.5s of no further edit before a full checkpoint save runs. */
export const AUTOSAVE_DEBOUNCE_MS = 1500;

/** UX-145: continuous editing still gets a checkpoint this often. Also the wait before retrying a failed one. */
export const AUTOSAVE_MAX_WAIT_MS = 10_000;

/** UX-145: the shortest time between two thumbnail captures of one project. */
export const THUMBNAIL_MIN_INTERVAL_MS = 10_000;

export interface AutosaveScheduler {
  /** (Re)starts the debounce window -- called on every edit. The run is never more than `maxWaitMs` after the first call it covers. */
  schedule(): void;
  /** Runs again after `maxWaitMs` unless a run is already pending -- for a run that failed. */
  retry(): void;
  /** Cancels a pending run without executing it (e.g. a fresh project replacing the current one). */
  cancel(): void;
}

export function createAutosaveScheduler(
  run: () => void,
  delayMs: number = AUTOSAVE_DEBOUNCE_MS,
  maxWaitMs: number = AUTOSAVE_MAX_WAIT_MS
): AutosaveScheduler {
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** When the oldest schedule() not yet covered by a run was made. */
  let waitingSince: number | undefined;
  function arm(ms: number): void {
    timer = setTimeout(() => {
      timer = undefined;
      waitingSince = undefined;
      run();
    }, ms);
  }
  return {
    schedule() {
      if (timer !== undefined) clearTimeout(timer);
      waitingSince ??= Date.now();
      arm(Math.max(0, Math.min(delayMs, waitingSince + maxWaitMs - Date.now())));
    },
    retry() {
      if (timer === undefined) arm(maxWaitMs);
    },
    cancel() {
      if (timer !== undefined) clearTimeout(timer);
      timer = undefined;
      waitingSince = undefined;
    }
  };
}

/** UX-124: best-effort -- a missing RenderHost (no mounted viewport yet) or a rejected snapshot resolves to `undefined` rather than failing the save that called it. */
export async function tryCaptureThumbnail(renderHost: RenderHost | null | undefined): Promise<Blob | undefined> {
  if (!renderHost) return undefined;
  try {
    return await renderHost.snapshot();
  } catch {
    return undefined;
  }
}
