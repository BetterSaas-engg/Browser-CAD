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

/** Axis labels, in the order a size triple carries them. */
const AXES = ["X", "Y", "Z"] as const;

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
 * Advice about a part that is too big for the bed, or null when it fits.
 *
 * Advice, not a refusal: an oversized part still builds, still exports, and can
 * be scaled or cut up in the slicer — and whether that is a problem is the
 * user's call, not ours. Same principle as the printability warnings in D39.
 */
export function bedAdvice(size: SizeMm): string | null {
  const over = AXES.filter((_, axis) => size[axis] > BED_SIZE_MM + SLACK_MM);
  if (over.length === 0) return null;

  return (
    `This design measures ${describeSize(size)}, which is past the A1's ` +
    `${BED_SIZE_MM} mm bed in ${over.join(" and ")}. ` +
    "It still exports — scale it down or split it up in the slicer."
  );
}
