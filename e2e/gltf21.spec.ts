import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { PNG } from "pngjs";
import { test, expect, type Locator, type Page } from "@playwright/test";
import { parseContainer } from "@gltfi/gltf";
import { assertRegionRendersContent } from "./visual-assert.js";

/**
 * glTF 2.1 end-to-end (specs/gltf-2-1.md GTF-002/003/005/006/010/012/023/024/030/033/040..044/050..052/062/070/080).
 * Every "something must be visible" claim is asserted on REAL pixels of the viewport (studio lesson: API
 * assertions passed while the screen showed nothing), not just on document/test-hook state.
 *
 * Scene facts come from scripts/make-gltf21-sample.mjs: nodes 0 Root, 1 Blinker (orange cube, core `visible`,
 * boundingVolume, uniqueId "blinker"), 2 Clicker (green sphere), 3 Ground; scene-tree.row.N == node index.
 */
const here = dirname(fileURLToPath(import.meta.url));
const SAMPLES = resolve(here, "../samples");
const FIXTURES = resolve(SAMPLES, "gltf-2.1");
const BLINKER = 1;
const CLICKER = 2;

async function loadStarter(page: Page): Promise<void> {
  await page.goto("./");
  await page.getByTestId("viewport.gallery.card.gltf21.load").click();
  await expect(page.getByTestId("topbar.project-name")).toHaveText("gltf21-sample");
  await expect.poll(() => page.evaluate(() => window.__gltfStudioTest?.isReady() === true)).toBe(true);
}

async function importFiles(page: Page, ...paths: string[]): Promise<void> {
  await page.setInputFiles('[data-testid="topbar.import-input"]', paths);
}

/** Scans NDC space with the live pick() hook for `nodeIndex` and returns its CLIENT coordinates. */
async function locateNode(page: Page, mount: Locator, nodeIndex: number): Promise<{ x: number; y: number }> {
  const box = (await mount.boundingBox())!;
  const ndc = await page.evaluate((target) => {
    const test = window.__gltfStudioTest;
    if (!test) return null;
    for (let y = -0.9; y <= 0.9; y += 0.03) {
      for (let x = -0.9; x <= 0.9; x += 0.03) {
        const hit = test.pick(x, y);
        if (hit && hit.nodeIndex === target) return { x, y };
      }
    }
    return null;
  }, nodeIndex);
  expect(ndc, `node ${nodeIndex} must be pickable somewhere on screen`).not.toBeNull();
  return { x: box.x + ((ndc!.x + 1) / 2) * box.width, y: box.y + ((1 - ndc!.y) / 2) * box.height };
}

async function pixelAt(page: Page, point: { x: number; y: number }): Promise<{ r: number; g: number; b: number }> {
  const buf = await page.screenshot({ clip: { x: Math.floor(point.x), y: Math.floor(point.y), width: 1, height: 1 } });
  const png = PNG.sync.read(buf);
  return { r: png.data[0]!, g: png.data[1]!, b: png.data[2]! };
}
type Rgb = { r: number; g: number; b: number };
const dist = (a: Rgb, b: Rgb) => Math.hypot(a.r - b.r, a.g - b.g, a.b - b.b);
/** "The cube is on screen" == its pixel is far from what the same pixel shows with the cube hidden (the ground). */
const lit = (c: Rgb, hidden: Rgb) => dist(c, hidden) > 60;

/** Counts teal (bounding-volume helper, 0x19e6a0) pixels inside the viewport. */
async function countHelperPixels(page: Page, mount: Locator): Promise<number> {
  const png = PNG.sync.read(await mount.screenshot());
  let n = 0;
  for (let i = 0; i < png.data.length; i += 4) {
    const r = png.data[i]!;
    const g = png.data[i + 1]!;
    const b = png.data[i + 2]!;
    if (g > 170 && r < 90 && b > 100 && b < 210 && g - r > 100) n++;
  }
  return n;
}

async function download(page: Page, click: () => Promise<void>): Promise<Buffer> {
  const [dl] = await Promise.all([page.waitForEvent("download"), click()]);
  return readFileSync((await dl.path())!);
}

/* eslint-disable @typescript-eslint/no-explicit-any -- the e2e pokes at the parsed document JSON */
async function docJson(page: Page): Promise<any> {
  return page.evaluate(() => window.__gltfStudioDocumentTest?.getJson());
}

test.describe("glTF 2.1", () => {
  test("opens a GLBv3 .glb through Import; scene tree + pixels; a no-op export is byte-identical and still GLBv3 (GTF-002, GTF-003, GTF-005)", async ({ page }) => {
    await page.goto("./");
    const file = resolve(FIXTURES, "glbv3-multichunk.glb");
    await importFiles(page, file);
    await expect(page.getByTestId("topbar.project-name")).toHaveText("glbv3-multichunk");
    await expect(page.getByTestId("scene-tree.list").locator(".tree-row").first()).toBeVisible();
    await expect.poll(() => page.evaluate(() => window.__gltfStudioTest?.isReady() === true)).toBe(true);
    await assertRegionRendersContent(page.getByTestId("viewport.mount"));

    const bytes = await download(page, () => page.getByTestId("topbar.export").click());
    expect(bytes.equals(readFileSync(file))).toBe(true);
    const c = parseContainer(new Uint8Array(bytes));
    expect(c.kind === "glb" && c.glbVersion).toBe(3);
    // validateGltf21 ran on import and found nothing to complain about for a valid fixture
    await page.getByTestId("dock.tab.console").click();
    await expect(page.getByTestId("console.panel")).not.toContainText("G21");
  });

  test("validateGltf21 findings reach the Console and never block the import (GTF-002)", async ({ page }) => {
    await page.goto("./");
    await importFiles(page, resolve(FIXTURES, "unique-ids-bad-chars.gltf"));
    await expect(page.getByTestId("topbar.project-name")).toHaveText("unique-ids-bad-chars");
    await page.getByTestId("dock.tab.console").click();
    await expect(page.getByTestId("console.panel")).toContainText("G21");
  });

  test("toggle visible on the 2.1 starter (pixels), save, reopen: the cube stays hidden (GTF-003, GTF-010, GTF-012)", async ({ page }) => {
    await loadStarter(page);
    const mount = page.getByTestId("viewport.mount");
    const cube = await locateNode(page, mount, BLINKER);
    await page.getByTestId(`scene-tree.row.${BLINKER}`).click();
    const toggle = page.getByTestId("inspector.node.visible");
    await expect(toggle).toBeChecked();
    const shown = await pixelAt(page, cube);
    await toggle.uncheck();
    expect((await docJson(page)).nodes[BLINKER].visible).toBe(false); // core property at minVersion 2.1
    await expect.poll(async () => dist(await pixelAt(page, cube), shown)).toBeGreaterThan(60); // the cube left the screen
    const hidden = await pixelAt(page, cube);

    const bytes = await download(page, () => page.getByTestId("topbar.export").click());
    const saved = parseContainer(new Uint8Array(bytes));
    expect(saved.kind === "glb" && saved.glbVersion).toBe(3);
    expect((saved.json as any).nodes[BLINKER].visible).toBe(false);

    // reopen the exported file as a new project
    const tmp = test.info().outputPath("visible-saved.glb");
    (await import("node:fs")).writeFileSync(tmp, bytes);
    await importFiles(page, tmp);
    await expect(page.getByTestId("topbar.project-name")).toHaveText("visible-saved");
    await expect.poll(() => page.evaluate(() => window.__gltfStudioTest?.isReady() === true)).toBe(true);
    await page.getByTestId(`scene-tree.row.${BLINKER}`).click();
    await expect(page.getByTestId("inspector.node.visible")).not.toBeChecked();
    await expect.poll(async () => lit(await pixelAt(page, cube), hidden)).toBe(false);
  });

  test("emissive strength field writes the core property and the cube visibly brightens (GTF-011, GTF-013)", async ({ page }) => {
    await loadStarter(page);
    const mount = page.getByTestId("viewport.mount");
    const cube = await locateNode(page, mount, BLINKER);
    await page.getByTestId(`scene-tree.row.${BLINKER}`).click();
    const field = page.getByTestId("inspector.material.emissive-strength");
    await field.fill("0");
    expect((await docJson(page)).materials[1].emissiveStrength).toBe(0);
    await expect.poll(async () => (await pixelAt(page, cube)).r).toBeGreaterThan(0);
    const dim = await pixelAt(page, cube);
    await field.fill("8");
    expect((await docJson(page)).materials[1].emissiveStrength).toBe(8);
    await expect.poll(async () => {
      const c = await pixelAt(page, cube);
      return c.r + c.g + c.b;
    }).toBeGreaterThan(dim.r + dim.g + dim.b + 30);
  });

  test("bounding volume: helper pixels follow add/edit/remove; shapes tab and unique IDs edit (GTF-020..025, GTF-030, GTF-033)", async ({ page }) => {
    await loadStarter(page);
    const mount = page.getByTestId("viewport.mount");
    // Blinker already carries a boundingVolume: selecting it draws the helper (selected node is always shown).
    await page.getByTestId(`scene-tree.row.${BLINKER}`).click();
    await expect.poll(() => page.evaluate(() => window.__gltfStudioTest?.getEditorHelperCount())).toBe(1);
    await expect.poll(() => countHelperPixels(page, mount)).toBeGreaterThan(20);

    // enlarge the box shape through the Inspector and watch the wireframe grow on screen
    const before = await countHelperPixels(page, mount);
    await page.getByTestId("inspector.bounding-volume.size-x").fill("2.4");
    await page.getByTestId("inspector.bounding-volume.size-y").fill("2.4");
    await page.getByTestId("inspector.bounding-volume.size-z").fill("2.4");
    expect((await docJson(page)).shapes[0].box.size).toEqual([2.4, 2.4, 2.4]);
    await expect.poll(() => countHelperPixels(page, mount)).not.toBe(before);

    // remove: helper disappears (pixels and count)
    await page.getByTestId("inspector.bounding-volume.remove").click();
    expect((await docJson(page)).nodes[BLINKER].boundingVolume).toBeUndefined();
    await expect.poll(() => page.evaluate(() => window.__gltfStudioTest?.getEditorHelperCount())).toBe(0);
    await expect.poll(() => countHelperPixels(page, mount)).toBeLessThan(5);

    // add on the Clicker: a new default box shape is created and drawn
    await page.getByTestId(`scene-tree.row.${CLICKER}`).click();
    await page.getByTestId("inspector.bounding-volume.add").click();
    expect((await docJson(page)).nodes[CLICKER].boundingVolume.shape).toBeGreaterThanOrEqual(0);
    await expect.poll(() => countHelperPixels(page, mount)).toBeGreaterThan(20);

    // unique IDs: invalid charset is refused inline, a valid one lands in the document
    await page.getByTestId("inspector.unique-ids.input").fill("bad.id");
    await page.getByTestId("inspector.unique-ids.add").click();
    await expect(page.getByTestId("inspector.unique-ids.error")).toContainText("must not contain");
    await page.getByTestId("inspector.unique-ids.input").fill("hero-ball");
    await page.getByTestId("inspector.unique-ids.add").click();
    expect((await docJson(page)).uniqueIds["hero-ball"]).toEqual({ pointer: `/nodes/${CLICKER}` });

    // Assets > Shapes shows both shapes; Assets > IDs lists the IDs and renames/removes
    await page.getByTestId("asset-browser.tab.shapes").click();
    await expect(page.getByTestId("asset-browser.shapes.0")).toBeVisible();
    await expect(page.getByTestId("asset-browser.shapes.1")).toBeVisible();
    await page.getByTestId("asset-browser.tab.unique-ids").click();
    await expect(page.getByTestId("asset-browser.unique-ids.row.hero-ball")).toBeVisible();
    await page.getByTestId("asset-browser.unique-ids.remove.hero-ball").click();
    await expect(page.getByTestId("asset-browser.unique-ids.row.hero-ball")).toHaveCount(0);

    // deleting the Clicker node drops its unique ID and keeps the remaining one valid (GTF-032)
    await page.getByTestId(`scene-tree.row.${CLICKER}`).click({ button: "right" });
    await page.getByTestId("scene-tree.context-menu.delete").click();
    const json = await docJson(page);
    expect(json.uniqueIds.clicker).toBeUndefined();
    expect(json.uniqueIds.blinker).toEqual({ pointer: "/nodes/1" });
  });

  test("external assets: sibling files resolve into a read-only nested subtree; unresolved is honest; Files tab supplies the rest; Open referenced asset (GTF-004, GTF-006, GTF-050..052)", async ({ page }) => {
    await page.goto("./");
    const ext = resolve(FIXTURES, "external-assets");
    // 1) selected together: resolved
    await importFiles(page, resolve(ext, "asset-a.gltf"), resolve(ext, "asset-b.glb"), resolve(ext, "asset-c.glb"));
    await expect(page.getByTestId("topbar.project-name")).toHaveText("asset-a");
    await expect(page.getByTestId("scene-tree.row.1.external-badge")).toBeVisible();
    await expect(page.getByTestId("scene-tree.external.1.row.0")).toContainText("Root Node B1");
    await expect(page.getByTestId("scene-tree.external.1.row.1")).toContainText("Node B1");
    await expect(page.getByTestId("scene-tree.external.3.row.0")).toContainText("Root Node C1");
    await page.getByTestId("asset-browser.tab.files").click();
    await expect(page.getByTestId("asset-browser.files.0.state")).toHaveText("resolved");
    await expect(page.getByTestId("asset-browser.files.1.state")).toHaveText("resolved");

    // 2) imported alone: unresolved is shown honestly, then supplied through the Files tab
    await importFiles(page, resolve(ext, "asset-a.gltf"));
    await expect(page.getByTestId("topbar.project-name")).toHaveText("asset-a");
    await expect(page.getByTestId("scene-tree.external.1.unresolved")).toContainText("not resolved");
    await page.getByTestId("asset-browser.tab.files").click();
    await expect(page.getByTestId("asset-browser.files.0.state")).toHaveText("unresolved");
    await page.getByTestId("asset-browser.files.select-input").setInputFiles([resolve(ext, "asset-b.glb"), resolve(ext, "asset-c.glb")]);
    await expect(page.getByTestId("asset-browser.files.0.state")).toHaveText("resolved");
    await expect(page.getByTestId("scene-tree.external.1.row.0")).toContainText("Root Node B1");
    await expect(page.getByTestId("scene-tree.external.1.unresolved")).toHaveCount(0);

    // 3) Open referenced asset: asset-b becomes its own project
    await page.getByTestId("scene-tree.row.1.open-external").click();
    await expect(page.getByTestId("topbar.project-name")).toHaveText("asset-b");
  });

  test("Export as glTF 2.0 (extensions): lossy-items dialog, KHR_node_visibility output the viewport loads (pixels); then back to 2.1 (GTF-040..044)", async ({ page }) => {
    await loadStarter(page);
    const mount = page.getByTestId("viewport.mount");
    const cube = await locateNode(page, mount, BLINKER);
    await page.getByTestId(`scene-tree.row.${BLINKER}`).click();
    const shown = await pixelAt(page, cube);
    await page.getByTestId("inspector.node.visible").uncheck();
    await expect.poll(async () => dist(await pixelAt(page, cube), shown)).toBeGreaterThan(60);
    const hidden = await pixelAt(page, cube);
    const beforeJson = JSON.stringify(await docJson(page));

    await page.getByTestId("topbar.export-as").click();
    await expect(page.getByTestId("export-as.dialog")).toBeVisible();
    await page.getByTestId("export-as.target.gltf-2.0-extensions").check();
    await expect(page.getByTestId("export-as.lossy-list")).toContainText("uniqueIds");
    await expect(page.getByTestId("export-as.confirm")).toBeDisabled(); // must acknowledge first
    await page.getByTestId("export-as.ack").check();
    const bytes = await download(page, () => page.getByTestId("export-as.confirm").click());

    expect(JSON.stringify(await docJson(page))).toBe(beforeJson); // GTF-040: the open document is untouched
    const out = parseContainer(new Uint8Array(bytes));
    expect(out.kind === "glb" && out.glbVersion).toBe(2);
    const j = out.json as any;
    expect(j.asset.version).toBe("2.0");
    expect(j.asset.minVersion).toBeUndefined();
    expect(j.nodes[BLINKER].visible).toBeUndefined();
    expect(j.nodes[BLINKER].extensions.KHR_node_visibility.visible).toBe(false);
    expect(j.extensionsUsed).toContain("KHR_node_visibility");

    // the studio (adapter) loads the exported file: Blinker stays hidden on screen, toggle reads the extension
    const tmp = test.info().outputPath("starter-gltf2.0.glb");
    (await import("node:fs")).writeFileSync(tmp, bytes);
    await importFiles(page, tmp);
    await expect(page.getByTestId("topbar.project-name")).toHaveText("starter-gltf2.0");
    await expect.poll(() => page.evaluate(() => window.__gltfStudioTest?.isReady() === true)).toBe(true);
    await expect.poll(async () => lit(await pixelAt(page, cube), hidden)).toBe(false);
    await page.getByTestId(`scene-tree.row.${BLINKER}`).click();
    await expect(page.getByTestId("inspector.node.visible")).not.toBeChecked();
    await page.getByTestId("inspector.node.visible").check(); // writes KHR_node_visibility below 2.1
    expect((await docJson(page)).nodes[BLINKER].extensions.KHR_node_visibility.visible).toBe(true);
    await expect.poll(async () => lit(await pixelAt(page, cube), hidden)).toBe(true);
    await page.getByTestId("inspector.node.visible").uncheck();

    // upgrade it back to 2.1 core
    await page.getByTestId("topbar.export-as").click();
    await page.getByTestId("export-as.target.gltf-2.1-core").check();
    await page.getByTestId("export-as.ack").check();
    const up = await download(page, () => page.getByTestId("export-as.confirm").click());
    const upJson = parseContainer(new Uint8Array(up)).json as any;
    expect(upJson.asset.minVersion).toBe("2.1");
    expect(upJson.nodes[BLINKER].visible).toBe(false);
    expect(JSON.stringify(upJson)).not.toContain("KHR_node_visibility");
  });

  for (const engine of ["interpreter", "compiled"] as const) {
    test(`the 2.1 starter plays on the ${engine} engine: click the sphere hides/shows the cube, emissive pulses (pixels) (GTF-062, GTF-070, GTF-080)`, async ({ page }) => {
      test.slow();
      await loadStarter(page);
      const mount = page.getByTestId("viewport.mount");
      const cube = await locateNode(page, mount, BLINKER);
      const sphere = await locateNode(page, mount, CLICKER);
      // the cube-hidden reference colour of that pixel (the ground), sampled in edit mode and restored
      await page.getByTestId(`scene-tree.row.${BLINKER}`).click();
      await page.getByTestId("inspector.node.visible").uncheck();
      await page.waitForTimeout(400);
      const hidden = await pixelAt(page, cube);
      await page.getByTestId("inspector.node.visible").check();
      await expect.poll(async () => lit(await pixelAt(page, cube), hidden)).toBe(true);
      await page.getByTestId("playbar.engine-picker").selectOption(engine);
      await page.getByTestId("playbar.play").click();
      await expect(page.getByTestId("playbar.stop")).toBeEnabled();

      // emissiveStrength pulses: the cube's colour changes over time
      const samples: number[] = [];
      for (let i = 0; i < 6; i++) {
        const c = await pixelAt(page, cube);
        samples.push(c.r + c.g + c.b);
        await page.waitForTimeout(260);
      }
      expect(Math.max(...samples) - Math.min(...samples), `pulse samples ${samples}`).toBeGreaterThan(25);

      await page.mouse.click(sphere.x, sphere.y);
      await expect.poll(async () => lit(await pixelAt(page, cube), hidden)).toBe(false);
      await page.mouse.click(sphere.x, sphere.y);
      await expect.poll(async () => lit(await pixelAt(page, cube), hidden)).toBe(true);

      await page.getByTestId("playbar.stop").click();
      await expect(page.getByTestId("playbar.play")).toBeEnabled();
    });
  }

  test("Play warns GV170 (never blocks) for a 2.1 pointer in a document below minVersion 2.1 (GTF-062)", async ({ page }) => {
    await loadStarter(page);
    // Export the starter down to 2.0 (visible -> extension, graph pointer literals stay core `/nodes/1/visible`)
    // by dropping minVersion through the 2.0 export, then play that file.
    await page.getByTestId("topbar.export-as").click();
    await page.getByTestId("export-as.target.gltf-2.0-extensions").check();
    await page.getByTestId("export-as.ack").check();
    const bytes = await download(page, () => page.getByTestId("export-as.confirm").click());
    const tmp = test.info().outputPath("starter-20.glb");
    (await import("node:fs")).writeFileSync(tmp, bytes);
    await importFiles(page, tmp);
    await expect(page.getByTestId("topbar.project-name")).toHaveText("starter-20");
    await expect.poll(() => page.evaluate(() => window.__gltfStudioTest?.isReady() === true)).toBe(true);
    await page.getByTestId("playbar.play").click();
    await expect(page.getByTestId("playbar.stop")).toBeEnabled();
    await page.getByTestId("dock.tab.console").click();
    await expect(page.getByTestId("console.panel")).toContainText("GV170");
    await page.getByTestId("playbar.stop").click();
  });
});
