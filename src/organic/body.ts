/**
 * One part, backed by either kernel.
 *
 * The app now has two: OpenCascade, which holds exact surfaces and can fillet
 * and shell them, and Manifold, which holds triangles and can blend shapes into
 * each other. A script should not have to care which — `box(40,30,20)` and
 * `blob([...])` both produce something you can move, cut and export, and
 * needing two incompatible types for that would make every script that mixes
 * them an exercise in conversion.
 *
 * So a `Body` is either, and this module is the one place that knows the
 * difference. The rules:
 *
 *  - **Exact stays exact** while it can. Two exact bodies combine in
 *    OpenCascade, and the result still fillets.
 *  - **Mesh is infectious.** The moment a mesh is involved, the exact side is
 *    tessellated and the operation happens in Manifold. There is no way back:
 *    triangles do not become surfaces again.
 *  - **Operations that need exact geometry refuse on a mesh**, saying so. A
 *    fillet is defined on a surface, and faking one on a triangle soup would be
 *    a worse answer than "no".
 *
 * That last point is why this is a union and not an abstraction with a uniform
 * interface: the two kernels genuinely cannot do the same things, and hiding
 * that would mean inventing a bad fillet rather than explaining.
 */
import { isShape3D, measureVolume } from "replicad";
import type { Shape3D } from "replicad";
import type { Manifold } from "manifold-3d";
import { refuse } from "../refusal";
import { getManifold } from "./manifold";
import { manifoldToPartMesh, partMeshToManifold } from "./meshing";
import type { PartMesh } from "../mesh";
import type { Vec3 } from "./field";

export type Body =
  | { kind: "exact"; shape: Shape3D }
  | { kind: "mesh"; manifold: Manifold };

export const exactBody = (shape: Shape3D): Body => ({ kind: "exact", shape });
export const meshBody = (manifold: Manifold): Body => ({ kind: "mesh", manifold });

/**
 * How finely an exact shape is tessellated when a mesh forces the conversion.
 *
 * Four times finer than the display mesh (D80), because this is not a picture
 * of the part — it *becomes* the part, and everything downstream, the STL
 * included, inherits it. Still proportional, for the reason D80 gives: a fixed
 * figure is extravagant on something large and coarse on something small.
 */
const CONVERSION_FRACTION = 1 / 16000;
const CONVERSION_FLOOR_MM = 0.005;

/** The bounding box of either kind, as plain numbers. */
export function bodyBounds(body: Body): { min: Vec3; max: Vec3 } {
  if (body.kind === "exact") {
    const [min, max] = body.shape.boundingBox.bounds;
    return { min: [min[0], min[1], min[2]], max: [max[0], max[1], max[2]] };
  }
  const box = body.manifold.boundingBox();
  return {
    min: [box.min[0], box.min[1], box.min[2]],
    max: [box.max[0], box.max[1], box.max[2]],
  };
}

export function bodyVolume(body: Body): number {
  return body.kind === "exact" ? measureVolume(body.shape) : body.manifold.volume();
}

/** The longest dimension, which several tolerances are derived from. */
function longestDimension(body: Body): number {
  const { min, max } = bodyBounds(body);
  return Math.max(max[0] - min[0], max[1] - min[1], max[2] - min[2]);
}

/**
 * An exact shape as a Manifold.
 *
 * The one-way door. Everything after this is triangles, so the tolerance here
 * is the accuracy of the finished part — not of a preview of it.
 */
export function toMesh(body: Body): Manifold {
  if (body.kind === "mesh") return body.manifold;

  const tolerance = Math.max(CONVERSION_FLOOR_MM, longestDimension(body) * CONVERSION_FRACTION);
  const { vertices, triangles } = body.shape.mesh({ tolerance, angularTolerance: 0.05 });
  return partMeshToManifold({
    vertices: new Float32Array(vertices),
    triangles: new Uint32Array(triangles),
    normals: new Float32Array(),
    edges: new Float32Array(),
  });
}

/**
 * Combine two bodies.
 *
 * Both exact: OpenCascade, and the result can still be filleted. Otherwise both
 * become meshes and Manifold does it — in about a millisecond, against tens for
 * the exact kernel, which is the compensation for losing the exact surfaces.
 */
function combine(
  a: Body,
  b: Body,
  how: "add" | "cut" | "intersect",
  attempting: string,
): Body {
  if (a.kind === "exact" && b.kind === "exact") {
    const shape =
      how === "add"
        ? a.shape.clone().fuse(b.shape.clone())
        : how === "cut"
          ? a.shape.clone().cut(b.shape.clone())
          : a.shape.clone().intersect(b.shape.clone());
    if (!isShape3D(shape)) {
      refuse(`Could not ${attempting}: the result is not a solid.`);
    }
    return exactBody(shape);
  }

  /*
   * Manifold's objects are immutable: a boolean returns a new one and leaves
   * both operands intact — the opposite of replicad, which consumes them (D71).
   * So the operands are *not* freed here; they still belong to whichever
   * `Solid` wrapper holds them. Only the temporaries `toMesh` made out of exact
   * shapes are ours to free, and they must be, because Emscripten objects are
   * not garbage collected.
   */
  const left = toMesh(a);
  const right = toMesh(b);
  const leftIsTemporary = a.kind === "exact";
  const rightIsTemporary = b.kind === "exact";

  let result: Manifold;
  try {
    result =
      how === "add" ? left.add(right) : how === "cut" ? left.subtract(right) : left.intersect(right);
  } catch (error) {
    refuse(`Could not ${attempting}: ${error instanceof Error ? error.message : error}`);
  } finally {
    if (leftIsTemporary) left.delete();
    if (rightIsTemporary) right.delete();
  }

  if (result.isEmpty()) {
    result.delete();
    refuse(`Could not ${attempting}: nothing is left of the part.`);
  }
  return meshBody(result);
}

export const bodyAdd = (a: Body, b: Body): Body => combine(a, b, "add", "add two shapes");
export const bodyCut = (a: Body, b: Body): Body => combine(a, b, "cut", "cut one shape from another");
export const bodyIntersect = (a: Body, b: Body): Body =>
  combine(a, b, "intersect", "intersect two shapes");

export function bodyTranslate(body: Body, by: Vec3): Body {
  if (body.kind === "exact") {
    return exactBody(body.shape.clone().translate(by) as Shape3D);
  }
  return meshBody(body.manifold.translate(by));
}

/** Degrees about an axis, through a point. */
export function bodyRotate(body: Body, degrees: number, axis: Vec3, origin: Vec3): Body {
  if (body.kind === "exact") {
    return exactBody(body.shape.clone().rotate(degrees, origin, axis) as Shape3D);
  }
  // Manifold rotates about the origin only, and takes degrees per axis rather
  // than an axis and an angle — so an arbitrary axis has to be one of the three.
  const perAxis: Vec3 = [degrees * axis[0], degrees * axis[1], degrees * axis[2]];
  const moved = body.manifold.translate([-origin[0], -origin[1], -origin[2]]);
  const turned = moved.rotate(perAxis);
  moved.delete();
  const back = turned.translate(origin);
  turned.delete();
  return meshBody(back);
}

export function bodyMirror(body: Body, plane: "XY" | "YZ" | "XZ"): Body {
  if (body.kind === "exact") {
    return exactBody(body.shape.clone().mirror(plane) as Shape3D);
  }
  // Manifold takes the plane's normal; a plane named by the axes it spans has
  // its normal along the third.
  const normal: Vec3 = plane === "XY" ? [0, 0, 1] : plane === "YZ" ? [1, 0, 0] : [0, 1, 0];
  return meshBody(body.manifold.mirror(normal));
}

export function bodyScale(body: Body, factor: number): Body {
  if (body.kind === "exact") {
    return exactBody(body.shape.clone().scale(factor) as Shape3D);
  }
  return meshBody(body.manifold.scale(factor));
}

/**
 * What a fillet, chamfer or shell says when asked of a mesh.
 *
 * Not a limitation to apologise for: those operations are defined on surfaces,
 * and a blended shape has none to offer. The message says what to do instead,
 * because there usually is something — a blend *is* the organic answer to a
 * fillet, applied when the shapes are joined rather than afterwards.
 */
export function refuseOnMesh(body: Body, operation: string): void {
  if (body.kind === "mesh") {
    refuse(
      `${operation} needs exact geometry, and this shape is a mesh — anything built with ` +
        "blob(), or combined with something that was, is. Use a blend when the shapes are " +
        "joined instead: that is what rounds an organic join, and it cannot fail the way a " +
        "fillet can.",
    );
  }
}

/** Is this value one of ours? Used where a script hands something back. */
export function isBody(value: unknown): value is Body {
  if (typeof value !== "object" || value === null) return false;
  const kind = (value as { kind?: unknown }).kind;
  return kind === "exact" || kind === "mesh";
}

/** The display mesh for either kind, at a tolerance suited to the part. */
export function bodyDisplayMesh(body: Body, tessellate: (shape: Shape3D) => PartMesh): PartMesh {
  return body.kind === "exact" ? tessellate(body.shape) : manifoldToPartMesh(body.manifold);
}

/**
 * Drop a body so it sits on z = 0 and is centred on the origin in X and Y.
 *
 * The same rule as D83, for either kernel. Kept here rather than in `build.ts`
 * so that `build.ts` does not have to know which kind it is holding.
 */
export function seatBody(body: Body): Body {
  const { min, max } = bodyBounds(body);
  const by: Vec3 = [-(min[0] + max[0]) / 2, -(min[1] + max[1]) / 2, -min[2]];
  if (by[0] === 0 && by[1] === 0 && by[2] === 0) return body;
  return bodyTranslate(body, by);
}

/** Manifold's own opinion of a mesh, for the soundness checks. */
export function meshStatus(body: Body): string | null {
  if (body.kind === "exact") return null;
  const status = body.manifold.status();
  if (status !== "NoError") {
    return `the mesh kernel reports ${status}`;
  }
  // A mesh with no triangles is not a solid, whatever its status says.
  if (body.manifold.numTri() === 0) return "the mesh has no triangles";
  return null;
}

/** Free whatever this body holds. For a result that is being discarded. */
export function deleteBody(body: Body): void {
  if (body.kind === "mesh") body.manifold.delete();
}

/** The mesh kernel, for callers that need to know it is there. */
export const manifoldAvailable = (): boolean => {
  try {
    getManifold();
    return true;
  } catch {
    return false;
  }
};
