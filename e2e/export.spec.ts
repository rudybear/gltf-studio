import { readFileSync } from "node:fs";
import { test, expect, type Page } from "@playwright/test";
import { parseContainer } from "@gltfi/gltf";
import { FIXTURE_GLB_PATH } from "./global-setup.js";

/**
 * M3: real export — editor-core's byte-preserving `save()` -> a browser
 * download (topbar.export). `storage.capabilities.fileHandles` is `false`
 * for the app's current `IndexedDBStorage`, so this always exercises the
 * `<a download>` blob-URL path (never a real native `showSaveFilePicker`
 * dialog, which would hang a headless run) — see lib/export.ts's header.
 */
async function importFixture(page: Page): Promise<void> {
  await page.goto("./");
  await page.setInputFiles('[data-testid="topbar.import-input"]', FIXTURE_GLB_PATH);
  await expect(page.getByTestId("topbar.project-name")).toHaveText("simple-scene");
}

test.describe("export", () => {
  test("untouched-document export is byte-identical to the imported .glb (UX-112, DOC-026/DOC-034-style invariant)", async ({ page }) => {
    await importFixture(page);
    const originalBytes = readFileSync(FIXTURE_GLB_PATH);

    const [download] = await Promise.all([page.waitForEvent("download"), page.getByTestId("topbar.export").click()]);
    expect(download.suggestedFilename()).toBe("simple-scene.glb");
    const downloadPath = await download.path();
    const exportedBytes = readFileSync(downloadPath!);

    expect(exportedBytes.equals(originalBytes)).toBe(true);
    await expect(page.getByTestId("toast")).toContainText("Export complete");
  });

  test("after an edit: export bytes differ from the import, and reparsing them deep-equals the in-memory document (DOC-024/DOC-034)", async ({
    page
  }) => {
    await importFixture(page);
    const originalBytes = readFileSync(FIXTURE_GLB_PATH);

    await page.getByTestId("scene-tree.row.1").click(); // "Widget"
    await page.getByTestId("inspector.transform.position-x").fill("7");
    const jsonAfterEdit = await page.evaluate(() => window.__gltfStudioDocumentTest?.getJson());

    const [download] = await Promise.all([page.waitForEvent("download"), page.getByTestId("topbar.export").click()]);
    const downloadPath = await download.path();
    const exportedBytes = readFileSync(downloadPath!);

    expect(exportedBytes.equals(originalBytes)).toBe(false);

    const reparsed = parseContainer(new Uint8Array(exportedBytes));
    expect(reparsed.json).toEqual(jsonAfterEdit);

    await expect(page.getByTestId("toast")).toContainText("Export complete");
  });

  // UX-513: a legacy document (non-spec `configuration.stopPropagation`) must never EXPORT the key —
  // every export path converts a COPY into a real wired `event/stopPropagation` node, leaving the open document untouched.
  test("a legacy configuration.stopPropagation document exports spec-correct (node form, no config key) on every export path (UX-513, UX-112, UX-126)", async ({
    page
  }) => {
    const legacy = {
      asset: { version: "2.0" },
      scene: 0,
      scenes: [{ nodes: [0] }],
      nodes: [{ name: "Thing" }],
      extensionsUsed: ["KHR_interactivity"],
      extensions: {
        KHR_interactivity: {
          graph: 0,
          graphs: [
            {
              types: [],
              declarations: [{ op: "event/onSelect" }],
              nodes: [{ declaration: 0, configuration: { nodeIndex: { value: [0] }, stopPropagation: { value: [true] } } }]
            }
          ]
        }
      }
    };
    type G = { declarations: Array<{ op: string }>; nodes: Array<{ declaration: number; values?: Record<string, unknown> }> };
    const assertSpecCorrect = (json: unknown) => {
      expect(JSON.stringify(json)).not.toContain('"stopPropagation":{');
      const g = (json as { extensions: { KHR_interactivity: { graphs: G[] } } }).extensions.KHR_interactivity.graphs[0]!;
      const stops = g.nodes.filter((n) => g.declarations[n.declaration]!.op === "event/stopPropagation");
      expect(stops).toHaveLength(1);
      expect(stops[0]!.values!.event).toEqual({ node: 0, socket: "event" });
    };

    await page.goto("./");
    await page.setInputFiles('[data-testid="topbar.import-input"]', {
      name: "legacy.gltf",
      mimeType: "model/gltf+json",
      buffer: Buffer.from(JSON.stringify(legacy))
    });
    await expect(page.getByTestId("topbar.project-name")).toHaveText("legacy");

    // Export (as authored).
    const [plain] = await Promise.all([page.waitForEvent("download"), page.getByTestId("topbar.export").click()]);
    assertSpecCorrect(parseContainer(new Uint8Array(readFileSync((await plain.path())!))).json);

    // Export as glTF 2.0 and 2.1.
    for (const target of ["gltf-2.0-extensions", "gltf-2.1-core"]) {
      await page.getByTestId("topbar.export-as").click();
      await page.getByTestId(`export-as.target.${target}`).check();
      const ack = page.getByTestId("export-as.ack");
      if (await ack.isVisible()) await ack.check();
      const [converted] = await Promise.all([page.waitForEvent("download"), page.getByTestId("export-as.confirm").click()]);
      assertSpecCorrect(parseContainer(new Uint8Array(readFileSync((await converted.path())!))).json);
    }

    // The open document is untouched: still the legacy form, no undo entry created.
    const open = await page.evaluate(() => JSON.stringify(window.__gltfStudioDocumentTest?.getJson()));
    expect(open).toContain('"stopPropagation":{');
    await expect(page.getByTestId("topbar.undo")).toBeDisabled();
  });

  test("export is disabled with no document imported yet (UX-112)", async ({ page }) => {
    await page.goto("./");
    await expect(page.getByTestId("topbar.export")).toBeDisabled();
  });
});
