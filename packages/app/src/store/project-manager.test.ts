// Unit coverage for the persistence & sharing store slice added on top of
// the existing importGlb/dispatchCommand machinery: the project manager
// (specs/ux-shell.md UX-122: open/rename/duplicate/delete/new) and crash
// recovery (UX-125: loadJournal-ahead-of-save -> recoveryOffer ->
// applyRecovery/discardRecovery). Uses the REAL `IndexedDBStorage` backed by
// `fake-indexeddb` (not a hand-rolled fake) so these tests exercise the
// genuine SP-0xx contract this slice is built on, same rationale as
// `packages/storage`'s own contract-test suite -- only `IndexedDBStorage`'s
// name binding is swapped (to a no-op stub) at MODULE-LOAD time, since
// app-store.ts's own default `storage: new IndexedDBStorage()` field
// initializer would otherwise throw immediately under Node (no global
// `indexedDB`); every test below replaces `storage` with a real,
// fake-indexeddb-backed instance before doing anything else, via
// `vi.importActual` to reach the unmocked class.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { indexedDB as fakeIndexedDB } from "fake-indexeddb";
import { parseContainer, writeContainer, type Container } from "@gltfi/gltf";
import type { StorageProvider } from "@gltf-studio/engine-api";

vi.mock("@gltf-studio/storage", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@gltf-studio/storage")>();
  return {
    ...actual,
    IndexedDBStorage: class {
      capabilities = { fileHandles: false, remote: false };
    }
  };
});

const { useAppStore } = await import("./app-store.js");
const { RECOVERY_LOCK_MESSAGE } = await import("../lib/edit-lock.js");
const { AUTOSAVE_MAX_WAIT_MS, THUMBNAIL_MIN_INTERVAL_MS } = await import("../lib/autosave.js");
const { SceneEdit, applyCommand, createDocument, save } = await import("@gltf-studio/editor-core");
const { IndexedDBStorage: RealIndexedDBStorage } = await vi.importActual<typeof import("@gltf-studio/storage")>("@gltf-studio/storage");

function freshDbName(): string {
  return `test-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

const CHUNK_TYPE_JSON = 0x4e4f534a;

function glbBytes(json: Record<string, unknown>): Uint8Array {
  const jsonText = JSON.stringify(json);
  const container: Container = {
    kind: "glb",
    chunks: [{ type: CHUNK_TYPE_JSON, bytes: new TextEncoder().encode(jsonText) }],
    jsonChunkIndex: 0,
    jsonText,
    json
  };
  return writeContainer(container) as Uint8Array;
}

function baseSceneJson(counter: number): Record<string, unknown> {
  return { asset: { version: "2.0" }, scene: 0, scenes: [{ name: "Scene" }], extras: { counter } };
}

beforeEach(() => {
  const storage = new RealIndexedDBStorage({ indexedDB: fakeIndexedDB, dbName: freshDbName() }) as unknown as StorageProvider;
  useAppStore.setState({
    storage,
    projectId: null,
    projectMeta: null,
    projectName: "Untitled Project",
    projectDirty: false,
    saveStatus: "saved",
    history: null,
    document: null,
    recoveryOffer: null,
    projects: [],
    projectManagerOpen: false,
    renderHost: null,
    toasts: [],
    consoleLines: []
  });
});

describe("openProjectById (UX-125)", () => {
  it("installs a project's last-saved state and marks it saved when the journal is empty", async () => {
    const { storage } = useAppStore.getState();
    const now = new Date().toISOString();
    const meta = await storage.create({ name: "My Project", createdAt: now, updatedAt: now });
    await storage.save(meta.id, { meta, container: glbBytes(baseSceneJson(1)), sidecar: null });

    await useAppStore.getState().openProjectById(meta.id);

    const state = useAppStore.getState();
    expect(state.projectId).toBe(meta.id);
    expect(state.projectName).toBe("My Project");
    expect(state.saveStatus).toBe("saved");
    expect(state.projectDirty).toBe(false);
    expect(state.recoveryOffer).toBeNull();
    expect((state.document!.json as { extras: { counter: number } }).extras.counter).toBe(1);
  });

  it("surfaces a recoveryOffer (without auto-applying it) when the journal is ahead of the last save", async () => {
    const { storage } = useAppStore.getState();
    const now = new Date().toISOString();
    const meta = await storage.create({ name: "Crashed Project", createdAt: now, updatedAt: now });
    await storage.save(meta.id, { meta, container: glbBytes(baseSceneJson(1)), sidecar: null });
    // Simulate a crash: a command's patches made it into the journal (SP-004)
    // but no full save consolidated them (SP-016 never ran).
    await storage.autosaveJournal(meta.id, 0, [{ op: "replace", path: "/extras/counter", value: 99 }]);

    await useAppStore.getState().openProjectById(meta.id);

    const state = useAppStore.getState();
    // Opens at the last-SAVED state first -- never stuck/blank while the user decides.
    expect((state.document!.json as { extras: { counter: number } }).extras.counter).toBe(1);
    expect(state.saveStatus).toBe("saved");
    expect(state.recoveryOffer).not.toBeNull();
    expect(state.recoveryOffer!.projectId).toBe(meta.id);
    expect(state.recoveryOffer!.patches).toEqual([{ op: "replace", path: "/extras/counter", value: 99 }]);
  });

  it("clears a stale last-open bookmark and does not toast when the project no longer exists (SP-018 not-found)", async () => {
    await useAppStore.getState().openProjectById("never-created-id");
    const state = useAppStore.getState();
    expect(state.projectId).toBeNull();
    expect(state.toasts).toEqual([]);
  });
});

describe("applyRecovery / discardRecovery (UX-125)", () => {
  async function setUpCrashedProject(): Promise<string> {
    const { storage } = useAppStore.getState();
    const now = new Date().toISOString();
    const meta = await storage.create({ name: "Crashed", createdAt: now, updatedAt: now });
    await storage.save(meta.id, { meta, container: glbBytes(baseSceneJson(1)), sidecar: null });
    await storage.autosaveJournal(meta.id, 0, [{ op: "replace", path: "/extras/counter", value: 99 }]);
    await useAppStore.getState().openProjectById(meta.id);
    return meta.id;
  }

  it("applyRecovery replays the pending patches and marks the result dirty", async () => {
    await setUpCrashedProject();
    useAppStore.getState().applyRecovery();

    const state = useAppStore.getState();
    expect((state.document!.json as { extras: { counter: number } }).extras.counter).toBe(99);
    expect(state.saveStatus).toBe("unsaved");
    expect(state.projectDirty).toBe(true);
    expect(state.recoveryOffer).toBeNull();
  });

  it("discardRecovery keeps the last-saved state and clears the stale journal (SP-016)", async () => {
    const id = await setUpCrashedProject();
    const { storage } = useAppStore.getState();

    await useAppStore.getState().discardRecovery();

    expect(useAppStore.getState().recoveryOffer).toBeNull();
    expect((useAppStore.getState().document!.json as { extras: { counter: number } }).extras.counter).toBe(1);
    const journal = await storage.loadJournal(id);
    expect(journal.patches).toEqual([]);
  });

  it("discardRecovery keeps the prompt up until the journal is actually cleared (SP-016 durability; reload-after-Discard race)", async () => {
    const id = await setUpCrashedProject();
    const { storage } = useAppStore.getState();
    // Hold the save open: the prompt disappearing is the user's (and the e2e
    // suite's) signal that Discard is durable, so it must not disappear early.
    let releaseSave!: () => void;
    const gate = new Promise<void>((r) => (releaseSave = r));
    const realSave = storage.save.bind(storage);
    storage.save = async (...args: Parameters<typeof realSave>) => {
      await gate;
      return realSave(...args);
    };

    const pending = useAppStore.getState().discardRecovery();
    await Promise.resolve();
    expect(useAppStore.getState().recoveryOffer).not.toBeNull();
    expect((await storage.loadJournal(id)).patches).not.toEqual([]);

    releaseSave();
    await pending;
    expect(useAppStore.getState().recoveryOffer).toBeNull();
    expect((await storage.loadJournal(id)).patches).toEqual([]);
  });
});

describe("project manager row actions (UX-122)", () => {
  it("renameProject updates the stored meta and, for the open project, projectName too", async () => {
    const { storage } = useAppStore.getState();
    const now = new Date().toISOString();
    const meta = await storage.create({ name: "Old Name", createdAt: now, updatedAt: now });
    await storage.save(meta.id, { meta, container: glbBytes(baseSceneJson(0)), sidecar: null });
    await useAppStore.getState().openProjectById(meta.id);

    await useAppStore.getState().renameProject(meta.id, "New Name");

    expect(useAppStore.getState().projectName).toBe("New Name");
    const reloaded = await storage.load(meta.id);
    expect(reloaded.meta.name).toBe("New Name");
  });

  it("duplicateProject creates a second project with the same container, leaving the original untouched", async () => {
    const { storage } = useAppStore.getState();
    const now = new Date().toISOString();
    const meta = await storage.create({ name: "Original", createdAt: now, updatedAt: now });
    const bytes = glbBytes(baseSceneJson(7));
    await storage.save(meta.id, { meta, container: bytes, sidecar: { note: "sidecar" } });

    await useAppStore.getState().duplicateProject(meta.id);

    const all = await storage.listProjects();
    expect(all).toHaveLength(2);
    const copy = all.find((p) => p.id !== meta.id)!;
    expect(copy.name).toBe("Original copy");
    const copyData = await storage.load(copy.id);
    expect(Array.from(copyData.container)).toEqual(Array.from(bytes));
    expect(copyData.sidecar).toEqual({ note: "sidecar" });
    // Original untouched.
    const original = await storage.load(meta.id);
    expect(original.meta.name).toBe("Original");
  });

  it("deleteProject removes the project and, when it was open, resets to the pre-project state", async () => {
    const { storage } = useAppStore.getState();
    const now = new Date().toISOString();
    const meta = await storage.create({ name: "To Delete", createdAt: now, updatedAt: now });
    await storage.save(meta.id, { meta, container: glbBytes(baseSceneJson(0)), sidecar: null });
    await useAppStore.getState().openProjectById(meta.id);

    await useAppStore.getState().deleteProject(meta.id);

    expect(useAppStore.getState().projectId).toBeNull();
    expect(useAppStore.getState().document).toBeNull();
    await expect(storage.load(meta.id)).rejects.toMatchObject({ kind: "not-found" });
  });

  it("deleteProject on a project that is NOT open leaves the current project untouched", async () => {
    const { storage } = useAppStore.getState();
    const now = new Date().toISOString();
    const openMeta = await storage.create({ name: "Open One", createdAt: now, updatedAt: now });
    await storage.save(openMeta.id, { meta: openMeta, container: glbBytes(baseSceneJson(0)), sidecar: null });
    await useAppStore.getState().openProjectById(openMeta.id);

    const otherMeta = await storage.create({ name: "Other", createdAt: now, updatedAt: now });
    await storage.save(otherMeta.id, { meta: otherMeta, container: glbBytes(baseSceneJson(0)), sidecar: null });

    await useAppStore.getState().deleteProject(otherMeta.id);

    expect(useAppStore.getState().projectId).toBe(openMeta.id);
  });

  it("refreshProjects populates `projects` in SP-022's updatedAt-descending order", async () => {
    const { storage } = useAppStore.getState();
    const older = await storage.create({ name: "Older", createdAt: "2020-01-01T00:00:00.000Z", updatedAt: "2020-01-01T00:00:00.000Z" });
    await storage.save(older.id, { meta: older, container: glbBytes(baseSceneJson(0)), sidecar: null });
    const newer = await storage.create({ name: "Newer", createdAt: "2024-01-01T00:00:00.000Z", updatedAt: "2024-01-01T00:00:00.000Z" });
    await storage.save(newer.id, { meta: newer, container: glbBytes(baseSceneJson(0)), sidecar: null });

    await useAppStore.getState().refreshProjects();

    expect(useAppStore.getState().projects.map((p) => p.id)).toEqual([newer.id, older.id]);
  });

  it("newProjectFromManager opens a fresh empty scene and closes the dialog", async () => {
    useAppStore.setState({ projectManagerOpen: true });
    await useAppStore.getState().newProjectFromManager();

    const state = useAppStore.getState();
    expect(state.projectManagerOpen).toBe(false);
    expect(state.projectId).not.toBeNull();
    expect((state.document!.json as { nodes?: unknown[] }).nodes ?? []).toEqual([]);
  });

  it("openProjectFromManager opens the project and closes the dialog", async () => {
    const { storage } = useAppStore.getState();
    const now = new Date().toISOString();
    const meta = await storage.create({ name: "Via Manager", createdAt: now, updatedAt: now });
    await storage.save(meta.id, { meta, container: glbBytes(baseSceneJson(0)), sidecar: null });
    useAppStore.setState({ projectManagerOpen: true });

    await useAppStore.getState().openProjectFromManager(meta.id);

    const state = useAppStore.getState();
    expect(state.projectManagerOpen).toBe(false);
    expect(state.projectId).toBe(meta.id);
  });
});

describe("replacing the document while playing (UX-136)", () => {
  async function twoProjects(): Promise<{ openId: string; otherId: string }> {
    await useAppStore.getState().importGlb({ name: "other.glb", bytes: glbBytes(baseSceneJson(1)) });
    const otherId = useAppStore.getState().projectId!;
    await useAppStore.getState().importGlb({ name: "open.glb", bytes: glbBytes(baseSceneJson(2)) });
    return { openId: useAppStore.getState().projectId!, otherId };
  }

  for (const lock of [{ playState: "playing" }, { playState: "paused" }, { playStarting: true }] as const) {
    it(`refuses open / import / new / delete-open / recover, writing and removing nothing (${JSON.stringify(lock)})`, async () => {
      const { openId, otherId } = await twoProjects();
      const { storage, document } = useAppStore.getState();
      const meta = (await storage.load(otherId)).meta;
      useAppStore.setState({
        ...lock,
        recoveryOffer: { projectId: otherId, projectName: "other", meta, container: glbBytes(baseSceneJson(9)), sidecar: null, patches: [] }
      });
      const app = useAppStore.getState();

      await app.openProjectById(otherId);
      await app.importGlb({ name: "new.glb", bytes: glbBytes(baseSceneJson(3)) });
      await app.newProjectFromManager();
      await app.deleteProject(openId);
      app.applyRecovery();

      const after = useAppStore.getState();
      expect(after.projectId).toBe(openId);
      expect(after.document).toBe(document);
      expect(after.recoveryOffer).not.toBeNull();
      expect((await storage.listProjects()).map((p) => p.id).sort()).toEqual([openId, otherId].sort());
      expect(after.toasts.map((t) => t.text)).toContain("Document locked while playing — Stop to edit.");
      useAppStore.setState({ playState: "stopped", playStarting: false });
    });
  }

  it("still deletes a project that is not the open one", async () => {
    const { openId, otherId } = await twoProjects();
    useAppStore.setState({ playState: "playing" });
    await useAppStore.getState().deleteProject(otherId);
    expect((await useAppStore.getState().storage.listProjects()).map((p) => p.id)).toEqual([openId]);
    useAppStore.setState({ playState: "stopped" });
  });
});

describe("an autosave in flight across a project switch or delete (UX-137)", () => {
  /** Holds the next autosave open inside its thumbnail capture (a real await in runAutosave) until released. */
  function holdAutosave(): { started: Promise<void>; release: () => void } {
    let release!: () => void;
    let markStarted!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const started = new Promise<void>((r) => (markStarted = r));
    const snapshot = async (): Promise<undefined> => {
      markStarted();
      await gate;
      return undefined;
    };
    useAppStore.setState({ renderHost: { snapshot } as never });
    return { started, release };
  }

  async function open(name: string): Promise<string> {
    await useAppStore.getState().importGlb({ name, bytes: glbBytes({ ...baseSceneJson(0), nodes: [{ name: "n" }] }) });
    return useAppStore.getState().projectId!;
  }

  function edit(): void {
    useAppStore.getState().dispatchCommand(SceneEdit.setName(useAppStore.getState().history!.document, 0, "edited"));
  }

  const storedJson = async (id: string): Promise<string> => new TextDecoder().decode((await useAppStore.getState().storage.load(id)).container);
  const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 100));

  it("leaves the newly opened project's metadata alone, and still saves the edit to its own project", async () => {
    const b = await open("b.glb");
    const bMeta = useAppStore.getState().projectMeta!;
    const a = await open("a.glb");
    const held = holdAutosave();
    edit();
    await held.started;
    await useAppStore.getState().openProjectById(b);
    held.release();
    await vi.waitFor(async () => expect(await storedJson(a)).toContain("edited"));
    await settle();

    const state = useAppStore.getState();
    expect(state.projectMeta).toMatchObject({ id: b, name: "b", createdAt: bMeta.createdAt });
    expect(state.saveStatus).toBe("saved");
    expect(await storedJson(b)).not.toContain("edited");
  });

  it("does not mark the newly opened project unsaved when the old project's write fails", async () => {
    const b = await open("b.glb");
    await open("a.glb");
    const held = holdAutosave();
    edit();
    await held.started;
    await useAppStore.getState().openProjectById(b);
    const { storage } = useAppStore.getState();
    storage.save = async () => {
      throw new Error("disk full");
    };
    held.release();
    await vi.waitFor(() => expect(useAppStore.getState().toasts.map((t) => t.text)).toContain("Autosave failed: disk full"));
    expect(useAppStore.getState().saveStatus).toBe("saved");
  });

  it("keeps a project deleted when its autosave lands after the delete", async () => {
    const a = await open("a.glb");
    const held = holdAutosave();
    edit();
    await held.started;
    await useAppStore.getState().deleteProject(a);
    held.release();
    await settle();

    expect(await useAppStore.getState().storage.listProjects()).toEqual([]);
    expect(useAppStore.getState().projectMeta).toBeNull();
  });
});

/** Project helpers for the autosave race suites (UX-140 on); the debounce is the real 1.5s one. */
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const PAST_DEBOUNCE_MS = 1800;

async function openNew(name: string): Promise<string> {
  await useAppStore.getState().importGlb({ name, bytes: glbBytes({ ...baseSceneJson(0), nodes: [{ name: "n" }] }) });
  return useAppStore.getState().projectId!;
}

function rename0(to: string): void {
  useAppStore.getState().dispatchCommand(SceneEdit.setName(useAppStore.getState().history!.document, 0, to));
}

async function onDisk(id: string): Promise<{ name: string; node: string; journal: number }> {
  const { storage } = useAppStore.getState();
  const data = await storage.load(id);
  const json = parseContainer(data.container).json as { nodes: Array<{ name: string }> };
  return { name: data.meta.name, node: json.nodes[0]!.name, journal: (await storage.loadJournal(id)).patches.length };
}

/** Holds the next autosave open inside its thumbnail capture until released. */
function holdSave(): { started: Promise<void>; release: () => void } {
  let release!: () => void;
  let markStarted!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const started = new Promise<void>((r) => (markStarted = r));
  const snapshot = async (): Promise<undefined> => {
    markStarted();
    await gate;
    return undefined;
  };
  useAppStore.setState({ renderHost: { snapshot } as never });
  return { started, release };
}

describe("a pending autosave across a project switch (UX-140)", () => {
  it("keeps the edit recoverable after switching away and back within the debounce", async () => {
    const b = await openNew("b.glb");
    const a = await openNew("a.glb");
    rename0("edited");
    await useAppStore.getState().openProjectById(b);
    await useAppStore.getState().openProjectById(a);
    await sleep(PAST_DEBOUNCE_MS);

    expect(await onDisk(a)).toMatchObject({ journal: 1 });
    await useAppStore.getState().openProjectById(a); // what a reload does
    expect(useAppStore.getState().recoveryOffer?.patches).toHaveLength(1);
    useAppStore.getState().applyRecovery();
    await sleep(PAST_DEBOUNCE_MS);
    expect(await onDisk(a)).toMatchObject({ node: "edited", journal: 0 });
  }, 10000);

  it("leaves the journal of the project switched to alone", async () => {
    const b = await openNew("b.glb");
    await useAppStore.getState().storage.autosaveJournal(b, 0, [{ op: "replace", path: "/nodes/0/name", value: "crashed" }]);
    await openNew("a.glb");
    rename0("edited");
    await useAppStore.getState().openProjectById(b);
    await sleep(PAST_DEBOUNCE_MS);

    expect(await onDisk(b)).toMatchObject({ node: "n", journal: 1 });
  });

  it("waits for a checkpoint still being written before reopening its project", async () => {
    const b = await openNew("b.glb");
    const a = await openNew("a.glb");
    const held = holdSave();
    rename0("edited");
    await held.started;
    await useAppStore.getState().openProjectById(b);
    const back = useAppStore.getState().openProjectById(a);
    await sleep(100);
    held.release();
    await back;

    expect(useAppStore.getState().recoveryOffer).toBeNull();
    expect((useAppStore.getState().document!.json as { nodes: Array<{ name: string }> }).nodes[0]!.name).toBe("edited");
  });

  it("keeps each project's edit with that project across A, B, A", async () => {
    const b = await openNew("b.glb");
    const a = await openNew("a.glb");
    rename0("from-a");
    await useAppStore.getState().openProjectById(b);
    rename0("from-b");
    await useAppStore.getState().openProjectById(a);
    await sleep(PAST_DEBOUNCE_MS);

    for (const [id, value] of [[a, "from-a"], [b, "from-b"]] as const) {
      await useAppStore.getState().openProjectById(id);
      expect(useAppStore.getState().recoveryOffer?.patches).toEqual([expect.objectContaining({ value })]);
    }
  }, 10000);

  it("does not bring back a project deleted with an edit still pending", async () => {
    const b = await openNew("b.glb");
    const a = await openNew("a.glb");
    rename0("edited");
    await useAppStore.getState().openProjectById(b);
    await useAppStore.getState().deleteProject(a);
    await sleep(PAST_DEBOUNCE_MS);

    expect((await useAppStore.getState().storage.listProjects()).map((p) => p.id)).toEqual([b]);
    expect((await useAppStore.getState().storage.loadJournal(a)).patches).toEqual([]);
  });
});

describe("an edit made while a checkpoint is being written (UX-141)", () => {
  it("is in what gets saved, even when the project is switched before the next checkpoint", async () => {
    const b = await openNew("b.glb");
    const a = await openNew("a.glb");
    const held = holdSave();
    rename0("first");
    await held.started;
    rename0("second");
    await useAppStore.getState().openProjectById(b);
    held.release();
    await sleep(100);

    expect(await onDisk(a)).toEqual({ name: "a", node: "second", journal: 0 });
  });
});

describe("renaming a project with unconsolidated edits (UX-142)", () => {
  it("keeps them recoverable", async () => {
    const b = await openNew("b.glb");
    const a = await openNew("a.glb");
    rename0("edited");
    await useAppStore.getState().openProjectById(b);
    await useAppStore.getState().renameProject(a, "renamed");

    expect(await onDisk(a)).toEqual({ name: "renamed", node: "n", journal: 1 });
    await useAppStore.getState().openProjectById(a);
    useAppStore.getState().applyRecovery();
    await sleep(PAST_DEBOUNCE_MS);
    expect(await onDisk(a)).toEqual({ name: "renamed", node: "edited", journal: 0 });
  });
});

describe("renaming while a checkpoint is written (UX-143)", () => {
  it("keeps the new name and the edit when the rename lands during a save, also after switching away", async () => {
    const b = await openNew("b.glb");
    const a = await openNew("a.glb");
    const held = holdSave();
    rename0("edited");
    await held.started;
    const renaming = useAppStore.getState().renameProject(a, "renamed");
    await sleep(100);
    held.release();
    await renaming;
    await useAppStore.getState().openProjectById(b);
    await sleep(PAST_DEBOUNCE_MS);

    expect(await onDisk(a)).toEqual({ name: "renamed", node: "edited", journal: 0 });
  });

  it("does not let a slow rename write an older document over a later save", async () => {
    const b = await openNew("b.glb");
    const a = await openNew("a.glb");
    rename0("edited");
    const { storage } = useAppStore.getState();
    const load = storage.load.bind(storage);
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    storage.load = async (id) => {
      const data = await load(id);
      storage.load = load;
      await gate;
      return data;
    };
    const renaming = useAppStore.getState().renameProject(a, "renamed");
    await sleep(PAST_DEBOUNCE_MS); // the checkpoint comes due while the rename holds the old record
    release();
    await renaming;
    await useAppStore.getState().openProjectById(b);

    // The edit is either saved or still journaled, never neither.
    await useAppStore.getState().openProjectById(a);
    useAppStore.getState().applyRecovery();
    expect((useAppStore.getState().document!.json as { nodes: Array<{ name: string }> }).nodes[0]!.name).toBe("edited");
    expect(useAppStore.getState().projectName).toBe("renamed");
  }, 10000);

  it("keeps the new name when recovery is applied after the rename", async () => {
    const b = await openNew("b.glb");
    const a = await openNew("a.glb");
    await useAppStore.getState().openProjectById(b);
    await useAppStore.getState().storage.autosaveJournal(a, 0, [{ op: "replace", path: "/nodes/0/name", value: "crashed" }]);
    await useAppStore.getState().openProjectById(a);
    await useAppStore.getState().renameProject(a, "renamed");
    useAppStore.getState().applyRecovery();
    await sleep(PAST_DEBOUNCE_MS);

    expect(useAppStore.getState().projectName).toBe("renamed");
    expect((await onDisk(a)).name).toBe("renamed");
  });
});

describe("the journal under concurrent writes (UX-144)", () => {
  it("keeps every edit when several are made in the same tick", async () => {
    const a = await openNew("a.glb");
    rename0("one");
    rename0("two");
    rename0("three");
    await sleep(100);

    const { patches } = await useAppStore.getState().storage.loadJournal(a);
    expect(patches.map((p) => (p as { value: string }).value)).toEqual(["one", "two", "three"]);
  });

  it("keeps an edit made while the checkpoint is being written", async () => {
    const a = await openNew("a.glb");
    const { storage } = useAppStore.getState();
    const save = storage.save.bind(storage);
    let release!: () => void;
    let markWriting!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const writing = new Promise<void>((r) => (markWriting = r));
    storage.save = async (id, data) => {
      storage.save = save;
      markWriting();
      await gate;
      await save(id, data);
    };
    rename0("first");
    await writing;
    rename0("during the write");
    await sleep(100);
    release();
    await sleep(100);

    expect(await onDisk(a)).toEqual({ name: "a", node: "first", journal: 1 });
  });
});

describe("autosave cadence (UX-145)", () => {
  // Only the app's timers and clock are faked; fake-indexeddb keeps its real setImmediate.
  const flush = async (): Promise<void> => {
    for (let i = 0; i < 40; i++) await new Promise((r) => setImmediate(r));
  };
  const advance = async (ms: number): Promise<void> => {
    for (let t = 0; t < ms; t += 100) {
      await vi.advanceTimersByTimeAsync(100);
      await flush();
    }
  };

  let saves: number[];
  let captures: number;

  async function start(): Promise<string> {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const id = await openNew("a.glb");
    const { storage } = useAppStore.getState();
    const save = storage.save.bind(storage);
    saves = [];
    captures = 0;
    storage.save = async (projectId, data) => {
      saves.push(Date.now());
      await save(projectId, data);
    };
    const snapshot = async (): Promise<Blob> => new Blob([`shot-${++captures}`]);
    useAppStore.setState({ renderHost: { snapshot } as never });
    return id;
  }
  afterEach(() => {
    useAppStore.setState({ history: null });
    vi.useRealTimers();
  });

  const stored = async (id: string) => (await useAppStore.getState().storage.load(id)).meta;

  it("writes once after one edit and then nothing while nothing changes", async () => {
    const a = await start();
    rename0("edited");
    await advance(2000);
    const first = await stored(a);
    await advance(60_000);

    expect(saves).toHaveLength(1);
    expect(captures).toBe(1);
    expect((await stored(a)).updatedAt).toBe(first.updatedAt);
    expect(useAppStore.getState().saveStatus).toBe("saved");
  });

  it("saves at least every 10s through 30s of continuous editing, and no more often", async () => {
    const a = await start();
    const begun = Date.now();
    for (let i = 0; i < 300; i++) {
      rename0(`n${i}`);
      await advance(100);
    }
    await advance(3000);

    expect(saves.length).toBeGreaterThanOrEqual(3); // ~10s, ~20s and once after the last edit
    expect(saves.length).toBeLessThanOrEqual(4);
    const gaps = saves.map((at, i) => at - (saves[i - 1] ?? begun));
    expect(Math.max(...gaps)).toBeLessThanOrEqual(AUTOSAVE_MAX_WAIT_MS + 100);
    expect(captures).toBeLessThanOrEqual(4);
    expect(await onDisk(a)).toEqual({ name: "a", node: "n299", journal: 0 });
  }, 20000);

  it("captures a thumbnail at most every 10s and keeps the last one in between", async () => {
    const a = await start();
    for (const value of ["one", "two", "three"]) {
      rename0(value);
      await advance(2000);
    }

    expect(saves).toHaveLength(3);
    expect(captures).toBe(1);
    expect(await (await stored(a)).thumbnail!.text()).toBe("shot-1");
    await advance(THUMBNAIL_MIN_INTERVAL_MS);
    rename0("four");
    await advance(2000);
    expect(captures).toBe(2);
  });

  it("retries a failed save after 10s, not every 1.5s", async () => {
    await start();
    const { storage } = useAppStore.getState();
    const save = storage.save;
    let attempts = 0;
    storage.save = async () => {
      attempts++;
      throw new Error("quota");
    };
    rename0("edited");
    await advance(2000);
    await advance(8000);
    expect(attempts).toBe(1);
    storage.save = save;
    await advance(4000);
    expect(saves).toHaveLength(1);
    expect(useAppStore.getState().saveStatus).toBe("saved");
  });

  it("loses nothing on a reload before the save: the journal offers it and Recover saves it", async () => {
    const a = await start();
    rename0("edited");
    await advance(500);
    expect(saves).toHaveLength(0);

    await useAppStore.getState().openProjectById(a); // what a reload does
    expect(useAppStore.getState().recoveryOffer?.patches).toHaveLength(1);
    useAppStore.getState().applyRecovery();
    await advance(2000);
    expect(await onDisk(a)).toEqual({ name: "a", node: "edited", journal: 0 });
  });
});

describe("editing while a recovery decision is pending (UX-146)", () => {
  /** A project with one journaled, unconsolidated edit ("crashed"), opened so that the prompt is up. */
  async function openCrashed(): Promise<string> {
    const b = await openNew("b.glb");
    const a = await openNew("a.glb");
    await useAppStore.getState().openProjectById(b);
    await useAppStore.getState().storage.autosaveJournal(a, 0, [{ op: "replace", path: "/nodes/0/name", value: "crashed" }]);
    await useAppStore.getState().openProjectById(a);
    return a;
  }
  const nodeNames = (): string[] => (useAppStore.getState().document!.json as { nodes: Array<{ name: string }> }).nodes.map((n) => n.name);

  it("refuses every store edit and writes nothing, so the reload still offers the same edits", async () => {
    const a = await openCrashed();
    const state = useAppStore.getState();
    rename0("newer");
    state.deleteNode(0);
    state.duplicateNode(0);
    state.addPointerGraphNode("set", "/nodes/0/translation", "float3");
    state.attachOnSelectPointerNode(0, "set");
    state.attachOnSelectPlaySound(0);
    state.attachOnSelectPlayAnimation(0, 0);
    state.undo();
    state.redo();
    useAppStore.setState({ renderHost: {} as never });
    await state.startPlay();
    await state.deleteProject(a);
    await sleep(PAST_DEBOUNCE_MS);

    expect(nodeNames()).toEqual(["n"]);
    expect(useAppStore.getState().playState).toBe("stopped");
    expect(useAppStore.getState().history!.document.frozen).toBe(true);
    expect(useAppStore.getState().toasts.at(-1)!.text).toBe(RECOVERY_LOCK_MESSAGE);
    expect(await onDisk(a)).toEqual({ name: "a", node: "n", journal: 1 });
    useAppStore.setState({ renderHost: null });
    await useAppStore.getState().openProjectById(a);
    expect(useAppStore.getState().recoveryOffer?.patches).toEqual([expect.objectContaining({ value: "crashed" })]);
  });

  it("Recover ends the lock and saves exactly the recovered document", async () => {
    const a = await openCrashed();
    useAppStore.getState().applyRecovery();
    expect(useAppStore.getState().history!.document.frozen).toBe(false);
    await sleep(PAST_DEBOUNCE_MS);
    expect(await onDisk(a)).toEqual({ name: "a", node: "crashed", journal: 0 });
    rename0("after");
    expect(nodeNames()).toEqual(["after"]);
  });

  it("Discard ends the lock and leaves exactly the last saved document", async () => {
    const a = await openCrashed();
    const saved = (await useAppStore.getState().storage.load(a)).container;
    await useAppStore.getState().discardRecovery();
    await sleep(PAST_DEBOUNCE_MS);
    expect((await useAppStore.getState().storage.load(a)).container).toEqual(saved);
    expect((await useAppStore.getState().storage.loadJournal(a)).patches).toEqual([]);
    expect(useAppStore.getState().history!.document.frozen).toBe(false);
    rename0("after");
    expect(nodeNames()).toEqual(["after"]);
  });

  it("keeps the prompt and the lock when Discard cannot be saved", async () => {
    const a = await openCrashed();
    const { storage } = useAppStore.getState();
    const save = storage.save;
    storage.save = async () => {
      throw new Error("quota");
    };
    await useAppStore.getState().discardRecovery();
    storage.save = save;

    expect(useAppStore.getState().recoveryOffer).not.toBeNull();
    expect(useAppStore.getState().history!.document.frozen).toBe(true);
    expect(await onDisk(a)).toMatchObject({ journal: 1 });
  });

  it("leaves the journal alone through open, new, import, rename and duplicate, which stay available", async () => {
    const a = await openCrashed();
    const other = (await useAppStore.getState().storage.listProjects()).find((p) => p.id !== a)!.id;
    await useAppStore.getState().duplicateProject(a);
    await useAppStore.getState().renameProject(a, "renamed");
    expect(await onDisk(a)).toEqual({ name: "renamed", node: "n", journal: 1 });

    for (const leave of [() => useAppStore.getState().openProjectById(other), () => useAppStore.getState().newProjectFromManager(), () => openNew("imported.glb")]) {
      await useAppStore.getState().openProjectById(a);
      await leave();
      expect(useAppStore.getState().recoveryOffer).toBeNull();
      expect(useAppStore.getState().history!.document.frozen).toBe(false);
      expect(await onDisk(a)).toEqual({ name: "renamed", node: "n", journal: 1 });
    }
  });
});

describe("a crash during a rename (UX-147)", () => {
  it("cannot lose the journal: the save that renames does not clear it", async () => {
    const b = await openNew("b.glb");
    const a = await openNew("a.glb");
    rename0("edited");
    await useAppStore.getState().openProjectById(b);
    const { storage } = useAppStore.getState();
    const append = storage.autosaveJournal;
    // A crash right after the rename's save: nothing later in the rename gets to run.
    storage.autosaveJournal = async () => {
      throw new Error("tab closed");
    };
    await useAppStore.getState().renameProject(a, "renamed");
    storage.autosaveJournal = append;

    expect(await onDisk(a)).toEqual({ name: "renamed", node: "n", journal: 1 });
  });
});

describe("deleting a project while it is renamed (UX-148)", () => {
  it("leaves it deleted", async () => {
    const b = await openNew("b.glb");
    const a = await openNew("a.glb");
    await useAppStore.getState().openProjectById(b);
    const { storage } = useAppStore.getState();
    const load = storage.load.bind(storage);
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    storage.load = async (id) => {
      const data = await load(id);
      storage.load = load;
      await gate;
      return data;
    };
    const renaming = useAppStore.getState().renameProject(a, "renamed");
    await sleep(50);
    const deleting = useAppStore.getState().deleteProject(a);
    await sleep(50);
    release();
    await Promise.all([renaming, deleting]);

    expect((await storage.listProjects()).map((p) => p.id)).toEqual([b]);
  });
});

describe("a thumbnail captured across a project switch (UX-149)", () => {
  it("is not stored as the thumbnail of the project being saved", async () => {
    const b = await openNew("b.glb");
    const a = await openNew("a.glb");
    let release!: () => void;
    let markStarted!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const started = new Promise<void>((r) => (markStarted = r));
    const snapshot = async (): Promise<Blob> => {
      markStarted();
      await gate;
      return new Blob(["what b looks like"]);
    };
    useAppStore.setState({ renderHost: { snapshot } as never });
    rename0("edited");
    await started;
    await useAppStore.getState().openProjectById(b);
    release();
    await sleep(100);

    expect(await onDisk(a)).toEqual({ name: "a", node: "edited", journal: 0 });
    expect((await useAppStore.getState().storage.load(a)).meta.thumbnail).toBeUndefined();
  });
});

describe("a thumbnail capture that never finishes (UX-150)", () => {
  it("is given up on, so the edit is saved and rename and reopen still work", async () => {
    const a = await openNew("a.glb");
    useAppStore.setState({ renderHost: { snapshot: () => new Promise<Blob>(() => {}) } as never });
    rename0("edited");
    await sleep(PAST_DEBOUNCE_MS);
    const renaming = useAppStore.getState().renameProject(a, "renamed");
    const reopening = useAppStore.getState().openProjectById(a);
    await Promise.all([renaming, reopening]);
    await sleep(100);

    expect(await onDisk(a)).toEqual({ name: "renamed", node: "edited", journal: 0 });
  }, 12000);
});

describe("a plain edit-save-reload cycle (UX-123)", () => {
  it("writes exactly the edited bytes and the same metadata, and reloads them with nothing to recover", async () => {
    const before = { ...baseSceneJson(0), nodes: [{ name: "n" }] };
    await useAppStore.getState().importGlb({ name: "plain.glb", bytes: glbBytes(before) });
    const id = useAppStore.getState().projectId!;
    const created = useAppStore.getState().projectMeta!;
    const original = createDocument(parseContainer(glbBytes(before)));
    const command = SceneEdit.setName(original, 0, "edited");
    useAppStore.getState().dispatchCommand(command);
    await vi.waitFor(() => expect(useAppStore.getState().saveStatus).toBe("saved"), { timeout: 4000 });

    const { storage } = useAppStore.getState();
    const stored = await storage.load(id);
    expect(stored.container).toEqual(save(applyCommand(original, command)).report.bytes);
    expect(stored.meta).toEqual({ id, name: "plain", createdAt: created.createdAt, updatedAt: expect.any(String) });
    expect(Object.keys(stored.sidecar as object)).toEqual(["panelSizes"]);
    expect((await storage.loadJournal(id)).patches).toEqual([]);

    await useAppStore.getState().openProjectById(id);
    expect(useAppStore.getState().recoveryOffer).toBeNull();
    expect((useAppStore.getState().document!.json as { nodes: Array<{ name: string }> }).nodes[0]!.name).toBe("edited");
  });
});

describe("recovered changes reach storage (UX-139)", () => {
  it("saves the replayed journal, not the pre-recovery bytes", async () => {
    const { storage } = useAppStore.getState();
    const now = new Date().toISOString();
    const meta = await storage.create({ name: "Crashed", createdAt: now, updatedAt: now });
    await storage.save(meta.id, { meta, container: glbBytes(baseSceneJson(1)), sidecar: null });
    await storage.autosaveJournal(meta.id, 0, [{ op: "replace", path: "/extras/counter", value: 99 }]);
    await useAppStore.getState().openProjectById(meta.id);

    useAppStore.getState().applyRecovery();
    await vi.waitFor(async () => expect((await storage.loadJournal(meta.id)).patches).toEqual([]), { timeout: 4000 });

    const saved = parseContainer((await storage.load(meta.id)).container).json as { extras: { counter: number } };
    expect(saved.extras.counter).toBe(99);
  });
});
