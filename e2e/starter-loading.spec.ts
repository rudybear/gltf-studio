import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test, expect, type Page } from "@playwright/test";
import { FIXTURE_GLB_PATH } from "./global-setup.js";

/** specs/ux-shell.md UX-138: a starter load shows as busy, happens once however often it is clicked, and fails cleanly. */

const ARTIFACTS_DIR = join(dirname(fileURLToPath(import.meta.url)), "artifacts", "starter-loading");

/** Holds the champagne asset's response until released. */
async function holdChampagne(page: Page): Promise<() => void> {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  await page.route("**/champagne.glb", async (route) => {
    await gate;
    await route.continue();
  });
  return release;
}

const savedRows = (page: Page) => page.locator('li[data-testid^="project-manager.row."]');

/** Two clicks in one task -- faster than any re-render could disable the button. */
const clickTwice = (page: Page, testId: string) =>
  page.getByTestId(testId).evaluate((button: HTMLButtonElement) => {
    button.click();
    button.click();
  });

test.describe("starter loading (UX-138)", () => {
  for (const surface of ["viewport.gallery", "project-manager.starters"] as const) {
    test(`clicking Load twice in ${surface} before the asset arrives creates one project (UX-138)`, async ({ page }) => {
      mkdirSync(ARTIFACTS_DIR, { recursive: true });
      await page.goto("./");
      const inDialog = surface === "project-manager.starters";
      if (inDialog) {
        await page.setInputFiles('[data-testid="topbar.import-input"]', FIXTURE_GLB_PATH);
        await expect(page.getByTestId("topbar.project-name")).toHaveText("simple-scene");
        await page.getByTestId("topbar.projects").click();
      }
      const release = await holdChampagne(page);
      const load = page.getByTestId(`${surface}.card.champagne.load`);

      await clickTwice(page, `${surface}.card.champagne.load`);
      await expect(load).toHaveText("Loading…");
      await expect(load).toBeDisabled();
      await expect(page.getByTestId(`${surface}.card.racer.load`)).toBeDisabled();
      await expect(page.getByTestId(`${surface}.card.racer.load`)).toHaveText("Load");
      await load.scrollIntoViewIfNeeded();
      await page.screenshot({ path: join(ARTIFACTS_DIR, `${surface}.png`) });

      release();
      await expect(page.getByTestId("topbar.project-name")).toHaveText("champagne");
      await page.getByTestId("topbar.projects").click();
      await expect(savedRows(page).filter({ hasText: "champagne" })).toHaveCount(1);
      await expect(savedRows(page)).toHaveCount(inDialog ? 2 : 1);
    });
  }

  for (const failure of ["offline", "404"] as const) {
    test(`a failed fetch (${failure}) shows the error toast and Load works afterwards (UX-138)`, async ({ page }) => {
      await page.goto("./");
      await page.route("**/champagne.glb", (route) => (failure === "offline" ? route.abort("internetdisconnected") : route.fulfill({ status: 404 })));
      const load = page.getByTestId("viewport.gallery.card.champagne.load");

      await load.click();
      await expect(page.getByTestId("toast")).toContainText('Couldn\'t load "Champagne"');
      await expect(load).toHaveText("Load");
      await expect(load).toBeEnabled();
      await expect(page.getByTestId("topbar.project-name")).toHaveText("Untitled Project");

      await page.unroute("**/champagne.glb");
      await load.click();
      await expect(page.getByTestId("topbar.project-name")).toHaveText("champagne");
    });
  }
});
