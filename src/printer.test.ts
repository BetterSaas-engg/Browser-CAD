import { describe, expect, it } from "vitest";
import { BED_SIZE_MM, bedAdvice, bedFit, describeSize } from "./printer";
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

  it("says a long thin part will fit if it is turned", () => {
    // 300 x 10 turned 45 degrees needs 219 mm each way. The slicer will not
    // work that out for you, which is the whole reason to say it.
    expect(bedFit([300, 10, 20])).toBe("fits-turned");
    const advice = bedAdvice([300, 10, 20]);
    expect(advice).toContain("300 × 10 × 20 mm");
    expect(advice).toMatch(/turn it diagonally/i);
    expect(advice).toMatch(/will not rotate it for you/i);
  });

  it("knows a shoe sole does not fit at any angle", () => {
    /*
     * The case that justifies the arithmetic (D78). A men's US 9 sole is about
     * 285 x 100 mm. Its 302 mm diagonal is well inside the bed's 362 mm, so
     * "will it fit diagonally?" sounds like yes — and the answer is no: turned
     * to 45 degrees it needs (285 + 100) / sqrt(2) = 272 mm each way.
     */
    expect(bedFit([285, 100, 25])).toBe("too-big");
    const advice = bedAdvice([285, 100, 25]);
    expect(advice).toMatch(/will not fit .* at any angle/i);
    expect(advice).toContain("272.2 mm");
    expect(advice).toMatch(/split it into pieces/i);
  });

  it("draws the line where the arithmetic does", () => {
    // Fits turned exactly while width + depth <= 256 * sqrt(2) = 362.04.
    expect(bedFit([300, 60, 10])).toBe("fits-turned");
    expect(bedFit([300, 63, 10])).toBe("too-big");
  });

  it("treats height on its own, since nothing can be turned out of it", () => {
    expect(bedFit([10, 10, 300])).toBe("too-big");
    expect(bedAdvice([10, 10, 300])).toMatch(/taller than/i);
    expect(bedAdvice([10, 10, 300])).toMatch(/lay it on its side/i);
  });

  it("is advice, not a refusal — it says the part still exports", () => {
    // D39's principle: a printability judgement belongs to the user. Nothing
    // here blocks a build or an export, and the message has to say so or it
    // reads like a wall.
    expect(bedAdvice([285, 100, 25])).toContain("still exports");
    expect(bedAdvice([10, 10, 300])).toContain("still exports");
  });
});
