/**
 * The hybrid workflow: a mesh from elsewhere, worked on in a script.
 *
 * This is what the import is *for*. A figure from Meshy or Tripo is a shape and
 * nothing else — it has no flat base, no keychain hole, no name on it, and no
 * stand. Those are exact operations, and the whole point of having two kernels
 * is that they can be applied to a shape neither of them made.
 *
 * The starter script matters as much as the API does here: it is what a person
 * sees after pressing one button, and every suggestion in it is a line they
 * will uncomment. So each one is run.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { setOC } from "replicad";
import initOpenCascade from "replicad-opencascadejs";
import { loadManifoldFromDisk } from "../organic/loadManifold.node";
import { loadBundledFontsFromDisk } from "../shapes/bundledFonts.node";
import { buildScriptShape } from "../kernel/build";
import { exportDesign } from "../kernel/exportDesign";
import { importMesh } from "./importMesh";
import { encodeMesh } from "./payload";
import { DESIGN_VERSION, starterScriptFor } from "../design";
import type { AttachedMesh, Design } from "../design";
import { isRefusal } from "../refusal";
import { bodyBounds, bodyVolume } from "../organic/body";
import type { Body } from "../organic/body";

beforeAll(async () => {
  setOC(await initOpenCascade());
  await loadManifoldFromDisk();
  // The embossing example uses textSketch, which needs the bundled fonts.
  await loadBundledFontsFromDisk();
}, 180_000);

const SAMPLE = fileURLToPath(new URL("../../samples/broken-cube.stl", import.meta.url));

/** The sample, attached under its own name, as the app attaches it. */
async function attachSample(): Promise<Record<string, AttachedMesh>> {
  const bytes = readFileSync(SAMPLE);
  const imported = await importMesh(
    "broken-cube.stl",
    bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
  );
  return { "broken-cube.stl": { payload: encodeMesh(imported.mesh), notes: [] } };
}

describe("importMesh in a script", () => {
  it("gives back the attached mesh as a solid", async () => {
    const meshes = await attachSample();
    const { body } = buildScriptShape('return importMesh("broken-cube.stl");', {}, meshes);
    expect(body.kind).toBe("mesh");
  }, 120_000);

  it("cuts a hole through it with an exact cylinder", async () => {
    /*
     * The operation AK asked for by name, and the one that proves the two
     * kernels meet: the cylinder is exact OpenCascade geometry, the cube is a
     * Manifold mesh, and the result has to be a sound solid with a hole in it.
     */
    const meshes = await attachSample();
    const solid = buildScriptShape('return importMesh("broken-cube.stl");', {}, meshes);
    const drilled = buildScriptShape(
      'return importMesh("broken-cube.stl").cut(cylinder(6, 60).move(0, 0, -20));',
      {},
      meshes,
    );

    // A 6 mm hole through 20 mm of cube takes about 565 mm³ out of 8,000.
    const removed = solidVolume(solid) - solidVolume(drilled);
    expect(removed).toBeGreaterThan(400);
    expect(removed).toBeLessThan(700);
  }, 120_000);

  it("adds an exact plinth under it", async () => {
    const meshes = await attachSample();
    const built = buildScriptShape(
      'return importMesh("broken-cube.stl").add(cylinder(30, 4).move(0, 0, -4));',
      {},
      meshes,
    );
    // Taller than the cube alone, and still one solid.
    const [, , height] = sizeOf(built);
    expect(height).toBeCloseTo(24, 0);
  }, 120_000);

  it("cuts a flat base off it", async () => {
    const meshes = await attachSample();
    const built = buildScriptShape(
      'const p = importMesh("broken-cube.stl");\n' +
        "const { size, min } = p.bounds();\n" +
        /*
         * The cutter reaches down from *below* the part. `box` sits on z = 0
         * itself, so moving it up by half its height cuts a slice out of the
         * middle and leaves a thin disc floating underneath — which is exactly
         * what the first version of this test did, and what the starter script
         * suggested until this caught it.
         */
        "return p.cut(box(size[0] * 2, size[1] * 2, 100).move(0, 0, min[2] - 95));",
      {},
      meshes,
    );
    const [, , height] = sizeOf(built);
    expect(height).toBeCloseTo(15, 0);
  }, 120_000);

  it("exports the result as an STL", async () => {
    const meshes = await attachSample();
    const design: Design = {
      version: DESIGN_VERSION,
      script: {
        source: 'return importMesh("broken-cube.stl").cut(cylinder(6, 60).move(0, 0, -20));',
        params: {},
        meshes,
      },
    };
    const { filename, bytes } = await exportDesign(design, "stl");
    expect(filename).toBe("design.stl");
    const triangles = new DataView(bytes).getUint32(80, true);
    // More than the twelve the cube started with: the hole has walls.
    expect(triangles).toBeGreaterThan(40);
    expect(bytes.byteLength).toBe(84 + triangles * 50);
  }, 120_000);

  it("says what is attached when the name is wrong", async () => {
    // The mistake this feature invites: the name is a file name, and a typo in
    // it should say which names there are rather than "no such mesh".
    const meshes = await attachSample();
    let caught: unknown = null;
    try {
      buildScriptShape('return importMesh("cube.stl");', {}, meshes);
    } catch (error) {
      caught = error;
    }
    expect(isRefusal(caught)).toBe(true);
    expect((caught as Error).message).toContain('no mesh attached called "cube.stl"');
    expect((caught as Error).message).toContain('"broken-cube.stl"');
  }, 120_000);

  it("explains how to attach one when there are none", () => {
    let caught: unknown = null;
    try {
      buildScriptShape('return importMesh("anything.stl");', {}, {});
    } catch (error) {
      caught = error;
    }
    expect(isRefusal(caught)).toBe(true);
    expect((caught as Error).message).toMatch(/Attach mesh button/);
  }, 120_000);

  it("refuses a fillet on it, by name", async () => {
    // A mesh has no exact edges to round. The refusal is the existing one for
    // any mesh body (D85) — worth pinning here because an imported mesh is the
    // case where someone is most likely to try.
    const meshes = await attachSample();
    let caught: unknown = null;
    try {
      buildScriptShape('return importMesh("broken-cube.stl").fillet(2);', {}, meshes);
    } catch (error) {
      caught = error;
    }
    expect(isRefusal(caught)).toBe(true);
    expect((caught as Error).message).toMatch(/fillet/);
  }, 120_000);

  it("gives two independent solids from two calls", async () => {
    /*
     * The booleans consume their operands, so a shared solid would be destroyed
     * by its first use and the second call would be working on freed memory.
     */
    const meshes = await attachSample();
    const built = buildScriptShape(
      'return importMesh("broken-cube.stl").add(importMesh("broken-cube.stl").move(25, 0, 0));',
      {},
      meshes,
    );
    const [width] = sizeOf(built);
    expect(width).toBeCloseTo(45, 0);
  }, 120_000);
});

describe("the starter script a mesh opens with", () => {
  it("builds as it stands", async () => {
    // Entered by pressing a button, so a starter that arrived broken would look
    // like the button was broken.
    const meshes = await attachSample();
    const { body } = buildScriptShape(starterScriptFor("broken-cube.stl"), {}, meshes);
    expect(body.kind).toBe("mesh");
  }, 120_000);

  it("quotes the name safely", () => {
    // A file name may contain a quote, and the script is code.
    const script = starterScriptFor('odd "name".stl');
    expect(script).toContain('importMesh("odd \\"name\\".stl")');
  });

  it("suggests four things, and every one of them builds", async () => {
    /*
     * Each commented `return` is a line someone will uncomment, so each one is
     * uncommented here and run. A suggestion that does not build is worse than
     * no suggestion: it reads as the app being broken rather than the example
     * being wrong — which is exactly what happened on the first draft of this
     * script, where the examples called a method named `turn` that does not
     * exist.
     */
    const meshes = await attachSample();
    const script = starterScriptFor("broken-cube.stl");
    const suggestions = script
      .split("\n")
      .filter((line) => line.startsWith("// return "))
      .map((line) => line.slice(3));

    expect(suggestions).toHaveLength(4);

    for (const suggestion of suggestions) {
      // The preamble up to the examples, then this one line instead of them.
      const head = script.slice(0, script.indexOf("// Everything below"));
      const { body } = buildScriptShape(`${head}\n${suggestion}`, {}, meshes);
      expect(body.kind, `this suggestion did not build: ${suggestion}`).toBe("mesh");
    }
  }, 300_000);
});

/* --- helpers ------------------------------------------------------------ */

const solidVolume = (built: { body: Body }): number => bodyVolume(built.body);

function sizeOf(built: { body: Body }): [number, number, number] {
  const { min, max } = bodyBounds(built.body);
  return [max[0] - min[0], max[1] - min[1], max[2] - min[2]];
}
