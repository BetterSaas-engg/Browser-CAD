// An ergonomic grip: an oval section swept along a curved axis, with finger
// scallops, and a flat back so it prints without support.
//
// The girth is the dimension that actually decides whether a grip fits a hand,
// so it is the parameter — and the section is sized from it rather than the
// other way round. An average adult hand wants something around 100–110 mm
// around.

const length = param("length", 115, { min: 70, max: 200, label: "Length" });
const girth = param("girth", 105, { min: 70, max: 160, label: "Girth at the widest" });
const oval = param("oval", 0.74, { min: 0.5, max: 1, label: "Section depth / width" });
const bend = param("bend", 14, { min: 0, max: 40, label: "How much the axis curves" });
const scallops = param("scallops", 4, { min: 0, max: 6, label: "Finger scallops" });
const scallopDepth = param("scallopDepth", 4.5, { min: 0, max: 12, label: "Scallop depth" });
const flatBack = param("flatBack", 6, { min: 0, max: 20, label: "Flat on the back" });

/**
 * The width of an ellipse of the given girth and aspect.
 *
 * Ramanujan's approximation for the perimeter of an ellipse with semi-axes a
 * and b is π[3(a + b) − √((3a + b)(a + 3b))], which is good to better than one
 * part in ten thousand for anything this round. Since every term is linear in
 * the size, the perimeter of the unit case can be computed once and the whole
 * section scaled to the girth asked for — no solving needed.
 */
function widthForGirth(targetGirth, aspect) {
  const unit = Math.PI * (3 * (1 + aspect) - Math.sqrt((3 + aspect) * (1 + 3 * aspect)));
  return (2 * targetGirth) / unit;
}

/** A smooth hump: 1 at `peak`, falling to 0 over `fall` either side. */
function hump(t, peak, fall) {
  const d = Math.abs(t - peak) / fall;
  return d >= 1 ? 0 : 0.5 + 0.5 * Math.cos(Math.PI * d);
}

const widest = widthForGirth(girth, oval);

// Stations along the grip. The section is fullest in the middle of the palm and
// tapers towards both ends; the axis curves away from the fingers.
const sections = [];
const stations = 12;
for (let i = 0; i <= stations; i++) {
  const t = i / stations;
  const taper = 0.72 + 0.28 * hump(t, 0.55, 0.75);
  const w = widest * taper;

  sections.push({
    profile: ellipse(w, w * oval),
    at: t * length,
    // A gentle arc, so the grip follows the curl of a palm rather than being a
    // straight tube. Offsetting the station is all a curved axis is.
    offset: [0, bend * Math.sin(Math.PI * t)],
  });
}

let grip = loft(sections, { axis: "X" });

// Finger scallops down one side, each a ball bitten out of the surface.
if (scallops >= 1 && scallopDepth > 0.2) {
  const count = Math.round(scallops);
  const ballDiameter = Math.max(12, (length / (count + 1)) * 1.15);
  for (let i = 0; i < count; i++) {
    const t = (i + 1) / (count + 1);
    const w = widest * (0.72 + 0.28 * hump(t, 0.55, 0.75));
    const z = bend * Math.sin(Math.PI * t);
    grip = grip.cut(
      sphere(ballDiameter).move(
        t * length,
        // Just far enough out that only `scallopDepth` of the ball reaches in.
        w / 2 + ballDiameter / 2 - scallopDepth,
        z,
      ),
    );
  }
}

// A flat on the back, so there is a face to print on. Without it the grip has
// to be supported all the way round or split in two.
//
// Where the underside actually is depends on the bend and the taper together,
// so it is measured rather than worked out again here — `bounds()` is for
// exactly this.
if (flatBack > 0.5) {
  const bottom = grip.bounds().min[2];
  const block = 60;
  grip = grip.cut(box(length * 2, widest * 3, block).move(0, 0, bottom + flatBack - block));
}

note(
  "Section sized to a " + girth + " mm girth: " + widest.toFixed(1) + " mm wide by " +
  (widest * oval).toFixed(1) + " mm deep. " + Math.round(scallops) + " scallops " +
  scallopDepth + " mm deep.",
);

return grip;
