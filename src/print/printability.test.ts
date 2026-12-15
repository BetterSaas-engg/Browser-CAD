/**
 * The printability checks.
 *
 * Each one is driven with geometry built to trip exactly it and nothing else: a
 * thin plate for walls, a roof for overhangs, a tower for stability. Built by
 * hand rather than by the kernel, so the numbers in the assertions are numbers
 * anyone can check on paper — a 40 × 40 × 1 mm plate really is 1 mm thick, and
 * if the thickness check says otherwise the check is wrong.
 */
import { describe, expect, it } from "vitest";
import {
  MIN_BED_CONTACT_MM2,
  OVERHANG_LIMIT_DEGREES,
  THIN_WALL_MM,
  checkPrintability,
  summarise,
} from "./printability";
import { measureThickness } from "./thickness";
import type { PartMesh } from "../mesh";
import type { PrintCheck, PrintReport } from "./printability";

/**
 * A box as a mesh, sitting with its base on z = 0.
 *
 * Twelve triangles, wound outwards. Everything in this file is one of these or
 * a couple of them together, because a box is the only shape whose thickness,
 * overhang area and bed contact are all obvious by inspection.
 */
function box(width: number, depth: number, height: number, at: [number, number, number] = [0, 0, 0]): PartMesh {
  const [ox, oy, oz] = at;
  const corners: [number, number, number][] = [
    [ox, oy, oz],
    [ox + width, oy, oz],
    [ox + width, oy + depth, oz],
    [ox, oy + depth, oz],
    [ox, oy, oz + height],
    [ox + width, oy, oz + height],
    [ox + width, oy + depth, oz + height],
    [ox, oy + depth, oz + height],
  ];
  const faces: [number, number, number][] = [
    [0, 2, 1], [0, 3, 2],
    [4, 5, 6], [4, 6, 7],
    [0, 1, 5], [0, 5, 4],
    [2, 3, 7], [2, 7, 6],
    [1, 2, 6], [1, 6, 5],
    [3, 0, 4], [3, 4, 7],
  ];
  return {
    vertices: new Float32Array(corners.flat()),
    triangles: new Uint32Array(faces.flat()),
    normals: new Float32Array(corners.length * 3),
    edges: new Float32Array(),
  };
}

/** Two meshes as one, with the second's indices shifted along. */
function merge(a: PartMesh, b: PartMesh): PartMesh {
  const offset = a.vertices.length / 3;
  const vertices = new Float32Array(a.vertices.length + b.vertices.length);
  vertices.set(a.vertices);
  vertices.set(b.vertices, a.vertices.length);
  const triangles = new Uint32Array(a.triangles.length + b.triangles.length);
  triangles.set(a.triangles);
  for (let i = 0; i < b.triangles.length; i++) triangles[a.triangles.length + i] = b.triangles[i] + offset;
  return { vertices, triangles, normals: new Float32Array(vertices.length), edges: new Float32Array() };
}

const sizeOf = (mesh: PartMesh): [number, number, number] => {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let v = 0; v + 2 < mesh.vertices.length; v += 3) {
    for (let axis = 0; axis < 3; axis++) {
      min[axis] = Math.min(min[axis], mesh.vertices[v + axis]);
      max[axis] = Math.max(max[axis], mesh.vertices[v + axis]);
    }
  }
  return [max[0] - min[0], max[1] - min[1], max[2] - min[2]];
};

const report = (mesh: PartMesh, volumeMm3: number): PrintReport =>
  checkPrintability({ mesh, sizeMm: sizeOf(mesh), volumeMm3 });

const check = (result: PrintReport, id: PrintCheck["id"]): PrintCheck => {
  const found = result.checks.find((c) => c.id === id);
  if (!found) throw new Error(`no ${id} check in the report`);
  return found;
};

describe("measuring thickness", () => {
  it("finds the thickness of a plate", () => {
    // A 40 × 40 × 1 mm plate. The faces that matter are the big ones, 1 mm apart.
    const thickness = measureThickness(box(40, 40, 1), THIN_WALL_MM);
    expect(thickness.thinnestMm).toBeCloseTo(1, 3);
    expect(thickness.measured).toBeGreaterThan(0);
  });

  it("finds the thickness of a thinner plate", () => {
    expect(measureThickness(box(40, 40, 0.5), THIN_WALL_MM).thinnestMm).toBeCloseTo(0.5, 3);
  });

  it("measures across the narrow direction of a bar, not the long one", () => {
    // 60 × 3 × 20: the answer is 3, not 20 and not 60.
    expect(measureThickness(box(60, 3, 20), THIN_WALL_MM).thinnestMm).toBeCloseTo(3, 3);
  });

  it("says nothing is thin when the part is chunky", () => {
    // Every direction is over the 6 mm it bothers to look, so nothing is
    // measured at all — which is the honest answer, not "thin".
    const thickness = measureThickness(box(40, 40, 40), THIN_WALL_MM);
    expect(thickness.measured).toBe(0);
    expect(thickness.thinnestMm).toBeNull();
  });

  it("finds the thin part of a part that is thin in only one place", () => {
    // A chunky block with a thin flange on the side of it.
    const combined = merge(box(30, 30, 30), box(20, 0.6, 20, [30, 0, 0]));
    expect(measureThickness(combined, THIN_WALL_MM).thinnestMm).toBeCloseTo(0.6, 2);
  });

  it("reports nothing for an empty mesh rather than dividing by zero", () => {
    const empty: PartMesh = {
      vertices: new Float32Array(),
      triangles: new Uint32Array(),
      normals: new Float32Array(),
      edges: new Float32Array(),
    };
    expect(measureThickness(empty, THIN_WALL_MM)).toEqual({
      thinnestMm: null,
      thinAreaMm2: 0,
      samples: 0,
      measured: 0,
      sampled: false,
    });
  });
});

describe("checking a part against the machine", () => {
  it("passes a sensible block with nothing to flag", () => {
    const result = report(box(40, 40, 20), 32_000);
    expect(result.worst).toBe("ok");
    expect(result.concerns).toBe(0);
    expect(summarise(result)).toBe("Printability: nothing to flag");
  });

  it("warns about a wall thinner than two nozzle widths", () => {
    const result = report(box(40, 40, 0.5), 800);
    const walls = check(result, "walls");
    expect(walls.severity).toBe("warning");
    expect(walls.message).toContain("0.50 mm");
    expect(walls.message).toContain("0.8 mm");
  });

  it("merely notes a wall that is near the limit", () => {
    // 1.5 mm: printable, worth knowing about, not a warning.
    const walls = check(report(box(40, 40, 1.5), 2400), "walls");
    expect(walls.severity).toBe("advice");
    expect(walls.message).toContain("near the limit");
  });

  it("says a part prints without support when nothing overhangs", () => {
    // A box has a flat top, four vertical walls and a bottom on the bed. The
    // bottom is the one that would otherwise read as a 0° overhang, and it is
    // held up by the bed.
    const overhangs = check(report(box(40, 40, 20), 32_000), "overhangs");
    expect(overhangs.severity).toBe("ok");
    expect(overhangs.message).toContain("without support");
  });

  it("finds the unsupported ceiling of a part raised off the bed", () => {
    /*
     * A block with a second block floating above it, to make a downward face
     * that is not on the bed. Its underside is 400 mm² of flat ceiling —
     * exactly what needs support.
     */
    const combined = merge(box(40, 40, 10), box(20, 20, 10, [10, 10, 30]));
    const overhangs = check(report(combined, 20_000), "overhangs");
    expect(overhangs.severity).toBe("warning");
    expect(overhangs.message).toMatch(/\d+ mm² of surface/);
    expect(overhangs.message).toContain(`${OVERHANG_LIMIT_DEGREES}°`);
  });

  it("does not count the face sitting on the bed as an overhang", () => {
    // The regression this guards: a bottom face points straight down, so a
    // naive angle test calls every flat-bottomed part an overhang.
    expect(check(report(box(40, 40, 20), 32_000), "overhangs").severity).toBe("ok");
  });

  it("advises a brim when little touches the bed", () => {
    // 10 × 10 = 100 mm², a quarter of the threshold.
    const adhesion = check(report(box(10, 10, 40), 4000), "adhesion");
    expect(adhesion.severity).toBe("warning");
    expect(adhesion.message).toContain("100 mm²");
    expect(adhesion.message).toContain("brim");
  });

  it("is content with a part that has plenty of grip", () => {
    const adhesion = check(report(box(40, 40, 20), 32_000), "adhesion");
    expect(adhesion.severity).toBe("ok");
    expect(adhesion.message).toContain("1600 mm²");
    expect(MIN_BED_CONTACT_MM2).toBeLessThan(1600);
  });

  it("notes a part that is far taller than it is wide", () => {
    const stability = check(report(box(10, 10, 80), 8000), "stability");
    expect(stability.severity).toBe("advice");
    expect(stability.message).toContain("8.0");
    expect(stability.message).toContain("bedslinger");
  });

  it("estimates the material", () => {
    // 32,000 mm³ = 32 cm³, times 1.24 g/cm³ = 40 g.
    const material = check(report(box(40, 40, 20), 32_000), "material");
    expect(material.message).toContain("32.0 cm³");
    expect(material.message).toContain("40 g");
    // Never a concern: it is information, not a problem.
    expect(material.severity).toBe("ok");
  });

  it("warns about a part that will not fit the bed", () => {
    const bed = check(report(box(300, 300, 20), 1_800_000), "bed");
    expect(bed.severity).toBe("warning");
  });

  it("summarises warnings and advice separately", () => {
    // Thin and precarious: a 0.5 mm wall and almost nothing on the bed.
    const result = report(box(2, 60, 60), 7200);
    expect(result.worst).toBe("warning");
    expect(summarise(result)).toMatch(/^Printability: \d+ warnings?/);
  });

  it("reports every check every time, so nothing is silently skipped", () => {
    const result = report(box(40, 40, 20), 32_000);
    expect(result.checks.map((c) => c.id)).toEqual([
      "bed",
      "walls",
      "overhangs",
      "adhesion",
      "stability",
      "material",
    ]);
  });
});
