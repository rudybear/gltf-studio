import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test, expect, type Page } from "@playwright/test";
import { FIXTURE_GLB_PATH } from "./global-setup.js";

/**
 * specs/ux-viewport.md UX-316/UX-317: the backend chip, the splat stand-in
 * notice, and the message when nothing can be drawn. What each backend draws
 * is asserted on pixels in packages/engine-three/test/render-host.renderer.test.ts.
 */

const ARTIFACTS_DIR = join(dirname(fileURLToPath(import.meta.url)), "artifacts", "renderer-backend");

async function importFile(page: Page, file: Parameters<Page["setInputFiles"]>[1]): Promise<void> {
  await page.setInputFiles('[data-testid="topbar.import-input"]', file);
  await page.waitForFunction(() => window.__gltfStudioTest?.isReady() === true);
}

/** One Gaussian with a kernel no renderer here knows. */
function unknownKernelSplat(): { name: string; mimeType: string; buffer: Buffer } {
  const ext = "KHR_gaussian_splatting";
  const floats = new Float32Array([0, 0, 0, 0.5, 0.5, 0.5, 0, 0, 0, 1, 1, 0.3, 0.6, 0.9]);
  const view = (byteOffset: number, count: number) => ({ buffer: 0, byteOffset, byteLength: count * 4 });
  const accessor = (bufferView: number, type: string) => ({ bufferView, componentType: 5126, count: 1, type });
  const json = {
    asset: { version: "2.0" },
    extensionsUsed: [ext],
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ name: "Splat", mesh: 0 }],
    meshes: [
      {
        primitives: [
          {
            mode: 0,
            attributes: { POSITION: 0, [`${ext}:SCALE`]: 1, [`${ext}:ROTATION`]: 2, [`${ext}:OPACITY`]: 3, [`${ext}:SH_DEGREE_0_COEF_0`]: 4 },
            extensions: { [ext]: { kernel: "somethingElse", colorSpace: "srgb_rec709_display" } }
          }
        ]
      }
    ],
    buffers: [{ byteLength: floats.byteLength, uri: `data:application/octet-stream;base64,${Buffer.from(floats.buffer).toString("base64")}` }],
    bufferViews: [view(0, 3), view(12, 3), view(24, 4), view(40, 1), view(44, 3)],
    accessors: [
      { ...accessor(0, "VEC3"), min: [0, 0, 0], max: [0, 0, 0] },
      accessor(1, "VEC3"),
      accessor(2, "VEC4"),
      accessor(3, "SCALAR"),
      accessor(4, "VEC3")
    ]
  };
  return { name: "splat.gltf", mimeType: "model/gltf+json", buffer: Buffer.from(JSON.stringify(json)) };
}

test.describe("renderer backend (UX-316, UX-317)", () => {
  test("the toolbar says which backend draws the viewport, and ?renderer=webgl forces WebGL 2 (UX-316)", async ({ page }) => {
    await page.goto("./?renderer=webgl");
    await importFile(page, FIXTURE_GLB_PATH);
    const chip = page.getByTestId("viewport.renderer-backend");
    await expect(chip).toHaveText("WebGL 2");
    await expect(chip).toHaveAttribute("data-backend", "webgl");
    await expect(chip).toHaveAttribute("title", /Drawing with WebGL 2: ./);
  });

  test("a splat that can't be drawn is shown as points, and the chip, a toast and the Console say so (UX-317)", async ({ page }) => {
    await page.goto("./");
    await importFile(page, unknownKernelSplat());
    await expect(page.getByTestId("viewport.renderer-backend")).toContainText("splats as points");
    await expect(page.getByText("Some Gaussian splats can't be drawn")).toBeVisible();
    mkdirSync(ARTIFACTS_DIR, { recursive: true });
    await page.screenshot({ path: join(ARTIFACTS_DIR, "splats-as-points.png") });
    await page.getByTestId("dock.tab.console").click();
    await expect(page.getByText(/Gaussian splats shown as points: mesh 0: .*kernel/)).toBeVisible();
  });

  test("with no usable graphics API the viewport says so and the document still opens (UX-316)", async ({ page }) => {
    await page.addInitScript(() => {
      const original = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, type: string, ...rest: unknown[]) {
        return /^web/.test(type) ? null : (original as (...args: unknown[]) => unknown).call(this, type, ...rest);
      } as typeof original;
    });
    await page.goto("./");
    await importFile(page, FIXTURE_GLB_PATH);
    await expect(page.getByTestId("viewport.renderer-unavailable")).toContainText("can't be drawn");
    await expect(page.getByTestId("viewport.renderer-backend")).toHaveCount(0);
    mkdirSync(ARTIFACTS_DIR, { recursive: true });
    await page.screenshot({ path: join(ARTIFACTS_DIR, "unavailable.png") });
  });
});
