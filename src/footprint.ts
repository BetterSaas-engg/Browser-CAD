/**
 * The shadow a part casts on the bed, and how small a box it can be turned into.
 *
 * This exists because the obvious test is wrong. Asking whether a part's
 * *bounding rectangle* fits the bed treats a shoe sole as though it had material
 * out at the corners of a 285 × 100 box — and it has not: a sole is narrow and
 * rounded at both ends, which is exactly where a diagonal placement needs the
 * room. The rectangle says a sole must be cut in half. The real outline says it
 * fits with something to spare.
 *
 * So the question is asked of the footprint itself: the convex hull of the
 * part's outline, turned through every angle, looking for one where the
 * axis-aligned box around it fits.
 *
 * The hull is enough, and not an approximation of the wrong thing: the
 * axis-aligned box around a set of points is the box around its convex hull, at
 * every angle. A part with a hole or a concave waist casts a shadow whose hull
 * is slightly larger than the shadow — but a hull that fits means the part fits,
 * which is the direction to be wrong in.
 *
 * Pure arithmetic. No kernel, no DOM.
 */

export type Point2 = [number, number];

/** A part's footprint: a convex hull in XY, counter-clockwise. */
export type Footprint = Point2[];

/**
 * The convex hull of a set of points, by Andrew's monotone chain.
 *
 * Sort by x then y, sweep once for the lower hull and once for the upper,
 * dropping any point that does not turn left. O(n log n), and the sort is the
 * expensive half.
 */
export function convexHull2D(points: readonly Point2[]): Footprint {
  if (points.length <= 2) return points.map(([x, y]) => [x, y] as Point2);

  const sorted = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);

  /** Positive when a→b→c turns left. */
  const cross = (o: Point2, a: Point2, b: Point2): number =>
    (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);

  const build = (input: Point2[]): Point2[] => {
    const chain: Point2[] = [];
    for (const point of input) {
      while (chain.length >= 2 && cross(chain[chain.length - 2], chain[chain.length - 1], point) <= 0) {
        chain.pop();
      }
      chain.push(point);
    }
    chain.pop(); // The last point starts the other chain.
    return chain;
  };

  const hull = [...build(sorted), ...build([...sorted].reverse())];
  // Every point identical, or all in a line: the chains collapse.
  return hull.length === 0 ? [sorted[0]] : hull;
}

/**
 * The footprint of a mesh: its vertices flattened onto the bed, hulled.
 *
 * Runs on every build, over every vertex of the display mesh — which for a
 * rounded part is tens of thousands of points — so it throws most of them away
 * first. Any point inside the quadrilateral formed by the four extreme points
 * cannot be on the hull, and on a typical part that is almost all of them. The
 * trick is Akl and Toussaint's, and it turns the sort from the expensive part of
 * a build into nothing.
 */
export function footprintOfVertices(vertices: Float32Array): Footprint {
  const count = Math.floor(vertices.length / 3);
  if (count === 0) return [];

  // The four extremes, which are certainly on the hull.
  let left = 0;
  let right = 0;
  let bottom = 0;
  let top = 0;
  for (let v = 1; v < count; v++) {
    const x = vertices[v * 3];
    const y = vertices[v * 3 + 1];
    if (x < vertices[left * 3]) left = v;
    if (x > vertices[right * 3]) right = v;
    if (y < vertices[bottom * 3 + 1]) bottom = v;
    if (y > vertices[top * 3 + 1]) top = v;
  }

  const at = (v: number): Point2 => [vertices[v * 3], vertices[v * 3 + 1]];
  const quad = [at(left), at(bottom), at(right), at(top)];

  /** Is the point strictly inside the (convex, possibly degenerate) quad? */
  const inside = (x: number, y: number): boolean => {
    for (let i = 0; i < 4; i++) {
      const [ax, ay] = quad[i];
      const [bx, by] = quad[(i + 1) % 4];
      // The quad is wound clockwise or counter-clockwise depending on the part;
      // requiring the same sign throughout is what makes this work either way.
      if ((bx - ax) * (y - ay) - (by - ay) * (x - ax) > 0) return false;
    }
    return true;
  };

  const kept: Point2[] = [...quad];
  for (let v = 0; v < count; v++) {
    const x = vertices[v * 3];
    const y = vertices[v * 3 + 1];
    if (!inside(x, y)) kept.push([x, y]);
  }

  return convexHull2D(kept);
}

/**
 * The axis-aligned size of a footprint turned by `degrees`.
 *
 * Counter-clockwise positive, which is what a slicer's rotate control does — so
 * the number this reports can be typed straight in rather than negated first.
 */
export function sizeAtAngle(hull: Footprint, degrees: number): { width: number; depth: number } {
  if (hull.length === 0) return { width: 0, depth: 0 };
  const radians = (degrees * Math.PI) / 180;
  const cos = Math.cos(radians);
  const sin = Math.sin(radians);

  let minU = Infinity;
  let maxU = -Infinity;
  let minV = Infinity;
  let maxV = -Infinity;
  for (const [x, y] of hull) {
    const u = x * cos - y * sin;
    const v = x * sin + y * cos;
    if (u < minU) minU = u;
    if (u > maxU) maxU = u;
    if (v < minV) minV = v;
    if (v > maxV) maxV = v;
  }
  return { width: maxU - minU, depth: maxV - minV };
}

/**
 * The angle that squeezes a footprint into the smallest square box, and the
 * size at that angle.
 *
 * Turning by θ and by θ + 90° gives the same box with its sides swapped, so
 * only half a turn of a quarter — 0° to 90° — needs searching. Coarse first,
 * then refined around the winner: the sampled error is bounded by the extent
 * times the step in radians, so a degree of coarse search followed by a
 * hundredth of a degree of refinement is accurate to well under a tenth of a
 * millimetre on a part the size of the bed.
 *
 * "Smallest" means the smallest *larger* side, because a square bed is what it
 * has to fit into.
 */
export function bestAngle(hull: Footprint): { degrees: number; width: number; depth: number } {
  let best = { degrees: 0, ...sizeAtAngle(hull, 0) };
  const worst = (s: { width: number; depth: number }): number => Math.max(s.width, s.depth);

  const search = (from: number, to: number, step: number): void => {
    for (let degrees = from; degrees <= to; degrees += step) {
      const size = sizeAtAngle(hull, degrees);
      if (worst(size) < worst(best)) best = { degrees, ...size };
    }
  };

  search(0, 90, 1);
  search(Math.max(0, best.degrees - 1), Math.min(90, best.degrees + 1), 0.01);
  // Report a clean number; the search is finer than anyone can set a part down.
  return { ...best, degrees: Math.round(best.degrees * 10) / 10 };
}
