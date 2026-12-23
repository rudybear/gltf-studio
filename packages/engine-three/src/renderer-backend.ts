/// <reference types="@webgpu/types" />
// Picks and starts the GPU backend of the viewport's one renderer, three.js's
// `WebGPURenderer` (docs/adr/0007-webgpu-renderer-webgl2-fallback.md, RH-040):
// WebGPU when a real adapter is available, otherwise the same renderer on its
// WebGL 2 backend. The adapter/device and the WebGL context are obtained here
// rather than by three.js because of three behaviours seen with three 0.188:
//  - three asks for an adapter once; in a freshly started Chrome the first
//    `requestAdapter()` can resolve to null and the next one succeed, which
//    would silently cost that session WebGPU;
//  - three accepts a software WebGPU adapter even where WebGL is
//    hardware-accelerated;
//  - three creates its WebGL context without antialiasing whenever the output
//    needs a colour conversion, and never with `preserveDrawingBuffer`.
import { WebGPURenderer } from "three/webgpu";
import type { RendererBackend, RendererPreference } from "./renderer-types.js";

const RETRY_DELAYS_MS = [0, 50, 150];
/** A driver that never answers must not leave the viewport black: give up and use WebGL. */
const WEBGPU_START_TIMEOUT_MS = 5000;

export interface StartedRenderer {
  renderer: WebGPURenderer;
  backend: RendererBackend;
  /** The canvas `renderer` draws to: the one passed in, or a replacement if that one was already claimed by a failed WebGPU start. */
  canvas: HTMLCanvasElement;
  /** Why WebGPU is not in use; null on WebGPU. */
  fallbackReason: string | null;
  dispose(): void;
}

class WebGpuUnavailable extends Error {}

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new WebGpuUnavailable(message)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

async function requestDeviceOnce(gpu: GPU): Promise<GPUDevice> {
  const adapter = await gpu.requestAdapter();
  if (!adapter) throw new Error("no WebGPU adapter is available");
  if (adapter.info?.isFallbackAdapter) throw new WebGpuUnavailable("only a software WebGPU adapter is available");
  return adapter.requestDevice({
    // `chromium-*` are experimental features that only exist behind browser flags.
    requiredFeatures: [...adapter.features].filter((name) => !name.startsWith("chromium-")) as GPUFeatureName[],
    // The defaults (128 MiB storage binding) are too small for large splat sets.
    requiredLimits: {
      maxBufferSize: adapter.limits.maxBufferSize,
      maxStorageBufferBindingSize: adapter.limits.maxStorageBufferBindingSize
    }
  });
}

/** Retries adapter and device together: right after a null adapter Chrome can hand out one whose requestDevice() fails with "A valid external Instance reference no longer exists". */
async function requestDevice(): Promise<GPUDevice> {
  if (!navigator.gpu) {
    throw new WebGpuUnavailable(isSecureContext ? "this browser has no WebGPU" : "WebGPU needs a secure (https or localhost) page");
  }
  let failure: unknown;
  for (const delay of RETRY_DELAYS_MS) {
    if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));
    try {
      return await requestDeviceOnce(navigator.gpu);
    } catch (error) {
      if (error instanceof WebGpuUnavailable) throw error; // asking again cannot help.
      failure = error;
    }
  }
  throw failure;
}

async function startWebGpu(canvas: HTMLCanvasElement, claimCanvas: () => void): Promise<StartedRenderer> {
  // If the timeout wins, a device that arrives late must not stay allocated.
  let abandoned = false;
  const pendingDevice = requestDevice().then((device) => {
    if (abandoned) device.destroy();
    return device;
  });
  const device = await withTimeout(pendingDevice, WEBGPU_START_TIMEOUT_MS, "the WebGPU driver did not respond").catch((error: unknown) => {
    abandoned = true;
    throw error;
  });
  try {
    claimCanvas();
    if (!canvas.getContext("webgpu")) throw new Error("the canvas has no WebGPU context");
    const renderer = new WebGPURenderer({ canvas, device, antialias: true });
    await renderer.init();
    return {
      renderer,
      backend: "webgpu",
      canvas,
      fallbackReason: null,
      // three only destroys devices it created itself.
      dispose: () => void renderer.dispose().finally(() => device.destroy())
    };
  } catch (error) {
    device.destroy();
    throw error;
  }
}

async function startWebGl(canvas: HTMLCanvasElement, fallbackReason: string): Promise<StartedRenderer> {
  const context = canvas.getContext("webgl2", { antialias: true, alpha: true, depth: true, stencil: false, preserveDrawingBuffer: true });
  if (!context) throw new Error(`Neither WebGPU (${fallbackReason}) nor WebGL 2 is available in this browser`);
  const renderer = new WebGPURenderer({ canvas, context, forceWebGL: true, antialias: true });
  await renderer.init();
  return { renderer, backend: "webgl", canvas, fallbackReason, dispose: () => void renderer.dispose() };
}

/** RH-040/RH-041. Rejects only when neither backend can start. */
export async function startRenderer(canvas: HTMLCanvasElement, preference: RendererPreference, webglReason = "WebGL was requested"): Promise<StartedRenderer> {
  if (preference === "webgl") return startWebGl(canvas, webglReason);
  let canvasClaimed = false;
  try {
    return await startWebGpu(canvas, () => {
      canvasClaimed = true;
    });
  } catch (error) {
    // A canvas keeps its first context type for life, so one that WebGPU touched cannot be reused.
    return startWebGl(canvasClaimed ? document.createElement("canvas") : canvas, messageOf(error));
  }
}
