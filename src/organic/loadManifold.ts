/**
 * Loading the mesh kernel in a browser. Imported by the worker only.
 *
 * The `.wasm` is a bundled asset, so Vite emits it next to the app and this
 * fetches it from our own origin — the same arrangement as the OpenCascade
 * build and the fonts. Nothing is fetched from a CDN, and the app still works
 * offline.
 *
 * Node cannot fetch an emitted asset URL, so the tests use the sibling
 * `loadManifold.node.ts`. Both hand the instance to `setManifold`, so the two
 * routes cannot end up with different kernels.
 */
import Module from "manifold-3d";
import wasmUrl from "manifold-3d/manifold.wasm?url";
import { setManifold } from "./manifold";

export async function loadManifold(): Promise<void> {
  setManifold(await Module({ locateFile: () => wasmUrl }));
}
