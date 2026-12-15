/**
 * Exporting real parts, in all three formats.
 *
 * `zip.test.ts` and `threeMf.test.ts` check the containers against hand-written
 * geometry. This checks the thing that actually goes out: a part built by each
 * kernel, tessellated at export resolution, written, and read back. The
 * interesting cases are the ones where the two kernels differ — a blended body
 * has no exact surfaces, so STEP has nothing to write.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { inflateRawSync } from "node:zlib";
import { setOC } from "replicad";
import initOpenCascade from "replicad-opencascadejs";
import { loadManifoldFromDisk } from "../organic/loadManifold.node";
import { exportDesign } from "./exportDesign";
import { EXPORT_FORMATS, isExportFormat } from "./exportFormats";
import { DESIGN_VERSION } from "../design";
import type { Design } from "../design";
import { isRefusal } from "../refusal";

beforeAll(async () => {
  setOC(await initOpenCascade());
  await loadManifoldFromDisk();
}, 180_000);

/** A design in the script lane, which is the shortest way to a given shape. */
const scriptDesign = (source: string): Design => ({
  version: DESIGN_VERSION,
  script: { source, params: {} },
});

/** An exact solid with a curved face, so tessellation has something to do. */
const EXACT = scriptDesign("return cylinder(20, 30).fillet(3, e => e.inPlane('XY', 30));");

/** A mesh body: two balls blended, which only Manifold can make. */
const BLENDED = scriptDesign(
  "return blob([{ ball: 20, at: [0, 0, 20] }, { ball: 14, at: [0, 0, 40] }], { blend: 8 });",
);

/** Pull the model document out of a 3MF package. */
function modelOf(bytes: ArrayBuffer): string {
  const array = new Uint8Array(bytes);
  const view = new DataView(bytes);
  const eocd = array.length - 22;
  const count = view.getUint16(eocd + 8, true);
  let at = view.getUint32(eocd + 16, true);

  for (let i = 0; i < count; i++) {
    const method = view.getUint16(at + 10, true);
    const compressedSize = view.getUint32(at + 20, true);
    const nameLength = view.getUint16(at + 28, true);
    const localOffset = view.getUint32(at + 42, true);
    const path = new TextDecoder().decode(array.subarray(at + 46, at + 46 + nameLength));
    at += 46 + nameLength;
    if (path !== "3D/3dmodel.model") continue;

    const start =
      localOffset + 30 + view.getUint16(localOffset + 26, true) + view.getUint16(localOffset + 28, true);
    const body = array.subarray(start, start + compressedSize);
    return new TextDecoder().decode(method === 0 ? body : inflateRawSync(body));
  }
  throw new Error("the package has no model in it");
}

describe("exporting an exact part", () => {
  it("writes an STL whose length matches its own triangle count", async () => {
    const { filename, bytes, mime } = await exportDesign(EXACT, "stl");
    expect(filename).toBe("design.stl");
    expect(mime).toBe("model/stl");
    const view = new DataView(bytes);
    const triangles = view.getUint32(80, true);
    expect(triangles).toBeGreaterThan(100);
    expect(bytes.byteLength).toBe(84 + triangles * 50);
  }, 120_000);

  it("writes a 3MF whose indices all point at a vertex that exists", async () => {
    /*
     * The failure that matters in an indexed format: an index past the end of
     * the vertex list. A slicer either rejects the file or draws a triangle
     * stretching to the origin, and nothing upstream would have noticed.
     */
    const { filename, bytes, mime } = await exportDesign(EXACT, "3mf");
    expect(filename).toBe("design.3mf");
    expect(mime).toBe("model/3mf");

    const model = modelOf(bytes);
    const vertexCount = [...model.matchAll(/<vertex /g)].length;
    const indices = [...model.matchAll(/<triangle v1="(\d+)" v2="(\d+)" v3="(\d+)"\/>/g)].flatMap(
      (match) => match.slice(1).map(Number),
    );

    expect(vertexCount).toBeGreaterThan(50);
    expect(indices.length).toBeGreaterThan(300);
    expect(Math.max(...indices)).toBeLessThan(vertexCount);
    expect(Math.min(...indices)).toBeGreaterThanOrEqual(0);

    // Every triangle has three distinct corners. A repeated index is a
    // degenerate triangle with no area, which some slicers refuse outright.
    for (let t = 0; t < indices.length; t += 3) {
      expect(new Set(indices.slice(t, t + 3)).size, `triangle ${t / 3} is degenerate`).toBe(3);
    }
  }, 120_000);

  it("writes a 3MF the part's real size, in millimetres", async () => {
    // A 20 mm diameter, 30 mm tall cylinder: the coordinates have to agree, or
    // the declared unit is a lie.
    const model = modelOf((await exportDesign(EXACT, "3mf")).bytes);
    const z = [...model.matchAll(/<vertex [^/]*z="([-\d.]+)"/g)].map((m) => Number(m[1]));
    expect(Math.min(...z)).toBeCloseTo(0, 3);
    expect(Math.max(...z)).toBeCloseTo(30, 3);
  }, 120_000);

  it("writes a STEP file that says it is a STEP file", async () => {
    const { filename, bytes, mime } = await exportDesign(EXACT, "step");
    expect(filename).toBe("design.step");
    expect(mime).toBe("model/step");

    const text = new TextDecoder().decode(bytes);
    // ISO 10303-21: the exchange-file header and footer. Without them it is not
    // a STEP file whatever else is inside.
    expect(text.startsWith("ISO-10303-21;")).toBe(true);
    expect(text.trimEnd().endsWith("END-ISO-10303-21;")).toBe(true);
    // And it carries real surfaces rather than a triangle soup — the point of
    // exporting STEP at all.
    expect(text).toContain("CYLINDRICAL_SURFACE");
  }, 120_000);
});

describe("exporting a blended part", () => {
  it("writes an STL straight from the triangles it already has", async () => {
    const { bytes } = await exportDesign(BLENDED, "stl");
    const triangles = new DataView(bytes).getUint32(80, true);
    expect(triangles).toBeGreaterThan(1000);
    expect(bytes.byteLength).toBe(84 + triangles * 50);
  }, 120_000);

  it("writes a 3MF, which is the format to print one with", async () => {
    const model = modelOf((await exportDesign(BLENDED, "3mf")).bytes);
    expect([...model.matchAll(/<vertex /g)].length).toBeGreaterThan(500);
    expect(model).toContain('unit="millimeter"');
  }, 120_000);

  it("refuses STEP, and says what to do instead", async () => {
    /*
     * A refusal, not a failure: the request was understood and declined. STEP
     * stores exact surfaces and a blended body has none, so the honest answer
     * is "not this format" rather than a 30,000-face shell that opens in CAD
     * and cannot be edited.
     */
    const error = await exportDesign(BLENDED, "step").then(
      () => null,
      (caught: unknown) => caught,
    );
    expect(error, "a blended part was exported as STEP").not.toBeNull();
    expect(isRefusal(error)).toBe(true);
    expect((error as Error).message).toMatch(/STEP cannot describe a blended shape/);
    expect((error as Error).message).toMatch(/3MF or STL/);
  }, 120_000);
});

describe("naming a format", () => {
  it("accepts the three the app offers", () => {
    for (const format of EXPORT_FORMATS) expect(isExportFormat(format)).toBe(true);
  });

  it("rejects anything else, including near misses", () => {
    for (const value of ["STL", "obj", "3MF", "", null, undefined, 3, {}]) {
      expect(isExportFormat(value), `accepted ${JSON.stringify(value)}`).toBe(false);
    }
  });
});
