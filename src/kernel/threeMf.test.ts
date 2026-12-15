/**
 * The 3MF document, without a kernel.
 *
 * What a slicer reads is the XML, so that is what is asserted here: the unit is
 * declared, the indices are indices, the coordinates are plain decimals. The
 * geometry that goes in is a hand-written tetrahedron, because a real part
 * would make every assertion a search through thirty thousand lines.
 */
import { describe, expect, it } from "vitest";
import { modelXml, threeMf } from "./threeMf";
import type { PartMesh } from "../mesh";

/** Four vertices, four faces, wound outwards. */
const TETRAHEDRON: PartMesh = {
  vertices: new Float32Array([0, 0, 0, 10, 0, 0, 0, 10, 0, 0, 0, 10]),
  triangles: new Uint32Array([0, 2, 1, 0, 1, 3, 1, 2, 3, 2, 0, 3]),
  normals: new Float32Array(12),
  edges: new Float32Array(),
};

describe("the 3MF model document", () => {
  const xml = modelXml(TETRAHEDRON);

  it("declares millimetres, which is the whole reason for preferring it to STL", () => {
    expect(xml).toContain('unit="millimeter"');
  });

  it("is in the 3MF core namespace", () => {
    expect(xml).toContain('xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02"');
  });

  it("writes every vertex once", () => {
    const vertices = [...xml.matchAll(/<vertex /g)];
    expect(vertices).toHaveLength(4);
    expect(xml).toContain('<vertex x="0" y="0" z="0"/>');
    expect(xml).toContain('<vertex x="10" y="0" z="0"/>');
  });

  it("writes triangles as indices into that list, in the order given", () => {
    const triangles = [...xml.matchAll(/<triangle v1="(\d+)" v2="(\d+)" v3="(\d+)"\/>/g)].map((m) =>
      m.slice(1).map(Number),
    );
    expect(triangles).toEqual([
      [0, 2, 1],
      [0, 1, 3],
      [1, 2, 3],
      [2, 0, 3],
    ]);
  });

  it("builds the one object and puts it on the plate", () => {
    // A model with resources and no build item opens as an empty plate, which
    // looks exactly like a failed export.
    expect(xml).toContain('<object id="1" type="model">');
    expect(xml).toContain('<item objectid="1"/>');
  });

  it("never writes an exponent", () => {
    /*
     * `toString` gives "1e-7" for a small coordinate. That is valid XML schema
     * and some 3MF readers get it wrong, so a part would silently land at a
     * different place or scale. Nothing here may produce one.
     */
    const tiny = modelXml({
      ...TETRAHEDRON,
      vertices: new Float32Array([0.0000001, 123456789, -0.0000004, 0, 0, 0, 1, 1, 1, 2, 2, 2]),
    });
    expect(tiny).not.toMatch(/[eE][+-]?\d/);
  });

  it("drops trailing zeros rather than writing six decimals on every number", () => {
    // On a 200,000-triangle part the padding alone runs to megabytes.
    expect(xml).toContain('x="10"');
    expect(xml).not.toContain('x="10.000000"');
  });

  it("writes zero as zero, not as minus zero", () => {
    // Float arithmetic produces -0 readily, and "-0" reads as a mistake even
    // though it parses the same.
    const negativeZero = modelXml({
      ...TETRAHEDRON,
      vertices: new Float32Array([-0, -0, -0, 1, 1, 1, 2, 2, 2, 3, 3, 3]),
    });
    expect(negativeZero).toContain('<vertex x="0" y="0" z="0"/>');
    expect(negativeZero).not.toContain('"-0"');
  });

  it("keeps a micron of precision", () => {
    const fine = modelXml({
      ...TETRAHEDRON,
      vertices: new Float32Array([1.234567, 0, 0, 0, 0, 0, 1, 1, 1, 2, 2, 2]),
    });
    // Float32 rounds the last digit, so this checks the decimals are carried,
    // not that the float is exact.
    expect(fine).toMatch(/x="1\.23456\d?"/);
  });
});

describe("the 3MF package", () => {
  it("contains the three parts a reader looks for", async () => {
    const bytes = new Uint8Array(await threeMf(TETRAHEDRON));
    const text = new TextDecoder().decode(bytes);
    // The names are stored uncompressed in the headers whatever happens to the
    // data, so they can be found without unzipping.
    expect(text).toContain("[Content_Types].xml");
    expect(text).toContain("_rels/.rels");
    expect(text).toContain("3D/3dmodel.model");
  });

  it("starts with the local header of [Content_Types].xml", async () => {
    /*
     * OPC requires the content-types part to come first in the package. Readers
     * that take that literally — and some do — fail on an archive that merely
     * contains it somewhere.
     */
    const bytes = new Uint8Array(await threeMf(TETRAHEDRON));
    expect([...bytes.subarray(0, 4)]).toEqual([0x50, 0x4b, 0x03, 0x04]);
    expect(new TextDecoder().decode(bytes.subarray(30, 30 + "[Content_Types].xml".length))).toBe(
      "[Content_Types].xml",
    );
  });
});
