/**
 * Loading the mesh kernel in Node, for the tests.
 *
 * Reads the `.wasm` straight out of `node_modules` — there is no dev server to
 * fetch an emitted asset from. The sibling `loadManifold.ts` is the browser's
 * route; both end at `setManifold`.
 */
import { fileURLToPath } from "node:url";
import Module from "manifold-3d";
import { setManifold } from "./manifold";

export async function loadManifoldFromDisk(): Promise<void> {
  const wasm = fileURLToPath(new URL("../../node_modules/manifold-3d/manifold.wasm", import.meta.url));
  setManifold(await Module({ locateFile: () => wasm }));
}
