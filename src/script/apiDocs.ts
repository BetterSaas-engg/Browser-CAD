/**
 * What a design script may use, as plain data.
 *
 * The same problem D19 solved for the shape catalogue: the implementation
 * (`api.ts`) imports replicad, so the page cannot import it — not for the code
 * editor's help text, and not to build Claude's instructions. So the *surface*
 * lives here as data, with no dependencies at all, and `api.test.ts` asserts
 * that what `api.ts` actually provides matches this list exactly. Neither can
 * drift from the other without a failing test.
 *
 * It is also the documentation. One description per entry, written for someone
 * who has not used CAD before, because the same words go into the editor's help
 * panel and into the model's instructions.
 */

export interface ApiEntry {
  /** The name as a script calls it. */
  name: string;
  /** How to call it, in the style of a signature. */
  signature: string;
  /** What it does, in a sentence or two. */
  summary: string;
  /** A line of script that uses it. */
  example?: string;
}

export interface ApiGroup {
  title: string;
  /** What this group is for, and anything true of all of it. */
  preamble: string;
  entries: ApiEntry[];
}

/**
 * The conventions every script works in. Stated once, here, because they are
 * the things that are wrong most often and they are not guessable.
 */
export const SCRIPT_CONVENTIONS = [
  "Millimetres everywhere, and Z is up.",
  "Solids are centred on the origin in X and Y, and sit on z = 0, so they start on the bed.",
  "Angles are in degrees, counter-clockwise.",
  "Every method returns a new shape; nothing is modified in place. `a.add(b)` gives you the result, it does not change `a`.",
  "A script must end by returning one solid: `return part;`",
  "In a 2D sketch, x and y mean x and y — except for `revolve`, where x is the distance from the axis and y is the height.",
] as const;

/** 2D sketches: the profiles that extrusions and revolutions are made from. */
const SKETCHES: ApiGroup = {
  title: "Sketches (2D)",
  preamble:
    "A sketch is a closed outline in the XY plane. On its own it is not a part — " +
    "extrude it, revolve it, or loft between two of them to get a solid. Sketches " +
    "are centred on the origin unless you move them.",
  entries: [
    {
      name: "rect",
      signature: "rect(width, depth)",
      summary: "A rectangle, centred on the origin.",
      example: "rect(40, 30)",
    },
    {
      name: "roundedRect",
      signature: "roundedRect(width, depth, cornerRadius)",
      summary: "A rectangle with rounded corners.",
      example: "roundedRect(40, 30, 5)",
    },
    {
      name: "circle",
      signature: "circle(diameter)",
      summary: "A circle, centred on the origin.",
      example: "circle(20)",
    },
    {
      name: "ellipse",
      signature: "ellipse(width, depth)",
      summary: "An ellipse, centred on the origin, as wide and as deep as given.",
      example: "ellipse(40, 20)",
    },
    {
      name: "polygon",
      signature: "polygon(sides, acrossFlats)",
      summary:
        "A regular polygon with that many sides, measured across the flats — so a " +
        "hexagon sized to fit a spanner.",
      example: "polygon(6, 17)",
    },
    {
      name: "polyline",
      signature: "polyline([[x, y], [x, y], …])",
      summary:
        "A closed outline through the points given, with straight sides. The last " +
        "point is joined back to the first for you.",
      example: "polyline([[0, 0], [40, 0], [40, 10], [10, 10], [10, 30], [0, 30]])",
    },
    {
      name: "path",
      signature: "path(x, y)",
      summary:
        "A pen for an outline that is not all straight lines. Chain " +
        "`.lineTo(x, y)`, `.arcTo(x, y, sagitta)`, `.curveTo(x, y, [cx1, cy1], [cx2, cy2])` " +
        "and finish with `.close()`. The sagitta of an arc is how far it bulges from " +
        "the straight line between its ends — positive bulges left, negative right.",
      example: "path(0, 0).lineTo(40, 0).arcTo(40, 20, 6).lineTo(0, 20).close()",
    },
    {
      name: "curve",
      signature: "curve([[x, y], [x, y], …])",
      summary:
        "A smooth closed outline passing through the points given. This is how " +
        "freeform shapes are described — a shoe sole, the waist of a grip, the " +
        "cross-section of anything that is not a rectangle or a circle. The curve is " +
        "exact, not a many-sided polygon, so lofting and filleting still work on it. " +
        "Ten or twenty points is usually plenty; the outline is interpolated " +
        "smoothly between them and closed smoothly at the ends.",
      example: "curve([[-40, 0], [-20, 18], [20, 22], [40, 0], [20, -16], [-20, -14]])",
    },
    {
      name: "textSketch",
      signature: "textSketch(text, letterHeight, font)",
      summary:
        "A line of text as an outline, centred on its own ink. The letter height is " +
        'the height of a capital, in millimetres. The font is "sans" or "rounded". ' +
        "♥ and ★ can be used inside the text.",
      example: 'textSketch("JACK ★", 8, "rounded")',
    },
    {
      name: "Sketch.add",
      signature: "a.add(b)",
      summary: "Merge two sketches into one outline.",
    },
    {
      name: "Sketch.cut",
      signature: "a.cut(b)",
      summary:
        "Cut b out of a, making a hole in the outline. Cutting a hole in the sketch " +
        "and then extruding is cheaper and more reliable than extruding and then " +
        "cutting a solid — prefer it where the hole goes all the way through.",
      example: "rect(40, 30).cut(circle(10)).extrude(10)",
    },
    {
      name: "Sketch.intersect",
      signature: "a.intersect(b)",
      summary: "Keep only the area the two sketches have in common.",
    },
    {
      name: "Sketch.move",
      signature: "sketch.move(x, y)",
      summary: "Shift a sketch within its plane.",
      example: "circle(6).move(15, 0)",
    },
    {
      name: "Sketch.turn",
      signature: "sketch.turn(degrees)",
      summary: "Rotate a sketch about the origin of its plane.",
    },
    {
      name: "Sketch.mirror",
      signature: 'sketch.mirror(axis?)',
      summary: 'Mirror a sketch across an axis: "Y" flips left to right, "X" flips top to bottom. Defaults to "Y".',
    },
    {
      name: "Sketch.fillet",
      signature: "sketch.fillet(radius)",
      summary:
        "Round every corner of the outline. On a profile that is about to be " +
        "extruded this is far more reliable than filleting the solid afterwards, and " +
        "it is the easiest way to get a part that does not look like a block.",
      example: "polyline([[0, 0], [40, 0], [40, 30], [0, 30]]).fillet(5).extrude(10)",
    },
    {
      name: "Sketch.chamfer",
      signature: "sketch.chamfer(size)",
      summary: "Cut every corner of the outline off square.",
    },
    {
      name: "Sketch.offset",
      signature: "sketch.offset(distance)",
      summary:
        "Grow the outline outwards by that much, or inwards with a negative number. " +
        "Offsetting inwards by more than the outline's own thinnest part has no " +
        "answer and is refused.",
      example: "const wall = outer.cut(outer.offset(-2));",
    },
  ],
};

/** Turning a sketch into a solid. */
const FROM_SKETCHES: ApiGroup = {
  title: "From a sketch to a solid",
  preamble: "These are methods on a sketch. Each one gives back a solid.",
  entries: [
    {
      name: "Sketch.extrude",
      signature: "sketch.extrude(height, options?)",
      summary:
        "Pull the sketch up into a solid, `height` millimetres tall, sitting on z = 0. " +
        "Options: `{ taper: 0.5 }` narrows the top to that fraction of the bottom " +
        "(0 comes to a point); `{ twist: 90 }` turns it that many degrees on the way up.",
      example: "rect(40, 30).extrude(20)",
    },
    {
      name: "Sketch.revolve",
      signature: "sketch.revolve(options?)",
      summary:
        "Spin the sketch around the Z axis to make a solid of revolution — a vase, a " +
        "bowl, a knob. **In this one case x means the distance from the axis and y " +
        "means the height**, so the sketch is the profile seen from the side and must " +
        "not cross x = 0. Options: `{ angle: 180 }` for part of a turn.",
      example: "polyline([[0, 0], [20, 0], [15, 40], [0, 40]]).revolve()",
    },
    {
      name: "loft",
      signature: "loft([{ profile, at, offset?, scale?, turn? }, …], options?)",
      summary:
        "Skin a solid through a series of cross-sections — **the main tool for a " +
        "freeform shape that has to stay editable**. Each section is a sketch and a " +
        "station: `at` is how far along the axis it sits. `offset: [a, b]` shifts it " +
        "within its own plane, which is what makes a shape asymmetric; `scale` resizes " +
        "it; `turn` rotates it. Options: `{ axis: \"X\" }` runs the stations along X " +
        "instead of Z — for a shoe, heel to toe — and `{ ruled: true }` joins the " +
        "sections with straight sides instead of a smooth surface.",
      example:
        'loft([{ profile: circle(20), at: 0 }, { profile: curve(toeOutline), at: 120, offset: [0, 4] }], { axis: "X" })',
    },
    {
      name: "loft.axis",
      signature: 'loft(…, { axis: "X" | "Y" | "Z" })',
      summary:
        "Which way the stations march. The section's own x and y then mean the other " +
        'two directions in order: along "X" a section\'s x is the part\'s width (Y) and ' +
        "its y is the part's height (Z). Defaults to \"Z\".",
    },
  ],
};

/** Solids you can start from without drawing anything. */
const SOLIDS: ApiGroup = {
  title: "Solids",
  preamble:
    "Ready-made solids, each centred on the origin in X and Y and sitting on z = 0.",
  entries: [
    { name: "box", signature: "box(width, depth, height)", summary: "A rectangular block.", example: "box(40, 30, 20)" },
    { name: "cylinder", signature: "cylinder(diameter, height)", summary: "A cylinder.", example: "cylinder(20, 50)" },
    {
      name: "sphere",
      signature: "sphere(diameter)",
      summary: "A sphere, resting on z = 0 rather than centred on it.",
      example: "sphere(40)",
    },
    {
      name: "cone",
      signature: "cone(bottomDiameter, topDiameter, height)",
      summary: "A cone or a frustum. A top diameter of 0 comes to a point.",
      example: "cone(40, 0, 50)",
    },
  ],
};

/** Combining and moving solids. */
const COMBINING: ApiGroup = {
  title: "Combining and moving",
  preamble:
    "Methods on a solid. Each returns a new solid and leaves the original alone, so " +
    "keep the result: `part = part.add(lid)`.",
  entries: [
    { name: "Solid.add", signature: "a.add(b)", summary: "Fuse two solids into one.", example: "base.add(post)" },
    {
      name: "Solid.cut",
      signature: "a.cut(b)",
      summary: "Remove b from a. This is how holes and pockets are made.",
      example: "plate.cut(cylinder(5, 50).move(0, 0, -10))",
    },
    {
      name: "Solid.intersect",
      signature: "a.intersect(b)",
      summary: "Keep only the material the two have in common.",
      example: "box(40, 40, 40).intersect(sphere(50))",
    },
    {
      name: "Solid.move",
      signature: "solid.move(x, y, z)",
      summary: "Shift a solid. Z is optional and defaults to 0.",
      example: "cylinder(5, 20).move(15, 0, 0)",
    },
    {
      name: "Solid.rotate",
      signature: 'solid.rotate(degrees, axis?, origin?)',
      summary:
        'Turn a solid about an axis — "X", "Y" or "Z", defaulting to "Z" — through the ' +
        "origin unless another point is given. This is how you lay a part on its side.",
      example: 'box(40, 10, 10).rotate(90, "Y")',
    },
    {
      name: "Solid.mirror",
      signature: 'solid.mirror(plane?)',
      summary:
        'Mirror a solid in a plane: "YZ" flips left to right, "XZ" flips front to ' +
        'back, "XY" flips top to bottom. Defaults to "YZ".',
      example: 'bracket.add(bracket.mirror("YZ"))',
    },
    {
      name: "Solid.scale",
      signature: "solid.scale(factor)",
      summary: "Scale a solid about the origin.",
      example: "part.scale(1.5)",
    },
  ],
};

/** The operations that give a part the look of a made object. */
const SHAPING: ApiGroup = {
  title: "Shaping",
  preamble:
    "Rounding, bevelling and hollowing. These are what make a part look designed " +
    "rather than assembled out of blocks, and they are also the operations most " +
    "likely to fail: a radius larger than the material it is cutting into has no " +
    "answer, and the kernel will say so. Start small.",
  entries: [
    {
      name: "Solid.fillet",
      signature: "solid.fillet(radius, selector?)",
      summary:
        "Round off edges. With no selector every edge is rounded, which is usually " +
        "too much — pass a selector to pick some. The radius must be smaller than " +
        "half the thinnest wall the edge belongs to.",
      example: "box(40, 30, 20).fillet(3, e => e.parallelTo(\"Z\"))",
    },
    {
      name: "Solid.chamfer",
      signature: "solid.chamfer(size, selector?)",
      summary: "Cut a flat bevel off edges, the same way `fillet` rounds them.",
      example: 'plate.chamfer(1, e => e.atZ(10))',
    },
    {
      name: "Solid.shell",
      signature: "solid.shell(thickness, faceSelector)",
      summary:
        "Hollow a solid out, leaving walls of that thickness and removing the faces " +
        "the selector picks — so a box with its top face removed becomes an open box. " +
        "A positive thickness grows the wall inwards.",
      example: 'box(40, 30, 20).shell(2, f => f.top())',
    },
  ],
};

/** Selecting edges and faces, which is what makes shaping usable. */
const SELECTORS: ApiGroup = {
  title: "Choosing edges and faces",
  preamble:
    "A selector is a function given to `fillet`, `chamfer` or `shell`. It receives a " +
    "chooser and returns it with filters applied; filters combine with AND. If a " +
    "selector matches nothing, the operation is refused with a message saying so, " +
    "rather than silently doing nothing.",
  entries: [
    {
      name: "edges.parallelTo",
      signature: 'e.parallelTo("Z")',
      summary: 'Edges running along an axis. `parallelTo("Z")` is the upright edges of a box.',
    },
    {
      name: "edges.atZ",
      signature: "e.atZ(height)",
      summary: "Edges lying in the horizontal plane at that height — the rim of a box, say.",
    },
    {
      name: "edges.inPlane",
      signature: 'e.inPlane("XY", offset?)',
      summary: 'Edges lying in a plane: "XY", "YZ" or "XZ", optionally offset along its normal.',
    },
    { name: "edges.circles", signature: "e.circles()", summary: "Circular edges — the rim of a hole or a cylinder." },
    { name: "edges.lines", signature: "e.lines()", summary: "Straight edges." },
    {
      name: "edges.longerThan",
      signature: "e.longerThan(mm)",
      summary: "Edges longer than that. `e.shorterThan(mm)` is the other way round.",
    },
    {
      name: "edges.shorterThan",
      signature: "e.shorterThan(mm)",
      summary: "Edges shorter than that.",
    },
    {
      name: "edges.containing",
      signature: "e.containing([x, y, z])",
      summary: "Edges that pass through a point — the way to pick one specific edge.",
    },
    {
      name: "edges.either",
      signature: "e.either([e => e.atZ(0), e => e.atZ(20)])",
      summary: "Edges matching any of the given selectors, rather than all of them.",
    },
    {
      name: "edges.not",
      signature: 'e.not(e => e.circles())',
      summary: "Edges that do not match.",
    },
    { name: "faces.top", signature: "f.top()", summary: "The highest horizontal face of the solid." },
    { name: "faces.bottom", signature: "f.bottom()", summary: "The lowest horizontal face." },
    {
      name: "faces.facing",
      signature: 'f.facing("Z")',
      summary: 'Faces whose normal points along an axis — `facing("Z")` is every upward face.',
    },
    {
      name: "faces.inPlane",
      signature: 'f.inPlane("XY", offset?)',
      summary: "Faces lying in a plane.",
    },
    { name: "faces.planar", signature: "f.planar()", summary: "Flat faces." },
    { name: "faces.cylindrical", signature: "f.cylindrical()", summary: "Cylindrical faces — the inside of a hole." },
    {
      name: "faces.either",
      signature: "f.either([…])",
      summary: "Faces matching any of the given selectors. `f.not(…)` inverts one.",
    },
    {
      name: "faces.not",
      signature: "f.not(f => f.top())",
      summary: "Faces that do not match.",
    },
  ],
};

/** Repetition, measurement, and talking to the user. */
const TOOLS: ApiGroup = {
  title: "Patterns, measuring and notes",
  preamble: "The rest.",
  entries: [
    {
      name: "repeat",
      signature: "repeat(solid, count, x, y, z?)",
      summary:
        "A row of copies, each offset from the last by that much, fused into one " +
        "solid. The original counts as the first.",
      example: "repeat(cylinder(4, 20).move(-30, 0, 0), 5, 15, 0)",
    },
    {
      name: "repeatAround",
      signature: 'repeatAround(solid, count, axis?, origin?)',
      summary: "Copies turned evenly about an axis and fused — bolt holes on a circle.",
      example: "repeatAround(cylinder(5, 20).move(25, 0, 0), 6)",
    },
    {
      name: "Solid.bounds",
      signature: "solid.bounds()",
      summary:
        "How big a solid is and where it sits: `{ min, max, size, centre }`, each a " +
        "triple of millimetres. Useful for placing one thing against another.",
      example: "const h = part.bounds().size[2];",
    },
    {
      name: "Solid.volume",
      signature: "solid.volume()",
      summary: "The volume in cubic millimetres.",
    },
    {
      name: "param",
      signature: "param(name, defaultValue, options?)",
      summary:
        "Declare a number the user can change in the sidebar without editing the " +
        "script. Returns the current value. Options: `{ min, max, label }`. Call it " +
        "at the top of the script, never inside a condition or a loop.",
      example: 'const width = param("width", 40, { min: 10, max: 200 });',
    },
    {
      name: "note",
      signature: "note(text)",
      summary:
        "Say something to the user — an assumption, a warning, a measurement. Shown " +
        "beside the part. Use it instead of trying to print to a console.",
      example: 'note("Wall thickness is 2 mm, which suits a 0.4 mm nozzle.");',
    },
  ],
};

/** Shapes whose surfaces blend into each other rather than meeting at an edge. */
const ORGANIC: ApiGroup = {
  title: "Organic shapes",
  preamble:
    "For anything that should look grown rather than machined — an animal, a toy, a " +
    "grip, a body. `blob` combines lumps by *blending* their surfaces into each other " +
    "over a stated radius, so a leg meets a body in a smooth swell rather than a crease. " +
    "Nothing else in this API can do that: fusing two spheres leaves a visible join, and " +
    "no fillet afterwards removes it. What it gives back is a **mesh** rather than " +
    "exact geometry. It moves, cuts, combines and exports like anything else, and " +
    "`fillet`, `chamfer` and `shell` do not apply to it — a blend is the organic answer " +
    "to a fillet, applied when the shapes are joined.",
  entries: [
    {
      name: "blob",
      signature: "blob([part, …], { blend, detail })",
      summary:
        "A shape made of lumps blended together. `blend` is how far the surfaces reach " +
        "for each other, in millimetres — 0 is a sharp union, and something like a tenth " +
        "of the parts' size reads as a natural join. `detail` is the facet size; leave it " +
        "out and it is chosen from the shape's size.",
      example:
        'blob([{ ball: 60, at: [0, 0, 30] }, { ball: 38, at: [0, -30, 60] }], { blend: 10 })',
    },
    {
      name: "blob.ball",
      signature: "{ ball: diameter, at: [x, y, z] }",
      summary: "A sphere. The body of an animal, a head, a joint.",
    },
    {
      name: "blob.ellipsoid",
      signature: "{ ellipsoid: [w, d, h], at: [x, y, z] }",
      summary:
        "A squashed or stretched ball. A head is longer than it is wide and a body is " +
        "longer still — one ellipsoid says that more clearly than three balls in a row.",
    },
    {
      name: "blob.cone",
      signature: "{ cone: [startDiameter, endDiameter], from: [x, y, z], to: [x, y, z] }",
      summary:
        "A **tapered** rod — the shape `rod` cannot make. This is what a pointed ear, a " +
        "horn, a beak or a tapering tail is. Give the small end a tiny diameter rather " +
        "than zero: 0.5 mm reads as a point and 0 has no surface to measure.",
      example: '{ cone: [18, 0.5], from: [0, 12, 40], to: [2, 16, 62] }',
    },
    {
      name: "blob.rod",
      signature: "{ rod: diameter, from: [x, y, z], to: [x, y, z] }",
      summary:
        "A round-ended bar between two points — a leg, an arm, a tail, a neck. The " +
        "rounded ends are what let it blend into a body.",
    },
    {
      name: "blob.block",
      signature: "{ block: [w, d, h], at: [x, y, z], round: r }",
      summary: "A box, optionally with rounded corners. The radius comes out of the size.",
    },
    {
      name: "blob.donut",
      signature: "{ donut: [ringDiameter, tubeDiameter], at: [x, y, z] }",
      summary: "A ring lying flat.",
    },
    {
      name: "blob.cut",
      signature: "{ ball: 20, at: [0, 0, 40], cut: true }",
      summary:
        "Any part can be taken away instead of added. A blended cut hollows the crevice " +
        "smoothly — an eye socket rather than a drilled hole.",
    },
  ],
};

/** A shape made somewhere else, brought in and worked on. */
const IMPORTED: ApiGroup = {
  title: "A mesh from elsewhere",
  preamble:
    "A shape generated by something else — Meshy, Tripo, a 3D scan — can be attached to " +
    "a design and then worked on here: a flat base cut off it so it stands, a keychain " +
    "hole drilled through, a name embossed on it, an exact stand added underneath. " +
    "**The mesh has to be attached first**, with the Attach mesh button under the " +
    "script; `importMesh` then picks it up by its file name. What it gives back is a " +
    "**mesh** solid, the same kind `blob` makes: it moves, cuts, combines and exports " +
    "like anything else, and `fillet`, `chamfer` and `shell` do not apply to it.",
  entries: [
    {
      name: "importMesh",
      signature: 'importMesh("name.stl")',
      summary:
        "A mesh attached to this design, as a solid. The name is the file it was " +
        "attached under. **Only use this when the design actually has a mesh attached** " +
        "— there is no way to attach one from a script, so calling it otherwise will " +
        "simply say there is no such mesh.",
      example: 'importMesh("figure.stl").cut(cylinder(4, 100).move(0, 0, -10))',
    },
  ],
};

export const API_GROUPS: ApiGroup[] = [
  SOLIDS,
  SKETCHES,
  FROM_SKETCHES,
  COMBINING,
  SHAPING,
  SELECTORS,
  ORGANIC,
  IMPORTED,
  TOOLS,
];

/**
 * The names a script can call directly, as opposed to the methods it can call on
 * what those return.
 *
 * Derived from the groups rather than listed again: an entry whose name carries
 * a dot is a method or a selector filter, documented but not in scope by itself.
 */
export const SCRIPT_GLOBALS: string[] = API_GROUPS.flatMap((group) =>
  group.entries.map((entry) => entry.name).filter((name) => !name.includes(".")),
);
