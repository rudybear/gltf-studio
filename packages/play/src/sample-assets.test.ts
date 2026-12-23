// PC-012: load-time validation (spec "Validation") means every starter-gallery asset must be
// spec-valid, or Play refuses it. Guards samples/*.glb against regressing to an old generator output
// (e.g. champagne.glb once shipped `events: []`, which the validator rejects).
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { getBufferBytes, parseContainer } from "@gltfi/gltf";
import { InteractivityRuntime, resolveGraph, validateExtension } from "@gltfi/runtime";
import { AUDIO_OBJECT_MODEL_ROWS } from "@gltf-studio/editor-core";

const samplesDir = resolve(dirname(fileURLToPath(import.meta.url)), "../../../samples");

function glbJson(name: string): { json: Record<string, unknown>; bin: Uint8Array | null } {
  // parseContainer reads GLBv2 and GLBv3 alike (gltf21-sample.glb is a GLBv3, GTF-080).
  const container = parseContainer(new Uint8Array(readFileSync(resolve(samplesDir, name))));
  expect(container.kind).toBe("glb");
  const bin = container.kind === "glb" ? (getBufferBytes(container, 0) ?? null) : null;
  return { json: container.json as Record<string, unknown>, bin };
}

describe("starter gallery assets are spec-valid KHR_interactivity (PC-012)", () => {
  for (const name of ["playground.glb", "r4-racer.glb", "champagne.glb", "gltf21-sample.glb", "unwrapped.glb"]) {
    it(`${name}: validateExtension accepts it, and the interpreter loads + starts it`, () => {
      const { json, bin } = glbJson(name);
      const ext = (json.extensions as { KHR_interactivity?: unknown } | undefined)?.KHR_interactivity;
      expect(ext).toBeDefined();
      const result = validateExtension(ext);
      expect(result.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
      expect(result.ok).toBe(true);
      if (name === "gltf21-sample.glb") {
        // GTF-080: the 2.1 starter really is a GLBv3 whose asset opts into 2.1 (core visible/emissiveStrength gating).
        const container = parseContainer(new Uint8Array(readFileSync(resolve(samplesDir, name))));
        expect(container.kind === "glb" && container.glbVersion).toBe(3);
        expect((json.asset as { minVersion?: string }).minVersion).toBe("2.1");
      }
      const graph = resolveGraph(json);
      const runtime = new InteractivityRuntime(graph, json, bin, { objectModelExtensions: [...AUDIO_OBJECT_MODEL_ROWS] });
      runtime.bindAdapter({ applyPointer: () => undefined });
      runtime.start();
      runtime.tick(1 / 60);
    });
  }
});
