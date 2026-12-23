import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test, expect, type Page } from "@playwright/test";

/**
 * specs/ux-shell.md UX-134: the "glTF 2026, unwrapped" starter (samples/unwrapped.glb,
 * vendored - see samples/README.md). Node indices below are that asset's own: the first
 * scene's tree star is node 3 (its pickable meshes 6, 7, 8).
 */

const ARTIFACTS_DIR = join(dirname(fileURLToPath(import.meta.url)), "artifacts", "unwrapped");
const FIRST_STAR_NODES = [3, 6, 7, 8];

/** Screen position of the first pickable point of any of `nodes`, found the way a player would see it: by scanning the canvas with the play-mode pick. */
async function locate(page: Page, nodes: number[]): Promise<{ x: number; y: number } | null> {
  const box = (await page.getByTestId("viewport.mount").boundingBox())!;
  const ndc = await page.evaluate((wanted) => {
    const hits: Array<[number, number]> = [];
    for (let y = -0.94; y <= 0.94; y += 0.022) {
      for (let x = -0.96; x <= 0.96; x += 0.014) {
        const hit = window.__gltfStudioTest!.pick(x, y);
        if (hit && wanted.includes(hit.nodeIndex)) hits.push([x, y]);
      }
    }
    return hits[Math.floor(hits.length / 2)] ?? null;
  }, nodes);
  return ndc && { x: box.x + ((ndc[0] + 1) / 2) * box.width, y: box.y + ((1 - ndc[1]) / 2) * box.height };
}

test.describe("starter: glTF 2026, unwrapped (UX-134)", () => {
  test("the gallery card loads the story, Play starts cleanly, and clicking the star goes to the next scene (UX-134)", async ({ page }) => {
    test.slow(); // a 7.8 MB asset with a 1553-node graph.
    mkdirSync(ARTIFACTS_DIR, { recursive: true });
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("console", (m) => {
      if (m.type() === "error") errors.push(m.text());
    });

    await page.goto("./");
    const card = page.getByTestId("viewport.gallery.card.unwrapped");
    await expect(card).toContainText("glTF 2026, unwrapped");
    await card.scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(ARTIFACTS_DIR, "gallery.png") });
    await page.getByTestId("viewport.gallery.card.unwrapped.load").click();
    await expect(page.getByTestId("topbar.project-name")).toHaveText("unwrapped", { timeout: 20_000 });
    await page.waitForFunction(() => window.__gltfStudioTest?.isReady() === true, null, { timeout: 30_000 });

    await page.getByTestId("playbar.play").click();
    await expect(page.getByTestId("locked-banner")).toHaveAttribute("data-play-state", "playing");
    await expect(page.getByTestId("viewport.play-blocked")).toHaveCount(0);
    const scene = page.getByTestId("viewport.play-overlay.variable.scene").locator(".val");
    await expect(scene).toHaveText("0");

    // The stage scales up on start, so the star's screen position settles shortly after Play.
    await page.waitForTimeout(2000);
    await page.screenshot({ path: join(ARTIFACTS_DIR, "playing.png") });
    const star = await locate(page, FIRST_STAR_NODES);
    expect(star, "the first scene's star must be pickable on screen").not.toBeNull();
    await page.mouse.click(star!.x, star!.y);
    await expect(scene).toHaveText("1", { timeout: 10_000 });
    await page.waitForTimeout(2000); // let the slide finish before the screenshot.
    await page.screenshot({ path: join(ARTIFACTS_DIR, "scene2.png") });
    expect(errors).toEqual([]);
  });

  /** At this window size the gallery is taller than the viewport; every Load control must still be reachable by a user's scroll. */
  test("every starter card's Load control can be scrolled to (UX-134)", async ({ page }) => {
    await page.goto("./");
    const gallery = page.getByTestId("viewport.gallery");
    await expect(gallery).toBeVisible();
    await gallery.hover();
    for (const [key, delta] of [
      ["empty", -2000],
      ["unwrapped", 2000]
    ] as const) {
      await page.mouse.wheel(0, delta);
      await expect(page.getByTestId(`viewport.gallery.card.${key}.load`)).toBeInViewport({ ratio: 1 });
      // Not merely in the window: not hidden behind the viewport's clip or the bottom dock.
      await expect
        .poll(() =>
          page.getByTestId(`viewport.gallery.card.${key}.load`).evaluate((button) => {
            const r = button.getBoundingClientRect();
            return document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) === button;
          })
        )
        .toBe(true);
    }
  });
});
