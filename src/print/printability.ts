/**
 * Will this actually print, on AK's A1?
 *
 * Everything the app already tells you about a part is about the part: its
 * volume, its size, whether it is a sound solid. None of that is the question a
 * person has before spending four hours and thirty grams of filament, which is
 * *will the machine make this*. A slicer answers it, eventually, after you have
 * exported and dragged the file across — and then only some of it.
 *
 * So: a handful of checks, each one something a 0.4 mm nozzle on an open-frame
 * bedslinger genuinely struggles with, measured from the mesh and stated with
 * the number that decided it. Nothing here blocks a build or an export. A part
 * that needs support still prints; a part that will fall off the bed still
 * prints, sometimes. These are things worth knowing, not rules.
 *
 * Pure arithmetic over a mesh and a size — no kernel, no DOM, no worker.
 */
import { bedAdvice } from "../printer";
import type { SizeMm } from "../printer";
import type { Footprint } from "../footprint";
import type { PartMesh } from "../mesh";
import { measureThickness } from "./thickness";
import type { ThicknessResult } from "./thickness";

/* ------------------------------------------------------------------ *
 * The machine
 * ------------------------------------------------------------------ */

/** The A1's stock hot end. Everything below is derived from it. */
export const NOZZLE_MM = 0.4;

/**
 * Thinner than this and a wall is not a wall.
 *
 * Two passes of the nozzle. At one pass a slicer will often print a single bead
 * — fragile, and liable to be dropped entirely where the geometry narrows below
 * one width. Bambu Studio's own thin-wall handling helps, but it cannot invent
 * material that the model does not ask for.
 */
export const THIN_WALL_MM = NOZZLE_MM * 2;

/**
 * How far a surface may lean from vertical before it needs holding up.
 *
 * Forty-five degrees is the conventional figure and roughly where an A1 stops
 * coping: each layer is then offset from the one below by half a line width, so
 * every new line still has half of itself supported. Past that the outer edge
 * hangs over air and curls.
 */
export const OVERHANG_LIMIT_DEGREES = 45;

/**
 * Within this of straight down, a face is a ceiling rather than a slope.
 *
 * The distinction matters more than the total area does. A face leaning 50° is
 * marginal and often prints acceptably; a face within 20° of horizontal is a
 * roof over thin air, and the first layer of it has nothing underneath at all.
 * A small flat ceiling is a worse problem than a large gentle slope, so the two
 * are counted separately rather than averaged into one percentage.
 */
const CEILING_DEGREES = 20;

/**
 * How much flat ceiling is worth warning about: a 5 × 5 mm patch.
 *
 * Below that it is a chamfer's worth of droop, which the slicer bridges.
 */
const CEILING_AREA_MM2 = 25;

/**
 * Below this much contact with the bed, a part is liable to come loose.
 *
 * Four square centimetres is not a law of physics — a textured plate and clean
 * PEI hold far less — but it is about where a tall part starts posting itself
 * across the room on an A1, whose bed throws the part back and forth on every Y
 * move. A brim fixes it, which is what the advice says.
 */
export const MIN_BED_CONTACT_MM2 = 400;

/**
 * How tall a part may be relative to its footprint before the bedslinging
 * matters.
 *
 * The A1 moves the bed in Y at speed. A part five times taller than it is wide
 * is a lever on its own adhesion, and the symptom is layer shifts or the whole
 * thing detaching halfway up.
 */
export const TALL_AND_THIN_RATIO = 5;

/** PLA, near enough: 1.24 g/cm³. Used only to turn a volume into grams. */
const PLA_DENSITY_G_PER_CM3 = 1.24;

/* ------------------------------------------------------------------ *
 * The report
 * ------------------------------------------------------------------ */

export type Severity = "ok" | "advice" | "warning";

export interface PrintCheck {
  /** A stable identifier, so the UI and the tests can name one. */
  id: "bed" | "walls" | "overhangs" | "adhesion" | "stability" | "material";
  severity: Severity;
  /** One line, with the number that decided it. */
  message: string;
}

export interface PrintReport {
  checks: PrintCheck[];
  /** The worst severity in the report, for a one-line summary. */
  worst: Severity;
  /** How many checks are not "ok". */
  concerns: number;
}

export interface PrintInput {
  mesh: PartMesh;
  sizeMm: SizeMm;
  volumeMm3: number;
  footprint?: Footprint;
}

/** Degrees between a normal and straight down. */
function degreesFromDown(nx: number, ny: number, nz: number): number {
  const length = Math.hypot(nx, ny, nz) || 1;
  // The dot product with (0, 0, -1) is just -nz.
  return (Math.acos(Math.max(-1, Math.min(1, -nz / length))) * 180) / Math.PI;
}

/**
 * Downward-facing area that leans past the limit, and what sits on the bed.
 *
 * Both come from one pass over the triangles, because both are questions about
 * each triangle's normal and height and there is no reason to walk the mesh
 * twice.
 */
function surveySurfaces(
  mesh: PartMesh,
): { overhangMm2: number; ceilingMm2: number; totalMm2: number; bedContactMm2: number } {
  let lowest = Infinity;
  for (let v = 2; v < mesh.vertices.length; v += 3) {
    if (mesh.vertices[v] < lowest) lowest = mesh.vertices[v];
  }

  /*
   * What counts as "on the bed".
   *
   * One layer, near enough: a face within 0.2 mm of the lowest point is the
   * first layer. A tolerance is needed at all because the mesh is float32 and a
   * tessellated flat face is not exactly flat.
   */
  const bedBand = 0.2;

  let overhangMm2 = 0;
  let ceilingMm2 = 0;
  let totalMm2 = 0;
  let bedContactMm2 = 0;

  for (let t = 0; t < mesh.triangles.length; t += 3) {
    const a = mesh.triangles[t] * 3;
    const b = mesh.triangles[t + 1] * 3;
    const c = mesh.triangles[t + 2] * 3;

    const e1x = mesh.vertices[b] - mesh.vertices[a];
    const e1y = mesh.vertices[b + 1] - mesh.vertices[a + 1];
    const e1z = mesh.vertices[b + 2] - mesh.vertices[a + 2];
    const e2x = mesh.vertices[c] - mesh.vertices[a];
    const e2y = mesh.vertices[c + 1] - mesh.vertices[a + 1];
    const e2z = mesh.vertices[c + 2] - mesh.vertices[a + 2];

    const nx = e1y * e2z - e1z * e2y;
    const ny = e1z * e2x - e1x * e2z;
    const nz = e1x * e2y - e1y * e2x;
    const length = Math.hypot(nx, ny, nz);
    if (length === 0) continue;
    const area = length / 2;
    totalMm2 += area;

    const highest = Math.max(mesh.vertices[a + 2], mesh.vertices[b + 2], mesh.vertices[c + 2]);
    const onBed = highest - lowest <= bedBand;

    if (onBed && nz < 0) {
      bedContactMm2 += area;
      // A face on the bed is held up by the bed, so it is never an overhang
      // however flat it is — which is the whole reason the height is checked.
      continue;
    }

    const lean = degreesFromDown(nx, ny, nz);
    if (lean < OVERHANG_LIMIT_DEGREES) overhangMm2 += area;
    if (lean < CEILING_DEGREES) ceilingMm2 += area;
  }

  return { overhangMm2, ceilingMm2, totalMm2, bedContactMm2 };
}

/**
 * Check a part against the machine.
 *
 * `thickness` can be passed in when it has already been measured — it is the
 * expensive one, and the tests measure it separately.
 */
export function checkPrintability(input: PrintInput, thickness?: ThicknessResult): PrintReport {
  const { mesh, sizeMm, volumeMm3, footprint } = input;
  const checks: PrintCheck[] = [];

  /* --- the bed ---------------------------------------------------- */
  const bed = bedAdvice(sizeMm, footprint);
  checks.push(
    bed
      ? { id: "bed", severity: "warning", message: bed }
      : {
          id: "bed",
          severity: "ok",
          message: `Fits the bed: ${sizeMm[0].toFixed(1)} × ${sizeMm[1].toFixed(1)} mm of 256 × 256.`,
        },
  );

  const { overhangMm2, ceilingMm2, totalMm2, bedContactMm2 } = surveySurfaces(mesh);

  /* --- thin walls -------------------------------------------------- */
  const walls = thickness ?? measureThickness(mesh, THIN_WALL_MM);
  if (walls.measured === 0) {
    checks.push({
      id: "walls",
      severity: "ok",
      message: "No thin walls found — nothing in this part is under 6 mm across.",
    });
  } else if (walls.thinnestMm !== null && walls.thinnestMm < THIN_WALL_MM) {
    checks.push({
      id: "walls",
      severity: "warning",
      message:
        `Thinnest wall is ${walls.thinnestMm.toFixed(2)} mm, under the ${THIN_WALL_MM} mm a ` +
        `${NOZZLE_MM} mm nozzle needs for two passes` +
        (walls.thinAreaMm2 > 1 ? ` (about ${Math.round(walls.thinAreaMm2)} mm² of surface)` : "") +
        ". It will print fragile or be dropped altogether. Thicken it, or print it in a part " +
        "orientation where the thin direction is vertical.",
    });
  } else if (walls.thinnestMm !== null && walls.thinnestMm < THIN_WALL_MM * 2.5) {
    checks.push({
      id: "walls",
      severity: "advice",
      message: `Thinnest wall is ${walls.thinnestMm.toFixed(2)} mm — printable, but near the limit.`,
    });
  } else {
    checks.push({
      id: "walls",
      severity: "ok",
      message:
        walls.thinnestMm === null
          ? "No thin walls found."
          : `Thinnest wall is ${walls.thinnestMm.toFixed(1)} mm, comfortably printable.`,
    });
  }

  /* --- overhangs --------------------------------------------------- */
  const overhangShare = totalMm2 > 0 ? overhangMm2 / totalMm2 : 0;
  if (overhangMm2 < 1) {
    checks.push({
      id: "overhangs",
      severity: "ok",
      message: `No overhang steeper than ${OVERHANG_LIMIT_DEGREES}° — this prints without support.`,
    });
  } else {
    /*
     * A flat ceiling is the thing to warn about, whatever share of the surface
     * it is. Four hundred square millimetres of roof over thin air on an
     * otherwise sensible part is 6% of its area and 100% of the reason it fails
     * — so a share-only threshold called that "advice", which is why there are
     * two measures here rather than one.
     */
    const severe = ceilingMm2 > CEILING_AREA_MM2 || overhangShare > 0.08;
    checks.push({
      id: "overhangs",
      severity: severe ? "warning" : "advice",
      message:
        `${Math.round(overhangMm2)} mm² of surface (${(overhangShare * 100).toFixed(1)}% of it) ` +
        `leans more than ${OVERHANG_LIMIT_DEGREES}° from vertical, so it needs support` +
        (ceilingMm2 > CEILING_AREA_MM2
          ? `, and ${Math.round(ceilingMm2)} mm² of that is near-flat ceiling over thin air`
          : "") +
        ". Turn support on in the slicer, or turn the part over.",
    });
  }

  /* --- bed adhesion ------------------------------------------------ */
  if (bedContactMm2 < MIN_BED_CONTACT_MM2) {
    checks.push({
      id: "adhesion",
      // Under 2 cm² is precarious rather than merely worth noting: that is a
      // part standing on a postage stamp while the bed throws it back and forth.
      severity: bedContactMm2 < MIN_BED_CONTACT_MM2 / 2 ? "warning" : "advice",
      message:
        `Only ${Math.round(bedContactMm2)} mm² touches the bed. Print it with a brim — the A1 ` +
        "throws the bed back and forth, and a part with little grip comes loose.",
    });
  } else {
    checks.push({
      id: "adhesion",
      severity: "ok",
      message: `${Math.round(bedContactMm2)} mm² on the bed, enough to hold without a brim.`,
    });
  }

  /* --- stability --------------------------------------------------- */
  const narrowest = Math.min(sizeMm[0], sizeMm[1]);
  const ratio = narrowest > 0 ? sizeMm[2] / narrowest : 0;
  if (ratio > TALL_AND_THIN_RATIO) {
    checks.push({
      id: "stability",
      severity: "advice",
      message:
        `${sizeMm[2].toFixed(0)} mm tall on a ${narrowest.toFixed(0)} mm base — ${ratio.toFixed(1)} ` +
        "times taller than it is wide. On a bedslinger that invites layer shifts; slow it down, " +
        "or lie it on its side.",
    });
  } else {
    checks.push({ id: "stability", severity: "ok", message: "Stable proportions for a bedslinger." });
  }

  /* --- material ---------------------------------------------------- */
  const grams = (volumeMm3 / 1000) * PLA_DENSITY_G_PER_CM3;
  checks.push({
    id: "material",
    severity: "ok",
    message:
      `${(volumeMm3 / 1000).toFixed(1)} cm³ solid — about ${grams.toFixed(0)} g of PLA at 100% ` +
      "infill, and proportionally less with the infill a slicer actually uses.",
  });

  const worst: Severity = checks.some((check) => check.severity === "warning")
    ? "warning"
    : checks.some((check) => check.severity === "advice")
      ? "advice"
      : "ok";

  return { checks, worst, concerns: checks.filter((check) => check.severity !== "ok").length };
}

/** A one-line summary for the collapsed panel. */
export function summarise(report: PrintReport): string {
  if (report.concerns === 0) return "Printability: nothing to flag";
  const warnings = report.checks.filter((check) => check.severity === "warning").length;
  const advice = report.concerns - warnings;
  const parts: string[] = [];
  if (warnings > 0) parts.push(`${warnings} warning${warnings === 1 ? "" : "s"}`);
  if (advice > 0) parts.push(`${advice} to note`);
  return `Printability: ${parts.join(", ")}`;
}
