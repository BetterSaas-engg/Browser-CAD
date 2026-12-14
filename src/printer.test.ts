import { describe, expect, it } from "vitest";
import { BED_SIZE_MM, bedAdvice, describeSize } from "./printer";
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

describe("advice about the bed", () => {
  it("says nothing about a part that fits", () => {
    expect(bedAdvice([200, 200, 200])).toBeNull();
  });

  it("says nothing about a part that is exactly the bed", () => {
    // A part designed at the limit measures 256 plus or minus a hair once it
    // has been through a boolean; warning about that would be noise.
    expect(bedAdvice([BED_SIZE_MM, BED_SIZE_MM, BED_SIZE_MM])).toBeNull();
    expect(bedAdvice([BED_SIZE_MM + 0.0005, 10, 10])).toBeNull();
  });

  it("names the axis that does not fit, and the measurement", () => {
    const advice = bedAdvice([300, 120, 40]);
    expect(advice).toContain("300 × 120 × 40 mm");
    expect(advice).toContain("in X");
    expect(advice).not.toContain("and Y");
  });

  it("names every axis that does not fit", () => {
    expect(bedAdvice([300, 300, 300])).toContain("in X and Y and Z");
  });

  it("is advice, not a refusal — it says the part still exports", () => {
    // D39's principle: a printability judgement belongs to the user. Nothing
    // here blocks a build or an export, and the message has to say so or it
    // reads like a wall.
    expect(bedAdvice([300, 10, 10])).toContain("still exports");
  });
});
