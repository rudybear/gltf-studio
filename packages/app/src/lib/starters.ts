import { useAppStore } from "../store/app-store.js";
import { buildEmptySceneGlb } from "./empty-scene.js";

/**
 * specs/ux-shell.md UX-120 (supersedes UX-119): the empty-project state's
 * starter-experience gallery, and (UX-135) the project manager's "Starter
 * projects" section -- one list, one loader. `key` drives the `viewport.gallery.card.<key>`
 * family of testids (UX-110's "part" chainable with a repeated, semantic
 * sub-part -- the same pattern PlayOverlay.tsx's
 * `viewport.play-overlay.variable.${key}` already uses). `file` names the
 * static asset (`samples/<file>`, copied into public/ by copy-sample.mjs)
 * a FETCHED card's Load button retrieves; the Empty scene card has none --
 * it builds its starter document entirely in-memory (`buildEmptySceneGlb`),
 * no fetch involved.
 */
export interface SampleDescriptor {
  key: "empty" | "racer" | "champagne" | "gltf21" | "unwrapped";
  label: string;
  /** Static asset under `samples/` to fetch and import. Omitted for the Empty scene card, which never fetches. */
  file?: string;
  description: string;
}

export const SAMPLE_GALLERY: readonly SampleDescriptor[] = [
  {
    key: "empty",
    label: "Empty scene",
    description: "Start from scratch; use + Add to build."
  },
  {
    key: "racer",
    label: "R4 Racer",
    file: "r4-racer.glb",
    description: "A complete racing game authored as TypeScript, compiled into the asset; click the pads to steer."
  },
  {
    key: "champagne",
    label: "Champagne",
    file: "champagne.glb",
    description: "Pop the cork -- click it in Play mode. Then open its brain in the graph and script tabs."
  },
  {
    // GTF-080 (specs/gltf-2-1.md): a GLBv3 / glTF 2.1 asset - core visible + emissiveStrength driven by a graph,
    // a bounding volume and unique IDs. UX adopted from the existing card pattern, pending owner UX review.
    key: "gltf21",
    label: "glTF 2.1 sample",
    file: "gltf21-sample.glb",
    description: "A glTF 2.1 (GLBv3) scene: click the green sphere in Play mode to hide the pulsing cube; core visible, emissiveStrength, a bounding volume and unique IDs."
  },
  {
    // UX-134: vendored, built outside this repo (samples/README.md) - a seven-scene interactive story.
    key: "unwrapped",
    label: "glTF 2026, unwrapped",
    file: "unwrapped.glb",
    description: "A holiday story of the glTF year: press Play, click the gold markers; the star on the tree goes to the next scene."
  }
];

// specs/ux-shell.md UX-120 (supersedes UX-119, itself supersedes UX-114):
// the empty-project state's starter-experience gallery -- three cards. R4
// Racer and Champagne each fetch their own committed sample asset
// (samples/r4-racer.glb, samples/champagne.glb) as a static file this
// app's own build already serves (packages/app/scripts/copy-sample.mjs
// copies both into public/ at predev/prebuild, same mechanism as
// gltfi-runtime-lib.mjs); Empty scene builds a minimal document in-memory
// instead (`buildEmptySceneGlb`, no fetch -- samples/playground.glb, the
// card it replaces, is retired from the shipped app entirely and now
// lives on only as a test fixture, see e2e/golden-path.spec.ts). Either
// way the resulting bytes import exactly the way a manually-picked file
// would, via the top bar's Import control's own `importGlb`.
// `import.meta.env.BASE_URL` (not a hardcoded "/") so the fetch path also
// works once deployed under a GitHub Pages project-site
// subpath.
/** Resolves `false` when the call was ignored because another starter is already loading. */
export async function loadStarter(sample: SampleDescriptor): Promise<boolean> {
  const { importGlb, pushToast, loadingStarter } = useAppStore.getState();
  // UX-138: one at a time, claimed before the first await, so a second click cannot create a second project.
  if (loadingStarter !== null) return false;
  useAppStore.setState({ loadingStarter: sample.key });
  try {
    const bytes = sample.file ? await fetchSampleBytes(sample.file) : buildEmptySceneGlb();
    await importGlb({ name: sample.file ?? "Untitled.glb", bytes });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    pushToast(`Couldn't load "${sample.label}": ${message}`);
  } finally {
    useAppStore.setState({ loadingStarter: null });
  }
  return true;
}

async function fetchSampleBytes(file: string): Promise<Uint8Array> {
  const response = await fetch(`${import.meta.env.BASE_URL}${file}`);
  if (!response.ok) throw new Error(`fetch failed: ${response.status}`);
  return new Uint8Array(await response.arrayBuffer());
}
