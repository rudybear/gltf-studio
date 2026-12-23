import { test, expect, type Page } from "@playwright/test";
import { FIXTURE_GLB_PATH } from "./global-setup.js";

/** specs/ux-shell.md UX-136: no stale play session -- the open document cannot be replaced while playing or paused. */

const LOCKED = "Document locked while playing — Stop to edit.";

const savedRows = (page: Page) => page.locator('li[data-testid^="project-manager.row."]');
const name = (page: Page) => page.getByTestId("topbar.project-name");

/** Two saved projects, champagne open. */
async function setUp(page: Page): Promise<void> {
  await page.goto("./");
  await page.setInputFiles('[data-testid="topbar.import-input"]', FIXTURE_GLB_PATH);
  await expect(name(page)).toHaveText("simple-scene");
  await page.getByTestId("topbar.projects").click();
  await page.getByTestId("project-manager.starters.card.champagne.load").click();
  await expect(name(page)).toHaveText("champagne");
  await page.waitForFunction(() => window.__gltfStudioTest?.isReady() === true);
}

async function play(page: Page): Promise<void> {
  await page.getByTestId("playbar.play").click();
  await expect(page.getByTestId("locked-banner")).toHaveAttribute("data-play-state", "playing");
}

test.describe("document replacement while playing (UX-136)", () => {
  test("Projects actions are disabled while playing and paused, with the lock message (UX-136)", async ({ page }) => {
    await setUp(page);
    await play(page);

    for (const next of ["playbar.pause", "playbar.stop"]) {
      await page.getByTestId("topbar.projects").click();
      await expect(page.getByTestId("project-manager.locked-note")).toHaveText(LOCKED);
      await expect(page.getByTestId("project-manager.new")).toBeDisabled();
      await expect(savedRows(page)).toHaveCount(2);
      for (const row of await savedRows(page).all()) await expect(row.getByRole("button", { name: "Open" })).toBeDisabled();
      await expect(savedRows(page).filter({ hasText: "champagne" }).getByRole("button", { name: "Delete" })).toBeDisabled();
      await expect(savedRows(page).filter({ hasText: "simple-scene" }).getByRole("button", { name: "Delete" })).toBeEnabled();
      await expect(page.getByTestId("project-manager.starters.card.racer.load")).toBeDisabled();
      await page.getByTestId("project-manager.close-x").click();
      await page.getByTestId(next).click();
    }
  });

  test("Import (button, file input, drop) is refused while playing and the session is untouched; after Stop, replacing leaves nothing of it (UX-136)", async ({
    page
  }) => {
    await setUp(page);
    await play(page);
    const toast = page.getByTestId("toast").filter({ hasText: LOCKED });

    let pickerOpened = false;
    page.on("filechooser", () => (pickerOpened = true));
    await page.evaluate(() => delete (window as { showOpenFilePicker?: unknown }).showOpenFilePicker);
    await page.getByTestId("topbar.import").click();
    await expect(toast.first()).toBeVisible();
    expect(pickerOpened).toBe(false);

    await page.setInputFiles('[data-testid="topbar.import-input"]', FIXTURE_GLB_PATH);
    for (const target of ["#app", '[data-testid="topbar.import"]']) {
      const dataTransfer = await page.evaluateHandle(() => {
        const transfer = new DataTransfer();
        transfer.items.add(new File(["x"], "dropped.glb"));
        return transfer;
      });
      await page.dispatchEvent(target, "drop", { dataTransfer });
    }
    await expect(name(page)).toHaveText("champagne");
    await expect(page.getByTestId("viewport.play-overlay")).toBeVisible();
    await page.getByTestId("topbar.projects").click();
    await expect(savedRows(page)).toHaveCount(2);
    await page.getByTestId("project-manager.close-x").click();

    await page.getByTestId("playbar.stop").click();
    await page.getByTestId("topbar.projects").click();
    await savedRows(page).filter({ hasText: "simple-scene" }).getByRole("button", { name: "Open" }).click();
    await expect(name(page)).toHaveText("simple-scene");
    await expect(page.getByTestId("locked-banner")).toHaveCount(0);
    await expect(page.getByTestId("viewport.play-overlay")).toHaveCount(0);
    await expect(page.getByTestId("playbar.play")).toBeEnabled();
    await expect(page.getByTestId("playbar.stop")).toBeDisabled();
  });

  test("a Copilot 'Try in play' preview is stopped, not carried over, when the document is replaced (UX-136)", async ({ page }) => {
    await page.goto("./");
    await page.setInputFiles('[data-testid="topbar.import-input"]', FIXTURE_GLB_PATH);
    await page.getByTestId("right-panel.tab.copilot").click();
    await page.getByTestId("copilot.composer.input").fill("add 1 cube");
    await page.getByTestId("copilot.composer.send").click();
    await page.locator('.copilot-proposal-card [data-testid$=".try-in-play"]').click();
    await expect(page.getByTestId("viewport.preview-strip")).toBeVisible();

    await page.getByTestId("topbar.projects").click();
    await page.getByTestId("project-manager.starters.card.champagne.load").click();
    await expect(name(page)).toHaveText("champagne");
    await expect(page.getByTestId("viewport.preview-strip")).toHaveCount(0);
  });
});
