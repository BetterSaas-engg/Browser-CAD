/**
 * The script API, checked against arithmetic done by hand.
 *
 * Every volume here has a closed form, and the closed form is written out in
 * the test rather than captured from a previous run: a fillet on the four
 * upright edges of a block removes exactly `r²(4 − π)` of cross-section, and a
 * test that says so is a specification. One that says `toBeCloseTo(23757.6)`
 * is a record of whatever happened the first time.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { setOC } from "replicad";
import initOpenCascade from "replicad-opencascadejs";
import { loadBundledFontsFromDisk } from "../shapes/bundledFonts.node";
import { runDesignScript, scriptLine } from "./run";
import { DesignRefusal } from "../refusal";
import { SCRIPT_GLOBALS } from "./apiDocs";
import { createScriptApi, scriptApiNames } from "./api";
import { buildScriptShape } from "../kernel/build";
import { findShapeProblem } from "../kernel/soundness";
import { bodyBounds, bodyVolume } from "../organic/body";
import { exactOf } from "../organic/exactOf";

beforeAll(async () => {
  setOC(await initOpenCascade());
  await loadBundledFontsFromDisk();
}, 120_000);

/** Run a script and measure what it built. */
function volumeOf(source: string, params: Record<string, number> = {}): number {
  return bodyVolume(runDesignScript(source, params).body);
}

/** Run a script and read its bounding box. */
function sizeOf(source: string): [number, number, number] {
  const { min, max } = bodyBounds(runDesignScript(source).body);
  return [max[0] - min[0], max[1] - min[1], max[2] - min[2]];
}

/** The lowest and highest Z of what a script built. */
function zRange(source: string): [number, number] {
  const { min, max } = bodyBounds(runDesignScript(source).body);
  return [min[2], max[2]];
}

/** What a script threw, for checking it is a refusal and what it says. */
function refusalFrom(source: string, params: Record<string, number> = {}): DesignRefusal {
  try {
    runDesignScript(source, params);
  } catch (error) {
    if (error instanceof DesignRefusal) return error;
    throw error;
  }
  throw new Error("Expected a refusal, and the script ran.");
}

describe("the documented surface is the real one", () => {
  it("provides exactly what apiDocs says it does", () => {
    // The page builds its help and Claude's instructions from `apiDocs`, and
    // neither can be checked against the implementation at runtime. So it is
    // checked here: a function documented but not implemented would send the
    // model confidently down a path that does not exist.
    const api = createScriptApi({ values: {}, declared: [], notes: [] });
    for (const name of SCRIPT_GLOBALS) {
      expect(typeof api[name], `${name} should be a function`).toBe("function");
    }
    expect(Object.keys(api).sort()).toEqual([...SCRIPT_GLOBALS].sort());
    expect(scriptApiNames()).toEqual([...SCRIPT_GLOBALS].sort());
  });
});

describe("solids", () => {
  it("box: width × depth × height", () => {
    expect(volumeOf("return box(40, 30, 20);")).toBeCloseTo(24_000, 6);
    expect(sizeOf("return box(40, 30, 20);")).toEqual([
      expect.closeTo(40, 6),
      expect.closeTo(30, 6),
      expect.closeTo(20, 6),
    ]);
  });

  it("cylinder: πr²h", () => {
    expect(volumeOf("return cylinder(20, 50);")).toBeCloseTo(Math.PI * 100 * 50, 3);
  });

  it("sphere: 4/3 πr³, resting on the bed rather than half buried", () => {
    expect(volumeOf("return sphere(40);")).toBeCloseTo((4 / 3) * Math.PI * 8000, 1);
    expect(zRange("return sphere(40);")).toEqual([expect.closeTo(0, 6), expect.closeTo(40, 6)]);
  });

  it("cone: πh(R² + Rr + r²)/3, pointed and truncated", () => {
    expect(volumeOf("return cone(40, 0, 50);")).toBeCloseTo((Math.PI * 50 * 400) / 3, 3);
    expect(volumeOf("return cone(40, 20, 50);")).toBeCloseTo(
      ((Math.PI * 50) / 3) * (400 + 200 + 100),
      3,
    );
  });

  it("everything sits on z = 0 and is centred in x and y", () => {
    for (const source of [
      "return box(40, 30, 20);",
      "return cylinder(20, 50);",
      "return sphere(40);",
      "return cone(40, 0, 50);",
      "return rect(10, 10).extrude(5);",
      "return polyline([[0, 0], [10, 0], [0, 20]]).revolve({ angle: 90 });",
    ]) {
      const { min, max } = bodyBounds(runDesignScript(source).body);
      expect(min[2], source).toBeCloseTo(0, 6);
      // Centred in x and y, except a revolve, which is about the Z axis and so
      // spans the radius rather than straddling the origin.
      if (!source.includes("revolve")) {
        expect(min[0] + max[0], source).toBeCloseTo(0, 6);
        expect(min[1] + max[1], source).toBeCloseTo(0, 6);
      }
    }
  });
});

describe("sketches", () => {
  it("rect extrudes to a block", () => {
    expect(volumeOf("return rect(40, 30).extrude(10);")).toBeCloseTo(12_000, 6);
  });

  it("a hole cut in the sketch removes exactly πr²h", () => {
    expect(volumeOf("return rect(40, 30).cut(circle(10)).extrude(10);")).toBeCloseTo(
      12_000 - Math.PI * 25 * 10,
      3,
    );
  });

  it("polygon measures across the flats", () => {
    // A hexagon's area from its across-flats dimension is √3/2 × AF².
    expect(volumeOf("return polygon(6, 40).extrude(10);")).toBeCloseTo(
      (Math.sqrt(3) / 2) * 1600 * 10,
      3,
    );
    expect(sizeOf("return polygon(6, 40).extrude(10);")[0]).toBeCloseTo(40, 4);
  });

  it("polygon agrees with the shape library for a triangle", () => {
    // The library takes a side length; this takes across the flats, which for an
    // equilateral triangle is side / √3. `fromItems` relies on exactly this.
    const side = 40;
    expect(volumeOf(`return polygon(3, ${side / Math.sqrt(3)}).extrude(10);`)).toBeCloseTo(
      (Math.sqrt(3) / 4) * side * side * 10,
      3,
    );
  });

  it("roundedRect loses the corners a radius makes", () => {
    // Four quarter-circles replace four square corners: r²(4 − π) goes.
    const r = 5;
    expect(volumeOf(`return roundedRect(40, 30, ${r}).extrude(10);`)).toBeCloseTo(
      (40 * 30 - r * r * (4 - Math.PI)) * 10,
      3,
    );
  });

  it("polyline closes itself, and encloses what the shoelace formula says", () => {
    // An L: 40 × 30 overall with a 30 × 20 bite out of it.
    const source =
      "return polyline([[0, 0], [40, 0], [40, 10], [10, 10], [10, 30], [0, 30]]).extrude(5);";
    expect(volumeOf(source)).toBeCloseTo((40 * 10 + 10 * 20) * 5, 4);
  });

  it("path draws an arc whose sagitta is the bulge from the chord", () => {
    // A 40 × 20 rectangle with a bulge of 6 mm on one side. The area of a
    // circular segment on a chord c with sagitta s is found from the radius
    // r = (c² + 4s²) / 8s and the half-angle θ = asin(c / 2r):  r²(θ − sinθcosθ).
    const c = 20;
    const s = 6;
    const r = (c * c + 4 * s * s) / (8 * s);
    const theta = Math.asin(c / (2 * r));
    const segment = r * r * (theta - Math.sin(theta) * Math.cos(theta));
    const source = "return path(0, 0).lineTo(40, 0).arcTo(40, 20, -6).lineTo(0, 20).close().extrude(5);";
    expect(volumeOf(source)).toBeCloseTo((40 * 20 + segment) * 5, 2);
  });

  it("textSketch extrudes to lettering, and refuses a character the font lacks", () => {
    expect(volumeOf('return textSketch("AK", 10, "sans").extrude(2);')).toBeGreaterThan(0);
    // The D38 refusal survives being reached through a script.
    expect(refusalFrom('return textSketch("A☃", 10, "sans").extrude(2);').message).toMatch(
      /no glyph for/,
    );
  });

  it("offsetting inwards by more than there is to give is refused, not silently empty", () => {
    const refusal = refusalFrom("return circle(10).offset(-20).extrude(5);");
    // Named at the offset, not two operations later at the extrude.
    expect(refusal.message).toMatch(/offset a sketch/i);
    expect(refusal.message).toMatch(/encloses no area/i);
  });
});

describe("turning sketches into solids", () => {
  it("a taper narrows the top by that fraction", () => {
    // A square frustum: (A₁ + A₂ + √(A₁A₂)) h / 3 by the prismatoid rule.
    const bottom = 40 * 40;
    const top = 20 * 20;
    expect(volumeOf("return rect(40, 40).extrude(30, { taper: 0.5 });")).toBeCloseTo(
      ((bottom + top + Math.sqrt(bottom * top)) * 30) / 3,
      1,
    );
  });

  it("a twist keeps the material and changes the shape", () => {
    const straight = volumeOf("return rect(40, 20).extrude(30);");
    const twisted = volumeOf("return rect(40, 20).extrude(30, { twist: 90 });");
    expect(twisted).toBeGreaterThan(0);
    // Twisting shears the solid, so the volume is close but not identical, and
    // the footprint definitely changes.
    expect(twisted).toBeLessThan(straight * 1.05);
    expect(sizeOf("return rect(40, 20).extrude(30, { twist: 90 });")[1]).toBeGreaterThan(20);
  });

  it("revolve reads the sketch as radius and height", () => {
    // The same cone, by revolving a triangle: 20 mm radius, 50 mm tall.
    expect(volumeOf("return polyline([[0, 0], [20, 0], [0, 50]]).revolve();")).toBeCloseTo(
      (Math.PI * 50 * 400) / 3,
      2,
    );
  });

  it("revolve through part of a turn gives that fraction of the solid", () => {
    const whole = volumeOf("return polyline([[0, 0], [20, 0], [0, 50]]).revolve();");
    const half = volumeOf("return polyline([[0, 0], [20, 0], [0, 50]]).revolve({ angle: 180 });");
    expect(half).toBeCloseTo(whole / 2, 2);
  });

  it("loft between two identical circles is a cylinder", () => {
    expect(
      volumeOf("return loft([{ profile: circle(40), z: 0 }, { profile: circle(40), z: 30 }]);"),
    ).toBeCloseTo(Math.PI * 400 * 30, 1);
  });

  it("loft between different profiles lands between their prisms", () => {
    const source =
      "return loft([{ profile: circle(40), z: 0 }, { profile: rect(20, 20), z: 30 }], { ruled: true });";
    const volume = volumeOf(source);
    expect(volume).toBeLessThan(Math.PI * 400 * 30);
    expect(volume).toBeGreaterThan(20 * 20 * 30);
    expect(zRange(source)).toEqual([expect.closeTo(0, 6), expect.closeTo(30, 6)]);
  });

  it("refuses a loft with one section", () => {
    expect(refusalFrom("return loft([{ profile: circle(10), z: 0 }]);").message).toMatch(
      /at least two sections/i,
    );
  });
});

describe("combining and moving", () => {
  it("add fuses, and overlapping material is not counted twice", () => {
    expect(volumeOf("return box(10, 10, 10).add(box(10, 10, 10).move(4, 0, 0));")).toBeCloseTo(
      2 * 1000 - 6 * 10 * 10,
      4,
    );
  });

  it("cut removes, and a cut that misses changes nothing", () => {
    expect(volumeOf("return box(10, 10, 10).cut(box(5, 5, 5).move(100, 0, 0));")).toBeCloseTo(1000, 6);
  });

  it("intersect keeps only what is shared", () => {
    // A 40 cube centred in XY from z 0 to 40, met by a 50 sphere resting on the
    // bed: the shared part is less than either and more than nothing.
    const volume = volumeOf("return box(40, 40, 40).intersect(sphere(50));");
    expect(volume).toBeGreaterThan(0);
    expect(volume).toBeLessThan(40 * 40 * 40);
  });

  it("rotate turns about any axis, which is what the item lane could not do", () => {
    // 40 × 20 × 10 turned a quarter turn about X measures 40 × 10 × 20.
    expect(sizeOf('return box(40, 20, 10).rotate(90, "X");')).toEqual([
      expect.closeTo(40, 6),
      expect.closeTo(10, 6),
      expect.closeTo(20, 6),
    ]);
    expect(sizeOf('return box(40, 20, 10).rotate(90, "Y");')).toEqual([
      expect.closeTo(10, 6),
      expect.closeTo(20, 6),
      expect.closeTo(40, 6),
    ]);
  });

  it("mirror reflects in a plane", () => {
    // A block pushed to +x, mirrored in YZ, lands at −x; fusing the two gives a
    // part symmetric about the origin and twice the material.
    const source = "const a = box(10, 10, 10).move(20, 0, 0); return a.add(a.mirror(\"YZ\"));";
    expect(volumeOf(source)).toBeCloseTo(2000, 4);
    const { min, max } = bodyBounds(runDesignScript(source).body);
    expect(min[0]).toBeCloseTo(-25, 4);
    expect(max[0]).toBeCloseTo(25, 4);
  });

  it("scale multiplies the volume by the cube of the factor", () => {
    expect(volumeOf("return box(10, 10, 10).scale(2);")).toBeCloseTo(8000, 4);
  });

  it("refuses arguments that are not numbers, rather than building NaN geometry", () => {
    expect(refusalFrom("return box(40, 30);").message).toMatch(/box height must be a number/i);
    expect(refusalFrom('return box(40, 30, "tall");').message).toMatch(/must be a number/i);
    expect(refusalFrom("return box(40, 30, 0);").message).toMatch(/more than zero/i);
    expect(refusalFrom('return box(1,1,1).rotate(90, "Q");').message).toMatch(/axis must be/i);
  });
});

describe("shaping", () => {
  it("filleting the four upright edges removes r²(4 − π) of cross-section", () => {
    const r = 3;
    expect(volumeOf(`return box(40, 30, 20).fillet(${r}, e => e.parallelTo("Z"));`)).toBeCloseTo(
      (40 * 30 - r * r * (4 - Math.PI)) * 20,
      2,
    );
  });

  it("chamfering the four upright edges removes 2r²", () => {
    const r = 3;
    expect(volumeOf(`return box(40, 30, 20).chamfer(${r}, e => e.parallelTo("Z"));`)).toBeCloseTo(
      (40 * 30 - 2 * r * r) * 20,
      2,
    );
  });

  it("filleting every edge takes more off than filleting four of them", () => {
    const all = volumeOf("return box(40, 30, 20).fillet(2);");
    const upright = volumeOf('return box(40, 30, 20).fillet(2, e => e.parallelTo("Z"));');
    expect(all).toBeLessThan(upright);
    expect(all).toBeGreaterThan(0);
  });

  it("a radius the kernel will not take is refused with an explanation", () => {
    // Half the 10 mm thickness is the most a fillet can be, and at exactly 5 the
    // kernel gives up and says so.
    const refusal = refusalFrom("return box(40, 30, 10).fillet(5);");
    expect(refusal.message).toMatch(/round the edges/i);
    expect(refusal.message).toMatch(/smaller than half the thinnest wall/i);
  });

  it("an impossible radius the kernel accepts is caught by the soundness check", () => {
    /*
     * The two layers, and why both are needed. Asked for an 8 mm fillet on a
     * 10 mm thick plate, OpenCascade does not fail — it returns a shape with a
     * *larger* volume than the solid it was filleting (16,812 mm3 against
     * 10,987 mm3 at a legal 4 mm), which is nonsense, and reports the geometry
     * as invalid only when asked.
     *
     * So `api.ts` refuses what the kernel throws on, and D51's soundness check
     * refuses what it silently botches. Neither alone is enough, and the volume
     * check that came before D51 would have passed this.
     */
    const bogus = bodyVolume(runDesignScript("return box(40, 30, 10).fillet(8);").body);
    expect(bogus).toBeGreaterThan(40 * 30 * 10 * 0.9);
    expect(findShapeProblem(exactOf(runDesignScript("return box(40, 30, 10).fillet(8);").body))).toMatch(
      /not valid/,
    );
    // And the path the app actually uses refuses it.
    expect(() => buildScriptShape("return box(40, 30, 10).fillet(8);", {})).toThrow(
      /did not build a valid solid/,
    );
  });

  it("a selector that matches nothing is refused rather than doing nothing", () => {
    /*
     * The important one. Left to itself, replicad returns the shape unchanged,
     * so the part looks right in outline and the rounding simply is not there —
     * a silent wrong answer, which is the failure mode D51 was written about.
     */
    expect(refusalFrom("return box(40, 30, 20).fillet(2, e => e.atZ(99));").message).toMatch(
      /matched no edges/i,
    );
    expect(refusalFrom("return box(40, 30, 20).shell(2, f => f.inPlane(\"XY\", 99));").message).toMatch(
      /matched no faces/i,
    );
  });

  it("shell hollows a box out, leaving walls of the thickness asked for", () => {
    // 40 × 30 × 20 with 2 mm walls and the top removed: the cavity is
    // 36 × 26 × 18, because only the floor is left underneath it.
    expect(volumeOf("return box(40, 30, 20).shell(2, f => f.top());")).toBeCloseTo(
      40 * 30 * 20 - 36 * 26 * 18,
      2,
    );
  });

  it("top and bottom find the right faces without being told the height", () => {
    const open = volumeOf("return box(40, 30, 20).shell(2, f => f.top());");
    const upturned = volumeOf("return box(40, 30, 20).shell(2, f => f.bottom());");
    // Same box, same wall, opposite face: the same amount of material.
    expect(upturned).toBeCloseTo(open, 2);
    // And the cavity opens the other way.
    expect(zRange("return box(40, 30, 20).shell(2, f => f.top());")).toEqual([
      expect.closeTo(0, 6),
      expect.closeTo(20, 6),
    ]);
  });

  it("selectors combine, so one specific edge can be picked out", () => {
    const r = 3;
    // Only the upright edge at the +x +y corner.
    const source = `return box(40, 30, 20).fillet(${r}, e => e.parallelTo("Z").containing([20, 15, 10]));`;
    expect(volumeOf(source)).toBeCloseTo((40 * 30 - (r * r * (4 - Math.PI)) / 4) * 20, 2);
  });

  it("either widens a selector, and not inverts one", () => {
    const bothRims = volumeOf(
      'return box(40, 30, 20).chamfer(1, e => e.either([e2 => e2.atZ(0), e2 => e2.atZ(20)]));',
    );
    const oneRim = volumeOf('return box(40, 30, 20).chamfer(1, e => e.atZ(20));');
    expect(bothRims).toBeLessThan(oneRim);

    const notCircles = volumeOf(
      'return cylinder(30, 20).add(box(10,10,25)).chamfer(1, e => e.not(e2 => e2.circles()));',
    );
    expect(notCircles).toBeGreaterThan(0);
  });
});

describe("patterns", () => {
  it("repeat makes a row, counting the original", () => {
    // Five 4 mm holes 15 mm apart do not touch, so the volumes add up.
    expect(volumeOf("return repeat(cylinder(4, 20).move(-30, 0, 0), 5, 15, 0);")).toBeCloseTo(
      5 * Math.PI * 4 * 20,
      2,
    );
  });

  it("repeatAround spaces copies evenly about an axis", () => {
    expect(volumeOf("return repeatAround(cylinder(5, 20).move(25, 0, 0), 6);")).toBeCloseTo(
      6 * Math.PI * 6.25 * 20,
      2,
    );
    // Six posts on a 25 mm radius span 50 mm plus a diameter either side.
    expect(sizeOf("return repeatAround(cylinder(5, 20).move(25, 0, 0), 6);")[0]).toBeCloseTo(55, 2);
  });

  it("caps the number of copies rather than locking the kernel up", () => {
    expect(refusalFrom("return repeat(box(1, 1, 1), 100000, 2);").message).toMatch(/capped at/i);
  });

  it("refuses a pattern of something that is not a solid", () => {
    expect(refusalFrom("return repeat(circle(10), 3, 5);").message).toMatch(/needs a solid/i);
  });
});

describe("parameters and notes", () => {
  it("declares a parameter and uses its default", () => {
    const run = runDesignScript('const w = param("width", 40); return box(w, 10, 10);');
    expect(run.declared).toEqual([
      { key: "width", label: "width", value: 40, default: 40, min: -1000, max: 1000 },
    ]);
    expect(bodyVolume(run.body)).toBeCloseTo(4000, 4);
  });

  it("uses the value the user set", () => {
    expect(volumeOf('const w = param("width", 40); return box(w, 10, 10);', { width: 25 })).toBeCloseTo(
      2500,
      4,
    );
  });

  it("ignores a stored value the script no longer allows", () => {
    // The script's range is the authority: a value saved before the script was
    // edited may now be impossible, and building it anyway would be building
    // something the script says cannot happen.
    const source = 'const w = param("width", 40, { min: 10, max: 50 }); return box(w, 10, 10);';
    expect(volumeOf(source, { width: 900 })).toBeCloseTo(4000, 4);
    expect(volumeOf(source, { width: 20 })).toBeCloseTo(2000, 4);
  });

  it("carries the label and range through for the sidebar", () => {
    const run = runDesignScript(
      'param("wallThickness", 2, { min: 1, max: 5, label: "Wall thickness" }); return box(10, 10, 10);',
    );
    expect(run.declared[0]).toEqual({
      key: "wallThickness",
      label: "Wall thickness",
      value: 2,
      default: 2,
      min: 1,
      max: 5,
    });
  });

  it("refuses a nonsense parameter name or range", () => {
    expect(refusalFrom('param("", 1); return box(1,1,1);').message).toMatch(/short identifier/i);
    expect(refusalFrom('param("w", 1, { min: 10, max: 1 }); return box(1,1,1);').message).toMatch(
      /min above its max/i,
    );
  });

  it("collects notes for the user to read", () => {
    const run = runDesignScript('note("Walls are 2 mm."); note("Printed upright."); return box(1,1,1);');
    expect(run.notes).toEqual(["Walls are 2 mm.", "Printed upright."]);
  });
});

describe("what a script returns", () => {
  it("refuses a script that returns nothing", () => {
    expect(refusalFrom("const part = box(10, 10, 10);").message).toMatch(/did not return anything/i);
  });

  it("names a sketch that was never extruded, because that is the common slip", () => {
    expect(refusalFrom("return rect(40, 30);").message).toMatch(/a sketch/);
    expect(refusalFrom("return rect(40, 30);").message).toMatch(/extrude/);
  });

  it("refuses a number, a string and an array", () => {
    for (const source of ["return 42;", 'return "a part";', "return [box(1,1,1)];"]) {
      expect(refusalFrom(source).message).toMatch(/rather than a solid/i);
    }
  });
});

describe("errors in a script", () => {
  it("refuses a syntax error rather than crashing", () => {
    expect(refusalFrom("return box(40, 30,;").message).toMatch(/could not be read/i);
  });

  it("refuses a runtime error and says which line", () => {
    const refusal = refusalFrom("const a = box(10, 10, 10);\nreturn a.nonsense();");
    expect(refusal.message).toMatch(/line 2/);
    expect(refusal.message).toMatch(/not a function/);
  });

  it("counts lines from the top of the script, blank lines included", () => {
    // The offset `new Function` introduces is engine behaviour, not something
    // specified, so it is pinned rather than trusted.
    expect(refusalFrom("\n\nthrow new Error('here');").message).toMatch(/line 3/);
    expect(refusalFrom("throw new Error('here');").message).toMatch(/line 1/);
  });

  it("gives up on a line number rather than inventing one", () => {
    // A refusal raised inside the API carries our own stack, not the script's,
    // and guessing a line from it would point at the wrong thing.
    expect(scriptLine(new Error("no stack of interest"))).toBeNull();
    expect(scriptLine("not an error")).toBeNull();
  });

  it("passes an API refusal straight through, without wrapping it", () => {
    // The API's own message already names the operation and says what to do.
    // Wrapping it in "The script failed on line 1" would bury that.
    const refusal = refusalFrom("return box(40, 30, 10).fillet(5);");
    expect(refusal.message).not.toMatch(/The script failed/);
    expect(refusal.message).toMatch(/^Could not round the edges/);
  });
});

describe("the sandbox, from inside a script", () => {
  it("cannot see fetch, even in this unhardened test realm", () => {
    // This process has a real `fetch`; a script must not. The ternary builds a
    // box when it is invisible and returns a number when it is not — and a
    // number is refused as not-a-solid, so either way the test can tell.
    expect(globalThis.fetch).toBeTypeOf("function");
    expect(volumeOf("return typeof fetch === 'undefined' ? box(1, 1, 1) : 1;")).toBeCloseTo(1, 6);
  });

  it("refuses an import before running anything", () => {
    expect(refusalFrom('const x = await import("node:fs"); return box(1,1,1);').message).toMatch(
      /may not import/i,
    );
  });
});

/*
 * ---------------------------------------------------------------------------
 * Freeform: curves through points, and skinning through sections (M3)
 * ---------------------------------------------------------------------------
 */

describe("a smooth curve through points", () => {
  it("encloses what the points enclose", () => {
    // A hand-drawn blob, 80 mm across. The spline bulges slightly outside the
    // polygon through the same points, so the area is a little more than the
    // shoelace figure — which is what "smooth through" means.
    const points = "[[-40,0],[-20,18],[20,22],[40,0],[20,-16],[-20,-14]]";
    const volume = volumeOf(`return curve(${points}).extrude(5);`);
    expect(volume).toBeGreaterThan(2300 * 5);
    expect(volume).toBeLessThan(3000 * 5);
    expect(sizeOf(`return curve(${points}).extrude(5);`)[0]).toBeCloseTo(80, 1);
  });

  it("approaches a circle as points are added to it", () => {
    // The test that says it really is interpolating rather than joining the
    // dots: four points undershoot a 40 mm circle by about 9%, sixteen by less
    // than a tenth of a percent.
    const ring = (n: number): string => {
      const points = Array.from({ length: n }, (_, i) => {
        const t = (2 * Math.PI * i) / n;
        return `[${(20 * Math.cos(t)).toFixed(6)},${(20 * Math.sin(t)).toFixed(6)}]`;
      });
      return `return curve([${points.join(",")}]).extrude(1);`;
    };
    const exact = Math.PI * 400;
    const four = volumeOf(ring(4));
    const sixteen = volumeOf(ring(16));
    // Measured: four points undershoot by 9.3%, sixteen by 0.15%. Both are
    // *under*, which is what interpolating a convex outline does — the spline
    // cuts the corner between widely-spaced points.
    expect(four).toBeLessThan(exact * 0.95);
    expect(Math.abs(sixteen - exact) / exact).toBeLessThan(0.002);
    expect(sixteen).toBeLessThan(exact);
  });

  it("is closed, so it can be extruded at all", () => {
    expect(volumeOf("return curve([[0,0],[10,0],[10,10]]).extrude(2);")).toBeGreaterThan(0);
  });

  it("refuses too few points, and points that are not pairs", () => {
    expect(refusalFrom("return curve([[0,0],[10,0]]).extrude(1);").message).toMatch(/at least 3 points/i);
    expect(refusalFrom("return curve([[0,0],[10,0],[1,2,3]]).extrude(1);").message).toMatch(
      /point 3 of the curve/i,
    );
    expect(refusalFrom('return curve("round").extrude(1);').message).toMatch(/at least 3 points/i);
  });
});

describe("skinning through sections", () => {
  it("runs the stations along whichever axis it is told", () => {
    // The same two 20 x 10 sections, 50 apart. The section's own x and y mean
    // the other two directions in order, so the part comes out oriented
    // differently on each axis — and holds the same material either way.
    const src = (axis: string) =>
      `return loft([{profile: rect(20, 10), at: 0}, {profile: rect(20, 10), at: 50}], {axis: "${axis}"});`;
    expect(sizeOf(src("X"))).toEqual([expect.closeTo(50, 4), expect.closeTo(20, 4), expect.closeTo(10, 4)]);
    expect(sizeOf(src("Y"))).toEqual([expect.closeTo(20, 4), expect.closeTo(50, 4), expect.closeTo(10, 4)]);
    expect(sizeOf(src("Z"))).toEqual([expect.closeTo(20, 4), expect.closeTo(10, 4), expect.closeTo(50, 4)]);
    for (const axis of ["X", "Y", "Z"]) {
      expect(volumeOf(src(axis))).toBeCloseTo(20 * 10 * 50, 3);
    }
  });

  it("defaults to stacking in Z, as it always did", () => {
    expect(
      volumeOf("return loft([{ profile: circle(40), at: 0 }, { profile: circle(40), at: 30 }]);"),
    ).toBeCloseTo(Math.PI * 400 * 30, 1);
    // `z` still works as the name of a station, so designs written before the
    // axis existed still build.
    expect(
      volumeOf("return loft([{ profile: circle(40), z: 0 }, { profile: circle(40), z: 30 }]);"),
    ).toBeCloseTo(Math.PI * 400 * 30, 1);
  });

  it("offsets a section within its own plane, making the shape asymmetric", () => {
    /*
     * The gap D76 named. A last is not a solid of revolution: its stations do
     * not share a centreline, and without this there is no way to say so.
     */
    const src =
      'return loft([{profile: rect(20, 10), at: 0}, {profile: rect(20, 10), at: 50, offset: [15, 0]}], {axis: "X"});';
    // Shifting the far section 15 mm across widens the part's Y extent to 35.
    expect(sizeOf(src)[1]).toBeCloseTo(35, 3);
    // And it is genuinely lopsided: more material on one side of y = 0.
    const { min, max } = bodyBounds(runDesignScript(src).body);
    expect(Math.abs(min[1])).not.toBeCloseTo(Math.abs(max[1]), 1);
  });

  it("scales and turns a section, so one outline can serve as several", () => {
    const tapered = volumeOf(
      "return loft([{ profile: rect(40, 40), at: 0 }, { profile: rect(40, 40), at: 30, scale: 0.5 }]);",
    );
    // A square frustum from 40 to 20 over 30, by the prismatoid rule.
    expect(tapered).toBeCloseTo(((1600 + 400 + Math.sqrt(1600 * 400)) * 30) / 3, 0);

    // A square turned 45° between its ends is a twisted prism: same footprint
    // at each end, more material through the middle than a straight loft.
    const twisted = volumeOf(
      "return loft([{ profile: rect(40, 40), at: 0 }, { profile: rect(40, 40), at: 30, turn: 45 }]);",
    );
    expect(twisted).toBeGreaterThan(0);
    expect(twisted).toBeLessThan(40 * 40 * 30);
  });

  it("blends through many stations, which is what a freeform shape needs", () => {
    // Eleven sections of varying width, as a sole's stations would be.
    const stations = Array.from({ length: 11 }, (_, i) => {
      const t = i / 10;
      const width = 20 + 30 * Math.sin(Math.PI * t);
      return `{ profile: rect(${width.toFixed(3)}, 10), at: ${(t * 100).toFixed(1)} }`;
    });
    const source = `return loft([${stations.join(",")}], { axis: "X" });`;
    expect(volumeOf(source)).toBeGreaterThan(0);
    expect(sizeOf(source)[0]).toBeCloseTo(100, 2);
    // The widest station is in the middle, not at an end.
    expect(sizeOf(source)[1]).toBeCloseTo(50, 1);
  });

  it("refuses two sections at the same station, which has no thickness to skin", () => {
    expect(
      refusalFrom(
        "return loft([{ profile: circle(10), at: 5 }, { profile: circle(20), at: 5 }]);",
      ).message,
    ).toMatch(/same place along Z/i);
  });

  it("refuses a section with no profile, naming which", () => {
    expect(
      refusalFrom("return loft([{ profile: circle(10), at: 0 }, { at: 10 }]);").message,
    ).toMatch(/section 2 of the loft has no profile/i);
  });

  it("caps the number of sections", () => {
    const many = Array.from({ length: 80 }, (_, i) => `{profile: circle(10), at: ${i}}`).join(",");
    expect(refusalFrom(`return loft([${many}]);`).message).toMatch(/limit is 60/);
  });
});
