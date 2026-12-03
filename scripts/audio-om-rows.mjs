// The draft audio Object Model rows Studio registers on every runtime it
// builds (see packages/editor-core/src/audio-object-model.ts, the ONE place
// they are defined). Scripts import the compiled module, so run `pnpm build`
// (tsc -b) first -- `pnpm check:ci` does.
import { existsSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";

const dist = fileURLToPath(new URL("../packages/editor-core/dist/audio-object-model.js", import.meta.url));
if (!existsSync(dist)) {
  throw new Error("packages/editor-core/dist is missing: run `pnpm build` (tsc -b) before the sample scripts.");
}
const { AUDIO_OBJECT_MODEL_ROWS } = await import(pathToFileURL(dist).href);

export const audioObjectModelRows = [...AUDIO_OBJECT_MODEL_ROWS];
