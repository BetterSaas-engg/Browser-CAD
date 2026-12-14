// A shoe sole, lofted through stations from heel to toe.
//
// The stations are a real last's proportions: widest at the ball about 70% of
// the way forward, a waist narrower than either end, and a medial side fuller
// through the arch than the lateral one — so the sole is not symmetric about
// its long axis, which a real one never is.

const length = param("length", 285, { min: 200, max: 340, label: "Last length" });
const width = param("width", 100, { min: 70, max: 130, label: "Width at the ball" });
const thickness = param("thickness", 12, { min: 5, max: 30, label: "Tread thickness" });
const heelHeight = param("heelHeight", 16, { min: 0, max: 60, label: "Heel rise" });
const toeSpring = param("toeSpring", 10, { min: 0, max: 30, label: "Toe spring" });
const toeShape = param("toeShape", 1, { min: 0, max: 2, label: "Toe 0 round 1 oval 2 pointed" });

// Width across the sole, as a fraction of the widest point, at each station.
// Station 0 is the back of the heel, 1 is the tip of the toe.
const widths = [
  [0.00, 0.30], [0.04, 0.50], [0.09, 0.59], [0.17, 0.62], [0.30, 0.60],
  [0.45, 0.66], [0.60, 0.88], [0.70, 1.00], [0.80, 0.96], [0.88, 0.84],
  [0.94, 0.66], [1.00, 0.34],
];

/** How much narrower the toe is, by the shape asked for. */
const toeTaper = [1.08, 1.0, 0.78][Math.round(toeShape)];

/** Linear interpolation through a table of [position, value]. */
function through(table, t) {
  for (let i = 1; i < table.length; i++) {
    if (t <= table[i][0]) {
      const [t0, v0] = table[i - 1];
      const [t1, v1] = table[i];
      return v0 + ((v1 - v0) * (t - t0)) / (t1 - t0);
    }
  }
  return table[table.length - 1][1];
}

/** A smooth hump: 1 at `peak`, falling to 0 over `fall` either side. */
function hump(t, peak, fall) {
  const d = Math.abs(t - peak) / fall;
  return d >= 1 ? 0 : 0.5 + 0.5 * Math.cos(Math.PI * d);
}

const sections = [];
const stations = 14;
for (let i = 0; i <= stations; i++) {
  const t = i / stations;

  // Width, tapered towards the toe by the chosen shape.
  const taper = 1 - (1 - toeTaper) * Math.max(0, (t - 0.7) / 0.3);
  const w = Math.max(6, width * through(widths, t) * taper);

  // The tread is flat under the forefoot and curls up at the toe; the footbed
  // rises over the heel, so the sole is a wedge rather than a slab.
  const bottom = toeSpring * Math.max(0, (t - 0.82) / 0.18) ** 2;
  const top = bottom + thickness + heelHeight * hump(t, 0.0, 0.42);

  // The medial side carries more width through the arch than the lateral side.
  // Shifting the section's centre is what makes the sole asymmetric.
  const lean = 0.07 * width * hump(t, 0.38, 0.3);

  const depth = top - bottom;
  sections.push({
    profile: roundedRect(w, depth, Math.min(w, depth) * 0.3),
    at: t * length,
    offset: [lean, (top + bottom) / 2],
  });
}

const sole = loft(sections, { axis: "X" });

// ---------------------------------------------------------------------------
// A simple upper: a vamp over the forefoot, open at both ends, like a slide.
//
// Built as a tunnel — an outer loft with a smaller one subtracted from it —
// rather than with `shell`. Hollowing a lofted surface is the kind of thing
// OpenCascade declines; offsetting each section inwards by the wall thickness
// and subtracting cannot fail the same way, and it gives a wall of exactly the
// thickness asked for measured across the section.
// ---------------------------------------------------------------------------

const upperHeight = param("upperHeight", 52, { min: 0, max: 120, label: "Vamp height (0 = none)" });
const wall = param("wall", 2.5, { min: 1.2, max: 6, label: "Upper wall" });

if (upperHeight < 1) return sole;

/** Where the vamp starts and ends, as fractions along the sole. */
const vampFrom = 0.42;
const vampTo = 0.95;

/**
 * How deep the vamp is let into the sole.
 *
 * Enough that fusing them is a genuine overlap rather than two faces touching —
 * which is the thing OpenCascade handles worst — and no more. An earlier version
 * made each section twice as tall as its rise, so the vamp's skirt hung 50 mm
 * below the tread and had to be trimmed off with a block afterwards. That one
 * extra boolean, between two lofted solids, took the build from 6 seconds to 19.
 */
const letIn = 4;

/** The stations of the vamp, inset by `inset` and run past the ends by `extend`. */
function vampSections(inset, extend) {
  const out = [];
  const steps = 10;
  for (let i = 0; i <= steps; i++) {
    const t = vampFrom + ((vampTo - vampFrom) * i) / steps;
    const taper = 1 - (1 - toeTaper) * Math.max(0, (t - 0.7) / 0.3);
    const w = Math.max(6, width * through(widths, t) * taper) - 2 * inset;

    // How far the vamp rises above the footbed here: tallest over the instep,
    // lower over the toes.
    const rise = Math.max(6, upperHeight * (0.55 + 0.45 * hump(t, vampFrom, 0.5)) - inset);
    const tread = toeSpring * Math.max(0, (t - 0.82) / 0.18) ** 2;
    const footbed = tread + thickness + heelHeight * hump(t, 0.0, 0.42);
    const lean = 0.07 * width * hump(t, 0.38, 0.3);

    // The inner tunnel reaches further down than the outer one, so subtracting
    // it opens the underside instead of leaving a floor across the sole.
    const bottom = footbed - letIn - (inset > 0 ? 6 : 0);
    const top = footbed + rise;
    const height = top - bottom;

    out.push({
      profile: roundedRect(w, height, Math.min(w, height) * 0.45),
      at: t * length,
      offset: [lean, (top + bottom) / 2],
    });
  }
  // The inner tunnel runs past both ends, so the vamp is open to slide a foot
  // through rather than capped like a shoe-shaped box.
  if (extend > 0) {
    out[0] = { ...out[0], at: out[0].at - extend };
    out[out.length - 1] = { ...out[out.length - 1], at: out[out.length - 1].at + extend };
  }
  return out;
}

const vamp = loft(vampSections(0, 0), { axis: "X" }).cut(loft(vampSections(wall, 14), { axis: "X" }));

note(
  "Lofted through " + (sections.length) + " stations. The widest point is 70% of the way " +
  "forward and the medial side is fuller through the arch, so it is handed — this one " +
  "is a right foot. The vamp is a " + wall + " mm wall, open at both ends.",
);

return sole.add(vamp);
