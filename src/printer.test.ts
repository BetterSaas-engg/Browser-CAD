import { describe, expect, it } from "vitest";
import { BED_SIZE_MM, describeSize } from "./printer";
import { MAX_MM } from "./shapes/shapeLibrary";
import { POSITION_LIMIT_MM } from "./design";

describe("the bed is one number", () => {
  it("is what the shape library and the design format both use", () => {
    // Three copies of 256 is how the limit on a parameter ends up disagreeing
    // with the advice about whether the part fits (D48's lesson, applied).
    expect(MAX_MM).toBe(BED_SIZE_MM);
    expect(POSITION_LIMIT_MM).toBe(BED_SIZE_MM);
  });
});

describe("describing a size", () => {
  it("reads like a caliper", () => {
    expect(describeSize([40, 30, 20])).toBe("40 × 30 × 20 mm");
  });

  it("trims float noise rather than printing it", () => {
    // Bounding boxes come back from OpenCascade, not from arithmetic.
    expect(describeSize([39.999999998, 30.000000001, 20])).toBe("40 × 30 × 20 mm");
  });

  it("keeps detail that is real", () => {
    expect(describeSize([12.34, 5.6, 0.8])).toBe("12.34 × 5.6 × 0.8 mm");
  });
});

/*
 * The bed-fit cases live in `footprint.test.ts` now.
 *
 * They moved when the test stopped being about a rectangle: whether a part fits
 * is a question about its actual outline (D78), so it belongs beside the hull
 * arithmetic that answers it. What stays here is what is genuinely about the
 * machine's numbers rather than about a shape.
 */
