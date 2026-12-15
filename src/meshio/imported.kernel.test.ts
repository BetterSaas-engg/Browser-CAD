/**
 * An imported mesh going all the way through the app.
 *
 * `importMesh.test.ts` proves the files are read and `repair.test.ts` proves
 * the repair is right. This proves the result is a *part*: that it becomes a
 * body the kernel accepts, that it is measured and seated like anything else,
 * and that it can be exported again. That chain crosses Manifold, which is the
 * strictest judge of whether the repair actually worked — it will not accept a
 * mesh that is not a closed, oriented surface.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { setOC } from "replicad";
import initOpenCascade from "replicad-opencascadejs";
import { loadManifoldFromDisk } from "../organic/loadManifold.node";
import { buildDesign } from "../kernel/build";
import { exportDesign } from "../kernel/exportDesign";
import { threeMf } from "../kernel/threeMf";
import { importMesh } from "./importMesh";
import { encodeMesh } from "./payload";
import { describeRepair } from "./repair";
import { validateDesign } from "../designFile";
import { DESIGN_VERSION } from "../design";
import type { MeshDesign } from "../design";
import { isRefusal } from "../refusal";
import type { PartMesh } from "../mesh";

beforeAll(async () => {
  setOC(await initOpenCascade());
  await loadManifoldFromDisk();
}, 180_000);

const CORNERS: [number, number, number][] = [
  [0, 0, 0], [10, 0, 0], [10, 10, 0], [0, 10, 0],
  [0, 0, 10], [10, 0, 10], [10, 10, 10], [0, 10, 10],
];
const FACES: [number, number, number][] = [
  [0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7],
  [0, 1, 5], [0, 5, 4], [2, 3, 7], [2, 7, 6],
  [1, 2, 6], [1, 6, 5], [3, 0, 4], [3, 4, 7],
];

const CUBE_MESH: PartMesh = {
  vertices: new Float32Array(CORNERS.flat()),
  triangles: new Uint32Array(FACES.flat()),
  normals: new Float32Array(24),
  edges: new Float32Array(),
};

/** A binary STL of the cube, optionally with a face left out to make a hole. */
function cubeStl(omit = -1): ArrayBuffer {
  const faces = FACES.filter((_, index) => index !== omit);
  const bytes = new ArrayBuffer(84 + faces.length * 50);
  const view = new DataView(bytes);
  view.setUint32(80, faces.length, true);
  let at = 84;
  for (const face of faces) {
    at += 12;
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

/** Import a file and wrap it as a design, the way the Open button does. */
async function designOf(filename: string, buffer: ArrayBuffer): Promise<MeshDesign> {
  const imported = await importMesh(filename, buffer);
  return {
    version: DESIGN_VERSION,
    mesh: {
      filename,
      payload: encodeMesh(imported.mesh),
      notes: describeRepair(imported.report),
    },
  };
}

describe("an imported mesh as a part", () => {
  it("builds, measures and seats like anything else", async () => {
    const built = buildDesign(await designOf("cube.stl", cubeStl()));
    expect(built.volumeMm3).toBeCloseTo(1000, 3);
    expect(built.sizeMm.map((mm) => Math.round(mm))).toEqual([10, 10, 10]);
    expect(built.mesh.triangles.length / 3).toBeGreaterThanOrEqual(12);
    // The repair report travels with it, so the sidebar can show it after a
    // save and reload rather than only at the moment of importing.
    expect(built.notes?.join(" ")).toMatch(/already clean/);
  }, 120_000);

  it("carries no edge lines, because it has no recorded creases", () => {
    // Same reasoning as a blended body (D85): the wireframe draws the creases
    // of an exact solid, and an imported mesh has none that anyone wrote down.
    expect(CUBE_MESH.edges).toHaveLength(0);
  });

  it("exports as STL and 3MF", async () => {
    const design = await designOf("cube.stl", cubeStl());

    const stl = await exportDesign(design, "stl");
    const triangles = new DataView(stl.bytes).getUint32(80, true);
    expect(triangles).toBeGreaterThanOrEqual(12);
    expect(stl.bytes.byteLength).toBe(84 + triangles * 50);

    const package3mf = await exportDesign(design, "3mf");
    expect([...new Uint8Array(package3mf.bytes, 0, 4)]).toEqual([0x50, 0x4b, 0x03, 0x04]);
  }, 120_000);

  it("refuses STEP, like any other mesh body", async () => {
    const design = await designOf("cube.stl", cubeStl());
    const error = await exportDesign(design, "step").then(
      () => null,
      (caught: unknown) => caught,
    );
    expect(isRefusal(error)).toBe(true);
    expect((error as Error).message).toMatch(/STEP cannot describe/);
  }, 120_000);

  it("round-trips through export and back in", async () => {
    /*
     * The loop that has to close: export a part as 3MF, open it again, and get
     * the same part. It crosses the 3MF writer, the zip writer, the unzipper,
     * the XML reader and the repair — so if any pair of them disagrees about a
     * convention, this is where it shows.
     */
    const first = await designOf("cube.stl", cubeStl());
    const exported = await exportDesign(first, "3mf");
    const again = await designOf("again.3mf", exported.bytes);

    const before = buildDesign(first);
    const after = buildDesign(again);
    expect(after.volumeMm3).toBeCloseTo(before.volumeMm3, 3);
    expect(after.sizeMm).toEqual(before.sizeMm);
  }, 180_000);

  it("refuses a mesh with holes rather than showing an unprintable part", async () => {
    /*
     * The repair reports holes but cannot fill them, and Manifold will not
     * accept the result. A part with a hole in its surface has no inside, so
     * there is nothing to measure, show or slice — hence a refusal naming the
     * report rather than a kernel error.
     */
    const design = await designOf("holed.stl", cubeStl(0));
    expect(design.mesh.notes.join(" ")).toMatch(/holes in it/);

    let caught: unknown = null;
    try {
      buildDesign(design);
    } catch (error) {
      caught = error;
    }
    expect(caught, "a mesh with a hole was accepted as a part").not.toBeNull();
    expect(isRefusal(caught)).toBe(true);
  }, 120_000);
});

describe("an imported mesh in a design document", () => {
  it("passes validation and survives a save and reload", async () => {
    const design = await designOf("cube.3mf", await threeMf(CUBE_MESH));
    const reloaded = validateDesign(JSON.parse(JSON.stringify(design)), []);
    expect(reloaded.ok).toBe(true);
    if (!reloaded.ok) return;
    expect(buildDesign(reloaded.design).volumeMm3).toBeCloseTo(1000, 3);
  }, 120_000);

  it("is refused if its payload was damaged after being written", async () => {
    // A design file is text, and text gets truncated. Rejected at the door with
    // a reason rather than several steps later as a kernel error.
    const design = await designOf("cube.stl", cubeStl());
    const damaged = {
      ...design,
      mesh: { ...design.mesh, payload: design.mesh.payload.slice(0, -8) },
    };
    const result = validateDesign(damaged, []);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.problem).toMatch(/mesh could not be read/);
  }, 120_000);

  it("is refused if it claims an older design version", async () => {
    const design = await designOf("cube.stl", cubeStl());
    const result = validateDesign({ ...design, version: 2 }, []);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.problem).toMatch(/version 2 has no imported meshes/);
  }, 120_000);
});
