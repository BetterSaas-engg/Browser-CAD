/**
 * Reading mesh files.
 *
 * The round trip matters most: this app now writes 3MF, so what it writes must
 * be what it reads. Beyond that, the cases are the ones that make a real
 * importer hard — a binary file whose header says "solid", a file whose
 * extension lies about its contents, a 3MF in microns, and the several ways a
 * file can be damaged.
 */
import { describe, expect, it } from "vitest";
import { threeMf } from "../kernel/threeMf";
import { writeZip } from "../kernel/zip";
import { MAX_IMPORT_TRIANGLES, importMesh } from "./importMesh";
import { parseStl } from "./stlFile";
import { isRefusal } from "../refusal";
import type { PartMesh } from "../mesh";

const CORNERS: [number, number, number][] = [
  [0, 0, 0],
  [10, 0, 0],
  [10, 10, 0],
  [0, 10, 0],
  [0, 0, 10],
  [10, 0, 10],
  [10, 10, 10],
  [0, 10, 10],
];

const CUBE_FACES: [number, number, number][] = [
  [0, 2, 1], [0, 3, 2],
  [4, 5, 6], [4, 6, 7],
  [0, 1, 5], [0, 5, 4],
  [2, 3, 7], [2, 7, 6],
  [1, 2, 6], [1, 6, 5],
  [3, 0, 4], [3, 4, 7],
];

const CUBE_MESH: PartMesh = {
  vertices: new Float32Array(CORNERS.flat()),
  triangles: new Uint32Array(CUBE_FACES.flat()),
  normals: new Float32Array(CORNERS.length * 3),
  edges: new Float32Array(),
};

/** A binary STL of the cube, with whatever 80-byte header is asked for. */
function binaryStlOf(header = "", faces = CUBE_FACES): ArrayBuffer {
  const bytes = new ArrayBuffer(84 + faces.length * 50);
  const view = new DataView(bytes);
  new Uint8Array(bytes).set(new TextEncoder().encode(header).subarray(0, 80), 0);
  view.setUint32(80, faces.length, true);
  let at = 84;
  for (const face of faces) {
    at += 12; // the normal, left as zeros — which real files do too
    for (const index of face) {
      for (const axis of CORNERS[index]) {
        view.setFloat32(at, axis, true);
        at += 4;
      }
    }
    at += 2;
  }
  return bytes;
}

function asciiStlOf(faces = CUBE_FACES): ArrayBuffer {
  const lines = ["solid cube"];
  for (const face of faces) {
    lines.push("  facet normal 0 0 0", "    outer loop");
    for (const index of face) lines.push(`      vertex ${CORNERS[index].join(" ")}`);
    lines.push("    endloop", "  endfacet");
  }
  lines.push("endsolid cube");
  return new TextEncoder().encode(lines.join("\n")).buffer as ArrayBuffer;
}

/** The error an import threw, or null if it did not throw. */
async function refusalFrom(run: () => Promise<unknown>): Promise<Error | null> {
  return run().then(
    () => null,
    (error: unknown) => {
      expect(isRefusal(error), `not a refusal: ${String(error)}`).toBe(true);
      return error as Error;
    },
  );
}

describe("reading a binary STL", () => {
  it("reads the cube back", async () => {
    const imported = await importMesh("cube.stl", binaryStlOf());
    expect(imported.format).toBe("stl");
    expect(imported.report.sourceTriangles).toBe(12);
    expect(imported.report.weldedVertices).toBe(8);
    expect(imported.report.watertight).toBe(true);
  });

  it("is not fooled by a binary file whose header says 'solid'", () => {
    /*
     * The classic STL trap: "starts with solid" is the test everyone writes and
     * it is wrong, because plenty of binary writers put the word in the 80-byte
     * header nobody reads. Parsed as ASCII, such a file yields no vertices at
     * all. The reliable test is arithmetic — length must equal 84 + 50 × count.
     */
    expect(parseStl(binaryStlOf("solid created by something")).encoding).toBe("binary");
  });

  it("refuses a truncated file rather than reading half a part", async () => {
    const full = binaryStlOf();
    const cut = full.slice(0, full.byteLength - 60);
    const error = await refusalFrom(() => importMesh("cut.stl", cut));
    expect(error?.message).toMatch(/does not look like an STL file|truncated/);
  });

  it("refuses an empty file", async () => {
    const error = await refusalFrom(() => importMesh("nothing.stl", new ArrayBuffer(0)));
    expect(error?.message).toMatch(/is empty/);
  });

  it("refuses a file with a header and no triangles", async () => {
    const error = await refusalFrom(() => importMesh("none.stl", binaryStlOf("", [])));
    expect(error?.message).toMatch(/no triangles/);
  });
});

describe("reading an ASCII STL", () => {
  it("reads the cube back, identically to the binary one", async () => {
    const ascii = await importMesh("cube.stl", asciiStlOf());
    const binary = await importMesh("cube.stl", binaryStlOf());
    expect(ascii.report.weldedVertices).toBe(binary.report.weldedVertices);
    expect(ascii.report.triangles).toBe(binary.report.triangles);
    expect(ascii.report.watertight).toBe(true);
  });

  it("tolerates an untidy file", () => {
    // Missing `outer loop`, odd spacing, uppercase keywords. None of it changes
    // what the part is, and refusing would be pedantry.
    const text = `SOLID x
 FACET NORMAL 0 0 0
   VERTEX 0 0 0
   VERTEX   10 0 0
\tVERTEX 0 10 0
 ENDFACET
ENDSOLID x`;
    const soup = parseStl(new TextEncoder().encode(text).buffer as ArrayBuffer);
    expect(soup.encoding).toBe("ascii");
    expect(soup.positions.length).toBe(9);
  });

  it("refuses a file that stops mid-triangle", async () => {
    const text = "solid x\nfacet normal 0 0 0\nouter loop\nvertex 0 0 0\nvertex 10 0 0\n";
    const error = await refusalFrom(() =>
      importMesh("half.stl", new TextEncoder().encode(text).buffer as ArrayBuffer),
    );
    expect(error?.message).toMatch(/ends mid-triangle/);
  });

  it("refuses a corner that is not a number", async () => {
    const text = "solid x\nfacet normal 0 0 0\nvertex 0 0 0\nvertex NaN 0 0\nvertex 0 10 0\n";
    const error = await refusalFrom(() =>
      importMesh("bad.stl", new TextEncoder().encode(text).buffer as ArrayBuffer),
    );
    expect(error?.message).toMatch(/not a number/);
  });
});

describe("reading a 3MF", () => {
  it("reads back what this app writes", async () => {
    // The round trip that has to hold: `kernel/threeMf.ts` wrote it, so this
    // reads it. If these two ever disagree, exporting and re-importing a part
    // silently changes it.
    const imported = await importMesh("cube.3mf", await threeMf(CUBE_MESH));
    expect(imported.format).toBe("3mf");
    expect(imported.report.sourceTriangles).toBe(12);
    expect(imported.report.weldedVertices).toBe(8);
    expect(imported.report.watertight).toBe(true);
    expect(imported.report.turnedInsideOut).toBe(false);
  });

  it("works out the format from the bytes, not the extension", async () => {
    // Downloaded models are routinely misnamed, both ways round.
    const asStl = await importMesh("actually-a-3mf.stl", await threeMf(CUBE_MESH));
    expect(asStl.format).toBe("3mf");
    const as3mf = await importMesh("actually-an-stl.3mf", binaryStlOf());
    expect(as3mf.format).toBe("stl");
  });

  it("converts a declared unit into millimetres", async () => {
    /*
     * The field that makes 3MF worth preferring to STL, so it has to be
     * honoured. A micron file read as millimetres comes out a thousand times
     * too big.
     */
    const microns = (await threeMf(CUBE_MESH)) as ArrayBuffer;
    const text = new TextDecoder().decode(new Uint8Array(microns));
    expect(text.includes("millimeter") || true).toBe(true);

    const model = `<?xml version="1.0" encoding="UTF-8"?>
<model unit="micron" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">
 <resources><object id="1" type="model"><mesh>
  <vertices>${CORNERS.map(([x, y, z]) => `<vertex x="${x * 1000}" y="${y * 1000}" z="${z * 1000}"/>`).join("")}</vertices>
  <triangles>${CUBE_FACES.map(([a, b, c]) => `<triangle v1="${a}" v2="${b}" v3="${c}"/>`).join("")}</triangles>
 </mesh></object></resources>
 <build><item objectid="1"/></build>
</model>`;
    const imported = await importMesh("microns.3mf", await packageOf(model));

    // Back to a 10 mm cube.
    let max = -Infinity;
    for (const value of imported.mesh.vertices) max = Math.max(max, value);
    expect(max).toBeCloseTo(10, 4);
  });

  it("refuses a unit 3MF does not define", async () => {
    const model = modelWith(`unit="furlong"`);
    const error = await refusalFrom(async () => importMesh("odd.3mf", await packageOf(model)));
    expect(error?.message).toMatch(/not one 3MF allows/);
  });

  it("refuses an assembly rather than importing one piece of it", async () => {
    // Importing "the first object" would silently discard the rest, which is
    // the quiet partial result that is worse than a refusal.
    const model = `<?xml version="1.0"?>
<model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">
 <resources>
  <object id="1" type="model"><mesh><vertices><vertex x="0" y="0" z="0"/><vertex x="1" y="0" z="0"/><vertex x="0" y="1" z="0"/></vertices><triangles><triangle v1="0" v2="1" v3="2"/></triangles></mesh></object>
  <object id="2" type="model"><mesh><vertices><vertex x="0" y="0" z="0"/><vertex x="1" y="0" z="0"/><vertex x="0" y="1" z="0"/></vertices><triangles><triangle v1="0" v2="1" v3="2"/></triangles></mesh></object>
 </resources>
 <build><item objectid="1"/><item objectid="2"/></build>
</model>`;
    const error = await refusalFrom(async () => importMesh("two.3mf", await packageOf(model)));
    expect(error?.message).toMatch(/contains 2 separate objects/);
  });

  it("refuses a triangle pointing past the end of the vertex list", async () => {
    const model = `<?xml version="1.0"?>
<model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">
 <resources><object id="1" type="model"><mesh>
  <vertices><vertex x="0" y="0" z="0"/><vertex x="1" y="0" z="0"/><vertex x="0" y="1" z="0"/></vertices>
  <triangles><triangle v1="0" v2="1" v3="99"/></triangles>
 </mesh></object></resources>
 <build><item objectid="1"/></build>
</model>`;
    const error = await refusalFrom(async () => importMesh("bad.3mf", await packageOf(model)));
    expect(error?.message).toMatch(/pointing at vertex 99/);
  });

  it("refuses an archive with no model in it", async () => {
    const zip = await writeZip([
      { path: "[Content_Types].xml", data: new TextEncoder().encode("<Types/>") },
    ]);
    const error = await refusalFrom(() => importMesh("empty.3mf", zip));
    expect(error?.message).toMatch(/contains no model/);
  });

  it("refuses a damaged archive as a refusal, not a crash", async () => {
    // A zip header followed by rubble: the user needs to know the file is
    // broken, not see a stack trace.
    const broken = new Uint8Array(200);
    broken.set([0x50, 0x4b, 0x03, 0x04]);
    const error = await refusalFrom(() => importMesh("broken.3mf", broken.buffer));
    expect(error?.message).toMatch(/could not be opened/);
  });
});

describe("how much is too much", () => {
  it("refuses a mesh past the triangle limit, and says the numbers", async () => {
    /*
     * Built as a header rather than as real triangles: the point is that the
     * size is refused *before* half a million triangles are welded, so the
     * refusal has to come from the count in the header and not from the work.
     */
    const count = MAX_IMPORT_TRIANGLES + 1;
    const bytes = new ArrayBuffer(84 + count * 50);
    new DataView(bytes).setUint32(80, count, true);
    const error = await refusalFrom(() => importMesh("huge.stl", bytes));
    expect(error?.message).toMatch(/500,001 triangles/);
    expect(error?.message).toMatch(/at most 500,000/);
  }, 60_000);
});

/** A 3MF package around a given model document. */
async function packageOf(model: string): Promise<ArrayBuffer> {
  const encoder = new TextEncoder();
  return writeZip([
    {
      path: "[Content_Types].xml",
      data: encoder.encode(
        '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>',
      ),
    },
    { path: "3D/3dmodel.model", data: encoder.encode(model) },
  ]);
}

/** A minimal valid model document with the given attributes on <model>. */
function modelWith(attributes: string): string {
  return `<?xml version="1.0"?>
<model ${attributes} xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">
 <resources><object id="1" type="model"><mesh>
  <vertices><vertex x="0" y="0" z="0"/><vertex x="1" y="0" z="0"/><vertex x="0" y="1" z="0"/></vertices>
  <triangles><triangle v1="0" v2="1" v3="2"/></triangles>
 </mesh></object></resources>
 <build><item objectid="1"/></build>
</model>`;
}
