/**
 * The mesh kernel, held the way replicad holds its own.
 *
 * `manifold-3d` is a second geometry kernel: triangles rather than exact
 * surfaces, and guaranteed-manifold booleans that take about a millisecond
 * where OpenCascade's take tens. It is here for the shapes the exact kernel
 * cannot make — anything whose surfaces blend into each other rather than
 * meeting at an edge (D85).
 *
 * The arrangement mirrors replicad's `setOC` / `getOC` exactly, and for the
 * same reason: the WebAssembly is loaded differently in a browser (a bundled
 * asset URL) and in Node (a path on disk), so whoever loads it hands the
 * instance over and everything downstream asks for it here. One place to get it
 * wrong instead of twenty.
 *
 * Apache-2.0, no transitive dependencies, pure WebAssembly — so nothing here is
 * exposed to Windows Application Control.
 */
import type { ManifoldToplevel } from "manifold-3d";

let instance: ManifoldToplevel | null = null;

/**
 * Hand over a loaded instance.
 *
 * `setup()` is Manifold's own initialisation and has to run exactly once before
 * anything else; doing it here rather than leaving it to each loader means it
 * cannot be forgotten in one of them.
 */
export function setManifold(loaded: ManifoldToplevel): void {
  loaded.setup();
  instance = loaded;
}

/** Whether the mesh kernel is available yet. */
export function isManifoldLoaded(): boolean {
  return instance !== null;
}

/**
 * The mesh kernel.
 *
 * Throws rather than returning null: every caller needs it, and a null check at
 * each of them would be twenty ways to produce a worse message than this one.
 */
export function getManifold(): ManifoldToplevel {
  if (instance === null) {
    throw new Error(
      "The mesh kernel has not been loaded. Something must call setManifold() before " +
        "any organic shape is built.",
    );
  }
  return instance;
}
