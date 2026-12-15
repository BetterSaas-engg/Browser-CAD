/**
 * Turning a distance field into triangles, and triangles into what the viewport
 * draws.
 *
 * The one place the pure arithmetic of `field.ts` meets a kernel. Manifold's
 * `levelSet` walks a grid over the field's box and builds a surface wherever
 * the distance crosses zero — marching tetrahedra rather than marching cubes,
 * which is slower per cell and cannot produce the holes that marching cubes
 * occasionally does.
 *
 * Measured on a 40 mm ball: **69 ms and 27,000 triangles at 1 mm**, with a
 * volume error of 0.07%; 414 ms and 109,000 triangles at 0.5 mm, 0.02%. The
 * cost is roughly the cube of the detail, which is why the grid is bounded
 * rather than trusted.
 */
import { refuse } from "../refusal";
import { boxSize, padBox } from "./field";
import type { Box, Field } from "./field";
import { getManifold } from "./manifold";
import type { Manifold } from "manifold-3d";
import type { PartMesh } from "../mesh";

/**
 * How fine a grid is reasonable without being asked.
 *
 * One eightieth of the longest dimension, so a 100 mm figure is sampled at
 * 1.25 mm and a 20 mm knob at 0.4 mm — fine enough in both cases that no facet
 * is visible, and the cost scales with the part rather than with a constant
 * somebody chose for a different one (the lesson of D80).
 */
const DETAIL_FRACTION = 1 / 80;

/** Never finer than this without being asked; it is already past a nozzle. */
const DETAIL_FLOOR_MM = 0.25;

/**
 * The most grid cells a build may ask for.
 *
 * At roughly a microsecond a cell this is about twenty seconds — past the
 * patience of anyone dragging a slider, and well short of the build watchdog
 * (D70). A script asking for more is refused with a figure that would work,
 * rather than being allowed to hang the worker and have it killed.
 */
const MAX_CELLS = 20_000_000;

/** The detail a field gets when a script does not say. */
export function defaultDetail(bounds: Box): number {
  const longest = Math.max(...boxSize(bounds));
  return Math.max(DETAIL_FLOOR_MM, longest * DETAIL_FRACTION);
}

/** How many grid cells meshing this field at this detail would take. */
export function cellCount(bounds: Box, detail: number): number {
  const [x, y, z] = boxSize(bounds);
  return Math.ceil(x / detail) * Math.ceil(y / detail) * Math.ceil(z / detail);
}

/**
 * Mesh a field.
 *
 * Two things here are not obvious and both matter:
 *
 *  - **The sign is flipped.** Every published distance formula is negative
 *    inside, and `field.ts` follows them; Manifold's `levelSet` wants positive
 *    inside. The negation happens here, at the one point where the two meet,
 *    rather than being carried through every formula.
 *  - **The box is padded by one cell.** `levelSet` closes the surface off where
 *    the grid runs out, which produces a flat face — or, in its own words, an
 *    egg-crate — exactly where a shape touches the edge of its box. A field's
 *    bound is exact, so the surface *does* touch it, and a cell of slack is what
 *    keeps the shape round.
 */
export function meshField(field: Field, detail?: number): Manifold {
  const bounds = padBox(field.bounds, (detail ?? defaultDetail(field.bounds)) * 1.5);
  const edge = detail ?? defaultDetail(bounds);

  if (!(edge > 0) || !Number.isFinite(edge)) {
    refuse(`The detail must be a positive number of millimetres; got ${detail}.`);
  }

  const cells = cellCount(bounds, edge);
  if (cells > MAX_CELLS) {
    // The cost is the cube of the detail, so the figure that would work is the
    // cube root of how far over we are.
    const workable = edge * Math.cbrt(cells / MAX_CELLS);
    refuse(
      `Building this shape at ${Number(edge.toFixed(3))} mm detail would need ` +
        `${(cells / 1e6).toFixed(1)} million grid points, past the ${MAX_CELLS / 1e6} million limit. ` +
        `Try a detail of about ${Number(workable.toFixed(2))} mm, or a smaller shape.`,
    );
  }

  const { Manifold: ManifoldClass } = getManifold();
  const shape = ManifoldClass.levelSet(
    // Positive inside, which is the opposite of everything in field.ts.
    (point) => -field.distance(point[0], point[1], point[2]),
    { min: bounds.min, max: bounds.max },
    edge,
  );

  if (shape.isEmpty()) {
    shape.delete();
    refuse(
      "That shape came out empty — the field has no inside anywhere in its bounds. " +
        "A subtraction that removes everything does this.",
    );
  }
  return shape;
}

/**
 * A Manifold as the plain mesh the viewport consumes (D11).
 *
 * Normals are computed here rather than asked of Manifold. Its
 * `calculateNormals` puts them in the mesh's extra vertex properties, which
 * means unpicking an interleaved array; averaging the face normals at each
 * vertex is a dozen lines, needs no plumbing, and is the right answer for a
 * level-set surface, where every vertex really is on a smooth surface.
 *
 * `edges` is empty on purpose. A mesh has no edges in the sense the viewport
 * draws them — the creases of a BRep solid — and inventing some from the
 * triangles would draw a wireframe over a shape whose whole point is not having
 * one.
 */
export function manifoldToPartMesh(shape: Manifold): PartMesh {
  const mesh = shape.getMesh();
  const stride = mesh.numProp;
  const vertexCount = mesh.numVert;

  const vertices = new Float32Array(vertexCount * 3);
  for (let v = 0; v < vertexCount; v++) {
    vertices[v * 3] = mesh.vertProperties[v * stride];
    vertices[v * 3 + 1] = mesh.vertProperties[v * stride + 1];
    vertices[v * 3 + 2] = mesh.vertProperties[v * stride + 2];
  }

  const triangles = new Uint32Array(mesh.triVerts);
  return {
    vertices,
    triangles,
    normals: smoothNormals(vertices, triangles),
    edges: new Float32Array(),
  };
}

/**
 * Vertex normals, area-weighted by the triangles that share them.
 *
 * The cross product of two edges of a triangle is normal to it and proportional
 * to twice its area, so summing the raw cross products already weights each
 * face by how much of the surface it is — which is what makes a coarse patch
 * next to a fine one shade smoothly instead of showing a seam.
 */
export function smoothNormals(vertices: Float32Array, triangles: Uint32Array): Float32Array {
  const normals = new Float32Array(vertices.length);

  for (let t = 0; t < triangles.length; t += 3) {
    const a = triangles[t] * 3;
    const b = triangles[t + 1] * 3;
    const c = triangles[t + 2] * 3;

    const abx = vertices[b] - vertices[a];
    const aby = vertices[b + 1] - vertices[a + 1];
    const abz = vertices[b + 2] - vertices[a + 2];
    const acx = vertices[c] - vertices[a];
    const acy = vertices[c + 1] - vertices[a + 1];
    const acz = vertices[c + 2] - vertices[a + 2];

    const nx = aby * acz - abz * acy;
    const ny = abz * acx - abx * acz;
    const nz = abx * acy - aby * acx;

    for (const corner of [a, b, c]) {
      normals[corner] += nx;
      normals[corner + 1] += ny;
      normals[corner + 2] += nz;
    }
  }

  for (let v = 0; v < normals.length; v += 3) {
    const length = Math.hypot(normals[v], normals[v + 1], normals[v + 2]);
    if (length > 0) {
      normals[v] /= length;
      normals[v + 1] /= length;
      normals[v + 2] /= length;
    } else {
      // A vertex whose faces cancel out has no meaningful normal. Up is as good
      // an answer as any and keeps the array finite, which the viewport needs.
      normals[v + 2] = 1;
    }
  }
  return normals;
}

/**
 * A plain mesh as a Manifold, for mixing exact geometry with mesh geometry.
 *
 * Manifold insists on a watertight, consistently-wound mesh and throws
 * otherwise, which is the right behaviour and a useful check: a tessellation
 * that would not survive this would not have sliced either.
 */
export function partMeshToManifold(mesh: PartMesh): Manifold {
  const { Manifold: ManifoldClass, Mesh } = getManifold();
  const made = new Mesh({
    numProp: 3,
    vertProperties: new Float32Array(mesh.vertices),
    triVerts: new Uint32Array(mesh.triangles),
  });

  try {
    return new ManifoldClass(made.merge());
  } catch (error) {
    refuse(
      "That shape could not be turned into a mesh for the organic kernel: " +
        `${error instanceof Error ? error.message : error}. ` +
        "Its surface has to be closed and consistently wound.",
    );
  }
}
