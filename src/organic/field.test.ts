/**
 * The distance formulas, checked against distances worked out by hand.
 *
 * Every assertion here is arithmetic anyone can do: the distance from a point
 * to a sphere of radius 20 centred on the origin is `|p| − 20`, and a test that
 * says so is a specification. These run without the mesher, which is the point
 * of keeping the field pure — a wrong formula is found here rather than as a
 * strange bulge in a mesh.
 */
import { describe, expect, it } from "vitest";
import {
  ball,
  block,
  cone,
  ellipsoid,
  boxSize,
  difference,
  donut,
  intersection,
  padBox,
  rod,
  smoothMax,
  smoothMin,
  union,
  unionBox,
} from "./field";
import type { Field, Vec3 } from "./field";

const at = (field: Field, p: Vec3): number => field.distance(p[0], p[1], p[2]);

describe("a ball", () => {
  const b = ball(40);

  it("is zero on its surface, negative inside, positive outside", () => {
    expect(at(b, [20, 0, 0])).toBeCloseTo(0, 12);
    expect(at(b, [0, 0, 0])).toBeCloseTo(-20, 12);
    expect(at(b, [30, 0, 0])).toBeCloseTo(10, 12);
  });

  it("measures the true distance in any direction, not just along an axis", () => {
    // A point at (12, 16, 0) is 20 from the origin — exactly on the surface.
    expect(at(b, [12, 16, 0])).toBeCloseTo(0, 12);
    // And (24, 32, 0) is 40 out, so 20 clear of it.
    expect(at(b, [24, 32, 0])).toBeCloseTo(20, 12);
  });

  it("bounds itself exactly", () => {
    expect(b.bounds).toEqual({ min: [-20, -20, -20], max: [20, 20, 20] });
    expect(ball(10, [5, 0, -3]).bounds).toEqual({ min: [0, -5, -8], max: [10, 5, 2] });
  });
});

describe("a rod", () => {
  // A capsule 100 mm between its end centres, 20 mm across.
  const r = rod(20, [0, 0, 0], [100, 0, 0]);

  it("is a cylinder along its length", () => {
    expect(at(r, [50, 0, 0])).toBeCloseTo(-10, 12);
    expect(at(r, [50, 10, 0])).toBeCloseTo(0, 12);
    expect(at(r, [50, 0, 15])).toBeCloseTo(5, 12);
  });

  it("has hemispherical ends, which is what lets it blend into a body", () => {
    // Beyond an end, the distance is to that end's centre.
    expect(at(r, [-10, 0, 0])).toBeCloseTo(0, 12);
    expect(at(r, [-20, 0, 0])).toBeCloseTo(10, 12);
    expect(at(r, [106, 8, 0])).toBeCloseTo(0, 12);
  });

  it("works at an angle, not only along an axis", () => {
    const diagonal = rod(20, [0, 0, 0], [30, 40, 0]);
    // The midpoint of a 3-4-5 segment is inside by the radius.
    expect(at(diagonal, [15, 20, 0])).toBeCloseTo(-10, 12);
    // And 10 mm off the line at right angles is on the surface: the unit normal
    // to (3,4) is (4,−3)/5, so (15,20) + 10·(0.8,−0.6) = (23, 14).
    expect(at(diagonal, [23, 14, 0])).toBeCloseTo(0, 10);
  });

  it("degenerates to a ball when its ends coincide", () => {
    const point = rod(20, [5, 5, 5], [5, 5, 5]);
    expect(at(point, [5, 5, 5])).toBeCloseTo(-10, 12);
    expect(at(point, [15, 5, 5])).toBeCloseTo(0, 12);
  });

  it("bounds both ends and their radius", () => {
    expect(r.bounds).toEqual({ min: [-10, -10, -10], max: [110, 10, 10] });
  });
});

describe("a block", () => {
  it("measures a square-cornered box the way a caliper would", () => {
    const b = block([40, 30, 20]);
    expect(at(b, [20, 0, 0])).toBeCloseTo(0, 12);
    expect(at(b, [0, 0, 0])).toBeCloseTo(-10, 12);
    expect(at(b, [25, 0, 0])).toBeCloseTo(5, 12);
    // Diagonally out from a corner, the distance is the true one.
    expect(at(b, [23, 19, 0])).toBeCloseTo(5, 12);
  });

  it("takes its corner radius out of the stated size rather than adding it", () => {
    // A 40 mm block rounded by 5 mm is still 40 mm across — which is what
    // anybody measuring it expects, and the opposite of what the naive
    // formula does.
    const rounded = block([40, 40, 40], [0, 0, 0], 5);
    expect(at(rounded, [20, 0, 0])).toBeCloseTo(0, 12);
    expect(boxSize(rounded.bounds)).toEqual([40, 40, 40]);
    // The corner is pulled in by the radius: the true corner of the box is now
    // outside the solid.
    expect(at(rounded, [20, 20, 20])).toBeGreaterThan(0);
  });

  it("refuses to be rounded past half its thinnest side", () => {
    // Clamped rather than producing nonsense: a 10 mm side cannot take a 20 mm
    // radius, and the result is a stadium, not an error.
    const over = block([10, 40, 40], [0, 0, 0], 20);
    expect(at(over, [5, 0, 0])).toBeCloseTo(0, 6);
  });
});

describe("a donut", () => {
  const d = donut(60, 20);

  it("is a tube bent round a ring", () => {
    // The ring radius is 30 and the tube radius 10, so the tube's centreline is
    // 30 out and the surface spans 20 to 40.
    expect(at(d, [30, 0, 0])).toBeCloseTo(-10, 12);
    expect(at(d, [40, 0, 0])).toBeCloseTo(0, 12);
    expect(at(d, [20, 0, 0])).toBeCloseTo(0, 12);
    // The hole in the middle is empty.
    expect(at(d, [0, 0, 0])).toBeCloseTo(20, 12);
  });

  it("lies flat, so its box is wide and shallow", () => {
    expect(boxSize(d.bounds)).toEqual([80, 80, 20]);
  });
});

describe("the smooth minimum", () => {
  it("is the plain minimum when the blend is zero", () => {
    expect(smoothMin(3, 7, 0)).toBe(3);
    expect(smoothMin(-3, 7, 0)).toBe(-3);
    expect(smoothMax(3, 7, 0)).toBe(7);
  });

  it("never returns more than the plain minimum", () => {
    // A blend adds material: the blended distance is at or below the sharp one,
    // never above it. If it were above, the blend would be eating the shape.
    for (const a of [-20, -5, -1, 0, 1, 5, 20]) {
      for (const b of [-20, -5, -1, 0, 1, 5, 20]) {
        expect(smoothMin(a, b, 8)).toBeLessThanOrEqual(Math.min(a, b) + 1e-12);
      }
    }
  });

  it("only acts where the two surfaces are close together", () => {
    // Far apart, there is nothing to blend and the answer is the near one.
    expect(smoothMin(2, 60, 6)).toBeCloseTo(2, 9);
    // Equal distances is where a blend does the most: k/4 below the minimum.
    expect(smoothMin(5, 5, 8)).toBeCloseTo(5 - 8 / 4, 9);
  });

  it("is symmetric in its arguments", () => {
    expect(smoothMin(3, 9, 5)).toBeCloseTo(smoothMin(9, 3, 5), 12);
  });
});

describe("combining fields", () => {
  it("unions two balls sharply when told to", () => {
    const pair = union([ball(40, [-15, 0, 0]), ball(40, [15, 0, 0])]);
    // Each ball's own surface is still its own surface.
    expect(at(pair, [-35, 0, 0])).toBeCloseTo(0, 12);
    expect(at(pair, [35, 0, 0])).toBeCloseTo(0, 12);
    // And the waist between them is a crease: the point above the midpoint is
    // exactly as far out as each ball says it is.
    expect(at(pair, [0, 0, 0])).toBeCloseTo(Math.hypot(15, 0, 0) - 20, 12);
  });

  it("fills the waist when blended, which is the whole point", () => {
    const sharp = union([ball(40, [-18, 0, 0]), ball(40, [18, 0, 0])]);
    const blended = union([ball(40, [-18, 0, 0]), ball(40, [18, 0, 0])], 10);
    // At the midpoint, where the two surfaces are equally near, the blended
    // field reads further inside than the sharp one — material has been added.
    expect(at(blended, [0, 0, 20])).toBeLessThan(at(sharp, [0, 0, 20]));
  });

  it("grows its box by the blend, because a blend adds material outside both", () => {
    const sharp = union([ball(40, [-18, 0, 0]), ball(40, [18, 0, 0])]);
    const blended = union([ball(40, [-18, 0, 0]), ball(40, [18, 0, 0])], 10);
    expect(boxSize(sharp.bounds)).toEqual([76, 40, 40]);
    expect(boxSize(blended.bounds)).toEqual([96, 60, 60]);
  });

  it("subtracts, keeping the original's bound", () => {
    const hollow = difference(ball(40), [ball(30)]);
    // The shell between radius 15 and 20.
    expect(at(hollow, [17.5, 0, 0])).toBeLessThan(0);
    expect(at(hollow, [0, 0, 0])).toBeGreaterThan(0);
    expect(boxSize(hollow.bounds)).toEqual([40, 40, 40]);
  });

  it("intersects down to the smaller box", () => {
    const lens = intersection([ball(40, [-10, 0, 0]), ball(40, [10, 0, 0])]);
    expect(at(lens, [0, 0, 0])).toBeLessThan(0);
    expect(at(lens, [15, 0, 0])).toBeGreaterThan(0);
    // The overlap spans x from −10 to 10 in the union of radii terms.
    expect(lens.bounds.min[0]).toBeCloseTo(-10, 6);
    expect(lens.bounds.max[0]).toBeCloseTo(10, 6);
  });

  it("passes a single field straight through", () => {
    const one = ball(10);
    expect(union([one])).toBe(one);
    expect(intersection([one])).toBe(one);
    expect(difference(one, [])).toBe(one);
  });

  it("refuses an empty combination rather than inventing a shape", () => {
    expect(() => union([])).toThrow(/at least one field/);
    expect(() => intersection([])).toThrow(/at least one field/);
  });
});

describe("boxes", () => {
  it("unions to the smallest box containing both", () => {
    expect(unionBox({ min: [0, 0, 0], max: [10, 10, 10] }, { min: [-5, 2, 3], max: [5, 20, 4] })).toEqual({
      min: [-5, 0, 0],
      max: [10, 20, 10],
    });
  });

  it("pads in every direction", () => {
    expect(padBox({ min: [0, 0, 0], max: [10, 10, 10] }, 2)).toEqual({
      min: [-2, -2, -2],
      max: [12, 12, 12],
    });
  });
});

describe("a tapered cone", () => {
  // From a 40 mm ball at the origin to a 10 mm one 100 mm along X.
  const c = cone(40, 10, [0, 0, 0], [100, 0, 0]);

  it("is each end's own radius at that end", () => {
    expect(at(c, [-20, 0, 0])).toBeCloseTo(0, 9);
    expect(at(c, [105, 0, 0])).toBeCloseTo(0, 9);
    expect(at(c, [0, 0, 0])).toBeCloseTo(-20, 9);
  });

  it("tapers between them, so a point halfway is between the two radii", () => {
    // The surface at the midpoint is not at 20 or at 5 but between — and on the
    // slanted side, which is the whole point of having this shape.
    const halfway = 50;
    let surface = 0;
    for (let r = 0; r < 30; r += 0.01) {
      if (at(c, [halfway, r, 0]) >= 0) {
        surface = r;
        break;
      }
    }
    expect(surface).toBeGreaterThan(5);
    expect(surface).toBeLessThan(20);
  });

  it("comes to a point when one end has no size", () => {
    // What an ear needs. A 0.02 mm tip rather than 0, because a true zero
    // radius makes the distance undefined at the apex.
    const pointed = cone(30, 0.02, [0, 0, 0], [0, 0, 60]);
    expect(at(pointed, [0, 0, 60])).toBeLessThan(0.02);
    expect(at(pointed, [0, 0, 62])).toBeGreaterThan(0);
    // And it is genuinely narrower near the tip than near the base.
    expect(at(pointed, [6, 0, 50])).toBeGreaterThan(at(pointed, [6, 0, 5]));
  });

  it("degenerates to the larger ball when the taper is steeper than the gap", () => {
    // A 40 mm ball and a 4 mm one only 2 mm apart: the small one is inside the
    // large one and there is no cone. Better a ball than a NaN.
    const swallowed = cone(40, 4, [0, 0, 0], [2, 0, 0]);
    expect(at(swallowed, [0, 0, 0])).toBeCloseTo(-20, 6);
    expect(at(swallowed, [20, 0, 0])).toBeCloseTo(0, 6);
  });

  it("bounds both ends and their own radii", () => {
    expect(c.bounds).toEqual({ min: [-20, -20, -20], max: [105, 20, 20] });
  });

  it("is a rod when both ends match", () => {
    const even = cone(20, 20, [0, 0, 0], [100, 0, 0]);
    const asRod = rod(20, [0, 0, 0], [100, 0, 0]);
    for (const p of [[50, 0, 0], [50, 10, 0], [-5, 0, 0], [50, 0, 15]] as Vec3[]) {
      expect(at(even, p)).toBeCloseTo(at(asRod, p), 6);
    }
  });
});

describe("an ellipsoid", () => {
  const e = ellipsoid([60, 40, 20]);

  it("is exactly on its surface along each axis", () => {
    // Where the approximation is exact, which is the half-size on each axis.
    expect(at(e, [30, 0, 0])).toBeCloseTo(0, 6);
    expect(at(e, [0, 20, 0])).toBeCloseTo(0, 6);
    expect(at(e, [0, 0, 10])).toBeCloseTo(0, 6);
  });

  it("is inside at the centre and outside beyond it", () => {
    expect(at(e, [0, 0, 0])).toBeLessThan(0);
    expect(at(e, [40, 0, 0])).toBeGreaterThan(0);
    expect(at(e, [0, 0, 15])).toBeGreaterThan(0);
  });

  it("is a sphere when all three sizes match", () => {
    const round = ellipsoid([40, 40, 40]);
    const sphere = ball(40);
    for (const p of [[20, 0, 0], [0, 0, 0], [12, 16, 0], [30, 0, 0]] as Vec3[]) {
      expect(at(round, p)).toBeCloseTo(at(sphere, p), 6);
    }
  });

  it("bounds itself exactly", () => {
    expect(boxSize(e.bounds)).toEqual([60, 40, 20]);
  });
});
