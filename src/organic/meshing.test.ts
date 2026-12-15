/**
 * Meshing a field, checked against volumes known in closed form.
 *
 * A sphere of radius 20 holds 33,510 mm³. A marching-tetrahedra surface through
 * the same field holds slightly less, because every facet is a chord cutting the
 * corner — so the test asserts both *how close* and *which side*, which catches
 * a sign error or a lost factor that a magnitude check alone would not.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { loadManifoldFromDisk } from "./loadManifold.node";
import { ball, block, difference, rod, union } from "./field";
import { cellCount, defaultDetail, manifoldToPartMesh, meshField, partMeshToManifold, smoothNormals } from "./meshing";
import { findMeshProblem } from "../kernel/soundness";
import { DesignRefusal } from "../refusal";

beforeAll(async () => {
  await loadManifoldFromDisk();
}, 120_000);

/** Mesh a field and hand back the Manifold, remembering to free it. */
function measured(field: Parameters<typeof meshField>[0], detail?: number) {
  const shape = meshField(field, detail);
  const result = {
    volume: shape.volume(),
    triangles: shape.numTri(),
    bounds: shape.boundingBox(),
    mesh: manifoldToPartMesh(shape),
  };
  shape.delete();
  return result;
}

describe("meshing a ball", () => {
  it("comes out the volume a sphere has, a little under", () => {
    const exact = (4 / 3) * Math.PI * 20 ** 3;
    const { volume } = measured(ball(40), 1);
    // Measured at 0.07% under. Under, because every facet is a chord.
    expect(volume).toBeLessThan(exact);
    expect(Math.abs(volume - exact) / exact).toBeLessThan(0.002);
  });

  it("gets closer as the detail gets finer", () => {
    const exact = (4 / 3) * Math.PI * 20 ** 3;
    const coarse = Math.abs(measured(ball(40), 2).volume - exact);
    const fine = Math.abs(measured(ball(40), 0.5).volume - exact);
    expect(fine).toBeLessThan(coarse);
  });

  it("is round, not clipped flat where its box ran out", () => {
    /*
     * The failure this guards against: `levelSet` closes the surface off at the
     * edge of its grid, so a shape that touches its own bound comes out with a
     * flat face. A field's bound is exact, so it *does* touch — the mesher pads
     * it by a cell and a half, and without that this is a ball with six flats.
     */
    const { bounds } = measured(ball(40), 1);
    for (const axis of [0, 1, 2]) {
      expect(bounds.max[axis]).toBeGreaterThan(19.5);
      expect(bounds.min[axis]).toBeLessThan(-19.5);
    }
    // A clipped ball would be measurably short of its volume; this one is not.
    expect(measured(ball(40), 1).volume).toBeGreaterThan((4 / 3) * Math.PI * 19.8 ** 3);
  });

  it("produces a closed surface the slicer would accept", () => {
    const { mesh } = measured(ball(40), 1.5);
    expect(findMeshProblem(mesh)).toBeNull();
  });
});

describe("meshing other primitives", () => {
  it("measures a block, allowing for its rounded corners", () => {
    const { volume } = measured(block([40, 30, 20]), 0.5);
    expect(volume).toBeGreaterThan(40 * 30 * 20 * 0.98);
    expect(volume).toBeLessThanOrEqual(40 * 30 * 20 * 1.001);
  });

  it("measures a rod as a cylinder with two hemispherical ends", () => {
    // 100 mm between end centres, 20 mm across: a 100 mm cylinder plus a whole
    // sphere's worth of ends.
    const exact = Math.PI * 100 * 100 + (4 / 3) * Math.PI * 1000;
    const { volume } = measured(rod(20, [0, 0, 0], [100, 0, 0]), 0.6);
    expect(Math.abs(volume - exact) / exact).toBeLessThan(0.01);
  });
});

describe("a blend adds material where two shapes meet", () => {
  it("holds more than the sharp union of the same two balls", () => {
    /*
     * The whole reason this lane exists. Two balls fused sharply meet in a
     * crease; blended, the crevice between them fills with a fillet, and the
     * extra material is measurable.
     */
    const parts = [ball(40, [-16, 0, 0]), ball(40, [16, 0, 0])];
    const sharp = measured(union(parts), 0.8).volume;
    const blended = measured(union(parts, 10), 0.8).volume;
    expect(blended).toBeGreaterThan(sharp);
    // And it is a fillet rather than a wholesale inflation: a few per cent.
    expect(blended).toBeLessThan(sharp * 1.2);
  });

  it("leaves two shapes that are nowhere near each other alone", () => {
    // A blend only acts where surfaces are close. Far apart, there is nothing
    // to fill and the volume is just the sum.
    const far = [ball(20, [-60, 0, 0]), ball(20, [60, 0, 0])];
    const sharp = measured(union(far), 0.6).volume;
    const blended = measured(union(far, 6), 0.6).volume;
    expect(Math.abs(blended - sharp) / sharp).toBeLessThan(0.01);
  });

  it("hollows a shell out with a subtraction", () => {
    const shell = difference(ball(40), [ball(30)]);
    const exact = (4 / 3) * Math.PI * (20 ** 3 - 15 ** 3);
    const { volume } = measured(shell, 0.5);
    expect(Math.abs(volume - exact) / exact).toBeLessThan(0.02);
  });
});

describe("how fine a grid to use", () => {
  it("scales the default with the part, not with a constant", () => {
    // A 100 mm figure and a 20 mm knob both want facets too small to see, and
    // that is a different number of millimetres in each case (D80's lesson).
    expect(defaultDetail({ min: [0, 0, 0], max: [100, 100, 100] })).toBeCloseTo(1.25, 6);
    expect(defaultDetail({ min: [0, 0, 0], max: [20, 20, 20] })).toBeCloseTo(0.25, 6);
  });

  it("never goes finer than the floor without being asked", () => {
    expect(defaultDetail({ min: [0, 0, 0], max: [4, 4, 4] })).toBe(0.25);
  });

  it("counts the grid honestly", () => {
    expect(cellCount({ min: [0, 0, 0], max: [10, 10, 10] }, 1)).toBe(1000);
    expect(cellCount({ min: [0, 0, 0], max: [10, 20, 5] }, 0.5)).toBe(20 * 40 * 10);
  });

  it("refuses a grid that would hang the worker, naming one that would not", () => {
    let thrown: unknown;
    try {
      meshField(ball(200), 0.02);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(DesignRefusal);
    expect((thrown as Error).message).toMatch(/million grid points/);
    expect((thrown as Error).message).toMatch(/Try a detail of about/);
  });

  it("refuses a detail that is not a positive number", () => {
    expect(() => meshField(ball(40), 0)).toThrow(/positive number of millimetres/);
    expect(() => meshField(ball(40), -1)).toThrow(/positive number of millimetres/);
  });

  it("refuses a field with no inside anywhere", () => {
    // Subtracting something larger than the original leaves nothing at all, and
    // an empty mesh is worth saying rather than passing on.
    const nothing = difference(ball(20), [ball(60)]);
    expect(() => meshField(nothing, 1)).toThrow(/came out empty/);
  });
});

describe("normals", () => {
  it("points a cube's face normals outward", () => {
    // One square face of a unit cube, wound counter-clockwise seen from +Z.
    const vertices = new Float32Array([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0]);
    const triangles = new Uint32Array([0, 1, 2, 0, 2, 3]);
    const normals = smoothNormals(vertices, triangles);
    for (let v = 0; v < 4; v++) {
      expect(normals[v * 3 + 2]).toBeCloseTo(1, 6);
    }
  });

  it("gives every vertex a unit normal, even one with no area around it", () => {
    const vertices = new Float32Array([0, 0, 0, 1, 0, 0, 1, 1, 0, 50, 50, 50]);
    const triangles = new Uint32Array([0, 1, 2]);
    const normals = smoothNormals(vertices, triangles);
    for (let v = 0; v < 4; v++) {
      const length = Math.hypot(normals[v * 3], normals[v * 3 + 1], normals[v * 3 + 2]);
      expect(length).toBeCloseTo(1, 6);
    }
  });

  it("smooths a sphere, so no two adjacent normals are far apart", () => {
    const { mesh } = measured(ball(40), 1);
    // On a smooth surface, the normal at a vertex should point roughly away
    // from the centre — within a few degrees everywhere.
    let worst = 0;
    for (let v = 0; v < mesh.vertices.length; v += 3) {
      const radial = [mesh.vertices[v], mesh.vertices[v + 1], mesh.vertices[v + 2]];
      const length = Math.hypot(...radial);
      if (length < 1) continue;
      const dot =
        (radial[0] / length) * mesh.normals[v] +
        (radial[1] / length) * mesh.normals[v + 1] +
        (radial[2] / length) * mesh.normals[v + 2];
      worst = Math.max(worst, Math.acos(Math.min(1, Math.max(-1, dot))));
    }
    expect((worst * 180) / Math.PI).toBeLessThan(12);
  });
});

describe("a mesh going back into the mesh kernel", () => {
  it("round-trips a meshed field without losing material", () => {
    const first = meshField(ball(40), 1);
    const mesh = manifoldToPartMesh(first);
    const volume = first.volume();
    first.delete();

    const again = partMeshToManifold(mesh);
    expect(again.volume()).toBeCloseTo(volume, 3);
    again.delete();
  });

  it("refuses a mesh that is not closed, rather than making nonsense of it", () => {
    const open = {
      vertices: new Float32Array([0, 0, 0, 10, 0, 0, 0, 10, 0]),
      triangles: new Uint32Array([0, 1, 2]),
      normals: new Float32Array(9),
      edges: new Float32Array(),
    };
    expect(() => partMeshToManifold(open)).toThrow(/closed and consistently wound/);
  });
});
