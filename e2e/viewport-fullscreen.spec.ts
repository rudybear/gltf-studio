import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { PNG } from "pngjs";
import { test, expect, type Page } from "@playwright/test";
import { FIXTURE_GLB_PATH, FIXTURE_PLAY_GLB_PATH, FIXTURE_FRONT_CAMERA_POSE } from "./global-setup.js";

/**
 * specs/ux-viewport.md UX-315: the viewport-only fullscreen toggle. Headless
 * Chromium implements the Fullscreen API for a real (user-activated) click;
 * its "screen" is the emulated page viewport, so "fills the screen" is
 * asserted against `window.innerWidth/innerHeight`. Esc is handled by browser
 * chrome, which synthetic key events never reach, so the browser-initiated
 * exit path is driven through `document.exitFullscreen()` instead.
 */

const ARTIFACTS_DIR = join(dirname(fileURLToPath(import.meta.url)), "artifacts", "viewport-fullscreen");

async function importAndPose(page: Page, path: string, name: string): Promise<void> {
  await page.goto("./");
  await page.setInputFiles('[data-testid="topbar.import-input"]', path);
  await expect(page.getByTestId("topbar.project-name")).toHaveText(name);
  await page.waitForFunction(() => window.__gltfStudioTest?.isReady() === true);
  await page.evaluate((pose) => window.__gltfStudioTest!.setCameraPose(pose), FIXTURE_FRONT_CAMERA_POSE);
}

const fullscreenId = (page: Page): Promise<string | null> => page.evaluate(() => document.fullscreenElement?.id ?? null);

/** CSS box and drawing-buffer size of the render canvas. */
const canvasSize = (page: Page) =>
  page.locator("#viewport-mount canvas").evaluate((c: HTMLCanvasElement) => ({
    cssWidth: c.clientWidth,
    cssHeight: c.clientHeight,
    width: c.width,
    height: c.height
  }));

const windowSize = (page: Page) => page.evaluate(() => ({ width: window.innerWidth, height: window.innerHeight }));

/**
 * Width/height of the reddish "Widget" triangle as drawn on screen. Its world
 * shape is fixed, so this only stays put if the camera aspect follows the
 * canvas (a stale aspect stretches it by the change in the canvas's own aspect).
 */
async function widgetShape(page: Page): Promise<number> {
  const png = PNG.sync.read(await page.getByTestId("viewport.mount").screenshot());
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (let y = 0; y < png.height; y++) {
    for (let x = 0; x < png.width; x++) {
      const i = (png.width * y + x) << 2;
      const [r, g, b] = [png.data[i], png.data[i + 1], png.data[i + 2]];
      if (r > 55 && r > g * 1.15 && r > b * 1.15) {
        minX = Math.min(minX, x);
        maxX = Math.max(maxX, x);
        minY = Math.min(minY, y);
        maxY = Math.max(maxY, y);
      }
    }
  }
  return (maxX - minX) / (maxY - minY);
}

/** Real clicks: an off-centre point on "Widget" selects it, a corner clears — proves pick coordinates match what is drawn at the current size. */
async function expectPickingWorks(page: Page): Promise<void> {
  const box = (await page.getByTestId("viewport.mount").boundingBox())!;
  await page.mouse.click(box.x + 4, box.y + box.height / 2);
  await expect(page.getByTestId("viewport.selection-label")).toHaveCount(0);
  // Below the centre (world y≈-0.4 at this pose, inside the triangle): a vertical offset that scales with the canvas, so a stale rect would miss.
  await page.mouse.click(box.x + box.width / 2, box.y + box.height * 0.66);
  await expect(page.getByTestId("viewport.selection-label")).toHaveText("Widget");
}

test.describe("viewport fullscreen (UX-315)", () => {
  test("the toggle fills the screen with the viewport alone, the render surface follows, picking works, and toggling back restores the layout (UX-315)", async ({
    page
  }) => {
    mkdirSync(ARTIFACTS_DIR, { recursive: true });
    await importAndPose(page, FIXTURE_GLB_PATH, "simple-scene");
    const toggle = page.getByTestId("viewport.fullscreen-toggle");
    const viewport = page.getByTestId("viewport.panel");
    await expect(toggle).toHaveAttribute("aria-pressed", "false");
    await expect(toggle).toHaveAttribute("title", "Fullscreen viewport");
    const boxBefore = (await viewport.boundingBox())!;
    const canvasBefore = await canvasSize(page);
    const shapeBefore = await widgetShape(page);

    await toggle.click();
    await expect.poll(() => fullscreenId(page)).toBe("viewport");
    await expect(toggle).toHaveAttribute("aria-pressed", "true");
    await expect(toggle).toHaveAttribute("title", "Exit fullscreen viewport (Esc)");

    const screen = await windowSize(page);
    expect(await viewport.boundingBox()).toEqual({ x: 0, y: 0, ...screen });
    const dpr = await page.evaluate(() => Math.min(window.devicePixelRatio, 2));
    await expect.poll(() => canvasSize(page)).toEqual({
      cssWidth: screen.width,
      cssHeight: screen.height,
      width: screen.width * dpr,
      height: screen.height * dpr
    });
    expect(screen.width).toBeGreaterThan(canvasBefore.cssWidth);
    expect(screen.height).toBeGreaterThan(canvasBefore.cssHeight);
    await expect.poll(async () => Math.abs((await widgetShape(page)) - shapeBefore)).toBeLessThan(0.05);

    await expectPickingWorks(page);
    await page.screenshot({ path: join(ARTIFACTS_DIR, "edit.png") });

    await toggle.click();
    await expect.poll(() => fullscreenId(page)).toBeNull();
    await expect(toggle).toHaveAttribute("aria-pressed", "false");
    await expect.poll(() => canvasSize(page)).toEqual(canvasBefore);
    expect(await viewport.boundingBox()).toEqual(boxBefore);
    await expectPickingWorks(page);
  });

  test("works while playing: the live-variables overlay stays visible, clicks reach the graph, and a browser-initiated exit updates the button (UX-315)", async ({
    page
  }) => {
    mkdirSync(ARTIFACTS_DIR, { recursive: true });
    await importAndPose(page, FIXTURE_PLAY_GLB_PATH, "play-scene");
    await page.getByTestId("playbar.play").click();
    await expect(page.getByTestId("viewport.play-overlay")).toBeVisible();

    const toggle = page.getByTestId("viewport.fullscreen-toggle");
    await toggle.click();
    await expect.poll(() => fullscreenId(page)).toBe("viewport");
    await expect(page.getByTestId("viewport.play-overlay")).toBeInViewport();
    const screen = await windowSize(page);
    await expect.poll(async () => (await canvasSize(page)).cssHeight).toBe(screen.height);

    const counter = page.getByTestId("viewport.play-overlay.variable.counter").locator(".val");
    await page.mouse.click(screen.width / 2, screen.height / 2);
    await expect.poll(async () => Number(await counter.textContent())).toBeGreaterThanOrEqual(100);
    await page.screenshot({ path: join(ARTIFACTS_DIR, "play.png") });

    await page.evaluate(() => document.exitFullscreen());
    await expect(toggle).toHaveAttribute("aria-pressed", "false");
    await expect(page.getByTestId("playbar.stop")).toBeVisible();
    await page.getByTestId("playbar.stop").click();
    await expect(page.getByTestId("viewport.play-overlay")).toHaveCount(0);
  });

  test("no toggle in the empty-project state (UX-315)", async ({ page }) => {
    await page.goto("./");
    await expect(page.getByTestId("viewport.empty-state")).toBeVisible();
    await expect(page.getByTestId("viewport.fullscreen-toggle")).toHaveCount(0);
  });

  test("no toggle when the browser disallows fullscreen (UX-315)", async ({ page }) => {
    await page.addInitScript(() => {
      Object.defineProperty(Document.prototype, "fullscreenEnabled", { get: () => false });
    });
    await importAndPose(page, FIXTURE_GLB_PATH, "simple-scene");
    await expect(page.getByTestId("viewport.camera-frame")).toBeVisible();
    await expect(page.getByTestId("viewport.fullscreen-toggle")).toHaveCount(0);
  });
});
