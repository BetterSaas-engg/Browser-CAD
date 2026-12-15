/**
 * The repair pass.
 *
 * Every case here is a mesh that a real file arrives in: a soup with no shared
 * corners, a face wound against its neighbours, a whole surface inside out, a
 * sliver with no area, a duplicated triangle, a hole. The geometry is a cube,
 * because a cube is the smallest shape where "closed", "wound consistently" and
 * "inside out" are all distinguishable — a tetrahedron is too symmetric to tell
 * some of them apart.
 */
import { describe, expect, it } from "vitest";
import { describeRepair, repairIndexed, repairSoup } from "./repair";

/** The eight corners of a 10 mm cube at the origin. */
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

/** Twelve triangles, wound counter-clockwise seen from outside. */
const CUBE_FACES: [number, number, number][] = [
  [0, 2, 1], [0, 3, 2], // bottom, seen from below
  [4, 5, 6], [4, 6, 7], // top
  [0, 1, 5], [0, 5, 4], // front, -Y
  [2, 3, 7], [2, 7, 6], // back, +Y
  [1, 2, 6], [1, 6, 5], // right, +X
  [3, 0, 4], [3, 4, 7], // left, -X
];

/** Expand faces into a soup, the way an STL stores them. */
function soupOf(faces: [number, number, number][], corners = CORNERS): Float64Array {
  const out: number[] = [];
  for (const face of faces) for (const index of face) out.push(...corners[index]);
  return new Float64Array(out);
}

const CUBE = () => soupOf(CUBE_FACES);

describe("welding a soup back together", () => {
  it("finds the eight corners of a cube in thirty-six points", () => {
    const { report } = repairSoup(CUBE());
    expect(report.sourceTriangles).toBe(12);
    expect(report.sourceVertices).toBe(8);
    expect(report.weldedVertices).toBe(8);
    expect(report.triangles).toBe(12);
  });

  it("produces a closed surface", () => {
    const { report } = repairSoup(CUBE());
    expect(report.boundaryEdges).toBe(0);
    expect(report.nonManifoldEdges).toBe(0);
    expect(report.watertight).toBe(true);
  });

  it("joins corners that differ only by float32 rounding", () => {
    /*
     * The case welding exists for. An STL stores float32, so two triangles that
     * computed the same corner independently can disagree in the last bits.
     * Unwelded, every such corner splits and the cube becomes twelve loose
     * triangles with 36 corners and 36 boundary edges.
     */
    const jittered = CUBE();
    for (let v = 0; v < jittered.length; v++) {
      // About 1e-6 mm, which is what float32 noise looks like at this scale.
      jittered[v] += (v % 3 === 0 ? 1 : -1) * 4e-7;
    }
    const { report } = repairSoup(jittered);
    expect(report.weldedVertices).toBe(8);
    expect(report.watertight).toBe(true);
  });

  it("keeps corners that are genuinely different, however close", () => {
    // Half a millimetre apart is a real feature, not noise. Welding it would
    // silently collapse thin detail.
    const corners: [number, number, number][] = [...CORNERS];
    corners[1] = [10, 0.5, 0];
    const { report } = repairSoup(soupOf(CUBE_FACES, corners));
    expect(report.weldedVertices).toBe(8);
  });

  it("gives back nothing for an empty soup rather than throwing", () => {
    const { mesh, report } = repairSoup(new Float64Array());
    expect(mesh.triangles.length).toBe(0);
    expect(report.triangles).toBe(0);
    // Not watertight: an empty surface encloses nothing, and calling it closed
    // would let an empty import look like a successful one.
    expect(report.watertight).toBe(false);
  });
});

describe("dropping triangles that are not surfaces", () => {
  it("removes a triangle whose corners are all the same point", () => {
    const soup = new Float64Array([...CUBE(), 5, 5, 5, 5, 5, 5, 5, 5, 5]);
    const { report } = repairSoup(soup);
    expect(report.degenerateRemoved).toBe(1);
    expect(report.triangles).toBe(12);
  });

  it("removes a sliver whose corners are in a line", () => {
    // Three collinear points: a triangle in name only, with no area and no
    // direction. Some slicers refuse a file containing one outright.
    const soup = new Float64Array([...CUBE(), 0, 0, 0, 5, 0, 0, 10, 0, 0]);
    const { report } = repairSoup(soup);
    expect(report.degenerateRemoved).toBe(1);
    expect(report.watertight).toBe(true);
  });

  it("removes a repeated face, which would make a good edge non-manifold", () => {
    const soup = new Float64Array([...CUBE(), ...soupOf([CUBE_FACES[0]])]);
    const { report } = repairSoup(soup);
    expect(report.duplicateRemoved).toBe(1);
    expect(report.triangles).toBe(12);
    expect(report.nonManifoldEdges).toBe(0);
  });

  it("treats a face repeated the other way round as the same face", () => {
    // Two copies of one triangle wound oppositely is exactly as unprintable as
    // two identical copies: three triangles on each of its edges.
    const [a, b, c] = CUBE_FACES[0];
    const soup = new Float64Array([...CUBE(), ...soupOf([[a, c, b]])]);
    const { report } = repairSoup(soup);
    expect(report.duplicateRemoved).toBe(1);
    expect(report.nonManifoldEdges).toBe(0);
  });
});

describe("making the winding agree", () => {
  it("turns a face that faces the wrong way", () => {
    const faces = CUBE_FACES.map((face, index) =>
      index === 4 ? ([face[0], face[2], face[1]] as [number, number, number]) : face,
    );
    const { report } = repairSoup(soupOf(faces));
    expect(report.reorientedTriangles).toBe(1);
    expect(report.watertight).toBe(true);
  });

  it("turns a whole surface that is inside out", () => {
    /*
     * The classic import: every normal points inwards, so a slicer reads the
     * part as a hole in an infinite block. The winding is perfectly consistent,
     * which is why only the enclosed volume's sign can detect it.
     */
    const inverted = CUBE_FACES.map(
      (face) => [face[0], face[2], face[1]] as [number, number, number],
    );
    const { report } = repairSoup(soupOf(inverted));
    expect(report.turnedInsideOut).toBe(true);
    expect(report.watertight).toBe(true);
    // Nothing needed turning relative to its neighbours — they already agreed.
    expect(report.reorientedTriangles).toBe(0);
  });

  it("leaves a correctly wound cube alone", () => {
    const { report } = repairSoup(CUBE());
    expect(report.reorientedTriangles).toBe(0);
    expect(report.turnedInsideOut).toBe(false);
  });

  it("winds the result so the surface encloses a positive volume", () => {
    // Checked on the triangles rather than through the report, because this is
    // the property the exporter and the kernel both depend on.
    const scrambled = CUBE_FACES.map((face, index) =>
      index % 2 === 0 ? ([face[0], face[2], face[1]] as [number, number, number]) : face,
    );
    const { mesh } = repairSoup(soupOf(scrambled));
    let six = 0;
    for (let t = 0; t < mesh.triangles.length; t += 3) {
      const a = mesh.triangles[t] * 3;
      const b = mesh.triangles[t + 1] * 3;
      const c = mesh.triangles[t + 2] * 3;
      six +=
        mesh.vertices[a] *
          (mesh.vertices[b + 1] * mesh.vertices[c + 2] - mesh.vertices[b + 2] * mesh.vertices[c + 1]) -
        mesh.vertices[a + 1] *
          (mesh.vertices[b] * mesh.vertices[c + 2] - mesh.vertices[b + 2] * mesh.vertices[c]) +
        mesh.vertices[a + 2] *
          (mesh.vertices[b] * mesh.vertices[c + 1] - mesh.vertices[b + 1] * mesh.vertices[c]);
    }
    // Six times the volume of a 10 mm cube.
    expect(six / 6).toBeCloseTo(1000, 6);
  });
});

describe("reporting what could not be fixed", () => {
  it("counts the edges of a hole", () => {
    // A cube missing one triangle: the remaining half of that face leaves three
    // edges with only one triangle on them.
    const { report } = repairSoup(soupOf(CUBE_FACES.filter((_, index) => index !== 0)));
    expect(report.boundaryEdges).toBe(3);
    expect(report.watertight).toBe(false);
  });

  it("counts edges where the surface branches", () => {
    /*
     * A fin: an extra triangle hanging off one of the cube's edges. That edge
     * now has three triangles on it, which is not something a printer can
     * interpret — and unlike a duplicate, it is real geometry that cannot
     * simply be dropped.
     */
    const corners: [number, number, number][] = [...CORNERS, [5, -10, 5]];
    const { report } = repairSoup(soupOf([...CUBE_FACES, [0, 1, 8]], corners));
    expect(report.nonManifoldEdges).toBe(1);
    expect(report.watertight).toBe(false);
    // The fin's own two free edges are holes, which is the other half of why
    // this mesh is unprintable.
    expect(report.boundaryEdges).toBe(2);
  });
});

describe("repairing an already-indexed mesh", () => {
  it("reads a clean 3MF-style mesh without changing it", () => {
    const vertices = new Float64Array(CORNERS.flat());
    const triangles = new Uint32Array(CUBE_FACES.flat());
    const { report } = repairIndexed(vertices, triangles);
    expect(report.triangles).toBe(12);
    expect(report.weldedVertices).toBe(8);
    expect(report.watertight).toBe(true);
  });

  it("joins vertices a writer listed twice at the same position", () => {
    /*
     * Why an indexed mesh is re-welded rather than trusted. A file can index
     * two separate vertices at one position, which leaves the surface split
     * along a seam that looks closed on screen and is not.
     */
    const corners = [...CORNERS, CORNERS[0]];
    const faces = CUBE_FACES.map(
      (face) => face.map((index) => (index === 0 ? 8 : index)) as [number, number, number],
    );
    const { report } = repairIndexed(new Float64Array(corners.flat()), new Uint32Array(faces.flat()));
    expect(report.sourceVertices).toBe(8);
    expect(report.weldedVertices).toBe(8);
    expect(report.watertight).toBe(true);
  });
});

describe("saying what was done", () => {
  it("says nothing dramatic about a clean mesh", () => {
    const lines = describeRepair(repairSoup(CUBE()).report);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/already clean/);
    expect(lines[0]).toContain("12 triangles");
  });

  it("names each repair it made", () => {
    const soup = new Float64Array([...CUBE(), 5, 5, 5, 5, 5, 5, 5, 5, 5]);
    const lines = describeRepair(repairSoup(soup).report).join("\n");
    expect(lines).toMatch(/1 triangles with no area/);
    expect(lines).toMatch(/closed surface of 12 triangles/);
  });

  it("is emphatic about what it could not fix", () => {
    // Holes and branching are the two the user has to act on, so they are the
    // two written in bold — the panel renders Markdown (D87).
    const lines = describeRepair(
      repairSoup(soupOf(CUBE_FACES.filter((_, index) => index !== 0))).report,
    ).join("\n");
    expect(lines).toMatch(/\*\*The surface has holes in it: 3 edges/);
    expect(lines).not.toMatch(/closed surface/);
  });
});
