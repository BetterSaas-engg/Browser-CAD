/**
 * Does the example in Claude's instructions actually build?
 *
 * One test, in its own file because it needs the kernel and the fonts while the
 * rest of the AI tests need neither.
 *
 * It is the most important test of the prompt. The model is shown exactly one
 * complete script, and whatever that script does is what it will copy — so an
 * example calling a function that does not exist, or passing arguments in the
 * wrong order, or producing something that will not build, teaches the wrong
 * thing with every request. No amount of careful wording elsewhere in a prompt
 * survives a broken example. The same reasoning put the old JSON example through
 * the real validator (D66); this puts the script through the real kernel.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { setOC } from "replicad";
import initOpenCascade from "replicad-opencascadejs";
import { loadBundledFontsFromDisk } from "../shapes/bundledFonts.node";
import { buildScriptShape } from "../kernel/build";
import { findMeshProblem, findShapeProblem } from "../kernel/soundness";
import { toPartMesh } from "../kernel/build";
import { bedAdvice } from "../printer";
import { EXAMPLE_SCRIPT } from "./instructions";
import { bodyBounds, bodyVolume } from "../organic/body";
import { exactOf } from "../organic/exactOf";

beforeAll(async () => {
  setOC(await initOpenCascade());
  await loadBundledFontsFromDisk();
}, 120_000);

describe("the worked example", () => {
  it("builds a sound solid, through the path the app uses", () => {
    const { body } = buildScriptShape(EXAMPLE_SCRIPT, {});
    expect(findShapeProblem(exactOf(body))).toBeNull();
    expect(findMeshProblem(toPartMesh(exactOf(body)))).toBeNull();
  });

  it("builds the part it says it does", () => {
    const { body } = buildScriptShape(EXAMPLE_SCRIPT, {});
    const { min, max } = bodyBounds(body);

    // A 60 x 20 x 8 mm name tag, as the description asks for. Rounding the top
    // rim does not change any of the three — it takes material off the corner,
    // not off the extent — so this is checked to a thousandth of a millimetre,
    // which is as close as a bounding box read off a boolean gets.
    expect(max[0] - min[0]).toBeCloseTo(60, 3);
    expect(max[1] - min[1]).toBeCloseTo(20, 3);
    expect(max[2] - min[2]).toBeCloseTo(8, 3);

    // Sitting on the bed, and comfortably inside it.
    expect(min[2]).toBeCloseTo(0, 6);
    expect(bedAdvice([max[0] - min[0], max[1] - min[1], max[2] - min[2]])).toBeNull();
  });

  it("declares the parameters it claims to, and they work", () => {
    const { declared, notes } = buildScriptShape(EXAMPLE_SCRIPT, {});
    expect(declared.map((p) => p.key)).toEqual(["length", "width", "thickness"]);
    expect(notes).toHaveLength(1);

    // And the parameters are real: changing one changes the part.
    const longer = buildScriptShape(EXAMPLE_SCRIPT, { length: 100 });
    const { min, max } = bodyBounds(longer.body);
    expect(max[0] - min[0]).toBeCloseTo(100, 1);
  });

  it("removes material for the hole and the engraving, rather than missing the part", () => {
    /*
     * The failure this guards against is a feature placed where it touches
     * nothing: a `.move` with the wrong sign puts the lettering beside the
     * plate instead of in it, the part still builds, and the example looks
     * fine. Comparing against the plain plate catches it.
     */
    const made = bodyVolume(buildScriptShape(EXAMPLE_SCRIPT, {}).body);
    const plainPlate = bodyVolume(
      buildScriptShape("return roundedRect(60, 20, 5).extrude(8);", {}).body,
    );

    // A 4 mm hole through 8 mm of plate is about 100 mm³ on its own.
    expect(made).toBeLessThan(plainPlate - 100);
    // And not so much less that the whole top has gone.
    expect(made).toBeGreaterThan(plainPlate * 0.8);
  });
});
