// A cartoon dog, built from lumps blended into each other.
//
// Nothing here is fused: the parts are combined as distance fields with a
// smooth minimum, so a leg meets the body in the swell you would model by hand
// rather than the crease a boolean leaves. That is the whole difference between
// this and a snowman made of spheres.

const bodyLength = param("bodyLength", 70, { min: 40, max: 160, label: "Body length" });
const bodyGirth = param("bodyGirth", 42, { min: 20, max: 90, label: "Body girth" });
const headSize = param("headSize", 38, { min: 15, max: 80, label: "Head size" });
const legLength = param("legLength", 34, { min: 10, max: 80, label: "Leg length" });
const legThickness = param("legThickness", 15, { min: 6, max: 30, label: "Leg thickness" });
const earSize = param("earSize", 17, { min: 0, max: 40, label: "Ear size" });
const blend = param("blend", 9, { min: 0, max: 25, label: "How soft the joins are" });

// The body is a row of balls down the spine, swelling at the chest. A row
// rather than one ellipsoid, so the back can arch and the chest be deeper than
// the hindquarters — which is most of what makes it read as an animal.
const hip = -bodyLength / 2;
const shoulder = bodyLength / 2;
const backHeight = legLength + bodyGirth / 2;

const parts = [
  { ball: bodyGirth * 0.92, at: [hip, 0, backHeight - 1] },
  { ball: bodyGirth * 0.86, at: [hip * 0.35, 0, backHeight] },
  { ball: bodyGirth * 0.98, at: [shoulder * 0.45, 0, backHeight] },
  { ball: bodyGirth * 0.9, at: [shoulder, 0, backHeight - 2] },
];

// Neck and head. The muzzle is a shorter ball out in front, blended in, which
// gives a snout rather than a ball with a ball on it.
const headZ = backHeight + headSize * 0.55;
const headX = shoulder + headSize * 0.25;
parts.push({ rod: bodyGirth * 0.6, from: [shoulder, 0, backHeight], to: [headX, 0, headZ] });
parts.push({ ball: headSize, at: [headX, 0, headZ] });
parts.push({ ball: headSize * 0.62, at: [headX + headSize * 0.55, 0, headZ - headSize * 0.18] });

// Four legs, each a rod from the body down to the floor. The front pair sit
// under the shoulder and the back pair under the hip, splayed slightly.
const stance = bodyGirth * 0.32;
for (const alongX of [shoulder * 0.62, hip * 0.72]) {
  for (const side of [-1, 1]) {
    parts.push({
      rod: legThickness,
      from: [alongX, side * stance * 0.6, backHeight - bodyGirth * 0.25],
      to: [alongX, side * stance, legThickness / 2],
    });
  }
}

// A tail, curling up.
parts.push({
  rod: legThickness * 0.55,
  from: [hip, 0, backHeight + 2],
  to: [hip - bodyGirth * 0.5, 0, backHeight + bodyGirth * 0.55],
});

// Ears, flopping down the sides of the head.
if (earSize > 1) {
  for (const side of [-1, 1]) {
    parts.push({
      rod: earSize * 0.75,
      from: [headX - headSize * 0.1, side * headSize * 0.36, headZ + headSize * 0.3],
      to: [headX - headSize * 0.3, side * headSize * 0.52, headZ - earSize * 0.5],
    });
  }
}

// Eye sockets, cut rather than added — a blended cut dishes the surface instead
// of drilling it.
for (const side of [-1, 1]) {
  parts.push({
    ball: headSize * 0.24,
    at: [headX + headSize * 0.32, side * headSize * 0.3, headZ + headSize * 0.16],
    cut: true,
  });
}

const dog = blob(parts, { blend });

// Flatten the feet.
//
// A rod ends in a hemisphere, so each foot touches the bed at a single point —
// which prints as a blob and stands like a wobbly table. Taking a slice off the
// bottom gives four flat pads instead. The cutting block is exact geometry and
// the dog is a mesh, so this is also where the two kernels meet: the block is
// tessellated and the cut happens in the mesh kernel, which takes about a
// millisecond.
const footFlat = param("footFlat", 2, { min: 0, max: 8, label: "Flat on the feet" });
if (footFlat < 0.2) return dog;

const slab = 200;
note(
  "Blended at " + blend + " mm, so the limbs swell into the body rather than meeting " +
  "it at a crease. The feet are flattened " + footFlat + " mm so it stands square. " +
  "The belly will want supports — a four-legged animal has an overhang by definition.",
);

return dog.cut(box(bodyLength * 4, bodyGirth * 4, slab).move(0, 0, footFlat - slab));
