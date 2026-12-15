/**
 * How thick is this part, where it is thinnest?
 *
 * The most common way a part fails on a printer, after not fitting the bed, is
 * being thinner somewhere than the nozzle can lay down. A 0.4 mm nozzle needs
 * about two passes — 0.8 mm — to make a wall that is actually solid; below that
 * the slicer either drops the wall entirely or prints a single fragile bead.
 * Nothing upstream of the slicer says so, and the part looks perfect on screen.
 *
 * Measured by ray casting: from the middle of a triangle, inwards along its own
 * normal, to whatever surface it meets on the other side. That distance is the
 * local thickness. It is not the medial axis — a true thickness field would
 * measure the largest sphere that fits, which is a much bigger piece of work —
 * but for a wall, a web or a pin, which is what actually goes wrong, the two
 * agree.
 *
 * Pure arithmetic over a mesh: no kernel, no DOM, testable in Node.
 */
import type { PartMesh } from "../mesh";

/**
 * How far to look before deciding a wall is simply thick.
 *
 * Six millimetres is fifteen nozzle widths. Nothing beyond it is a thin-wall
 * problem, and bounding the ray is what keeps the grid cells — and therefore
 * the number of triangles each ray has to test — small.
 */
const MAX_LOOK_MM = 6;

/**
 * How many points to measure.
 *
 * Every triangle on a small part; a spread sample on a large one. A 200,000
 * triangle import would otherwise cast 200,000 rays on every rebuild, and the
 * answer barely changes — thin regions are many triangles wide, so a sample
 * that is dense enough to land on a wall at all will land on it repeatedly.
 */
const MAX_SAMPLES = 4000;

export interface ThicknessResult {
  /** The thinnest measurement taken, or null if nothing could be measured. */
  thinnestMm: number | null;
  /** Surface area, in mm², whose local thickness is under the threshold. */
  thinAreaMm2: number;
  /** How many rays were cast, and how many found an opposite surface. */
  samples: number;
  measured: number;
  /** True if the mesh was sampled rather than measured everywhere. */
  sampled: boolean;
}

/** Triangle indices bucketed by grid cell, for finding ray candidates. */
interface Grid {
  cellMm: number;
  minX: number;
  minY: number;
  minZ: number;
  cells: Map<number, number[]>;
}

/**
 * Index triangles by the cells their bounding boxes touch.
 *
 * Cells are `MAX_LOOK_MM` across, which is the point: a ray is never longer
 * than one cell, so the cells its own bounding box overlaps are the only places
 * a hit can be, and no grid traversal is needed — at most eight cells are
 * gathered and tested directly. A finer grid would mean walking it (a 3D DDA);
 * a coarser one would mean testing too many triangles per ray.
 */
function buildGrid(mesh: PartMesh): Grid {
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  for (let v = 0; v + 2 < mesh.vertices.length; v += 3) {
    if (mesh.vertices[v] < minX) minX = mesh.vertices[v];
    if (mesh.vertices[v + 1] < minY) minY = mesh.vertices[v + 1];
    if (mesh.vertices[v + 2] < minZ) minZ = mesh.vertices[v + 2];
  }

  const grid: Grid = { cellMm: MAX_LOOK_MM, minX, minY, minZ, cells: new Map() };

  for (let t = 0; t < mesh.triangles.length; t += 3) {
    let loX = Infinity;
    let loY = Infinity;
    let loZ = Infinity;
    let hiX = -Infinity;
    let hiY = -Infinity;
    let hiZ = -Infinity;
    for (let corner = 0; corner < 3; corner++) {
      const at = mesh.triangles[t + corner] * 3;
      const x = mesh.vertices[at];
      const y = mesh.vertices[at + 1];
      const z = mesh.vertices[at + 2];
      if (x < loX) loX = x;
      if (y < loY) loY = y;
      if (z < loZ) loZ = z;
      if (x > hiX) hiX = x;
      if (y > hiY) hiY = y;
      if (z > hiZ) hiZ = z;
    }

    for (let cx = cellOf(loX, minX); cx <= cellOf(hiX, minX); cx++) {
      for (let cy = cellOf(loY, minY); cy <= cellOf(hiY, minY); cy++) {
        for (let cz = cellOf(loZ, minZ); cz <= cellOf(hiZ, minZ); cz++) {
          const key = keyOf(cx, cy, cz);
          const bucket = grid.cells.get(key);
          if (bucket) bucket.push(t);
          else grid.cells.set(key, [t]);
        }
      }
    }
  }

  return grid;
}

const cellOf = (value: number, min: number): number => Math.floor((value - min) / MAX_LOOK_MM);

/**
 * One number per cell.
 *
 * A string key would allocate on every lookup, and this is the innermost loop of
 * the whole check. 2²¹ cells per axis is far more than any printable part needs
 * at 6 mm a cell — that is 12 kilometres.
 */
const keyOf = (x: number, y: number, z: number): number =>
  (x & 0x1fffff) * 2 ** 42 + (y & 0x1fffff) * 2 ** 21 + (z & 0x1fffff);

/**
 * Möller–Trumbore: where along the ray does it cross this triangle?
 *
 * Returns the distance, or null if it misses. Back faces are kept — the whole
 * point here is to hit the *inside* of the surface on the far side of a wall,
 * which is a back face as seen from a ray travelling inwards.
 */
function rayTriangle(
  mesh: PartMesh,
  t: number,
  ox: number,
  oy: number,
  oz: number,
  dx: number,
  dy: number,
  dz: number,
): number | null {
  const a = mesh.triangles[t] * 3;
  const b = mesh.triangles[t + 1] * 3;
  const c = mesh.triangles[t + 2] * 3;

  const e1x = mesh.vertices[b] - mesh.vertices[a];
  const e1y = mesh.vertices[b + 1] - mesh.vertices[a + 1];
  const e1z = mesh.vertices[b + 2] - mesh.vertices[a + 2];
  const e2x = mesh.vertices[c] - mesh.vertices[a];
  const e2y = mesh.vertices[c + 1] - mesh.vertices[a + 1];
  const e2z = mesh.vertices[c + 2] - mesh.vertices[a + 2];

  const px = dy * e2z - dz * e2y;
  const py = dz * e2x - dx * e2z;
  const pz = dx * e2y - dy * e2x;
  const determinant = e1x * px + e1y * py + e1z * pz;
  // Parallel to the triangle's plane: no crossing worth reporting.
  if (Math.abs(determinant) < 1e-12) return null;

  const inverse = 1 / determinant;
  const tx = ox - mesh.vertices[a];
  const ty = oy - mesh.vertices[a + 1];
  const tz = oz - mesh.vertices[a + 2];
  const u = (tx * px + ty * py + tz * pz) * inverse;
  if (u < 0 || u > 1) return null;

  const qx = ty * e1z - tz * e1y;
  const qy = tz * e1x - tx * e1z;
  const qz = tx * e1y - ty * e1x;
  const v = (dx * qx + dy * qy + dz * qz) * inverse;
  if (v < 0 || u + v > 1) return null;

  const distance = (e2x * qx + e2y * qy + e2z * qz) * inverse;
  return distance > 0 ? distance : null;
}

/**
 * Measure the part's thickness, and how much of it is too thin.
 *
 * `thresholdMm` is what counts as too thin — two nozzle widths, for the caller
 * to decide.
 */
export function measureThickness(mesh: PartMesh, thresholdMm: number): ThicknessResult {
  const triangleCount = mesh.triangles.length / 3;
  if (triangleCount === 0) {
    return { thinnestMm: null, thinAreaMm2: 0, samples: 0, measured: 0, sampled: false };
  }

  const grid = buildGrid(mesh);
  const stride = Math.max(1, Math.ceil(triangleCount / MAX_SAMPLES));

  let thinnest: number | null = null;
  let thinArea = 0;
  let samples = 0;
  let measured = 0;

  for (let index = 0; index < triangleCount; index += stride) {
    const t = index * 3;
    const a = mesh.triangles[t] * 3;
    const b = mesh.triangles[t + 1] * 3;
    const c = mesh.triangles[t + 2] * 3;

    const e1x = mesh.vertices[b] - mesh.vertices[a];
    const e1y = mesh.vertices[b + 1] - mesh.vertices[a + 1];
    const e1z = mesh.vertices[b + 2] - mesh.vertices[a + 2];
    const e2x = mesh.vertices[c] - mesh.vertices[a];
    const e2y = mesh.vertices[c + 1] - mesh.vertices[a + 1];
    const e2z = mesh.vertices[c + 2] - mesh.vertices[a + 2];

    // The cross product is twice the area, and its direction is the outward
    // normal — both needed, so it is computed once.
    const nx = e1y * e2z - e1z * e2y;
    const ny = e1z * e2x - e1x * e2z;
    const nz = e1x * e2y - e1y * e2x;
    const length = Math.hypot(nx, ny, nz);
    if (length === 0) continue;
    const area = length / 2;

    // Inwards, so the ray crosses the material rather than the air outside.
    const dx = -nx / length;
    const dy = -ny / length;
    const dz = -nz / length;

    const ox = (mesh.vertices[a] + mesh.vertices[b] + mesh.vertices[c]) / 3;
    const oy = (mesh.vertices[a + 1] + mesh.vertices[b + 1] + mesh.vertices[c + 1]) / 3;
    const oz = (mesh.vertices[a + 2] + mesh.vertices[b + 2] + mesh.vertices[c + 2]) / 3;

    samples++;

    // The cells the ray's own bounding box touches. Because the ray is at most
    // one cell long, these are the only cells a hit can be in.
    const endX = ox + dx * MAX_LOOK_MM;
    const endY = oy + dy * MAX_LOOK_MM;
    const endZ = oz + dz * MAX_LOOK_MM;
    const fromX = cellOf(Math.min(ox, endX), grid.minX);
    const toX = cellOf(Math.max(ox, endX), grid.minX);
    const fromY = cellOf(Math.min(oy, endY), grid.minY);
    const toY = cellOf(Math.max(oy, endY), grid.minY);
    const fromZ = cellOf(Math.min(oz, endZ), grid.minZ);
    const toZ = cellOf(Math.max(oz, endZ), grid.minZ);

    let nearest = Infinity;
    for (let cx = fromX; cx <= toX; cx++) {
      for (let cy = fromY; cy <= toY; cy++) {
        for (let cz = fromZ; cz <= toZ; cz++) {
          const bucket = grid.cells.get(keyOf(cx, cy, cz));
          if (!bucket) continue;
          for (const other of bucket) {
            // Its own triangle always "hits" at zero; its immediate neighbours
            // share an edge and hit at a glancing nothing. The epsilon is what
            // rejects both, and is far below any printable thickness.
            if (other === t) continue;
            const hit = rayTriangle(mesh, other, ox, oy, oz, dx, dy, dz);
            if (hit !== null && hit > 1e-4 && hit < nearest) nearest = hit;
          }
        }
      }
    }

    if (nearest === Infinity || nearest > MAX_LOOK_MM) continue;
    measured++;
    if (thinnest === null || nearest < thinnest) thinnest = nearest;
    if (nearest < thresholdMm) {
      /*
       * Scaled by the stride, because this triangle stands in for the ones that
       * were skipped. Without it a sampled mesh would report a thin area many
       * times smaller than it is, which is the wrong direction to be wrong in.
       */
      thinArea += area * stride;
    }
  }

  return { thinnestMm: thinnest, thinAreaMm2: thinArea, samples, measured, sampled: stride > 1 };
}
