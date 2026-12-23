// Reads what the viewport really drew, on either backend. WebGPU canvases are
// read through a GPU copy: headless Chrome on some machines returns black from
// drawImage/toBlob on them even for a plain clear.
import type { ThreeRenderHost } from "../src/index.js";

type Internals = {
  canvas: HTMLCanvasElement;
  renderFrame(): void;
  started: { backend: string; renderer: { backend: { device: GPUDevice; context: GPUCanvasContext } } };
};

export interface Frame {
  width: number;
  height: number;
  /** RGBA, top row first. */
  data: Uint8ClampedArray;
}

export async function readFrame(host: ThreeRenderHost): Promise<Frame> {
  const internals = host as unknown as Internals;
  internals.renderFrame();
  const { canvas, started } = internals;
  const { width, height } = canvas;
  if (started.backend !== "webgpu") {
    const copy = document.createElement("canvas");
    copy.width = width;
    copy.height = height;
    const context = copy.getContext("2d")!;
    context.drawImage(canvas, 0, 0);
    return { width, height, data: context.getImageData(0, 0, width, height).data };
  }
  const { device, context } = started.renderer.backend;
  const texture = context.getCurrentTexture();
  const bytesPerRow = Math.ceil((width * 4) / 256) * 256;
  const buffer = device.createBuffer({ size: bytesPerRow * height, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
  const encoder = device.createCommandEncoder();
  encoder.copyTextureToBuffer({ texture }, { buffer, bytesPerRow }, [width, height]);
  device.queue.submit([encoder.finish()]);
  await buffer.mapAsync(GPUMapMode.READ);
  const source = new Uint8Array(buffer.getMappedRange());
  const [r, b] = texture.format.startsWith("bgra") ? [2, 0] : [0, 2];
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const from = y * bytesPerRow + x * 4;
      data.set([source[from + r], source[from + 1], source[from + b], 255], (y * width + x) * 4);
    }
  }
  buffer.destroy();
  return { width, height, data };
}

export function pixel(frame: Frame, u: number, v: number): [number, number, number] {
  const i = (Math.floor(v * frame.height) * frame.width + Math.floor(u * frame.width)) * 4;
  return [frame.data[i], frame.data[i + 1], frame.data[i + 2]];
}

/** Largest per-channel difference anywhere in the frame. */
export function maxDifference(a: Frame, b: Frame): number {
  let max = 0;
  for (let i = 0; i < a.data.length; i++) max = Math.max(max, Math.abs(a.data[i] - b.data[i]));
  return max;
}
