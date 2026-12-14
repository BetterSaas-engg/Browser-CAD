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
