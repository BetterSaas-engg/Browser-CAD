/**
 * Making an imported mesh printable, and saying what was wrong with it.
 *
 * Meshes from elsewhere are rarely clean. An STL has no shared vertices at all —
 * a cube arrives as 36 independent corners with 8 distinct positions among them
 * — and files found on the internet routinely carry zero-area triangles,
 * duplicated faces, inconsistently wound neighbours, or an entire surface turned
 * inside out. A slicer meeting any of those either refuses the file or quietly
 * prints something wrong.
 *
 * Every step here is reported rather than performed silently. "Repaired" with
 * no detail is not a useful thing to tell someone about a part they are about to
 * spend four hours printing: the interesting cases are the ones where the
 * repair could not finish, and those have to be visible.
 *
 * Pure arithmetic — no kernel, no DOM — so all of it is testable in Node.
 */
import type { PartMesh } from "../mesh";
import { smoothNormals } from "../organic/meshing";

export interface RepairReport {
  /** Triangles in the file, before anything was done. */
  sourceTriangles: number;
  /** Distinct corner positions the file contained, before welding. */
  sourceVertices: number;
  /** Corners after welding coincident positions together. */
  weldedVertices: number;
  /** Triangles dropped for having no area. */
  degenerateRemoved: number;
  /** Triangles dropped for being a repeat of one already kept. */
  duplicateRemoved: number;
  /** Triangles turned round to agree with their neighbours. */
  reorientedTriangles: number;
  /** True if the whole surface was inside out and was turned. */
  turnedInsideOut: boolean;
  /** Edges with only one triangle on them: the mesh has holes. */
  boundaryEdges: number;
  /** Edges with three or more triangles on them: the surface branches. */
  nonManifoldEdges: number;
  /** Triangles that survived. */
  triangles: number;
  /**
   * Whether the result is a closed surface with no branching — the question a
   * slicer actually asks. A mesh can be repaired of everything repairable and
   * still not be this, if it had holes to begin with.
   */
  watertight: boolean;
}

export interface Repaired {
  mesh: PartMesh;
  report: RepairReport;
}

/** An undirected edge, as a key. Smaller index first, so direction drops out. */
const edgeKey = (a: number, b: number): number => (a < b ? a * 2 ** 26 + b : b * 2 ** 26 + a);

/**
 * How far apart two corners can be and still be the same corner.
 *
 * Relative to the part, because the error being corrected is float32 rounding
 * and that scales with magnitude: an STL stores coordinates as float32, so a
 * corner near 300 mm is only accurate to about 3 × 10⁻⁵ mm, and two triangles
 * that computed "the same" corner independently can disagree by that much.
 *
 * One part in a million of the bounding-box diagonal: 0.0003 mm on a 300 mm
 * shoe, which is a thousand times finer than anything a 0.4 mm nozzle resolves
 * and comfortably coarser than the noise it exists to absorb.
 */
const WELD_FRACTION = 1e-6;
const WELD_FLOOR_MM = 1e-7;

/**
 * Weld coincident corners into a single indexed vertex list.
 *
 * Grid hashing. Each corner is assigned a cell; candidates are looked for in
 * that cell and in the seven cells adjacent in whichever direction the corner
 * sits within its own cell. Eight lookups covers everything within half a cell
 * exactly — a corner in the upper half of its cell can only have a partner in
 * its own cell or the next one up — which is why this is not the 27-cell search
 * the naive version of the idea needs.
 *
 * Welding chains: if a is within tolerance of b and b of c, all three merge even
 * when a and c are not. That is the accepted behaviour for every mesh tool and
 * the alternative — refusing to merge anything ambiguous — leaves holes.
 */
function weld(positions: Float64Array): { vertices: Float32Array; indices: Uint32Array } {
  const count = positions.length / 3;

  let min = [Infinity, Infinity, Infinity];
  let max = [-Infinity, -Infinity, -Infinity];
  for (let v = 0; v < count; v++) {
    for (let axis = 0; axis < 3; axis++) {
      const value = positions[v * 3 + axis];
      if (value < min[axis]) min[axis] = value;
      if (value > max[axis]) max[axis] = value;
    }
  }
  const diagonal = Math.hypot(max[0] - min[0], max[1] - min[1], max[2] - min[2]) || 1;
  const cell = Math.max(WELD_FLOOR_MM, diagonal * WELD_FRACTION);

  /** Cell coordinates to the index of the vertex that claimed that cell. */
  const grid = new Map<string, number[]>();
  const unique: number[] = [];
  const indices = new Uint32Array(count);

  for (let v = 0; v < count; v++) {
    const x = positions[v * 3];
    const y = positions[v * 3 + 1];
    const z = positions[v * 3 + 2];
    const cx = Math.floor(x / cell);
    const cy = Math.floor(y / cell);
    const cz = Math.floor(z / cell);
    // Which way to look: towards whichever face of the cell this corner is
    // nearest.
    const dx = x / cell - cx > 0.5 ? 1 : -1;
    const dy = y / cell - cy > 0.5 ? 1 : -1;
    const dz = z / cell - cz > 0.5 ? 1 : -1;

    let found = -1;
    search: for (const ox of [0, dx]) {
      for (const oy of [0, dy]) {
        for (const oz of [0, dz]) {
          const bucket = grid.get(`${cx + ox},${cy + oy},${cz + oz}`);
          if (!bucket) continue;
          for (const candidate of bucket) {
            if (
              Math.abs(unique[candidate * 3] - x) <= cell &&
              Math.abs(unique[candidate * 3 + 1] - y) <= cell &&
              Math.abs(unique[candidate * 3 + 2] - z) <= cell
            ) {
              found = candidate;
              break search;
            }
          }
        }
      }
    }

    if (found === -1) {
      found = unique.length / 3;
      unique.push(x, y, z);
      const key = `${cx},${cy},${cz}`;
      const bucket = grid.get(key);
      if (bucket) bucket.push(found);
      else grid.set(key, [found]);
    }
    indices[v] = found;
  }

  return { vertices: new Float32Array(unique), indices };
}

/** How many distinct corner positions the file held, before any welding. */
function distinctPositions(positions: Float64Array): number {
  const seen = new Set<string>();
  for (let v = 0; v + 2 < positions.length; v += 3) {
    seen.add(`${positions[v]},${positions[v + 1]},${positions[v + 2]}`);
  }
  return seen.size;
}

/** Twice the area of a triangle, as a vector. Zero length means no area. */
function doubleArea(vertices: Float32Array, a: number, b: number, c: number): number {
  const abx = vertices[b * 3] - vertices[a * 3];
  const aby = vertices[b * 3 + 1] - vertices[a * 3 + 1];
  const abz = vertices[b * 3 + 2] - vertices[a * 3 + 2];
  const acx = vertices[c * 3] - vertices[a * 3];
  const acy = vertices[c * 3 + 1] - vertices[a * 3 + 1];
  const acz = vertices[c * 3 + 2] - vertices[a * 3 + 2];
  return Math.hypot(
    aby * acz - abz * acy,
    abz * acx - abx * acz,
    abx * acy - aby * acx,
  );
}

/**
 * Six times the signed volume the surface encloses.
 *
 * Positive when the triangles face outwards. The sign is the only way to tell a
 * solid from the same solid turned inside out: both are perfectly consistent
 * surfaces, and only one of them is a part.
 */
function sixVolume(vertices: Float32Array, triangles: Uint32Array): number {
  let total = 0;
  for (let t = 0; t < triangles.length; t += 3) {
    const a = triangles[t] * 3;
    const b = triangles[t + 1] * 3;
    const c = triangles[t + 2] * 3;
    total +=
      vertices[a] * (vertices[b + 1] * vertices[c + 2] - vertices[b + 2] * vertices[c + 1]) -
      vertices[a + 1] * (vertices[b] * vertices[c + 2] - vertices[b + 2] * vertices[c]) +
      vertices[a + 2] * (vertices[b] * vertices[c + 1] - vertices[b + 1] * vertices[c]);
  }
  return total;
}

/**
 * Make neighbouring triangles agree about which side is outside.
 *
 * Two triangles sharing an edge agree when they traverse that edge in *opposite*
 * directions — that is what a consistently wound surface means. So this walks
 * the surface from each unvisited triangle, and any neighbour found traversing a
 * shared edge the same way is turned round.
 *
 * Breadth-first rather than recursive: a 200,000-triangle mesh is 200,000 deep
 * in the worst case, and the stack is not that big.
 */
function orient(triangles: Uint32Array): number {
  const count = triangles.length / 3;
  /** Undirected edge to the triangles on it. */
  const byEdge = new Map<number, number[]>();
  for (let t = 0; t < count; t++) {
    for (let e = 0; e < 3; e++) {
      const key = edgeKey(triangles[t * 3 + e], triangles[t * 3 + ((e + 1) % 3)]);
      const bucket = byEdge.get(key);
      if (bucket) bucket.push(t);
      else byEdge.set(key, [t]);
    }
  }

  const visited = new Uint8Array(count);
  let flipped = 0;

  const flip = (t: number): void => {
    const swap = triangles[t * 3 + 1];
    triangles[t * 3 + 1] = triangles[t * 3 + 2];
    triangles[t * 3 + 2] = swap;
    flipped++;
  };

  /** Does this triangle traverse a → b in that order? */
  const traverses = (t: number, a: number, b: number): boolean => {
    for (let e = 0; e < 3; e++) {
      if (triangles[t * 3 + e] === a && triangles[t * 3 + ((e + 1) % 3)] === b) return true;
    }
    return false;
  };

  for (let seed = 0; seed < count; seed++) {
    if (visited[seed]) continue;
    visited[seed] = 1;
    const queue = [seed];

    while (queue.length > 0) {
      const t = queue.pop()!;
      for (let e = 0; e < 3; e++) {
        const a = triangles[t * 3 + e];
        const b = triangles[t * 3 + ((e + 1) % 3)];
        for (const other of byEdge.get(edgeKey(a, b)) ?? []) {
          if (other === t || visited[other]) continue;
          visited[other] = 1;
          // Agreeing means traversing this edge the other way round. If it
          // traverses it the same way, it is facing the wrong side.
          if (traverses(other, a, b)) flip(other);
          queue.push(other);
        }
      }
    }
  }

  return flipped;
}

/** Edges with the wrong number of triangles on them. */
function countEdgeProblems(triangles: Uint32Array): { boundary: number; nonManifold: number } {
  const byEdge = new Map<number, number>();
  for (let t = 0; t < triangles.length; t += 3) {
    for (let e = 0; e < 3; e++) {
      const key = edgeKey(triangles[t + e], triangles[t + ((e + 1) % 3)]);
      byEdge.set(key, (byEdge.get(key) ?? 0) + 1);
    }
  }

  let boundary = 0;
  let nonManifold = 0;
  for (const uses of byEdge.values()) {
    if (uses === 1) boundary++;
    else if (uses > 2) nonManifold++;
  }
  return { boundary, nonManifold };
}

/**
 * Repair a triangle soup into an indexed, consistently wound mesh.
 *
 * Order matters and is not arbitrary:
 *
 *  1. **Weld** first — nothing else can be computed on a soup. Adjacency,
 *     degeneracy and duplication are all questions about shared corners, and
 *     before welding no two triangles share anything.
 *  2. **Drop degenerate** before orienting: a zero-area triangle has no
 *     direction to be consistent with, and leaving it in makes the surface walk
 *     cross between parts that merely touch at a line.
 *  3. **Drop duplicates** next: a repeated face puts three triangles on an edge
 *     and makes the mesh non-manifold where it is actually fine.
 *  4. **Orient** on what is left.
 *  5. **Count the holes** last, on the final triangles, so the number describes
 *     what the user is getting.
 */
export function repairSoup(positions: Float64Array): Repaired {
  const sourceTriangles = positions.length / 9;
  const sourceVertices = distinctPositions(positions);
  const { vertices, indices } = weld(positions);

  const kept: number[] = [];
  let degenerateRemoved = 0;
  let duplicateRemoved = 0;
  const seen = new Set<string>();

  for (let t = 0; t + 2 < indices.length; t += 3) {
    const a = indices[t];
    const b = indices[t + 1];
    const c = indices[t + 2];

    // Two corners welded into one, or three points on a line. Either way there
    // is no surface here.
    if (a === b || b === c || a === c || doubleArea(vertices, a, b, c) === 0) {
      degenerateRemoved++;
      continue;
    }

    // Sorted, so a face repeated the other way round still counts as the same
    // face — which it is, and two of them is exactly as non-manifold as two
    // identical copies.
    const key = [a, b, c].sort((x, y) => x - y).join(",");
    if (seen.has(key)) {
      duplicateRemoved++;
      continue;
    }
    seen.add(key);
    kept.push(a, b, c);
  }

  const triangles = new Uint32Array(kept);
  const reorientedTriangles = orient(triangles);

  /*
   * Turn the whole thing round if it came out inside out.
   *
   * `orient` only makes neighbours agree with each other, which leaves the
   * surface consistent but says nothing about which side faces out. A negative
   * enclosed volume means every normal points inwards — the classic "the model
   * prints as a hollow shell of air" import.
   */
  let turnedInsideOut = false;
  if (triangles.length > 0 && sixVolume(vertices, triangles) < 0) {
    turnedInsideOut = true;
    for (let t = 0; t < triangles.length; t += 3) {
      const swap = triangles[t + 1];
      triangles[t + 1] = triangles[t + 2];
      triangles[t + 2] = swap;
    }
  }

  const { boundary, nonManifold } = countEdgeProblems(triangles);

  return {
    mesh: {
      vertices,
      triangles,
      normals: smoothNormals(vertices, triangles),
      // No edge lines: an imported mesh has no creases anyone recorded, and
      // rediscovering them from the triangles is a different feature (D85).
      edges: new Float32Array(),
    },
    report: {
      sourceTriangles,
      sourceVertices,
      weldedVertices: vertices.length / 3,
      degenerateRemoved,
      duplicateRemoved,
      reorientedTriangles,
      turnedInsideOut,
      boundaryEdges: boundary,
      nonManifoldEdges: nonManifold,
      triangles: triangles.length / 3,
      watertight: boundary === 0 && nonManifold === 0 && triangles.length > 0,
    },
  };
}

/**
 * Repair an already-indexed mesh, such as a 3MF's.
 *
 * Expanded back into a soup and welded as if it had never been indexed, which
 * is not wasted work: a 3MF's indices are only as good as its writer, and
 * plenty of them index two vertices at the same position, which leaves the mesh
 * split along a seam that looks closed.
 */
export function repairIndexed(vertices: Float64Array, triangles: Uint32Array): Repaired {
  const positions = new Float64Array(triangles.length * 3);
  for (let i = 0; i < triangles.length; i++) {
    const from = triangles[i] * 3;
    positions[i * 3] = vertices[from];
    positions[i * 3 + 1] = vertices[from + 1];
    positions[i * 3 + 2] = vertices[from + 2];
  }
  return repairSoup(positions);
}

/**
 * The report as sentences, for the panel.
 *
 * Says nothing at all when there was nothing to say, which is the common case
 * for a file this app wrote itself: a clean import should not be dressed up as
 * a rescue.
 */
export function describeRepair(report: RepairReport): string[] {
  const lines: string[] = [];

  if (report.sourceVertices > report.weldedVertices) {
    lines.push(
      `Joined ${(report.sourceVertices - report.weldedVertices).toLocaleString()} duplicated ` +
        `corners, leaving ${report.weldedVertices.toLocaleString()}.`,
    );
  }
  if (report.degenerateRemoved > 0) {
    lines.push(`Removed ${report.degenerateRemoved.toLocaleString()} triangles with no area.`);
  }
  if (report.duplicateRemoved > 0) {
    lines.push(`Removed ${report.duplicateRemoved.toLocaleString()} repeated triangles.`);
  }
  if (report.reorientedTriangles > 0) {
    lines.push(
      `Turned ${report.reorientedTriangles.toLocaleString()} triangles round so they agree with ` +
        "their neighbours.",
    );
  }
  if (report.turnedInsideOut) {
    lines.push("The whole surface was inside out, and has been turned.");
  }

  if (report.nonManifoldEdges > 0) {
    lines.push(
      `**${report.nonManifoldEdges.toLocaleString()} edges have three or more triangles on ` +
        "them.** The surface branches there, which no printer can make sense of. This is not " +
        "something repairing can fix — the model needs mending where it branches.",
    );
  }
  if (report.boundaryEdges > 0) {
    lines.push(
      `**The surface has holes in it: ${report.boundaryEdges.toLocaleString()} edges have only ` +
        "one triangle.** A slicer will either refuse this or guess at what is inside. Filling " +
        "holes is not something this app does yet.",
    );
  }

  if (lines.length === 0) {
    lines.push(`This mesh was already clean: ${report.triangles.toLocaleString()} triangles, closed.`);
  } else if (report.watertight) {
    lines.push(`The result is a closed surface of ${report.triangles.toLocaleString()} triangles.`);
  }

  return lines;
}
