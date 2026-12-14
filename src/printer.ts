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
export type BedFit = "fits" | "fits-turned" | "too-big";

/**
 * Whether a footprint fits the bed, square on or turned.
 *
 * A rectangle `w × d` turned by θ occupies `w·cosθ + d·sinθ` by
 * `w·sinθ + d·cosθ`. Both have to fit, and the best compromise is 45°, where
 * each comes to `(w + d)/√2`. **So a part fits turned exactly when
 * `w + d ≤ bed·√2`** — the sum of its sides, not its diagonal.
 *
 * The difference matters. A 300 × 10 mm strip is longer than the bed and fits
 * comfortably at an angle (219 mm each way). A 285 × 100 mm shoe sole, barely
 * longer, does not fit at any angle at all: 385 mm against the 362 mm the rule
 * allows. Guessing from the 362 mm diagonal alone would have said yes to both.
 */
function footprintFit(width: number, depth: number): BedFit {
  const limit = BED_SIZE_MM + SLACK_MM;
  if (width <= limit && depth <= limit) return "fits";
  if (width + depth <= BED_SIZE_MM * Math.SQRT2 + SLACK_MM) return "fits-turned";
  return "too-big";
}

/** How this part relates to the bed, height included. */
export function bedFit(size: SizeMm): BedFit {
  if (size[2] > BED_SIZE_MM + SLACK_MM) return "too-big";
  return footprintFit(size[0], size[1]);
}

/**
 * Advice about a part and the bed, or null when it simply fits.
 *
 * Advice, not a refusal: an oversized part still builds, still exports, and can
 * be scaled, turned or cut up — and whether that is a problem is the user's
 * call, not ours. Same principle as the printability warnings in D39.
 */
export function bedAdvice(size: SizeMm): string | null {
  const fit = bedFit(size);
  if (fit === "fits") return null;

  const measured = `This design measures ${describeSize(size)}`;

  if (fit === "fits-turned") {
    return (
      `${measured}, which is longer than the A1's ${BED_SIZE_MM} mm bed but will fit if you ` +
      "turn it diagonally on the plate. Bambu Studio will not rotate it for you — use " +
      "Auto arrange, or turn it by hand."
    );
  }

  if (size[2] > BED_SIZE_MM + SLACK_MM) {
    return (
      `${measured}, and it is taller than the A1's ${BED_SIZE_MM} mm of headroom. ` +
      "It still exports — scale it down, lay it on its side, or split it up."
    );
  }

  return (
    `${measured}, which will not fit the A1's ${BED_SIZE_MM} mm bed at any angle: turned ` +
    `diagonally it still needs ${Math.round(((size[0] + size[1]) / Math.SQRT2) * 10) / 10} mm ` +
    `each way, against the ${BED_SIZE_MM} available. It still exports — split it into pieces ` +
    "and glue them, or scale it down."
  );
}
