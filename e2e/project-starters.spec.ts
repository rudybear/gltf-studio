import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test, expect, type Page } from "@playwright/test";
import { FIXTURE_GLB_PATH } from "./global-setup.js";

/**
 * specs/ux-shell.md UX-135: the starter projects stay reachable from the Projects dialog once a
 * project is open (the empty-state gallery, UX-120/UX-134, only shows with no document).
 */

const ARTIFACTS_DIR = join(dirname(fileURLToPath(import.meta.url)), "artifacts", "project-starters");
const KEYS = ["empty", "racer", "champagne", "gltf21", "unwrapped"];

async function importFixture(page: Page): Promise<void> {
  await page.setInputFiles('[data-testid="topbar.import-input"]', FIXTURE_GLB_PATH);
  await expect(page.getByTestId("topbar.project-name")).toHaveText("simple-scene");
}

const savedRows = (page: Page) => page.locator('li[data-testid^="project-manager.row."]');
const starterLoad = (page: Page, key: string) => page.getByTestId(`project-manager.starters.card.${key}.load`);

test.describe("starter projects in the Projects dialog (UX-135)", () => {
  test("after a reload with a project open, all five starters are listed with the gallery's own text, and Load opens one as a new project (UX-135)", async ({
    page
  }) => {
    await page.goto("./");
    const galleryText: string[] = [];
    for (const key of KEYS) {
      const card = page.getByTestId(`viewport.gallery.card.${key}`);
      galleryText.push((await card.locator("h4").textContent())!, (await card.locator("p").textContent())!);
    }
    await importFixture(page);
    await page.reload();
    await expect(page.getByTestId("topbar.project-name")).toHaveText("simple-scene");
    await expect(page.getByTestId("viewport.gallery")).toHaveCount(0);

    await page.getByTestId("topbar.projects").click();
    const rows = page.getByTestId("project-manager.starters").locator("li");
    await expect(rows).toHaveCount(KEYS.length);
    const dialogText: string[] = [];
    for (const key of KEYS) {
      const row = page.getByTestId(`project-manager.starters.card.${key}`);
      await expect(row.locator("svg")).toHaveCount(1);
      dialogText.push((await row.locator(".pm-row-name").textContent())!, (await row.locator(".pm-row-updated").textContent())!);
    }
    expect(dialogText).toEqual(galleryText);

    await starterLoad(page, "champagne").click();
    await expect(page.getByTestId("project-manager.dialog")).toHaveCount(0);
    await expect(page.getByTestId("topbar.project-name")).toHaveText("champagne");
    await expect.poll(() => page.evaluate(() => JSON.stringify(window.__gltfStudioDocumentTest?.getJson()).includes("Cork"))).toBe(true);

    // A new project, as from the gallery: the one that was open is still saved.
    await page.getByTestId("topbar.projects").click();
    await expect(savedRows(page)).toHaveCount(2);
    await expect(savedRows(page).filter({ hasText: "simple-scene" })).toHaveCount(1);
    await starterLoad(page, "empty").click();
    await expect(page.getByTestId("scene-tree.empty-scene")).toBeVisible();
  });

  for (const route of ["a starter", "another saved project"] as const) {
    test(`an edit not yet autosaved survives switching to ${route} (UX-135, UX-125)`, async ({ page }) => {
      await page.goto("./");
      await page.getByTestId("viewport.gallery.card.empty.load").click(); // the "other saved project"
      await expect(page.getByTestId("topbar.project-name")).toHaveText("Untitled");
      await importFixture(page);
      await page.getByTestId("scene-tree.row.1").click();
      await page.getByTestId("inspector.transform.position-x").fill("7");
      await expect(page.getByTestId("topbar.save-status")).toHaveText("Unsaved changes");

      await page.getByTestId("topbar.projects").click();
      if (route === "a starter") await starterLoad(page, "champagne").click();
      else await savedRows(page).filter({ hasText: "Untitled" }).getByRole("button", { name: "Open" }).click();
      await expect(page.getByTestId("topbar.project-name")).toHaveText(route === "a starter" ? "champagne" : "Untitled");

      await page.getByTestId("topbar.projects").click();
      await savedRows(page).filter({ hasText: "simple-scene" }).getByRole("button", { name: "Open" }).click();
      await expect(page.getByTestId("topbar.project-name")).toHaveText("simple-scene");
      // Either the 1.5s autosave already ran, or the journal offers the edit back; never silently dropped.
      const x = () =>
        page.evaluate(() => (window.__gltfStudioDocumentTest!.getJson() as { nodes: Array<{ translation?: number[] }> }).nodes[1]?.translation?.[0]);
      if ((await x()) !== 7) await page.getByTestId("recovery.recover").click();
      await expect.poll(x).toBe(7);
    });
  }

  test("Load is disabled while playing or paused (UX-135, UX-113)", async ({ page }) => {
    await page.goto("./");
    await page.getByTestId("viewport.gallery.card.champagne.load").click();
    await page.waitForFunction(() => window.__gltfStudioTest?.isReady() === true);
    await page.getByTestId("playbar.play").click();
    await expect(page.getByTestId("locked-banner")).toHaveAttribute("data-play-state", "playing");

    for (const next of ["playbar.pause", "playbar.stop"]) {
      await page.getByTestId("topbar.projects").click();
      for (const key of KEYS) await expect(starterLoad(page, key)).toBeDisabled();
      await page.getByTestId("project-manager.close-x").click();
      await page.getByTestId(next).click();
    }
    await page.getByTestId("topbar.projects").click();
    await expect(starterLoad(page, "racer")).toBeEnabled();
  });

  for (const [width, height] of [
    [1280, 720],
    [1920, 1080]
  ] as const) {
    test(`every starter can be scrolled to and clicked at ${width}x${height} (UX-135)`, async ({ page }) => {
      mkdirSync(ARTIFACTS_DIR, { recursive: true });
      await page.setViewportSize({ width, height });
      await page.goto("./");
      await importFixture(page);
      await page.getByTestId("topbar.projects").click();
      await expect(savedRows(page)).toHaveCount(1);
      await page.screenshot({ path: join(ARTIFACTS_DIR, `${width}-top.png`) });

      await savedRows(page).hover();
      await page.mouse.wheel(0, 3000);
      const last = starterLoad(page, "unwrapped");
      await expect(last).toBeInViewport({ ratio: 1 });
      await expect
        .poll(() =>
          last.evaluate((button) => {
            const r = button.getBoundingClientRect();
            return document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) === button;
          })
        )
        .toBe(true);
      await page.screenshot({ path: join(ARTIFACTS_DIR, `${width}-bottom.png`) });
    });
  }
});
