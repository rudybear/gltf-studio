# 7. Render with WebGPURenderer, falling back to its own WebGL 2 backend

Status: active

## Context

The viewport drew with three 0.180's `WebGLRenderer`. Drawing `KHR_gaussian_splatting` as real splats
needs three >= 0.188, whose splat object is a node material that only `WebGPURenderer` can draw; the
classic renderer shows such meshes as points. WebGPU is missing on many machines (CI runners, older
browsers, blocked drivers), so the editor must keep working without it.

This replaces the DECISION note in `specs/render-host.md` that chose `WebGLRenderer` for v1.

## Decision

**One renderer class, `WebGPURenderer`, with two backends: WebGPU, else its built-in WebGL 2 backend.**

- **Why not keep `WebGLRenderer` as the fallback?** It needs WebGL 2 too, so it reaches no extra
  machine. It cannot draw splats, and it has separate material code, so every document would have two
  ways to look. With the built-in backend, splats draw on the fallback as well.
- **We choose the backend, not three.** `renderer-backend.ts` requests the adapter and device itself
  and hands three the device. three's own fallback hides the reason, cannot be tested, and leaves a
  canvas claimed by WebGPU unusable for WebGL. The first `requestAdapter()` of a browser session can
  return null although the second succeeds, and the adapter after that can already be stale so that
  `requestDevice()` fails (both seen in Chrome 159), so the pair is retried. A software WebGPU adapter is
  refused: hardware WebGL is the better choice there.
- **Blend in display space.** `WebGPURenderer` normally blends in linear light and converts at the
  end. `WebGLRenderer` blended after sRGB encoding, so every transparent surface would have changed.
  `srgb_rec709_display` splats also require display-space blending. We use three's
  `DirectRenderPipeline`, which encodes in each material. Transmission reads the framebuffer and
  needs it linear, so a frame with a visible transmissive material uses the normal path, as does a
  scene whose only splats are `lin_rec709_display`.
- **Splat colour space.** three ignores the extension's `colorSpace`. Colours of
  `srgb_rec709_display` splats are decoded before output encoding, so they reach the screen as
  stored and PBR materials in the same scene are untouched.
- **Splats three rejects** (unknown kernel, splats mixed with triangles in one mesh) are drawn as points
  with the specification's fallback colour, and reported to the user.
- **Points are instanced quads.** three draws point primitives one device pixel wide on both backends
  (WebGPU has no point size, and the WebGL 2 shaders set `gl_PointSize = 1.0`), a quarter of the area
  `WebGLRenderer` gave them at a pixel ratio of 2. `sized-points.ts` draws them with three's
  `PointsNodeMaterial` on instanced quads, which is how three sizes points. The loaded `THREE.Points`
  stays in the scene for picking and bounds. Points with morph targets keep the point primitive.
- **The background is a clear colour, not `scene.background`.** `DirectRenderPipeline` draws a background
  colour as a full-screen shaded sphere. On software WebGL (4 CPU threads) that raised the GPU process
  from about 43 % to 117 % of a CPU core with an empty viewport and from 96 % to 136 % with a small
  document, and starved the rest of the page on small machines.
- **A lost device or context** is replaced by a WebGL 2 renderer on a new canvas.

## Consequences

- Without WebGPU and WebGL 2 nothing is drawn; the viewport says so and the rest of the editor works.
- CI has no WebGPU, so its suites test the WebGL 2 backend. `GLTF_STUDIO_WEBGPU=1 pnpm --filter
  @gltf-studio/engine-three run test:browser` runs the same suite on local WebGPU hardware.
- A scene with both a visible transmissive material and transparency or sRGB splats blends in linear light.
- `gaussian-splats.ts` resets two private fields of three's splat object after a device loss; check
  them when upgrading three.
