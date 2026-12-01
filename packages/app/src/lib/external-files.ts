// Session-level store of the files that travelled WITH an imported document
// (the `.gltf`/`.glb` plus the siblings the user selected/dropped) and the
// byte resolver the render host uses for glTF 2.1 `files[].uri` external
// assets (specs/gltf-2-1.md GTF-006). Like the audio-clip folder grant
// (UX-117 / DOC-030) these are ephemeral: never persisted, so a reopened
// project shows its external assets as honestly "unresolved" until the files
// are selected again or a folder is granted.
import type { DirectoryHandleLike } from "@gltf-studio/storage";
import { lookupFile, type PackFileLike, type PackFileMap } from "./pack-gltf.js";
import { resolveReferencedClipBytes } from "./audio-file-resolve.js";

export type ExternalFileMap = PackFileMap;

/** Resolves one `files[].uri` to bytes: selected sibling files first, then http(s), then a granted folder; `null` = unresolved. */
export async function resolveExternalFile(
  uri: string,
  files: ExternalFileMap | undefined,
  dirHandle: DirectoryHandleLike | undefined
): Promise<ArrayBuffer | null> {
  const selected: PackFileLike | undefined = files ? lookupFile(files, uri) : undefined;
  if (selected) return selected.arrayBuffer();
  return resolveReferencedClipBytes(uri, dirHandle);
}

/** GTF-052: resolved/unresolved for a `files[]` entry's uri without reading the bytes eagerly for http(s)/folder cases. */
export async function isExternalFileResolvable(
  uri: string,
  files: ExternalFileMap | undefined,
  dirHandle: DirectoryHandleLike | undefined
): Promise<boolean> {
  return (await resolveExternalFile(uri, files, dirHandle)) !== null;
}
