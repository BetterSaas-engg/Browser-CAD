/**
 * Which failures are refusals.
 *
 * The distinction matters to exactly one person: whoever is looking at the
 * screen. A refusal is the app saying "this design cannot be built, here is
 * why"; a failure is the app saying "something broke". Reporting the first as
 * the second — which is what "Kernel error: Could not build the design: Noto
 * Sans has no glyph for …" did — turns an ordinary typo into something that
 * looks like a bug worth reporting (D67).
 *
 * So these tests are about the *class* of the thrown error, not its message.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { setOC } from "replicad";
import initOpenCascade from "replicad-opencascadejs";
import { buildDesign, buildDesignShape } from "./build";
import { loadBundledFontsFromDisk } from "../shapes/bundledFonts.node";
import { importSvgOutline } from "../svg/importSvg";
import { DESIGN_VERSION, newItem } from "../design";
import { DesignRefusal, isRefusal, refuse } from "../refusal";
import { BED_SIZE_MM } from "../printer";
import type { Design, DesignItem } from "../design";
import { bodyBounds, bodyVolume } from "../organic/body";

beforeAll(async () => {
  setOC(await initOpenCascade());
  await loadBundledFontsFromDisk();
}, 120_000);

const design = (...items: DesignItem[]): Design => ({ version: DESIGN_VERSION, items });
const at = (item: DesignItem, x: number, y: number, z: number): DesignItem => ({
  ...item,
  position: { x, y, z },
});

/** A path that crosses itself, which OpenCascade cannot make a valid face from. */
const BOWTIE = "M 0 0 L 10 10 L 10 0 L 0 10 Z";
const outlineOf = (d: string) =>
  importSvgOutline(`<svg xmlns="http://www.w3.org/2000/svg"><path d="${d}"/></svg>`).outline;

/** What was actually thrown, so the class can be asserted on. */
function thrownBy(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    return error;
  }
  throw new Error("Expected this to throw, and it did not.");
}

describe("the refusal type itself", () => {
  it("is an Error, so everything that catches Errors still catches it", () => {
    const error = thrownBy(() => refuse("no"));
    expect(error).toBeInstanceOf(Error);
    expect(error).toBeInstanceOf(DesignRefusal);
    expect((error as Error).message).toBe("no");
  });

  it("is distinguishable from a plain Error", () => {
    expect(isRefusal(new Error("boom"))).toBe(false);
    expect(isRefusal(new DesignRefusal("no"))).toBe(true);
    expect(isRefusal("a string")).toBe(false);
    expect(isRefusal(undefined)).toBe(false);
  });

  it("names itself, so a console line reads as a refusal", () => {
    expect(new DesignRefusal("no").name).toBe("DesignRefusal");
  });
});

describe("a design that cannot be built is refused, not failed", () => {
  const cases: [string, () => unknown][] = [
    ["an empty design", () => buildDesignShape(design())],
    [
      "a design that starts with a cut",
      () => buildDesignShape(design(newItem("box", { width: 10, depth: 10, height: 10 }, "cut"))),
    ],
    [
      "a cut that removes everything",
      () =>
        buildDesignShape(
          design(
            newItem("box", { width: 10, depth: 10, height: 10 }),
            at(newItem("box", { width: 50, depth: 50, height: 50 }, "cut"), 0, 0, -20),
          ),
        ),
    ],
    [
      // The reason this work was done. A character the font has no glyph for is
      // a typo, and it used to be announced as a kernel crash.
      "text holding a character the font cannot draw",
      () =>
        buildDesignShape(
          design(newItem("text", { text: "SNOW ☃", letterHeight: 10, depth: 2, font: "sans" })),
        ),
    ],
    [
      "text that is only spaces",
      () =>
        buildDesignShape(
          design(newItem("text", { text: "   ", letterHeight: 10, depth: 2, font: "sans" })),
        ),
    ],
    [
      "an outline that crosses itself",
      () =>
        buildDesignShape(
          design(newItem("outline", { outline: outlineOf(BOWTIE), size: 40, depth: 2 })),
        ),
    ],
  ];

  it.each(cases)("%s", (_label, run) => {
    const error = thrownBy(run);
    expect(error).toBeInstanceOf(DesignRefusal);
  });

  it("still says what is wrong and names the item", () => {
    // The class is new; the messages are not, and they were the good part.
    const error = thrownBy(() =>
      buildDesignShape(
        design(newItem("text", { text: "SNOW ☃", letterHeight: 10, depth: 2, font: "sans" })),
      ),
    ) as Error;
    expect(error.message).toMatch(/no glyph for/);
    expect(error.message).toMatch(/U\+2603/);
    expect(error.message).toMatch(/character 6 of 6/);
    // And it still says what to do about it, which is the whole value of it.
    expect(error.message).toMatch(/Remove it or choose another font/);
  });
});

describe("a fault of ours stays a failure", () => {
  it("does not dress up an unknown shape id as a refusal", () => {
    /*
     * Nothing a user does can produce this: the validator refuses an unknown
     * shape for a file and for anything the AI writes, long before the kernel
     * sees it. Reaching here means our own code skipped validation, which is a
     * bug and should read as one — stack and all.
     */
    const error = thrownBy(() => buildDesignShape(design(newItem("sausage", {}))));
    expect(error).toBeInstanceOf(Error);
    expect(isRefusal(error)).toBe(false);
    expect((error as Error).message).toMatch(/Unknown shape "sausage"/);
  });
});

describe("what a build reports back", () => {
  it("measures the part, so the page can show its size", () => {
    const { volumeMm3, sizeMm } = buildDesign(design(newItem("box", { width: 40, depth: 30, height: 20 })));
    expect(volumeMm3).toBeCloseTo(24_000, 6);
    expect(sizeMm[0]).toBeCloseTo(40, 6);
    expect(sizeMm[1]).toBeCloseTo(30, 6);
    expect(sizeMm[2]).toBeCloseTo(20, 6);
  });

  it("measures the combination, not the largest item", () => {
    // Two 40 mm boxes 100 mm apart span 140 mm, which is the number that
    // decides whether this fits the bed.
    const { sizeMm } = buildDesign(
      design(
        newItem("box", { width: 40, depth: 40, height: 10 }),
        at(newItem("box", { width: 40, depth: 40, height: 10 }), 100, 0, 0),
      ),
    );
    expect(sizeMm[0]).toBeCloseTo(140, 6);
    expect(sizeMm[0]).toBeLessThan(BED_SIZE_MM);
  });
});

/*
 * ---------------------------------------------------------------------------
 * Where a finished part ends up (D83)
 * ---------------------------------------------------------------------------
 */

describe("the finished part is centred on the origin and sits on the bed", () => {
  /** Where the part sits: its centre in X and Y, and its lowest Z. */
  const seatOf = (d: Design) => {
    const { min, max } = bodyBounds(buildDesignShape(d));
    return { x: (min[0] + max[0]) / 2, y: (min[1] + max[1]) / 2, z: min[2] };
  };

  it("centres a script whose coordinates run from the origin", () => {
    /*
     * The bug AK found. A shoe's stations are naturally written `at: 0` to
     * `at: length`, so the sole began at the origin and ran 285 mm off the side
     * of the grid. Asking every script to end with the same centring arithmetic
     * would be the app failing to do its job once.
     */
    const sole = {
      version: DESIGN_VERSION,
      script: {
        source:
          "return loft([" +
          "{ profile: rect(40, 12), at: 0 }," +
          "{ profile: rect(60, 12), at: 100 }," +
          "{ profile: rect(30, 12), at: 200 }" +
          '], { axis: "X" });',
        params: {},
      },
    };
    const seat = seatOf(sole);
    expect(seat.x).toBeCloseTo(0, 6);
    expect(seat.y).toBeCloseTo(0, 6);
    expect(seat.z).toBeCloseTo(0, 6);
  });

  it("centres a design built from items, however they were placed", () => {
    // D21 re-seated in Z alone and left X and Y out, which did not show while
    // every design was one library shape centred by construction.
    const offset = design(
      newItem("box", { width: 40, depth: 30, height: 10 }),
      at(newItem("box", { width: 20, depth: 20, height: 10 }), 100, 60, 0),
    );
    const seat = seatOf(offset);
    expect(seat.x).toBeCloseTo(0, 6);
    expect(seat.y).toBeCloseTo(0, 6);
    expect(seat.z).toBeCloseTo(0, 6);
  });

  it("moves the part without changing its shape", () => {
    // Centring is a translation: the same material, the same size, somewhere
    // else. Anything more would be the app editing the design.
    const far = design(at(newItem("box", { width: 40, depth: 30, height: 10 }), 120, 90, 55));
    const { min, max } = bodyBounds(buildDesignShape(far));
    expect(max[0] - min[0]).toBeCloseTo(40, 6);
    expect(max[1] - min[1]).toBeCloseTo(30, 6);
    expect(max[2] - min[2]).toBeCloseTo(10, 6);
  });

  it("keeps the parts of a design in their places relative to each other", () => {
    // Centring the whole part must not re-centre each piece of it: a post 30 mm
    // to the right of a base stays 30 mm to the right of it.
    const assembled = design(
      newItem("box", { width: 80, depth: 40, height: 10 }),
      at(newItem("cylinder", { diameter: 10, height: 30 }), 30, 0, 10),
    );
    const { min, max } = bodyBounds(buildDesignShape(assembled));
    // The base spans 80 mm; the post pushes the top to 40 mm. Centred, the base
    // runs from −40 to +40 and the post still stands over +30.
    expect(max[0] - min[0]).toBeCloseTo(80, 6);
    expect(max[2] - min[2]).toBeCloseTo(40, 6);
    expect((min[0] + max[0]) / 2).toBeCloseTo(0, 6);
  });

  it("leaves a part that is already centred exactly where it is", () => {
    // No translation at all, so nothing can drift by a float's worth.
    const centred = design(newItem("box", { width: 40, depth: 30, height: 20 }));
    const seat = seatOf(centred);
    expect(seat.x).toBe(0);
    expect(seat.y).toBe(0);
    expect(seat.z).toBe(0);
  });

  it("does not change what a script measures of its own work", () => {
    /*
     * Centring happens after the script has returned, so a `bounds()` read
     * inside it still describes the part as the script built it. A script that
     * depended on its own coordinates — this one puts a hole at the far end,
     * found by measuring — must come out the same either way.
     */
    const measured = {
      version: DESIGN_VERSION,
      script: {
        source:
          "const bar = rect(100, 20).extrude(10).move(50, 0, 0);\n" +
          "const end = bar.bounds().max[0];\n" +
          "return bar.cut(cylinder(8, 40).move(end - 10, 0, -5));",
        params: {},
      },
    };
    const { min, max } = bodyBounds(buildDesignShape(measured));
    expect(max[0] - min[0]).toBeCloseTo(100, 6);
    expect((min[0] + max[0]) / 2).toBeCloseTo(0, 6);
    // The hole is real, and it is at one end rather than in the middle.
    expect(bodyVolume(buildDesignShape(measured))).toBeLessThan(100 * 20 * 10);
    expect(bodyVolume(buildDesignShape(measured))).toBeGreaterThan(100 * 20 * 10 - Math.PI * 16 * 10 - 1);
  });
});
