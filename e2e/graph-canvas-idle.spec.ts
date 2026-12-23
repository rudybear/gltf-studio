import { test, expect, type Page } from "@playwright/test";

/**
 * specs/ux-graph-canvas.md UX-525: an idle Behavior graph canvas must not make the browser repaint
 * every frame. Asserted as "no running animation", not as a frame time, so it does not depend on the
 * machine: the "glTF 2026, unwrapped" starter (1149 flow edges) once ran one per flow edge.
 */

async function loadStarter(page: Page, key: string): Promise<void> {
  await page.goto("./");
  await page.getByTestId(`viewport.gallery.card.${key}.load`).click();
  await page.waitForFunction(() => window.__gltfStudioTest?.isReady() === true, null, { timeout: 30_000 });
  await expect(page.locator(".react-flow__edge.animated").first()).toBeAttached({ timeout: 60_000 });
}

/** Running animations inside the graph canvas, the flow-edge count, and the first flow edge's dash pattern. */
const canvasState = (page: Page) =>
  page.getByTestId("gcanvas.canvas").evaluate((canvas) => ({
    animations: canvas.getAnimations({ subtree: true }).filter((a) => a.playState === "running").length,
    flowEdges: canvas.querySelectorAll(".react-flow__edge.animated").length,
    dash: getComputedStyle(canvas.querySelector(".react-flow__edge.animated .react-flow__edge-path")!).strokeDasharray
  }));

test.describe("graph canvas idle cost (UX-525)", () => {
  test("a large graph keeps its flow edges dashed but runs no animation, in edit and play mode (UX-525)", async ({ page }) => {
    test.slow(); // ELK layout of 1553 graph nodes.
    await loadStarter(page, "unwrapped");
    await expect.poll(() => canvasState(page)).toMatchObject({ animations: 0, dash: "5px" });
    expect((await canvasState(page)).flowEdges).toBeGreaterThan(200);

    await page.getByTestId("playbar.play").click();
    await expect(page.getByTestId("locked-banner")).toHaveAttribute("data-play-state", "playing");
    await expect.poll(() => canvasState(page)).toMatchObject({ animations: 0, dash: "5px" });
  });

  test("a small graph still animates every flow edge (UX-525)", async ({ page }) => {
    await loadStarter(page, "champagne");
    await expect.poll(async () => {
      const { animations, flowEdges } = await canvasState(page);
      return flowEdges > 0 && animations === flowEdges;
    }).toBe(true);
  });
});
