/**
 * Does the kernel still work in a hardened realm?
 *
 * This is the test the whole design of {@link harden} turns on. Taking `fetch`,
 * `Function` and `eval` away from the realm — and freezing the built-in
 * prototypes — is only safe if OpenCascade does not quietly need them. Nothing
 * short of doing it and then building geometry answers that, and a stand-in
 * scope cannot: Emscripten reads the *real* globals.
 *
 * Vitest gives each test file its own isolated environment, so wrecking this
 * realm cannot leak into the rest of the suite. It is deliberately in its own
 * file for that reason — do not merge it into another one.
 *
 * The order here is the order the worker uses: load the kernel and the fonts
 * first, because they are the only things that legitimately need the network,
 * then harden, then build.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { measureVolume, setOC } from "replicad";
import initOpenCascade from "replicad-opencascadejs";
import { loadBundledFontsFromDisk } from "../shapes/bundledFonts.node";
import { shapeById } from "../shapes/shapeLibrary";
import { buildDesign, buildDesignShape } from "../kernel/build";
import { DESIGN_VERSION, newItem } from "../design";
import { findMeshProblem, findShapeProblem } from "../kernel/soundness";
import { toPartMesh } from "../kernel/build";
import { harden } from "./sandbox";
import type { HardenReport } from "./sandbox";
import { bodyVolume } from "../organic/body";

let report: HardenReport;

beforeAll(async () => {
  setOC(await initOpenCascade());
  await loadBundledFontsFromDisk();
  // Everything above needs the network (or the disk, here). Nothing below does.
  report = harden(globalThis as unknown as Record<string, unknown>);
}, 120_000);

describe("the realm really is hardened", () => {
  it("took the network away", () => {
    expect(globalThis.fetch).toBeUndefined();
    expect((globalThis as Record<string, unknown>).XMLHttpRequest).toBeUndefined();
    expect((globalThis as Record<string, unknown>).WebSocket).toBeUndefined();
  });

  it("took eval away", () => {
    expect((globalThis as Record<string, unknown>).eval).toBeUndefined();
  });

  it("left Function, because the kernel needs it", () => {
    /*
     * Not an oversight, and not a weakening to be tidied up later. `Function`
     * was on the removal list until this file reported
     * `ReferenceError: Function is not defined` from inside `new gp_Vec` —
     * replicad's OpenCascade build calls the global at runtime for every class
     * it hands back. Asserted here so that putting it back on the list is a
     * failing test rather than a silently broken kernel.
     */
    expect((globalThis as Record<string, unknown>).Function).toBeTypeOf("function");
  });

  it("froze the built-in prototypes", () => {
    expect(Object.isFrozen(Object.prototype)).toBe(true);
    expect(Object.isFrozen(Array.prototype)).toBe(true);
    expect(Object.isFrozen(Map.prototype)).toBe(true);
  });

  it("kept nothing back", () => {
    // If this fails the realm is not sealed, and the message should say which
    // capability survived rather than leaving it to be discovered.
    expect(report.retained).toEqual([]);
  });
});

describe("OpenCascade after hardening", () => {
  it("still builds a primitive, with the right volume", () => {
    const box = shapeById("box").build({ width: 40, depth: 30, height: 20 });
    expect(measureVolume(box)).toBeCloseTo(24_000, 6);
  });

  it("still does booleans", () => {
    const design = {
      version: DESIGN_VERSION,
      items: [
        newItem("box", { width: 40, depth: 30, height: 10 }),
        { ...newItem("cylinder", { diameter: 10, height: 30 }, "cut"), position: { x: 0, y: 0, z: -10 } },
      ],
    };
    expect(bodyVolume(buildDesignShape(design))).toBeCloseTo(12_000 - 250 * Math.PI, 6);
  });

  it("still tessellates, and the mesh is still sound", () => {
    const sphere = shapeById("sphere").build({ diameter: 40 });
    expect(findShapeProblem(sphere)).toBeNull();
    expect(findMeshProblem(toPartMesh(sphere))).toBeNull();
  });

  it("still draws text, which goes through opentype as well as OpenCascade", () => {
    // The font was loaded before hardening; the glyph outlines are solved after.
    const text = shapeById("text").build({ text: "AK", letterHeight: 10, depth: 2, font: "sans" });
    expect(measureVolume(text)).toBeGreaterThan(0);
    expect(findShapeProblem(text)).toBeNull();
  });

  it("still runs a whole build, mesh and all", () => {
    const { volumeMm3, sizeMm, mesh } = buildDesign({
      version: DESIGN_VERSION,
      items: [newItem("cone", { bottomDiameter: 40, topDiameter: 0, height: 50 })],
    });
    expect(volumeMm3).toBeCloseTo((Math.PI * 50 * 400) / 3, 4);
    expect(sizeMm[2]).toBeCloseTo(50, 6);
    expect(mesh.triangles.length).toBeGreaterThan(0);
  });

  it("still refuses what it refused before", () => {
    // Freezing Error.prototype must not stop a refusal carrying its message.
    expect(() =>
      buildDesignShape({
        version: DESIGN_VERSION,
        items: [newItem("text", { text: "   ", letterHeight: 10, depth: 2, font: "sans" })],
      }),
    ).toThrow(/only spaces/);
  });
});
