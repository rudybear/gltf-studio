// specs/ux-shell.md UX-123/UX-124: the debounce scheduler and best-effort
// thumbnail capture, in isolation from the store.
import { describe, expect, it, vi } from "vitest";
import type { ActiveCameraState, RenderHost } from "@gltf-studio/engine-api";
import { AUTOSAVE_DEBOUNCE_MS, THUMBNAIL_TIMEOUT_MS, createAutosaveScheduler, tryCaptureThumbnail } from "./autosave.js";

describe("createAutosaveScheduler (UX-123)", () => {
  it("runs once after the debounce window elapses", () => {
    vi.useFakeTimers();
    const run = vi.fn();
    const scheduler = createAutosaveScheduler(run, 1000);
    scheduler.schedule();
    vi.advanceTimersByTime(999);
    expect(run).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(run).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });

  it("collapses rapid successive schedule() calls into a single run (debounce, not throttle)", () => {
    vi.useFakeTimers();
    const run = vi.fn();
    const scheduler = createAutosaveScheduler(run, 1000);
    scheduler.schedule();
    vi.advanceTimersByTime(600);
    scheduler.schedule(); // resets the window -- an edit within the debounce delays the run further
    vi.advanceTimersByTime(600);
    expect(run).not.toHaveBeenCalled();
    vi.advanceTimersByTime(400);
    expect(run).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });

  it("cancel() prevents a pending run", () => {
    vi.useFakeTimers();
    const run = vi.fn();
    const scheduler = createAutosaveScheduler(run, 1000);
    scheduler.schedule();
    scheduler.cancel();
    vi.advanceTimersByTime(5000);
    expect(run).not.toHaveBeenCalled();
    vi.useRealTimers();
  });

  it("defaults to AUTOSAVE_DEBOUNCE_MS when no delay is given", () => {
    vi.useFakeTimers();
    const run = vi.fn();
    const scheduler = createAutosaveScheduler(run);
    scheduler.schedule();
    vi.advanceTimersByTime(AUTOSAVE_DEBOUNCE_MS - 1);
    expect(run).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(run).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });
});

describe("createAutosaveScheduler max wait and retry (UX-145)", () => {
  it("runs within maxWaitMs while schedule() keeps being called", () => {
    vi.useFakeTimers();
    const run = vi.fn();
    const scheduler = createAutosaveScheduler(run, 1000, 3000);
    for (let t = 0; t < 7000; t += 500) {
      scheduler.schedule();
      vi.advanceTimersByTime(500);
    }
    expect(run).toHaveBeenCalledTimes(2);
    vi.useRealTimers();
  });

  it("retry() waits maxWaitMs and does not postpone a pending run", () => {
    vi.useFakeTimers();
    const run = vi.fn();
    const scheduler = createAutosaveScheduler(run, 1000, 3000);
    scheduler.retry();
    vi.advanceTimersByTime(2999);
    expect(run).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(run).toHaveBeenCalledTimes(1);
    scheduler.schedule();
    scheduler.retry();
    vi.advanceTimersByTime(1000);
    expect(run).toHaveBeenCalledTimes(2);
    vi.useRealTimers();
  });
});

function fakeRenderHost(overrides: Partial<RenderHost> = {}): RenderHost {
  return {
    mount: vi.fn(),
    loadScene: vi.fn(async () => {}),
    dispose: vi.fn(),
    patchScene: vi.fn(() => "applied"),
    pick: vi.fn(() => null),
    getCameraPose: vi.fn(() => ({ position: [0, 0, 0], rotation: [0, 0, 0, 1] })),
    setCameraPose: vi.fn(),
    getActiveCameraState: vi.fn((): ActiveCameraState => ({ position: [0, 0, 0], rotation: [0, 0, 0, 1], projection: { type: "perspective", aspectRatio: 1, yfov: 0.8, znear: 0.01, zfar: 1000 } })),
    attachGizmo: vi.fn(),
    detachGizmo: vi.fn(),
    onGizmoChange: vi.fn(() => () => {}),
    applyPointer: vi.fn(),
    setHighlight: vi.fn(),
    setReferenceHighlight: vi.fn(),
    setEditorHelpers: vi.fn(),
    snapshot: vi.fn(async () => new Blob(["x"])),
    ...overrides
  } as RenderHost;
}

describe("tryCaptureThumbnail (UX-124)", () => {
  it("resolves undefined when no RenderHost is registered", async () => {
    expect(await tryCaptureThumbnail(undefined)).toBeUndefined();
    expect(await tryCaptureThumbnail(null)).toBeUndefined();
  });

  it("resolves the RenderHost's snapshot when it succeeds", async () => {
    const host = fakeRenderHost();
    const blob = await tryCaptureThumbnail(host);
    expect(blob).toBeInstanceOf(Blob);
    expect(host.snapshot).toHaveBeenCalledTimes(1);
  });

  it("gives up on a snapshot that never settles (UX-150)", async () => {
    vi.useFakeTimers();
    const capture = tryCaptureThumbnail(fakeRenderHost({ snapshot: vi.fn(() => new Promise<Blob>(() => {})) }));
    await vi.advanceTimersByTimeAsync(THUMBNAIL_TIMEOUT_MS);
    await expect(capture).resolves.toBeUndefined();
    vi.useRealTimers();
  });

  it("resolves undefined (never throws) when RenderHost.snapshot() rejects", async () => {
    const host = fakeRenderHost({ snapshot: vi.fn(async () => Promise.reject(new Error("no canvas"))) });
    await expect(tryCaptureThumbnail(host)).resolves.toBeUndefined();
  });
});
