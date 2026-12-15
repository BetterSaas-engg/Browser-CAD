/**
 * The broken-cube sample.
 *
 * It ships so that opening it demonstrates what the repair does, which means
 * it has to keep demonstrating it: a sample that quietly became clean, or
 * quietly stopped building, would be a worse demonstration than none. So this
 * pins both halves — the faults are still in the file, and the part that comes
 * out of it is still a 20 mm cube.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { setOC } from "replicad";
import initOpenCascade from "replicad-opencascadejs";
import { loadManifoldFromDisk } from "../organic/loadManifold.node";
import { buildDesign } from "../kernel/build";
import { importMesh } from "./importMesh";
import { encodeMesh } from "./payload";
import { describeRepair } from "./repair";
import { DESIGN_VERSION } from "../design";

beforeAll(async () => {
  setOC(await initOpenCascade());
  await loadManifoldFromDisk();
}, 180_000);

const BYTES = readFileSync(fileURLToPath(new URL("../../samples/broken-cube.stl", import.meta.url)));

describe("samples/broken-cube.stl", () => {
  it("still has every fault it is meant to have", async () => {
    const { report } = await importMesh("broken-cube.stl", BYTES.buffer.slice(
      BYTES.byteOffset,
      BYTES.byteOffset + BYTES.byteLength,
    ) as ArrayBuffer);

    expect(report.sourceTriangles).toBe(15);
    // A soup: 45 corners in the file, 8 distinct positions in the cube plus the
    // two degenerate triangles' own points.
    expect(report.sourceVertices).toBeGreaterThan(8);
    expect(report.degenerateRemoved).toBe(2);
    expect(report.duplicateRemoved).toBe(1);
    expect(report.reorientedTriangles).toBeGreaterThan(0);
    expect(report.turnedInsideOut).toBe(true);
    expect(report.triangles).toBe(12);
    expect(report.watertight).toBe(true);
  }, 120_000);

  it("repairs into a 20 mm cube the app can build", async () => {
    const imported = await importMesh("broken-cube.stl", BYTES.buffer.slice(
      BYTES.byteOffset,
      BYTES.byteOffset + BYTES.byteLength,
    ) as ArrayBuffer);
    const built = buildDesign({
      version: DESIGN_VERSION,
      mesh: {
        filename: "broken-cube.stl",
        payload: encodeMesh(imported.mesh),
        notes: describeRepair(imported.report),
      },
    });
    expect(built.volumeMm3).toBeCloseTo(8000, 2);
    expect(built.sizeMm.map((mm) => Math.round(mm))).toEqual([20, 20, 20]);
  }, 120_000);
});
