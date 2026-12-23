// KHR_gaussian_splatting (RH-043/RH-044) on top of three's own
// GLTFGaussianSplatLoaderExtension + GaussianSplat, which draw on both
// backends of WebGPURenderer (GPU sort on WebGPU, CPU sort on WebGL 2). This
// file adds what three 0.188 leaves out: the extension's `colorSpace`, a
// points stand-in for primitives three refuses, instancing of one splat mesh
// by several nodes, and re-initialization on a replacement renderer.
import * as THREE from "three";
import { Fn, sRGBTransferEOTF, vec4 } from "three/tsl";
import type { Node } from "three/webgpu";
import type { GLTFLoaderPlugin, GLTFParser } from "three/addons/loaders/GLTFLoader.js";
import { GLTFGaussianSplatLoaderExtension } from "three/addons/loaders/GLTFGaussianSplatLoaderExtension.js";
import { GaussianSplat } from "three/addons/objects/GaussianSplat.js";
import type { SplatReport } from "./renderer-types.js";

const EXTENSION = "KHR_gaussian_splatting";
/** Zeroth-order spherical-harmonic constant (the extension's own fallback-colour formula). */
const SH_C0 = 0.282095;

type PrimitiveJson = { mode?: number; attributes: Record<string, number>; extensions?: { [EXTENSION]?: { colorSpace?: string } } };

export function isGaussianSplat(object: THREE.Object3D): object is GaussianSplat {
  return (object as { isGaussianSplat?: boolean }).isGaussianSplat === true;
}

/**
 * A splat's stored colours are values IN `colorSpace`; three uses them as
 * linear working-space colours. For `srgb_rec709_display` they are decoded
 * here, so the renderer's output encoding turns them back into exactly the
 * stored values. The viewport blends after that encoding (RH-042), i.e. in the
 * splats' own space, as the extension requires.
 */
function applyColorSpace(splat: GaussianSplat, colorSpace: string | undefined): void {
  if (colorSpace === "lin_rec709_display") return;
  const stored = splat.material.colorNode as Node<"vec4">;
  splat.material.colorNode = Fn(() => {
    const color = stored.toVar();
    return vec4(sRGBTransferEOTF(color.rgb) as Node<"vec3">, color.a);
  })();
}

function prepareSplat(splat: GaussianSplat, colorSpace: string | undefined): GaussianSplat {
  applyColorSpace(splat, colorSpace);
  // GLTFLoader clones the mesh when several nodes use it; the inherited
  // Mesh.clone() calls the constructor without its required geometry.
  splat.clone = function clone(this: GaussianSplat): GaussianSplat {
    const copy = prepareSplat(new GaussianSplat(this.splatGeometry), colorSpace);
    THREE.Object3D.prototype.copy.call(copy, this, false);
    return copy;
  } as typeof splat.clone;
  return splat;
}

function forEachSplat(root: THREE.Object3D, visit: (splat: GaussianSplat) => void): void {
  root.traverse((object) => {
    if (isGaussianSplat(object)) visit(object);
  });
}

/** Colours a points stand-in from SH degree 0 when the file has no COLOR_0 (the extension's "Fallback Behavior"). */
function colorStandIn(root: THREE.Object3D, primitives: PrimitiveJson[]): void {
  const points: THREE.Points[] = [];
  root.traverse((object) => {
    if ((object as THREE.Points).isPoints) points.push(object as THREE.Points);
  });
  const splatPrimitives = primitives.filter((p) => p.mode === 0);
  points.forEach((object, i) => {
    const colorSpace = splatPrimitives[i]?.extensions?.[EXTENSION]?.colorSpace;
    const sh0 = object.geometry.getAttribute(`${EXTENSION}:SH_DEGREE_0_COEF_0`.toLowerCase());
    if (object.geometry.getAttribute("color") || !sh0) return;
    const opacity = object.geometry.getAttribute(`${EXTENSION}:OPACITY`.toLowerCase());
    const colors = new Float32Array(sh0.count * 4);
    const color = new THREE.Color();
    for (let k = 0; k < sh0.count; k++) {
      const channel = (v: number): number => THREE.MathUtils.clamp(v * SH_C0 + 0.5, 0, 1);
      color.setRGB(channel(sh0.getX(k)), channel(sh0.getY(k)), channel(sh0.getZ(k)));
      if (colorSpace !== "lin_rec709_display") color.convertSRGBToLinear();
      colors.set([color.r, color.g, color.b, opacity ? opacity.getX(k) : 1], k * 4);
    }
    object.geometry.setAttribute("color", new THREE.BufferAttribute(colors, 4));
    const material = (object.material as THREE.PointsMaterial).clone();
    material.vertexColors = true;
    object.material = material;
  });
}

/** GLTFLoader plugin factory. `report` is filled in while the document loads. */
export function gaussianSplatPlugin(report: SplatReport) {
  return (parser: GLTFParser): GLTFLoaderPlugin => {
    const inner = new GLTFGaussianSplatLoaderExtension(parser) as unknown as { loadMesh(index: number): Promise<THREE.Group | THREE.Mesh> | null };
    return {
      name: EXTENSION,
      loadMesh(meshIndex: number): Promise<THREE.Group | THREE.Mesh> | null {
        const primitives = (parser.json as { meshes: Array<{ primitives: PrimitiveJson[] }> }).meshes[meshIndex].primitives;
        if (!primitives.some((p) => p.extensions?.[EXTENSION])) return null;
        const load = async (): Promise<THREE.Group | THREE.Mesh> => {
          const root = (await inner.loadMesh(meshIndex))!;
          forEachSplat(root, (splat) => {
            const extension = splat.userData.gltfExtensions?.[EXTENSION] as { colorSpace?: string } | undefined;
            prepareSplat(splat, extension?.colorSpace);
            report.splats += splat.splatGeometry.getAttribute("position").count;
          });
          return root;
        };
        return load().catch(async (error: unknown) => {
          // A splat mesh three cannot draw must not fail the whole document.
          const message = error instanceof Error ? error.message : String(error);
          report.shownAsPoints.push({ meshIndex, reason: message.replace(/^THREE\.\w+: /, "") });
          const standIn = await (parser as unknown as { loadMesh(index: number): Promise<THREE.Group | THREE.Mesh> }).loadMesh(meshIndex);
          colorStandIn(standIn, primitives);
          return standIn;
        });
      }
    };
  };
}

/** True when every splat under `root` blends in linear light, which needs the linear render path (RH-042). */
export function hasOnlyLinearSplats(root: THREE.Object3D): boolean {
  let linear = 0;
  let encoded = 0;
  forEachSplat(root, (splat) => {
    const extension = splat.userData.gltfExtensions?.[EXTENSION] as { colorSpace?: string } | undefined;
    if (extension?.colorSpace === "lin_rec709_display") linear++;
    else encoded++;
  });
  return linear > 0 && encoded === 0;
}

/**
 * After a renderer swap (RH-045) the draw order computed on the old GPU device
 * is gone. three only re-sorts when the view turns, and has no public way to
 * ask for it, hence the private flags.
 */
export function resetSplatsForNewRenderer(root: THREE.Object3D): void {
  forEachSplat(root, (splat) => {
    const internals = splat as unknown as { _sortInitialized: boolean; _sphericalHarmonicsInitialized: boolean };
    internals._sortInitialized = false;
    internals._sphericalHarmonicsInitialized = false;
  });
}
