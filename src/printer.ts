/**
 * What the printer can actually do.
 *
 * One place for the machine's limits, so the shape library's parameter ceiling,
 * the position limit in a design, and the advice about a part that will not fit
 * are all the same number rather than three copies of it that can drift (D48).
 *
 * Pure data and arithmetic — no replicad, no DOM — so the page, the worker and
 * the tests can all import it.
 */
import { bestAngle } from "./footprint";
import type { Footprint } from "./footprint";

/**
 * Bambu Lab A1 build volume: 256 x 256 x 256 mm.
 *
 * The real machine is 256 x 256 x 256 with a little less usable height once a
 * purge tower is in play, but the bed is the number worth knowing and the
 * slicer is where the rest is decided.
 */
export const BED_SIZE_MM = 256;

/**
 * Millimetres of slack before a dimension counts as over the bed.
 *
 * A part designed at exactly 256 mm measures 256 plus or minus a hair once it
 * has been through a boolean and a bounding-box query, and warning that a
 * 256 mm part does not fit a 256 mm bed would be noise.
 */
const SLACK_MM = 0.001;

/** A size, as the kernel measures it: the bounding box in X, Y and Z. */
export type SizeMm = [number, number, number];

/** A size rendered the way a caliper would read it: `40 × 30 × 20 mm`. */
export function describeSize(size: SizeMm): string {
  return `${size.map((mm) => Number(mm.toFixed(2))).join(" × ")} mm`;
}

/**
 * How a part relates to the bed.
 *
 * Three answers, not two, because the middle one is the interesting case and
 * the slicer will not find it for you.
 */
export type BedFit =
  | { fit: "fits" }
  | { fit: "fits-turned"; degrees: number; width: number; depth: number }
  | { fit: "too-big"; width: number; depth: number; tooTall: boolean };

/**
 * Whether a part fits the bed, and at what angle.
 *
 * **The footprint is asked, not the bounding box**, and the difference decides
 * real cases. A bounding rectangle has material at its corners; a shoe sole does
 * not — it is narrow and rounded at both ends, which is precisely where a
 * diagonal placement needs the room. Measured on a realistic US 9 outline: the
 * rectangle rule says 272 mm each way at 45° and the part must be cut in half,
 * while the actual outline comes to about 212 mm and fits with 40 mm to spare.
 * The rectangle rule was wrong, and wrong in the expensive direction — it would
 * have had a sole sawn in two for nothing.
 *
 * Without a footprint there is nothing better to go on than the bounding box, so
 * that is what it falls back to: pessimistic, and clearly so.
 */
export function bedFit(size: SizeMm, footprint?: Footprint): BedFit {
  const limit = BED_SIZE_MM + SLACK_MM;
  const tooTall = size[2] > limit;

  if (!tooTall && size[0] <= limit && size[1] <= limit) return { fit: "fits" };

  const hull: Footprint =
    footprint && footprint.length >= 3
      ? footprint
      : // The bounding rectangle, as four corners. Honest about knowing no more.
        [
          [-size[0] / 2, -size[1] / 2],
          [size[0] / 2, -size[1] / 2],
          [size[0] / 2, size[1] / 2],
          [-size[0] / 2, size[1] / 2],
        ];

  const best = bestAngle(hull);
  const fitsTurned = best.width <= limit && best.depth <= limit;

  if (tooTall || !fitsTurned) {
    return { fit: "too-big", width: best.width, depth: best.depth, tooTall };
  }
  return { fit: "fits-turned", degrees: best.degrees, width: best.width, depth: best.depth };
}

const round1 = (mm: number): number => Math.round(mm * 10) / 10;

/**
 * Advice about a part and the bed, or null when it simply fits.
 *
 * Advice, not a refusal: an oversized part still builds, still exports, and can
 * be scaled, turned or cut up — and whether that is a problem is the user's
 * call, not ours. Same principle as the printability warnings in D39.
 */
export function bedAdvice(size: SizeMm, footprint?: Footprint): string | null {
  const result = bedFit(size, footprint);
  if (result.fit === "fits") return null;

  const measured = `This design measures ${describeSize(size)}`;

  if (result.fit === "fits-turned") {
    return (
      `${measured}, which is longer than the A1's ${BED_SIZE_MM} mm bed — but it fits if you ` +
      `turn it about ${result.degrees}° on the plate, where it needs ` +
      `${round1(result.width)} × ${round1(result.depth)} mm. Bambu Studio will not turn it for ` +
      "you: use Auto arrange, or rotate it by hand."
    );
  }

  if (result.tooTall) {
    return (
      `${measured}, and it is taller than the A1's ${BED_SIZE_MM} mm of headroom. ` +
      "It still exports — scale it down, lay it on its side, or split it up."
    );
  }

  return (
    `${measured}, which will not fit the A1's ${BED_SIZE_MM} mm bed at any angle: turned as ` +
    `well as it can be it still needs ${round1(result.width)} × ${round1(result.depth)} mm. ` +
    "It still exports — split it into pieces and glue them, or scale it down."
  );
}
