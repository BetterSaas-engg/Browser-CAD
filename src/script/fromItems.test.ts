/**
 * Converting items to a script.
 *
 * The test that matters is not what the text looks like — it is that **the
 * script builds the same part**. So most of these build the design both ways
 * and compare the volume and the bounding box, which also makes this a
 * cross-check of one lane against the other: if `polygon` disagreed with the
 * library's hexagonal prism, or a rotation were applied in the wrong order,
 * these would catch it.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { setOC } from "replicad";
import initOpenCascade from "replicad-opencascadejs";
import { loadBundledFontsFromDisk } from "../shapes/bundledFonts.node";
import { buildItemsShape, buildScriptShape } from "../kernel/build";
import { DESIGN_VERSION, newItem } from "../design";
import type { DesignItem, ItemDesign } from "../design";
import { SHAPES, defaultsFor } from "../shapes/shapeLibrary";
import { CONVERTIBLE_SHAPES, scriptFromItems } from "./fromItems";
import { HEART_OUTLINE } from "../svg/heart";
import { bodyBounds, bodyVolume } from "../organic/body";

beforeAll(async () => {
  setOC(await initOpenCascade());
  await loadBundledFontsFromDisk();
}, 120_000);

const design = (...items: DesignItem[]): ItemDesign => ({ version: DESIGN_VERSION, items });

const at = (item: DesignItem, x: number, y: number, z = 0): DesignItem => ({
  ...item,
  position: { x, y, z },
});

/** Build a design both ways and insist the parts are the same. */
function expectSamePart(itemDesign: ItemDesign): void {
  const converted = scriptFromItems(itemDesign);
  expect(converted.ok, converted.ok ? "" : converted.problem).toBe(true);
  if (!converted.ok) return;

  const fromItems = buildItemsShape(itemDesign);
  const fromScript = buildScriptShape(converted.source, {}).body;

  /*
   * A relative bound, not an absolute one, for the reason D17 gives: the
   * volumes here span four orders of magnitude.
   *
   * It is not bit-identical and cannot be. The generated script carries its
   * numbers to four decimals so a person can read and edit them, and a
   * triangular prism's across-flats is `side / √3`, which is irrational — so
   * `23.094` stands in for 23.0940107676, an error of eleven nanometres on a
   * 23 mm dimension and 0.0001% of the volume. One part per million is four
   * orders of magnitude below anything a 0.4 mm nozzle resolves, and still
   * tight enough that a genuinely wrong formula — the wrong radius convention,
   * say — would be out by percent and fail here.
   */
  const expected = bodyVolume(fromItems);
  expect(Math.abs(bodyVolume(fromScript) - expected) / expected).toBeLessThan(1e-5);

  const { min: minA, max: maxA } = bodyBounds(fromItems);
  const { min: minB, max: maxB } = bodyBounds(fromScript);
  for (let axis = 0; axis < 3; axis++) {
    // A micron, for the same reason.
    expect(minB[axis], `min on axis ${axis}`).toBeCloseTo(minA[axis], 3);
    expect(maxB[axis], `max on axis ${axis}`).toBeCloseTo(maxA[axis], 3);
  }
}

describe("every shape in the library is accounted for", () => {
  it("has a conversion, or is refused on purpose", () => {
    // Adding a shape to the library and forgetting this file would otherwise
    // produce a conversion that silently dropped the new shape.
    expect(CONVERTIBLE_SHAPES.sort()).toEqual(SHAPES.map((s) => s.id).sort());
  });

  it.each(SHAPES.filter((s) => s.id !== "outline").map((s) => [s.id, s] as const))(
    "builds the same part from a converted %s",
    (_id, shape) => {
      expectSamePart(design(newItem(shape.id, defaultsFor(shape))));
    },
  );
});

describe("placement and operations survive", () => {
  it("keeps a position", () => {
    expectSamePart(design(at(newItem("box", { width: 40, depth: 30, height: 10 }), 12, -7, 3)));
  });

  it("keeps a rotation, applied before the move as the kernel does", () => {
    // The order is the thing worth checking: rotating about the origin and then
    // translating is not the same as translating and then rotating, and the
    // generated script has to match what `placeItem` does.
    expectSamePart(
      design(
        at({ ...newItem("box", { width: 40, depth: 10, height: 10 }), rotationZ: 35 }, 20, 5, 0),
      ),
    );
  });

  it("keeps add and cut, in order", () => {
    expectSamePart(
      design(
        newItem("box", { width: 40, depth: 30, height: 10 }),
        at(newItem("cylinder", { diameter: 10, height: 30 }, "cut"), 0, 0, -10),
        at(newItem("box", { width: 6, depth: 6, height: 20 }), 15, 10, 0),
      ),
    );
  });

  it("keeps engraved text, symbols and all", () => {
    expectSamePart(
      design(
        newItem("box", { width: 80, depth: 30, height: 10 }),
        at(
          newItem("text", { text: "AK ★", letterHeight: 8, depth: 1, font: "rounded" }, "cut"),
          0,
          0,
          9,
        ),
      ),
    );
  });
});

describe("what it refuses", () => {
  it("refuses an outline, naming it and saying why", () => {
    const converted = scriptFromItems(
      design(newItem("outline", { outline: HEART_OUTLINE, size: 40, depth: 2 })),
    );
    expect(converted.ok).toBe(false);
    if (converted.ok) return;
    expect(converted.problem).toMatch(/item 1 \(outline\)/i);
    expect(converted.problem).toMatch(/path data/);
    // And says what would happen if it went ahead, which is the reason to refuse.
    expect(converted.problem).toMatch(/lose it/);
  });

  it("names every unconvertible item, not just the first", () => {
    const converted = scriptFromItems(
      design(
        newItem("box", { width: 40, depth: 30, height: 10 }),
        newItem("outline", { outline: HEART_OUTLINE, size: 40, depth: 2 }),
        newItem("outline", { outline: HEART_OUTLINE, size: 20, depth: 2 }),
      ),
    );
    expect(converted.ok).toBe(false);
    if (converted.ok) return;
    expect(converted.problem).toMatch(/item 2 \(outline\), item 3 \(outline\)/i);
  });

  it("refuses an empty design", () => {
    expect(scriptFromItems(design())).toEqual({
      ok: false,
      problem: expect.stringMatching(/nothing to convert/i),
    });
  });
});

describe("the text it writes", () => {
  it("is readable, and says where it came from", () => {
    const converted = scriptFromItems(design(newItem("box", { width: 40, depth: 30, height: 20 })));
    expect(converted.ok).toBe(true);
    if (!converted.ok) return;
    expect(converted.source).toContain("box(40, 30, 20)");
    expect(converted.source).toContain("return part;");
    expect(converted.source).toMatch(/^\/\/ Converted from the shapes/);
  });

  it("does not print float noise", () => {
    // A triangular prism's across-flats is side / √3, which is irrational. Six
    // significant figures is far past what a nozzle can place; twenty is noise.
    const converted = scriptFromItems(design(newItem("triangular-prism", { side: 40, height: 30 })));
    expect(converted.ok).toBe(true);
    if (!converted.ok) return;
    expect(converted.source).toContain("polygon(3, 23.094)");
    expect(converted.source).not.toMatch(/\d\.\d{6,}/);
  });
});
