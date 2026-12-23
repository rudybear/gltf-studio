/// <reference types="@vitest/browser/providers/playwright" />
// Browser-mode config for engine-three's contract suite: real WebGL/DOM via
// Playwright + headless Chromium, kept entirely separate from the repo
// root's node-environment `vitest.config.ts` (which only globs
// packages/*/src/**/*.test.ts — this package's tests live under test/, not
// src/, and are run via the `test:browser` script instead of the plain
// `vitest run`). Chromium is launched via the `chrome` channel (using the
// system Google Chrome install) rather than downloading Playwright's own
// bundled Chromium — matches this repo's CI, where a system Chrome is
// already present on GitHub-hosted runners (see .github/workflows/ci.yml).
import { defineConfig } from "vitest/config";

const useSystemChrome = process.env.GLTF_STUDIO_PLAYWRIGHT_CHANNEL !== "0";

// GLTF_STUDIO_WEBGPU=1: hardware WebGPU instead of software WebGL (local machines with a GPU; CI has none).
const useWebGpu = process.env.GLTF_STUDIO_WEBGPU === "1";
const gpuArgs = useWebGpu
  ? ["--enable-unsafe-webgpu", "--enable-features=Vulkan", "--disable-vulkan-surface", "--use-angle=gl-egl"]
  : ["--use-gl=angle", "--use-angle=swiftshader"];

export default defineConfig({
  define: { __GLTF_STUDIO_WEBGPU__: JSON.stringify(useWebGpu) },
  // GTF-005: the 2.1 tests import the repo-level samples/gltf-2.1 fixtures (outside this package root).
  server: { fs: { allow: ["../.."] } },
  assetsInclude: ["**/*.glb"],
  test: {
    // Browser-mode files otherwise run concurrently in sibling iframes of ONE page; the contract suite's real-pointer
    // gizmo drag (RH-003) is sensitive to that, so files run one after another.
    fileParallelism: false,
    include: ["test/**/*.test.ts"],
    browser: {
      enabled: true,
      provider: "playwright",
      name: "chromium",
      headless: true,
      providerOptions: {
        launch: {
          ...(useSystemChrome ? { channel: "chrome" } : {}),
          args: ["--no-sandbox", "--disable-gpu-sandbox", ...gpuArgs, "--ignore-gpu-blocklist"]
        }
      }
    }
  }
});
