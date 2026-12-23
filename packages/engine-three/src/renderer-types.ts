/** Which GPU API the viewport draws with (RH-040). */
export type RendererBackend = "webgpu" | "webgl";

/** `"auto"`: WebGPU, falling back to WebGL 2. `"webgl"`: never try WebGPU (RH-041). */
export type RendererPreference = "auto" | "webgl";

export interface RendererStatus {
  state: "starting" | "ready" | "unavailable";
  /** null until `state` is `"ready"`. */
  backend: RendererBackend | null;
  /** Why WebGPU is not in use, or why nothing can be drawn; null otherwise. */
  reason: string | null;
}

/** RH-044: how the loaded document's `KHR_gaussian_splatting` primitives are shown. */
export interface SplatReport {
  /** Gaussians drawn as real splats. */
  splats: number;
  /** One entry per mesh that is drawn as plain points instead, with the reason. */
  shownAsPoints: Array<{ meshIndex: number; reason: string }>;
}
