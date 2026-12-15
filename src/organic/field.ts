/**
 * Shapes described by distance rather than by boundary.
 *
 * The exact kernel builds a part out of faces and edges, which is right for
 * anything machined and wrong for a cartoon animal: two spheres fused by a
 * boolean meet in a crease, and no amount of filleting afterwards turns that
 * crease into the smooth swell where a leg joins a body.
 *
 * A signed-distance field answers a different question — *how far is this point
 * from the surface* — and that question has a smooth answer. Two fields can be
 * combined with a **smooth minimum**, which blends their surfaces into each
 * other over a stated radius, and the result is one continuous surface with no
 * join in it at all. That is what makes an animal look modelled rather than
 * assembled.
 *
 * Pure arithmetic: a function from a point to a distance, plus a box that
 * bounds where the shape can be. No kernel, no WebAssembly, no DOM — so every
 * formula here is testable on its own, and `meshing.ts` is the only part that
 * needs anything else.
 *
 * **Convention: negative inside, positive outside**, which is what every
 * published SDF formula uses. Manifold wants the opposite and is given the
 * negation at the one point where they meet.
 */

export type Vec3 = [number, number, number];

/** An axis-aligned box, as the two opposite corners. */
export interface Box {
  min: Vec3;
  max: Vec3;
}

/**
 * A shape, as a distance function and a box it fits inside.
 *
 * The box is carried alongside rather than derived, because deriving it from
 * the function would mean sampling, and a sampled bound is a guess. Every
 * primitive knows its own extent exactly, and every combinator knows what to do
 * with its operands' boxes — so the bound stays exact all the way up the tree.
 *
 * It matters more than it sounds: the mesher samples a grid over this box, and
 * a box that is too small silently clips the shape.
 */
export interface Field {
  /** Distance to the surface: negative inside, positive outside. */
  distance(x: number, y: number, z: number): number;
  bounds: Box;
}

const boxAround = (centre: Vec3, radius: number): Box => ({
  min: [centre[0] - radius, centre[1] - radius, centre[2] - radius],
  max: [centre[0] + radius, centre[1] + radius, centre[2] + radius],
});

/** The smallest box containing both. */
export function unionBox(a: Box, b: Box): Box {
  return {
    min: [Math.min(a.min[0], b.min[0]), Math.min(a.min[1], b.min[1]), Math.min(a.min[2], b.min[2])],
    max: [Math.max(a.max[0], b.max[0]), Math.max(a.max[1], b.max[1]), Math.max(a.max[2], b.max[2])],
  };
}

/** A box grown by the same amount in every direction. */
export function padBox(box: Box, by: number): Box {
  return {
    min: [box.min[0] - by, box.min[1] - by, box.min[2] - by],
    max: [box.max[0] + by, box.max[1] + by, box.max[2] + by],
  };
}

export const boxSize = (box: Box): Vec3 => [
  box.max[0] - box.min[0],
  box.max[1] - box.min[1],
  box.max[2] - box.min[2],
];

/* ------------------------------------------------------------------ *
 * Primitives
 *
 * Each is the standard closed-form distance to its surface. They are exact
 * rather than approximate, which is what lets the smooth minimum below produce
 * a predictable blend radius.
 * ------------------------------------------------------------------ */

/** A sphere. */
export function ball(diameter: number, at: Vec3 = [0, 0, 0]): Field {
  const r = diameter / 2;
  return {
    distance: (x, y, z) => Math.hypot(x - at[0], y - at[1], z - at[2]) - r,
    bounds: boxAround(at, r),
  };
}

/**
 * A capsule: a cylinder with hemispherical ends, from one point to another.
 *
 * The workhorse for limbs. The distance is to the nearest point on the segment,
 * which is why the ends are round and why it blends into a body so readily.
 */
export function rod(diameter: number, from: Vec3, to: Vec3): Field {
  const r = diameter / 2;
  const ax = to[0] - from[0];
  const ay = to[1] - from[1];
  const az = to[2] - from[2];
  const lengthSquared = ax * ax + ay * ay + az * az;

  return {
    distance: (x, y, z) => {
      const px = x - from[0];
      const py = y - from[1];
      const pz = z - from[2];
      // How far along the segment the nearest point is, clamped to its ends.
      const t =
        lengthSquared === 0
          ? 0
          : Math.max(0, Math.min(1, (px * ax + py * ay + pz * az) / lengthSquared));
      return Math.hypot(px - ax * t, py - ay * t, pz - az * t) - r;
    },
    bounds: unionBox(boxAround(from, r), boxAround(to, r)),
  };
}

/**
 * A box with rounded corners.
 *
 * `round` is the corner radius, taken out of the stated size rather than added
 * to it — so a 40 mm block rounded by 5 mm is still 40 mm across, which is what
 * anybody measuring it would expect.
 */
export function block(size: Vec3, at: Vec3 = [0, 0, 0], round = 0): Field {
  const r = Math.max(0, Math.min(round, Math.min(size[0], size[1], size[2]) / 2));
  const half: Vec3 = [size[0] / 2 - r, size[1] / 2 - r, size[2] / 2 - r];

  return {
    distance: (x, y, z) => {
      const qx = Math.abs(x - at[0]) - half[0];
      const qy = Math.abs(y - at[1]) - half[1];
      const qz = Math.abs(z - at[2]) - half[2];
      // Outside distance, plus the inside one for points within the box.
      const outside = Math.hypot(Math.max(qx, 0), Math.max(qy, 0), Math.max(qz, 0));
      const inside = Math.min(Math.max(qx, Math.max(qy, qz)), 0);
      return outside + inside - r;
    },
    bounds: {
      min: [at[0] - size[0] / 2, at[1] - size[1] / 2, at[2] - size[2] / 2],
      max: [at[0] + size[0] / 2, at[1] + size[1] / 2, at[2] + size[2] / 2],
    },
  };
}

/**
 * A tapered rod: the hull of two spheres of different sizes.
 *
 * The shape `rod` could not make, and the reason a generated cat read as a blob
 * — an ear is a cone, and every lump available was round at both ends. This is
 * the exact distance to the convex hull of a sphere at each end, which is a
 * cone with spherical caps: point it and you have an ear, a horn, a tail or a
 * beak; leave both ends equal and it is a rod.
 *
 * The arithmetic follows Inigo Quilez's derivation of the round-cone distance.
 * The surface has three regions — near the small cap, near the large cap, and
 * the conical side between them — and `a2`, the squared length of the slanted
 * side, is what decides which one a point is nearest.
 */
export function cone(startDiameter: number, endDiameter: number, from: Vec3, to: Vec3): Field {
  const r1 = startDiameter / 2;
  const r2 = endDiameter / 2;

  const bax = to[0] - from[0];
  const bay = to[1] - from[1];
  const baz = to[2] - from[2];
  const l2 = bax * bax + bay * bay + baz * baz;
  const rr = r1 - r2;
  const a2 = l2 - rr * rr;

  // A taper steeper than the distance between the ends has no cone: the small
  // sphere sits inside the large one, and the shape is just the large one.
  if (l2 === 0 || a2 <= 0) return ball(Math.max(startDiameter, endDiameter), r1 >= r2 ? from : to);

  const il2 = 1 / l2;
  const sign = (n: number): number => (n < 0 ? -1 : 1);

  return {
    distance: (px, py, pz) => {
      const pax = px - from[0];
      const pay = py - from[1];
      const paz = pz - from[2];

      const y = pax * bax + pay * bay + paz * baz;
      const z = y - l2;

      // The component of `pa` perpendicular to the axis, scaled by l2.
      const xpx = pax * l2 - bax * y;
      const xpy = pay * l2 - bay * y;
      const xpz = paz * l2 - baz * y;
      const x2 = xpx * xpx + xpy * xpy + xpz * xpz;

      const y2 = y * y * l2;
      const z2 = z * z * l2;
      const k = sign(rr) * rr * rr * x2;

      if (sign(z) * a2 * z2 > k) return Math.sqrt(x2 + z2) * il2 - r2;
      if (sign(y) * a2 * y2 < k) return Math.sqrt(x2 + y2) * il2 - r1;
      return (Math.sqrt(x2 * a2 * il2) + y * rr) * il2 - r1;
    },
    bounds: unionBox(boxAround(from, r1), boxAround(to, r2)),
  };
}

/**
 * A squashed or stretched sphere.
 *
 * A head is not a ball and a body is not a ball; both are longer one way than
 * another, and saying so with one lump is clearer than stacking three.
 *
 * **This is the one primitive whose distance is approximate.** There is no
 * closed form for the distance to an ellipsoid — it needs a root of a sextic —
 * so this is the standard bounded approximation, which is exact on the axes and
 * slightly under elsewhere. What that costs in practice: a blend against an
 * ellipsoid is a little tighter than the radius asked for, on the order of the
 * difference between its axes. The surface itself is in the right place, which
 * is what matters; a test pins the axes to a micron.
 */
export function ellipsoid(size: Vec3, at: Vec3 = [0, 0, 0]): Field {
  const rx = size[0] / 2;
  const ry = size[1] / 2;
  const rz = size[2] / 2;

  return {
    distance: (x, y, z) => {
      const px = x - at[0];
      const py = y - at[1];
      const pz = z - at[2];
      const k0 = Math.hypot(px / rx, py / ry, pz / rz);
      if (k0 === 0) return -Math.min(rx, ry, rz);
      const k1 = Math.hypot(px / (rx * rx), py / (ry * ry), pz / (rz * rz));
      return (k0 * (k0 - 1)) / k1;
    },
    bounds: {
      min: [at[0] - rx, at[1] - ry, at[2] - rz],
      max: [at[0] + rx, at[1] + ry, at[2] + rz],
    },
  };
}

/** A doughnut lying flat in the XY plane. */
export function donut(ringDiameter: number, tubeDiameter: number, at: Vec3 = [0, 0, 0]): Field {
  const ring = ringDiameter / 2;
  const tube = tubeDiameter / 2;
  return {
    distance: (x, y, z) =>
      Math.hypot(Math.hypot(x - at[0], y - at[1]) - ring, z - at[2]) - tube,
    bounds: {
      min: [at[0] - ring - tube, at[1] - ring - tube, at[2] - tube],
      max: [at[0] + ring + tube, at[1] + ring + tube, at[2] + tube],
    },
  };
}

/* ------------------------------------------------------------------ *
 * Combining
 * ------------------------------------------------------------------ */

/**
 * The polynomial smooth minimum.
 *
 * With `k` at zero this is `Math.min`, which is an ordinary union: two surfaces
 * meeting in a crease. As `k` grows the two surfaces reach for each other over
 * that distance and meet in a fillet instead — material is *added* in the
 * crevice, which is exactly what a modeller does by hand when a leg meets a
 * body.
 *
 * Inigo Quilez's formulation, which is the standard one: blend by how close the
 * two distances are, then subtract the correction that makes the result smooth
 * rather than merely interpolated.
 */
export function smoothMin(a: number, b: number, k: number): number {
  if (k <= 0) return Math.min(a, b);
  const h = Math.max(0, Math.min(1, 0.5 + (0.5 * (b - a)) / k));
  return b * (1 - h) + a * h - k * h * (1 - h);
}

/** The smooth maximum, for intersections and subtractions. */
export function smoothMax(a: number, b: number, k: number): number {
  return -smoothMin(-a, -b, k);
}

/**
 * Fuse fields, blending them into each other over `blend` millimetres.
 *
 * The box grows by the blend radius: a blend adds material in the crevice
 * between two shapes, and that material can sit outside both of their own
 * boxes. Forgetting this is how a blended shape comes out with a flat face
 * where the grid ran out.
 */
export function union(fields: Field[], blend = 0): Field {
  if (fields.length === 0) throw new Error("A union needs at least one field.");
  if (fields.length === 1) return fields[0];

  const bounds = padBox(fields.map((f) => f.bounds).reduce(unionBox), blend);
  return {
    distance: (x, y, z) => {
      let d = fields[0].distance(x, y, z);
      for (let i = 1; i < fields.length; i++) {
        d = smoothMin(d, fields[i].distance(x, y, z), blend);
      }
      return d;
    },
    bounds,
  };
}

/**
 * Take `tools` out of `from`, blending the cut over `blend` millimetres.
 *
 * The bound is the original's: subtracting can only ever remove material, and a
 * blended subtraction hollows the crevice rather than filling it.
 */
export function difference(from: Field, tools: Field[], blend = 0): Field {
  if (tools.length === 0) return from;
  return {
    distance: (x, y, z) => {
      let d = from.distance(x, y, z);
      for (const tool of tools) {
        d = smoothMax(d, -tool.distance(x, y, z), blend);
      }
      return d;
    },
    bounds: from.bounds,
  };
}

/** Keep only what the fields have in common. */
export function intersection(fields: Field[], blend = 0): Field {
  if (fields.length === 0) throw new Error("An intersection needs at least one field.");
  if (fields.length === 1) return fields[0];

  // The result fits inside the smallest of them, and the box of the first is a
  // sound (if loose) bound — tightening it would mean intersecting boxes, which
  // is correct and worth doing.
  let bounds = fields[0].bounds;
  for (const field of fields.slice(1)) {
    bounds = {
      min: [
        Math.max(bounds.min[0], field.bounds.min[0]),
        Math.max(bounds.min[1], field.bounds.min[1]),
        Math.max(bounds.min[2], field.bounds.min[2]),
      ],
      max: [
        Math.min(bounds.max[0], field.bounds.max[0]),
        Math.min(bounds.max[1], field.bounds.max[1]),
        Math.min(bounds.max[2], field.bounds.max[2]),
      ],
    };
  }

  return {
    distance: (x, y, z) => {
      let d = fields[0].distance(x, y, z);
      for (let i = 1; i < fields.length; i++) {
        d = smoothMax(d, fields[i].distance(x, y, z), blend);
      }
      return d;
    },
    bounds: padBox(bounds, blend),
  };
}
