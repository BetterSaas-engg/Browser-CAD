/**
 * STL export. Like build.ts this is geometry only — no worker, no DOM — so the
 * exported bytes can be checked by Vitest in plain Node.
 */
import { shapeById } from "../shapes/shapeLibrary";
import type { ParamValues } from "../shapes/shapeLibrary";
import { buildDesignShape } from "./build";
import type { Design } from "../design";
import { manifoldToPartMesh } from "../organic/meshing";
import type { PartMesh } from "../mesh";

/**
 * Tessellation for export, twice as fine as the 0.01 mm / 0.1 rad used for
 * display.
 *
 * The display mesh only has to look round; these bytes are the part. At
 * 0.005 mm the facets sit 5 µm inside the true surface — about one eightieth of
 * a 0.4 mm nozzle, so slicing sees a smooth curve.
 *
 * This was 0.001 mm until a doubly-curved surface showed what that costs: a
 * 40 mm sphere came out at 201,198 triangles, 9.6 MB and 6.7 s, against 40,352
 * triangles, 1.9 MB and 0.5 s at 0.005 mm. Five times the chord error is still
 * far below anything printable; five times the triangles is not free. Singly
 * curved shapes barely notice either way, and flat-faced ones are exact
 * regardless. See D17, which revises D14.
 *
 * The angular limit binds on large-radius curves where the linear tolerance
 * alone would allow very coarse angular steps.
 */
export const STL_EXPORT_OPTIONS = {
  tolerance: 0.005,
  angularTolerance: 0.05,
  /**
   * Binary rather than ASCII: same geometry, roughly a fifth of the size, and
   * no float-formatting round trip through text.
   */
  binary: true,
} as const;

export interface StlExport {
  filename: string;
  bytes: ArrayBuffer;
}

/**
 * A shape as STL bytes, named after itself.
 *
 * Built from the exact kernel solid rather than the display mesh, so the export
 * does not inherit the viewport's coarser tolerance. Coordinates are the
 * kernel's own: millimetres, Z up, underside on z = 0 so it lands flat on the
 * bed. STL itself carries no unit or orientation metadata — millimetres is the
 * convention every slicer, Bambu Studio included, assumes.
 */
export async function shapeStl(shapeId: string, params: ParamValues): Promise<StlExport> {
  const shape = shapeById(shapeId);
  const blob = shape.build(params).blobSTL(STL_EXPORT_OPTIONS);
  return { filename: `${shape.filename(params)}.stl`, bytes: await blob.arrayBuffer() };
}

/**
 * A whole design as STL bytes, from either kernel.
 *
 * An exact part is tessellated by replicad at the tolerance above. A mesh part
 * already *is* triangles — it was meshed when it was built, at a detail chosen
 * then — so there is nothing to tessellate and the bytes are written straight
 * out. Re-meshing it would only lose material.
 *
 * Flat-named for now: a combined part has no single key dimension to name it
 * after the way one primitive does.
 */
export async function designStl(design: Design): Promise<StlExport> {
  const body = buildDesignShape(design);
  if (body.kind === "exact") {
    const blob = body.shape.blobSTL(STL_EXPORT_OPTIONS);
    return { filename: "design.stl", bytes: await blob.arrayBuffer() };
  }
  return { filename: "design.stl", bytes: binaryStl(manifoldToPartMesh(body.manifold)) };
}

/**
 * A plain mesh as binary STL.
 *
 * STL has no notion of shared vertices: every triangle carries its three
 * corners and a face normal, in 50 bytes. That makes it wasteful and makes this
 * function simple — there is no indexing to get wrong.
 *
 * Little-endian throughout, which the format requires and which is also what
 * every machine this will run on uses natively. Binary rather than ASCII for
 * the reason D14 gives: a fifth of the size and no float formatting round trip.
 */
export function binaryStl(mesh: PartMesh): ArrayBuffer {
  const triangleCount = mesh.triangles.length / 3;
  const bytes = new ArrayBuffer(84 + triangleCount * 50);
  const view = new DataView(bytes);

  // An 80-byte header, which the format ignores, then the count.
  view.setUint32(80, triangleCount, true);

  let at = 84;
  for (let t = 0; t < mesh.triangles.length; t += 3) {
    const a = mesh.triangles[t] * 3;
    const b = mesh.triangles[t + 1] * 3;
    const c = mesh.triangles[t + 2] * 3;

    // The face normal, from the winding. Slicers mostly trust the winding over
    // the stored normal, but a zero normal makes some of them complain.
    const abx = mesh.vertices[b] - mesh.vertices[a];
    const aby = mesh.vertices[b + 1] - mesh.vertices[a + 1];
    const abz = mesh.vertices[b + 2] - mesh.vertices[a + 2];
    const acx = mesh.vertices[c] - mesh.vertices[a];
    const acy = mesh.vertices[c + 1] - mesh.vertices[a + 1];
    const acz = mesh.vertices[c + 2] - mesh.vertices[a + 2];
    const nx = aby * acz - abz * acy;
    const ny = abz * acx - abx * acz;
    const nz = abx * acy - aby * acx;
    const length = Math.hypot(nx, ny, nz) || 1;

    view.setFloat32(at, nx / length, true);
    view.setFloat32(at + 4, ny / length, true);
    view.setFloat32(at + 8, nz / length, true);
    at += 12;

    for (const corner of [a, b, c]) {
      view.setFloat32(at, mesh.vertices[corner], true);
      view.setFloat32(at + 4, mesh.vertices[corner + 1], true);
      view.setFloat32(at + 8, mesh.vertices[corner + 2], true);
      at += 12;
    }

    // The per-triangle attribute count, which nothing uses.
    view.setUint16(at, 0, true);
    at += 2;
  }

  return bytes;
}
