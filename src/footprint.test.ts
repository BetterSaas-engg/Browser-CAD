import { describe, expect, it } from "vitest";
import { bestAngle, convexHull2D, footprintOfVertices, sizeAtAngle } from "./footprint";
import type { Point2 } from "./footprint";
import { BED_SIZE_MM, bedAdvice, bedFit } from "./printer";

/**
 * A men's US 9 sole outline, to scale.
 *
 * 285 mm long and 100 mm at the widest, with the proportions a last actually
 * has: the ball of the foot about 70% of the way forward, a waist narrower than
 * either end, a heel around 62 mm, and both ends rounded off rather than square.
 * Deliberately **not symmetric** about its long axis — the medial side carries
 * more width through the arch than the lateral side, as a real last does.
 *
 * This is the fixture the whole footprint idea turns on: a rectangle is the
 * wrong model of it, and the difference is whether a sole has to be sawn in half
 * to be printed.
 */
function soleOutline(length = 285, widest = 100): Point2[] {
  /** Width profile: distance along the sole (0 heel, 1 toe) → total width. */
  const stations: [number, number][] = [
    [0.0, 0],
    [0.03, 44],
    [0.08, 58],
    [0.16, 62],
    [0.3, 60],
    [0.45, 66],
    [0.6, 88],
    [0.7, 100],
    [0.8, 96],
    [0.9, 78],
    [0.97, 50],
    [1.0, 0],
  ];

  const medial: Point2[] = [];
  const lateral: Point2[] = [];
  for (const [t, width] of stations) {
    const x = t * length - length / 2;
    const half = (width / 2) * (widest / 100);
    // The medial side is fuller through the arch; the lateral side is straighter.
    const arch = Math.max(0, 1 - Math.abs(t - 0.38) / 0.25);
    medial.push([x, half * (1 + 0.12 * arch)]);
    lateral.push([x, -half * (1 - 0.06 * arch)]);
  }
  return [...medial, ...lateral.reverse()];
}

describe("the convex hull", () => {
  it("wraps a square, dropping a point inside it", () => {
    const hull = convexHull2D([
      [0, 0],
      [10, 0],
      [10, 10],
      [0, 10],
      [5, 5],
    ]);
    expect(hull).toHaveLength(4);
    expect(hull).not.toContainEqual([5, 5]);
  });

  it("drops points along an edge, which are not corners", () => {
    const hull = convexHull2D([
      [0, 0],
      [5, 0],
      [10, 0],
      [10, 10],
      [0, 10],
    ]);
    expect(hull).toHaveLength(4);
  });

  it("survives degenerate input rather than throwing", () => {
    expect(convexHull2D([])).toEqual([]);
    expect(convexHull2D([[1, 2]])).toEqual([[1, 2]]);
    expect(convexHull2D([[1, 2], [3, 4]])).toHaveLength(2);
    // Collinear points have no area; whatever comes back must not be garbage.
    expect(convexHull2D([[0, 0], [1, 1], [2, 2]]).length).toBeGreaterThan(0);
  });

  it("reads a mesh's vertices as a footprint, flattening Z away", () => {
    // A 10 mm cube's eight corners cast a 10 × 10 square shadow.
    const vertices = new Float32Array([
      0, 0, 0, 10, 0, 0, 10, 10, 0, 0, 10, 0, 0, 0, 5, 10, 0, 5, 10, 10, 5, 0, 10, 5,
    ]);
    const hull = footprintOfVertices(vertices);
    expect(hull).toHaveLength(4);
    expect(sizeAtAngle(hull, 0)).toEqual({ width: 10, depth: 10 });
  });
});

describe("turning a footprint", () => {
  it("measures a square as the same at 0 and 90 degrees, wider at 45", () => {
    const square: Point2[] = [[-5, -5], [5, -5], [5, 5], [-5, 5]];
    expect(sizeAtAngle(square, 0).width).toBeCloseTo(10, 6);
    expect(sizeAtAngle(square, 90).width).toBeCloseTo(10, 6);
    expect(sizeAtAngle(square, 45).width).toBeCloseTo(10 * Math.SQRT2, 6);
  });

  it("finds the smallest square box, which for a bar means turning it", () => {
    /*
     * Not the smallest *footprint* — the smallest larger side, because a square
     * bed is what it has to go into. A 100 × 10 bar laid along X needs 100 mm in
     * one direction; turned to 45° it needs (100 + 10)/√2 = 77.8 in both, which
     * is the better answer for a square and is what this is looking for.
     */
    const bar: Point2[] = [[-50, -5], [50, -5], [50, 5], [-50, 5]];
    const best = bestAngle(bar);
    expect(best.degrees).toBeCloseTo(45, 0);
    expect(Math.max(best.width, best.depth)).toBeCloseTo(110 / Math.SQRT2, 1);
    expect(Math.max(best.width, best.depth)).toBeLessThan(100);
  });

  it("gives the same answer however the part was drawn", () => {
    // The search is over absolute angles, so a part someone drew at 30° must
    // come out the same size as the same part drawn straight.
    const bar: Point2[] = [[-50, -5], [50, -5], [50, 5], [-50, 5]];
    const radians = Math.PI / 6;
    const turned: Point2[] = bar.map(([x, y]) => [
      x * Math.cos(radians) - y * Math.sin(radians),
      x * Math.sin(radians) + y * Math.cos(radians),
    ]);

    const straight = bestAngle(bar);
    const askew = bestAngle(turned);
    expect(Math.max(askew.width, askew.depth)).toBeCloseTo(
      Math.max(straight.width, straight.depth),
      1,
    );
    // And the angle it reports is measured from where the part actually is.
    expect(askew.degrees).toBeCloseTo(15, 0);
  });
});

describe("a real sole on a real bed", () => {
  const sole = convexHull2D(soleOutline());

  it("is the size a US 9 sole should be", () => {
    const flat = sizeAtAngle(sole, 0);
    expect(flat.width).toBeCloseTo(285, 0);
    expect(flat.depth).toBeGreaterThan(95);
    expect(flat.depth).toBeLessThan(110);
  });

  it("fits the bed when turned, which the bounding rectangle denies", () => {
    /*
     * The correction that produced this file. Treating the sole as its 285 × 100
     * bounding rectangle gives (285 + 100) / √2 = 272 mm each way at 45°, past
     * the 256 mm bed, and the conclusion "cut it in half". The real outline is
     * narrow and rounded exactly where a diagonal needs the room, and comes to
     * something closer to 215 mm — comfortably inside.
     */
    const best = bestAngle(sole);
    expect(Math.max(best.width, best.depth)).toBeLessThan(BED_SIZE_MM);
    expect(best.degrees).toBeGreaterThan(20);
    expect(best.degrees).toBeLessThan(70);

    const result = bedFit([285, 100, 25], sole);
    expect(result.fit).toBe("fits-turned");
  });

  it("is advised with the angle to turn it to", () => {
    const advice = bedAdvice([285, 100, 25], sole);
    expect(advice).toMatch(/fits if you turn it about \d+(\.\d+)?°/);
    expect(advice).toMatch(/Auto arrange/);
  });

  it("does not need splitting, so nothing says it does", () => {
    expect(bedAdvice([285, 100, 25], sole)).not.toMatch(/split/i);
  });

  it("is refused once it genuinely cannot fit, however it is turned", () => {
    // A sole for a giant: 420 mm long, scaled in both directions.
    const huge = convexHull2D(soleOutline(420, 148));
    const size = sizeAtAngle(huge, 0);
    const result = bedFit([size.width, size.depth, 25], huge);
    expect(result.fit).toBe("too-big");
    expect(bedAdvice([size.width, size.depth, 25], huge)).toMatch(/split it into pieces/);
  });
});

describe("falling back when there is no footprint", () => {
  it("uses the bounding box, and says a sole-sized rectangle will not fit", () => {
    // Without an outline there is nothing better to go on. The old, pessimistic
    // answer — which is the right one for something that really is a rectangle.
    expect(bedFit([285, 100, 25]).fit).toBe("too-big");
  });

  it("still fits a long thin rectangle diagonally", () => {
    expect(bedFit([300, 10, 20]).fit).toBe("fits-turned");
  });

  it("says nothing at all about a part that fits square on", () => {
    expect(bedAdvice([200, 200, 200])).toBeNull();
    expect(bedFit([BED_SIZE_MM, BED_SIZE_MM, BED_SIZE_MM]).fit).toBe("fits");
  });

  it("treats height on its own, since nothing can be turned out of it", () => {
    const tall = bedFit([10, 10, 300]);
    expect(tall.fit).toBe("too-big");
    expect(bedAdvice([10, 10, 300])).toMatch(/taller than/i);
  });
});
