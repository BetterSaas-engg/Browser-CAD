/**
 * The geometry a design script may call.
 *
 * A deliberately small, curated facade over replicad rather than replicad
 * itself. Three reasons, in order of how much they matter:
 *
 *  1. **A script must not hold a raw kernel handle.** Every replicad shape
 *     carries `.wrapped`, the OpenCascade object, and from there the whole of
 *     OCC is reachable — thousands of classes, most of which will segfault the
 *     WebAssembly instance if called wrong. The wrappers here keep the real
 *     objects in module-private `WeakMap`s, which a script cannot reach at all.
 *  2. **A small surface is a describable one.** The same list goes into the
 *     editor's help and into Claude's instructions (`apiDocs.ts`), and a model
 *     given twenty well-described functions writes better scripts than one given
 *     two hundred half-described ones.
 *  3. **Conventions can be enforced rather than requested.** Every solid here
 *     arrives centred in X and Y and sitting on z = 0, like every shape in the
 *     library, so items and scripts mean the same thing by a position.
 *
 * Failures are refusals, not crashes: a fillet radius larger than the material
 * it is cutting into, a selector that matches no edges, an offset with no
 * answer. All of them are the script asking for something impossible, which is
 * the user's to fix (D67).
 */
import {
  EdgeFinder,
  FaceFinder,
  draw,
  drawCircle,
  drawEllipse,
  drawPointsInterpolation,
  drawPolysides,
  drawRectangle,
  drawRoundedRectangle,
  isShape3D,
  makeSphere,
} from "replicad";
import type { CurveType, Drawing, PlaneName, Point, Shape3D, SurfaceType } from "replicad";
import { layOutText } from "../shapes/textLayout";
import { refuse } from "../refusal";
import { SCRIPT_GLOBALS } from "./apiDocs";
import type { SizeMm } from "../printer";
import {
  bodyAdd,
  bodyBounds,
  bodyCut,
  bodyIntersect,
  bodyMirror,
  bodyRotate,
  bodyScale,
  bodyTranslate,
  bodyVolume,
  exactBody,
  isBody,
  meshBody,
  refuseOnMesh,
} from "../organic/body";
import type { Body } from "../organic/body";
import { ball, block, cone as coneField, difference, donut, ellipsoid, rod, union } from "../organic/field";
import type { Field, Vec3 } from "../organic/field";
import { meshField, partMeshToManifold } from "../organic/meshing";
import type { PartMesh } from "../mesh";

/* ------------------------------------------------------------------ *
 * The wrappers
 * ------------------------------------------------------------------ */

/**
 * The real objects, out of a script's reach.
 *
 * A private field (`#inner`) would be reachable through
 * `solid.constructor`-style tricks; a module-scoped `WeakMap` is not reachable
 * at all, because there is no binding for a script to name.
 */
const DRAWINGS = new WeakMap<Sketch, Drawing>();
/**
 * A solid's geometry, which may be exact or a mesh (D85).
 *
 * The union lives in `organic/body.ts`; a script never sees which it has, and
 * only the operations that genuinely need exact surfaces — fillet, chamfer,
 * shell — say so.
 */
const BODIES = new WeakMap<Solid, Body>();

/**
 * A copy of a kernel object, because kernel operations consume their operands.
 *
 * This is the single most important line in the file, and it was written after
 * the tests found it rather than before. replicad — reasonably, since it is
 * managing WebAssembly memory by hand — treats a boolean or a transform as
 * taking ownership: `a.fuse(b)` deletes both `a` and `b` and hands back the
 * result. So this, which is the obvious thing to write, fails:
 *
 * ```js
 * const a = box(10, 10, 10).move(20, 0, 0);
 * return a.add(a.mirror("YZ"));   // "This object has been deleted"
 * ```
 *
 * Nobody writing a script should have to know that, and `apiDocs` promises the
 * opposite: *"every method returns a new shape; nothing is modified in place"*.
 * So every operation works on copies and leaves the wrapper's own object alone,
 * which makes a variable re-usable as many times as the script likes.
 *
 * The cost is one topological copy per operation. That is cheap — a BRep copy
 * is pointers and transforms, not geometry — and the alternative is an API
 * whose rules cannot be stated in a sentence.
 */
function copy<T extends { clone(): T }>(value: T): T {
  return value.clone();
}

/** A closed outline in a plane. Not a part until it is extruded or revolved. */
export class Sketch {
  constructor(drawing: Drawing) {
    // A script that gets hold of the class through `sketch.constructor` can
    // still only make one of these out of a real drawing, which it has no way
    // to produce.
    if (!drawing || typeof (drawing as { sketchOnPlane?: unknown }).sketchOnPlane !== "function") {
      throw new Error("Internal: Sketch wraps a replicad Drawing.");
    }
    DRAWINGS.set(this, drawing);
  }

  add(other: Sketch): Sketch {
    return this.combine(other, "fuse", "add two sketches");
  }

  cut(other: Sketch): Sketch {
    return this.combine(other, "cut", "cut one sketch from another");
  }

  intersect(other: Sketch): Sketch {
    return this.combine(other, "intersect", "intersect two sketches");
  }

  /**
   * The three 2D booleans, which differ only in the method and the wording.
   *
   * Each checks the result still encloses something: cutting a sketch with
   * something larger than itself leaves an empty outline, and an empty outline
   * does not fail until something tries to extrude it — at which point the
   * message is "Trying to sketch an empty drawing", two operations away from the
   * line that caused it.
   */
  private combine(other: Sketch, how: "fuse" | "cut" | "intersect", attempting: string): Sketch {
    return new Sketch(
      guard(
        () => withArea(copy(drawingOf(this))[how](copy(drawingOf(other))), attempting),
        attempting,
      ),
    );
  }

  move(x: number, y = 0): Sketch {
    return new Sketch(copy(drawingOf(this)).translate(number(x, "x"), number(y, "y")));
  }

  turn(degrees: number): Sketch {
    return new Sketch(copy(drawingOf(this)).rotate(number(degrees, "degrees")));
  }

  /** "Y" mirrors left to right (about the Y axis); "X" top to bottom. */
  mirror(axis: "X" | "Y" = "Y"): Sketch {
    const direction: [number, number] = axis === "X" ? [1, 0] : [0, 1];
    return new Sketch(copy(drawingOf(this)).mirror(direction, [0, 0], "plane"));
  }

  fillet(radius: number): Sketch {
    return new Sketch(
      guard(
        () => copy(drawingOf(this)).fillet(positive(radius, "fillet radius")),
        "round the corners of a sketch",
        "The radius may be larger than a side can take.",
      ),
    );
  }

  chamfer(size: number): Sketch {
    return new Sketch(
      guard(
        () => copy(drawingOf(this)).chamfer(positive(size, "chamfer size")),
        "chamfer the corners of a sketch",
        "The size may be larger than a side can take.",
      ),
    );
  }

  offset(distance: number): Sketch {
    return new Sketch(
      guard(
        () =>
          withArea(
            copy(drawingOf(this)).offset(number(distance, "offset distance")),
            "offset a sketch",
          ),
        "offset a sketch",
        "Offsetting inwards by more than the outline's thinnest part has no answer.",
      ),
    );
  }

  /** Pull the sketch up into a solid, sitting on z = 0. */
  extrude(height: number, options: { taper?: number; twist?: number } = {}): Solid {
    const h = positive(height, "extrude height");
    const taper = options.taper;
    if (taper !== undefined && (!Number.isFinite(taper) || taper < 0)) {
      refuse(`A taper must be zero or more; got ${describeValue(taper)}.`);
    }
    const shape = guard(
      () =>
        copy(drawingOf(this))
          .sketchOnPlane("XY")
          .extrude(h, {
            ...(taper === undefined ? {} : { extrusionProfile: { profile: "linear", endFactor: taper } }),
            ...(options.twist === undefined ? {} : { twistAngle: number(options.twist, "twist") }),
          }),
      "extrude a sketch",
    );
    return new Solid(asSolid(shape, "extrude"));
  }

  /**
   * Spin the sketch about the Z axis.
   *
   * The sketch is read as a side-on profile — x is the distance from the axis,
   * y is the height — because that is what a profile of revolution *is*, and the
   * alternative (asking for a sketch in the XZ plane) means explaining planes
   * before anyone can make a vase.
   */
  revolve(options: { angle?: number } = {}): Solid {
    const angle = options.angle === undefined ? 360 : number(options.angle, "angle");
    const shape = guard(
      () => copy(drawingOf(this)).sketchOnPlane("XZ").revolve([0, 0, 1], { angle }),
      "revolve a sketch",
      "A profile that crosses the axis, or doubles back on itself, has no solid of revolution.",
    );
    return new Solid(asSolid(shape, "revolve"));
  }
}

/** A three-dimensional part. */
export class Solid {
  constructor(input: Shape3D | Body) {
    const body = isBody(input) ? input : exactBody(input);
    if (body.kind === "exact" && !isShape3D(body.shape)) {
      throw new Error("Internal: Solid wraps a replicad Shape3D or a mesh body.");
    }
    BODIES.set(this, body);
  }

  add(other: Solid): Solid {
    return new Solid(bodyAdd(bodyOf(this), bodyOf(other)));
  }

  cut(other: Solid): Solid {
    return new Solid(bodyCut(bodyOf(this), bodyOf(other)));
  }

  intersect(other: Solid): Solid {
    return new Solid(bodyIntersect(bodyOf(this), bodyOf(other)));
  }

  move(x: number, y = 0, z = 0): Solid {
    return new Solid(
      bodyTranslate(bodyOf(this), [number(x, "x"), number(y, "y"), number(z, "z")]),
    );
  }

  rotate(degrees: number, axis: AxisName = "Z", origin: Vec3 = [0, 0, 0]): Solid {
    return new Solid(
      bodyRotate(
        bodyOf(this),
        number(degrees, "degrees"),
        axisVector(axis) as Vec3,
        readTriple(origin, "the origin to turn about"),
      ),
    );
  }

  mirror(plane: PlaneName = "YZ"): Solid {
    return new Solid(bodyMirror(bodyOf(this), planeName(plane) as "XY" | "YZ" | "XZ"));
  }

  scale(factor: number): Solid {
    return new Solid(bodyScale(bodyOf(this), positive(factor, "scale factor")));
  }

  fillet(radius: number, selector?: EdgeSelectorFn): Solid {
    refuseOnMesh(bodyOf(this), "fillet");
    return new Solid(
      asSolid(
        guard(
          () => copy(exactShapeOf(this)).fillet(positive(radius, "fillet radius"), edgeFilter(selector, exactShapeOf(this))),
          "round the edges of a solid",
          "A fillet radius must be smaller than half the thinnest wall its edge belongs to, " +
            "and neighbouring fillets must not run into each other.",
        ),
        "fillet",
      ),
    );
  }

  chamfer(size: number, selector?: EdgeSelectorFn): Solid {
    refuseOnMesh(bodyOf(this), "chamfer");
    return new Solid(
      asSolid(
        guard(
          () => copy(exactShapeOf(this)).chamfer(positive(size, "chamfer size"), edgeFilter(selector, exactShapeOf(this))),
          "chamfer the edges of a solid",
          "A chamfer must be smaller than the material it is cutting into.",
        ),
        "chamfer",
      ),
    );
  }

  shell(thickness: number, selector: FaceSelectorFn): Solid {
    refuseOnMesh(bodyOf(this), "shell");
    if (typeof selector !== "function") {
      refuse("shell needs to be told which faces to open, for example `shell(2, f => f.top())`.");
    }
    return new Solid(
      asSolid(
        guard(
          () =>
            copy(exactShapeOf(this)).shell(
              positive(thickness, "shell thickness"),
              faceFilter(selector, exactShapeOf(this)),
            ),
          "hollow out a solid",
          "The wall may be thicker than the part can hold, or the faces chosen may not " +
            "leave anything to hollow.",
        ),
        "shell",
      ),
    );
  }

  /** Where the part is and how big, as plain numbers a script can do sums with. */
  bounds(): { min: SizeMm; max: SizeMm; size: SizeMm; centre: SizeMm } {
    const { min, max } = bodyBounds(bodyOf(this));
    const triple = (f: (i: number) => number): SizeMm => [f(0), f(1), f(2)];
    return {
      min: triple((i) => min[i]),
      max: triple((i) => max[i]),
      size: triple((i) => max[i] - min[i]),
      centre: triple((i) => (min[i] + max[i]) / 2),
    };
  }

  volume(): number {
    return bodyVolume(bodyOf(this));
  }
}

/**
 * Insist a 2D result still encloses something, naming the operation that
 * emptied it.
 *
 * An empty drawing is legal in replicad and fails only when something tries to
 * sketch it, which is why `circle(10).offset(-20).extrude(5)` used to report
 * "Could not extrude a sketch" — true, and two operations downstream of the
 * line that is actually wrong.
 */
function withArea(drawing: Drawing, attempting: string): Drawing {
  let width = Number.NaN;
  let height = Number.NaN;
  try {
    const box = drawing.boundingBox;
    width = box.width;
    height = box.height;
  } catch {
    /* An empty drawing may have no bounding box to read. Refused below. */
  }
  /*
   * Finite as well as positive. An empty drawing does not report a zero-sized
   * box — it reports an *inverted* one, with the minimum at +1.8e308 and the
   * maximum at −1.8e308, so its width comes out as `Infinity`. A check for
   * `width > 0` alone passes that happily, which is how an impossible inward
   * offset got all the way to the extrude before anything noticed.
   */
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    refuse(
      `Could not ${attempting}: the result encloses no area, so there would be nothing to ` +
        "extrude. Check the sizes and positions involved.",
    );
  }
  return drawing;
}

/** The replicad drawing behind a sketch. Throws if it is not one of ours. */
function drawingOf(sketch: Sketch): Drawing {
  const drawing = DRAWINGS.get(sketch);
  if (!drawing) {
    refuse(
      "That is not a sketch. Sketch functions are rect, roundedRect, circle, ellipse, " +
        "polygon, polyline, path and textSketch.",
    );
  }
  return drawing;
}

/** The geometry behind a solid, of either kind. */
export function bodyOf(solid: Solid): Body {
  const body = BODIES.get(solid);
  if (!body) {
    refuse(
      "That is not a solid. A script must return a solid — the result of box, cylinder, " +
        "sphere, cone, loft, blob, or a sketch that has been extruded or revolved.",
    );
  }
  return body;
}

/**
 * The exact shape behind a solid, for the operations that need one.
 *
 * `refuseOnMesh` has already explained the mesh case by the time anything calls
 * this, so reaching it with a mesh would be our own bug rather than the user's
 * — hence a plain error rather than a refusal.
 */
function exactShapeOf(solid: Solid): Shape3D {
  const body = bodyOf(solid);
  if (body.kind !== "exact") {
    throw new Error("Internal: this operation needs exact geometry and was not guarded.");
  }
  return body.shape;
}

/** Whether a value is one of our solids, for checking what a script returned. */
export function isSolid(value: unknown): value is Solid {
  return value instanceof Solid && BODIES.has(value);
}

/* ------------------------------------------------------------------ *
 * Argument checking
 *
 * A script is written by a model or by hand, so wrong arguments are ordinary
 * rather than exceptional. `undefined * 2` is `NaN`, and NaN geometry fails
 * somewhere deep inside OpenCascade with a message about nothing in particular,
 * so every number is checked where it enters.
 * ------------------------------------------------------------------ */

function describeValue(value: unknown): string {
  if (typeof value === "number") return Number.isNaN(value) ? "NaN" : String(value);
  if (value === undefined) return "nothing";
  if (value === null) return "null";
  if (typeof value === "string") return `the text "${value}"`;
  return typeof value;
}

function number(value: unknown, what: string): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    refuse(`${what} must be a number; got ${describeValue(value)}.`);
  }
  return value;
}

function positive(value: unknown, what: string): number {
  const n = number(value, what);
  if (n <= 0) refuse(`${what} must be more than zero; got ${n}.`);
  return n;
}

export type AxisName = "X" | "Y" | "Z";

const AXES: Record<AxisName, Point> = {
  X: [1, 0, 0],
  Y: [0, 1, 0],
  Z: [0, 0, 1],
};

/** An axis name, checked and normalised to upper case. */
function axisName(axis: unknown): AxisName {
  if (typeof axis === "string" && axis.toUpperCase() in AXES) {
    return axis.toUpperCase() as AxisName;
  }
  refuse(`An axis must be "X", "Y" or "Z"; got ${describeValue(axis)}.`);
}

function axisVector(axis: unknown): Point {
  return AXES[axisName(axis)];
}

const PLANES = ["XY", "YZ", "XZ"] as const;

function planeName(plane: unknown): PlaneName {
  if (typeof plane === "string" && (PLANES as readonly string[]).includes(plane.toUpperCase())) {
    return plane.toUpperCase() as PlaneName;
  }
  refuse(`A plane must be "XY", "YZ" or "XZ"; got ${describeValue(plane)}.`);
}

/**
 * Run a kernel operation, turning its failure into a refusal that says what was
 * being attempted.
 *
 * OpenCascade's own messages are things like "StdFail_NotDone" and
 * "BRepFilletAPI: Fillet is not done", which say nothing about which line of a
 * script is at fault. The `hint` is where the real explanation goes, because the
 * reason a fillet fails is nearly always the same one.
 */
function guard<T>(run: () => T, attempting: string, hint?: string): T {
  let result: T;
  try {
    result = run();
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    refuse(`Could not ${attempting}.${hint ? ` ${hint}` : ""} (The kernel said: ${detail})`);
  }
  if (result === null || result === undefined) {
    refuse(`Could not ${attempting}.${hint ? ` ${hint}` : ""} (The kernel produced nothing.)`);
  }
  return result;
}

/**
 * Insist that an operation produced a 3D shape rather than a surface.
 *
 * `isShape3D` is typed as taking a replicad shape, and half of what arrives here
 * is `unknown` — the return of a `loftWith` or an `extrude` that the typings
 * widen. The cast is only to get it past the door; the check itself is the point.
 */
function asSolid(shape: unknown, attempting: string): Shape3D {
  const isShape = typeof shape === "object" && shape !== null && isShape3D(shape as Shape3D);
  if (!isShape) {
    refuse(
      `${attempting} did not produce a solid — it came out as ` +
        `${(shape as { constructor?: { name?: string } })?.constructor?.name ?? "nothing"}. ` +
        "An open or self-crossing outline is the usual cause.",
    );
  }
  return shape as Shape3D;
}

/* ------------------------------------------------------------------ *
 * Choosing edges and faces
 * ------------------------------------------------------------------ */

export type EdgeSelectorFn = (chooser: EdgeChooser) => EdgeChooser;
export type FaceSelectorFn = (chooser: FaceChooser) => FaceChooser;

const EDGE_FINDERS = new WeakMap<EdgeChooser, EdgeFinder>();
const FACE_FINDERS = new WeakMap<FaceChooser, FaceFinder>();

/** Picks edges of the solid being shaped. Filters combine with AND. */
export class EdgeChooser {
  constructor(finder: EdgeFinder) {
    EDGE_FINDERS.set(this, finder);
  }

  parallelTo(axis: AxisName): EdgeChooser {
    finderOf(this, EDGE_FINDERS).inDirection(axisVector(axis) as [number, number, number]);
    return this;
  }

  inPlane(plane: PlaneName, offset = 0): EdgeChooser {
    finderOf(this, EDGE_FINDERS).inPlane(planeName(plane), number(offset, "plane offset"));
    return this;
  }

  atZ(height: number): EdgeChooser {
    return this.inPlane("XY", number(height, "height"));
  }

  circles(): EdgeChooser {
    return this.ofType("CIRCLE");
  }

  lines(): EdgeChooser {
    return this.ofType("LINE");
  }

  ofType(type: CurveType): EdgeChooser {
    finderOf(this, EDGE_FINDERS).ofCurveType(type);
    return this;
  }

  longerThan(mm: number): EdgeChooser {
    const limit = number(mm, "length");
    finderOf(this, EDGE_FINDERS).ofLength((length) => length > limit);
    return this;
  }

  shorterThan(mm: number): EdgeChooser {
    const limit = number(mm, "length");
    finderOf(this, EDGE_FINDERS).ofLength((length) => length < limit);
    return this;
  }

  containing(point: Point): EdgeChooser {
    finderOf(this, EDGE_FINDERS).containsPoint(point);
    return this;
  }

  either(selectors: EdgeSelectorFn[]): EdgeChooser {
    finderOf(this, EDGE_FINDERS).either(
      selectors.map((selector) => (finder: EdgeFinder) => {
        selector(new EdgeChooser(finder));
        return finder;
      }),
    );
    return this;
  }

  not(selector: EdgeSelectorFn): EdgeChooser {
    finderOf(this, EDGE_FINDERS).not((finder: EdgeFinder) => {
      selector(new EdgeChooser(finder));
      return finder;
    });
    return this;
  }
}

/** Picks faces of the solid being shaped. */
export class FaceChooser {
  constructor(finder: FaceFinder, shape: Shape3D) {
    FACE_FINDERS.set(this, finder);
    FACE_SHAPES.set(this, shape);
  }

  inPlane(plane: PlaneName, offset = 0): FaceChooser {
    finderOf(this, FACE_FINDERS).inPlane(planeName(plane), number(offset, "plane offset"));
    return this;
  }

  /**
   * The highest horizontal face.
   *
   * Worked out from the solid's own bounding box rather than asked of the user,
   * because "the top" is the single most common thing anyone wants to open or
   * round, and making them look up the height first is a way to get it wrong.
   */
  top(): FaceChooser {
    return this.inPlane("XY", boundsFor(this).max[2]);
  }

  bottom(): FaceChooser {
    return this.inPlane("XY", boundsFor(this).min[2]);
  }

  /**
   * Faces whose normal points along an axis.
   *
   * `atAngleWith(direction, 0)` rather than a direction filter: a face's
   * "direction" is its normal, and zero degrees to +Z is exactly what "faces
   * upward" means. `FaceFinder` has no `inDirection`.
   */
  facing(axis: AxisName): FaceChooser {
    finderOf(this, FACE_FINDERS).atAngleWith(axisVector(axis), 0);
    return this;
  }

  planar(): FaceChooser {
    return this.ofType("PLANE");
  }

  cylindrical(): FaceChooser {
    return this.ofType("CYLINDRE");
  }

  ofType(type: SurfaceType): FaceChooser {
    finderOf(this, FACE_FINDERS).ofSurfaceType(type);
    return this;
  }

  either(selectors: FaceSelectorFn[]): FaceChooser {
    const shape = FACE_SHAPES.get(this)!;
    finderOf(this, FACE_FINDERS).either(
      selectors.map((selector) => (finder: FaceFinder) => {
        selector(new FaceChooser(finder, shape));
        return finder;
      }),
    );
    return this;
  }

  not(selector: FaceSelectorFn): FaceChooser {
    const shape = FACE_SHAPES.get(this)!;
    finderOf(this, FACE_FINDERS).not((finder: FaceFinder) => {
      selector(new FaceChooser(finder, shape));
      return finder;
    });
    return this;
  }
}

/** The solid a face chooser is choosing from, so `top()` can measure it. */
const FACE_SHAPES = new WeakMap<FaceChooser, Shape3D>();

function boundsFor(chooser: FaceChooser): { min: number[]; max: number[] } {
  const shape = FACE_SHAPES.get(chooser);
  if (!shape) throw new Error("Internal: face chooser has no shape.");
  const [min, max] = shape.boundingBox.bounds;
  return { min, max };
}

function finderOf<K extends object, V>(key: K, map: WeakMap<K, V>): V {
  const finder = map.get(key);
  if (!finder) {
    refuse("A selector must be used as it was given, for example `e => e.parallelTo(\"Z\")`.");
  }
  return finder;
}

/**
 * Turn a script's selector into what replicad wants, and refuse one that picks
 * nothing.
 *
 * Silence is the failure mode worth preventing: `fillet(3, e => e.atZ(99))`
 * with nothing at z = 99 returns the shape unchanged, so the part looks right
 * in outline and the rounding the user asked for simply is not there. Counting
 * first costs one extra pass and turns that into a message.
 */
function edgeFilter(
  selector: EdgeSelectorFn | undefined,
  shape: Shape3D,
): ((finder: EdgeFinder) => EdgeFinder) | undefined {
  if (selector === undefined) return undefined;
  if (typeof selector !== "function") {
    refuse('A selector must be a function, for example `e => e.parallelTo("Z")`.');
  }

  if (countMatches(shape, (finder) => selector(new EdgeChooser(finder)), () => new EdgeFinder()) === 0) {
    refuse(
      "That selector matched no edges, so the fillet or chamfer would have done nothing. " +
        "Check the heights and directions it is looking for.",
    );
  }

  return (finder: EdgeFinder) => {
    selector(new EdgeChooser(finder));
    return finder;
  };
}

function faceFilter(selector: FaceSelectorFn, shape: Shape3D): (finder: FaceFinder) => FaceFinder {
  if (typeof selector !== "function") {
    refuse("A selector must be a function, for example `f => f.top()`.");
  }

  if (
    countMatches(shape, (finder) => selector(new FaceChooser(finder, shape)), () => new FaceFinder()) === 0
  ) {
    refuse(
      "That selector matched no faces, so there is nothing to open. Check the heights and " +
        "directions it is looking for.",
    );
  }

  return (finder: FaceFinder) => {
    selector(new FaceChooser(finder, shape));
    return finder;
  };
}

/**
 * How many edges or faces a selector picks.
 *
 * Run before the operation itself, purely so that "it matched nothing" can be
 * said out loud. The found elements and the finder are deleted afterwards:
 * Emscripten objects are not garbage collected, and this runs on every keystroke
 * in a worker that is meant to live for hours.
 */
function countMatches<F extends { find(shape: Shape3D): { delete?(): void }[]; delete(): void }>(
  shape: Shape3D,
  apply: (finder: F) => void,
  make: () => F,
): number {
  const probe = make();
  try {
    apply(probe);
    const found = probe.find(shape);
    for (const element of found) element.delete?.();
    return found.length;
  } finally {
    probe.delete();
  }
}

/* ------------------------------------------------------------------ *
 * The functions a script can call
 * ------------------------------------------------------------------ */

/** Everything a running script needs from the outside world. */
export interface ScriptContext {
  /** Values the user has set for declared parameters. */
  values: Record<string, number>;
  /** Filled in as the script declares parameters. */
  declared: DeclaredParam[];
  /** Filled in by `note()`. */
  notes: string[];
  /**
   * Meshes attached to this design, decoded, keyed by the name a script uses.
   *
   * Handed in rather than read: the sandbox has no I/O and will not get any
   * (D59, D74). `importMesh` is a lookup in this record and nothing more, which
   * is why a script can use an imported shape without being able to reach a
   * file.
   */
  meshes?: Record<string, PartMesh>;
}

export interface DeclaredParam {
  key: string;
  label: string;
  value: number;
  default: number;
  min: number;
  max: number;
}

const SKETCH_MIN_POINTS = 3;

export function createScriptApi(context: ScriptContext): Record<string, unknown> {
  const api: Record<string, unknown> = {
    // --- a mesh from elsewhere ---
    /*
     * A shape made somewhere else, as a solid this script can work on.
     *
     * The point of the whole hybrid workflow: a figure from Meshy or Tripo, or
     * a scan, with a flat base cut off it, a keychain hole drilled through and
     * a name embossed on it. What comes back is an ordinary solid — the mesh
     * kernel's kind — so `.cut`, `.add`, `.move` and the rest work on it as
     * they do on a `blob` (D85). What does not work on it is `fillet`,
     * `chamfer` and `shell`, which need exact surfaces; those refuse by name.
     */
    importMesh: (name: unknown): Solid => {
      if (typeof name !== "string") {
        refuse(`importMesh needs the name of an attached mesh, in quotes; got ${describeValue(name)}.`);
      }
      const attached = context.meshes ?? {};
      const mesh = attached[name];
      if (!mesh) {
        const available = Object.keys(attached);
        refuse(
          `There is no mesh attached called "${name}". ` +
            (available.length === 0
              ? "Attach one first with the Attach mesh button under the script, then call " +
                "importMesh with its file name."
              : `Attached meshes: ${available.map((key) => `"${key}"`).join(", ")}.`),
        );
      }
      // Built fresh each call, so two calls give two independent solids — the
      // booleans consume their operands, and a shared one would be destroyed
      // by the first use.
      return new Solid(meshBody(partMeshToManifold(mesh)));
    },

    // --- solids ---
    box: (width: number, depth: number, height: number): Solid =>
      new Solid(
        asSolid(
          drawRectangle(positive(width, "box width"), positive(depth, "box depth"))
            .sketchOnPlane("XY")
            .extrude(positive(height, "box height")),
          "box",
        ),
      ),

    cylinder: (diameter: number, height: number): Solid =>
      new Solid(
        asSolid(
          drawCircle(positive(diameter, "cylinder diameter") / 2)
            .sketchOnPlane("XY")
            .extrude(positive(height, "cylinder height")),
          "cylinder",
        ),
      ),

    // Lifted by a radius so it rests on z = 0 like everything else, rather than
    // being half buried as makeSphere leaves it.
    sphere: (diameter: number): Solid => {
      const radius = positive(diameter, "sphere diameter") / 2;
      return new Solid(makeSphere(radius).translate([0, 0, radius]));
    },

    cone: (bottomDiameter: number, topDiameter: number, height: number): Solid => {
      const bottom = positive(bottomDiameter, "cone bottom diameter") / 2;
      const top = number(topDiameter, "cone top diameter") / 2;
      if (top < 0) refuse(`A cone's top diameter must be zero or more; got ${topDiameter}.`);
      const h = positive(height, "cone height");
      // Revolved rather than lofted between two circles: a zero top makes the
      // profile a triangle instead of a trapezium, so the pointed case needs no
      // special handling.
      const profile =
        top > 0
          ? draw([0, 0]).lineTo([bottom, 0]).lineTo([top, h]).lineTo([0, h]).close()
          : draw([0, 0]).lineTo([bottom, 0]).lineTo([0, h]).close();
      return new Solid(asSolid(profile.sketchOnPlane("XZ").revolve([0, 0, 1]), "cone"));
    },

    // --- sketches ---
    rect: (width: number, depth: number): Sketch =>
      new Sketch(drawRectangle(positive(width, "rect width"), positive(depth, "rect depth"))),

    roundedRect: (width: number, depth: number, cornerRadius: number): Sketch =>
      new Sketch(
        guard(
          () =>
            drawRoundedRectangle(
              positive(width, "rect width"),
              positive(depth, "rect depth"),
              positive(cornerRadius, "corner radius"),
            ),
          "make a rounded rectangle",
          "The corner radius cannot be more than half the shorter side.",
        ),
      ),

    circle: (diameter: number): Sketch => new Sketch(drawCircle(positive(diameter, "circle diameter") / 2)),

    ellipse: (width: number, depth: number): Sketch =>
      new Sketch(
        drawEllipse(positive(width, "ellipse width") / 2, positive(depth, "ellipse depth") / 2),
      ),

    polygon: (sides: number, acrossFlats: number): Sketch => {
      const n = positive(sides, "number of sides");
      if (!Number.isInteger(n) || n < 3) {
        refuse(`A polygon needs a whole number of sides, three or more; got ${sides}.`);
      }
      // drawPolysides takes a circumradius; across-flats is twice the apothem.
      const across = positive(acrossFlats, "across flats");
      return new Sketch(drawPolysides(across / 2 / Math.cos(Math.PI / n), n));
    },

    polyline: (points: unknown): Sketch => {
      if (!Array.isArray(points) || points.length < SKETCH_MIN_POINTS) {
        refuse(
          `polyline needs at least ${SKETCH_MIN_POINTS} points, as [[x, y], [x, y], …]; ` +
            `got ${describeValue(points)}.`,
        );
      }
      const read = (point: unknown, index: number): [number, number] => {
        if (!Array.isArray(point) || point.length !== 2) {
          refuse(`Point ${index + 1} of the polyline is not an [x, y] pair.`);
        }
        return [number(point[0], `point ${index + 1} x`), number(point[1], `point ${index + 1} y`)];
      };
      let pen = draw(read(points[0], 0));
      for (let i = 1; i < points.length; i++) pen = pen.lineTo(read(points[i], i));
      return new Sketch(guard(() => pen.close(), "close the polyline", "Its points may cross over each other."));
    },

    path: (x: number, y: number): PathPen =>
      new PathPen(draw([number(x, "start x"), number(y, "start y")])),

    /*
     * A smooth closed outline through a list of points.
     *
     * The one function that makes a freeform shape statable at all. A shoe sole,
     * a hull station, the waist of a grip — none of them is a rectangle or a
     * circle or a polygon, and all of them are naturally described as "the
     * outline passes through here, here and here". replicad interpolates a
     * B-spline through the points and closes it smoothly, so the result is an
     * exact curve rather than a many-sided polygon, and everything downstream —
     * lofting, filleting, shelling — still works on it.
     */
    curve: (points: unknown): Sketch => {
      if (!Array.isArray(points) || points.length < CURVE_MIN_POINTS) {
        refuse(
          `curve needs at least ${CURVE_MIN_POINTS} points, as [[x, y], [x, y], …]; ` +
            `got ${describeValue(points)}.`,
        );
      }
      if (points.length > CURVE_MAX_POINTS) {
        refuse(
          `curve was given ${points.length} points; the limit is ${CURVE_MAX_POINTS}. ` +
            "A smooth curve needs far fewer than that — ten or twenty is usually plenty.",
        );
      }
      const read = points.map((point, index): [number, number] => {
        if (!Array.isArray(point) || point.length !== 2) {
          refuse(`Point ${index + 1} of the curve is not an [x, y] pair.`);
        }
        return [number(point[0], `point ${index + 1} x`), number(point[1], `point ${index + 1} y`)];
      });
      return new Sketch(
        guard(
          () => withArea(drawPointsInterpolation(read, undefined, { closeShape: true }), "draw a curve"),
          "draw a curve through those points",
          "Points that double back on each other make a curve that crosses itself.",
        ),
      );
    },

    textSketch: (text: unknown, letterHeight: number, font: unknown = "sans"): Sketch => {
      if (typeof text !== "string") refuse(`textSketch needs a string; got ${describeValue(text)}.`);
      if (typeof font !== "string") refuse(`A font is "sans" or "rounded"; got ${describeValue(font)}.`);
      // layOutText refuses an undrawable character, naming it (D38).
      return new Sketch(layOutText(text, positive(letterHeight, "letter height"), font).drawing);
    },

    // --- loft ---
    loft: (sections: unknown, options: { ruled?: boolean; axis?: AxisName } = {}): Solid =>
      loftSections(sections, options),

    // --- organic ---
    blob: (parts: unknown, options: { blend?: number; detail?: number } = {}): Solid =>
      buildBlob(parts, options),

    // --- patterns ---
    repeat: (solid: unknown, count: number, x: number, y = 0, z = 0): Solid => {
      const original = asOurSolid(solid, "repeat");
      const n = wholeCount(count, "repeat");
      const dx = number(x, "x step");
      const dy = number(y, "y step");
      const dz = number(z, "z step");
      let result = original;
      for (let i = 1; i < n; i++) result = result.add(original.move(dx * i, dy * i, dz * i));
      return result;
    },

    repeatAround: (solid: unknown, count: number, axis: AxisName = "Z", origin: Vec3 = [0, 0, 0]): Solid => {
      const original = asOurSolid(solid, "repeatAround");
      const n = wholeCount(count, "repeatAround");
      let result = original;
      for (let i = 1; i < n; i++) result = result.add(original.rotate((360 / n) * i, axis, origin));
      return result;
    },

    // --- parameters and notes ---
    param: (name: unknown, defaultValue: unknown, options: { min?: number; max?: number; label?: string } = {}): number =>
      declareParam(context, name, defaultValue, options),

    note: (text: unknown): void => {
      if (typeof text !== "string") refuse(`note needs a string; got ${describeValue(text)}.`);
      if (context.notes.length < MAX_NOTES) context.notes.push(text.slice(0, MAX_NOTE_CHARACTERS));
    },
  };

  return api;
}

/* ------------------------------------------------------------------ *
 * Organic shapes
 * ------------------------------------------------------------------ */

/** One lump of a blob, as a script describes it. */
interface BlobPart {
  ball?: unknown;
  ellipsoid?: unknown;
  rod?: unknown;
  cone?: unknown;
  block?: unknown;
  donut?: unknown;
  at?: unknown;
  from?: unknown;
  to?: unknown;
  round?: unknown;
  cut?: unknown;
}

const BLOB_MAX_PARTS = 64;

/** An `[x, y, z]` triple, checked. */
function readTriple(value: unknown, what: string): Vec3 {
  if (!Array.isArray(value) || value.length !== 3) {
    refuse(`${what} must be an [x, y, z] triple; got ${describeValue(value)}.`);
  }
  return [
    number(value[0], `${what} x`),
    number(value[1], `${what} y`),
    number(value[2], `${what} z`),
  ];
}

/** One part of a blob as a distance field. */
function blobPartField(raw: unknown, index: number): { field: Field; cut: boolean } {
  if (typeof raw !== "object" || raw === null) {
    refuse(`Part ${index + 1} of the blob is not an object. Each part is { ball: 40, at: [0, 0, 0] }.`);
  }
  const part = raw as BlobPart;
  const where = `part ${index + 1} of the blob`;
  const cut = part.cut === true;

  const kinds = (["ball", "ellipsoid", "rod", "cone", "block", "donut"] as const).filter(
    (k) => part[k] !== undefined,
  );
  if (kinds.length === 0) {
    refuse(
      `${where} says nothing about what it is. Give it a ball, ellipsoid, rod, cone, ` +
        "block or donut.",
    );
  }
  if (kinds.length > 1) {
    refuse(`${where} is both a ${kinds[0]} and a ${kinds[1]}. Each part is one thing.`);
  }

  switch (kinds[0]) {
    case "ball":
      return {
        cut,
        field: ball(
          positive(part.ball, `${where}'s diameter`),
          part.at === undefined ? [0, 0, 0] : readTriple(part.at, `${where}'s position`),
        ),
      };
    case "ellipsoid":
      return {
        cut,
        field: ellipsoid(
          readTriple(part.ellipsoid, `${where}'s size`).map((n, axis) =>
            positive(n, `${where}'s size on axis ${axis + 1}`),
          ) as Vec3,
          part.at === undefined ? [0, 0, 0] : readTriple(part.at, `${where}'s position`),
        ),
      };
    case "cone": {
      if (part.from === undefined || part.to === undefined) {
        refuse(`${where} is a cone, so it needs \`from\` and \`to\` points.`);
      }
      const ends = part.cone;
      if (!Array.isArray(ends) || ends.length !== 2) {
        refuse(
          `${where} is a cone, so it needs [startDiameter, endDiameter]. ` +
            "Use a very small end diameter for a point, not zero.",
        );
      }
      return {
        cut,
        field: coneField(
          positive(ends[0], `${where}'s start diameter`),
          positive(ends[1], `${where}'s end diameter`),
          readTriple(part.from, `${where}'s start`),
          readTriple(part.to, `${where}'s end`),
        ),
      };
    }
    case "rod": {
      if (part.from === undefined || part.to === undefined) {
        refuse(`${where} is a rod, so it needs \`from\` and \`to\` points.`);
      }
      return {
        cut,
        field: rod(
          positive(part.rod, `${where}'s diameter`),
          readTriple(part.from, `${where}'s start`),
          readTriple(part.to, `${where}'s end`),
        ),
      };
    }
    case "block":
      return {
        cut,
        field: block(
          readTriple(part.block, `${where}'s size`).map((n, axis) =>
            positive(n, `${where}'s size on axis ${axis + 1}`),
          ) as Vec3,
          part.at === undefined ? [0, 0, 0] : readTriple(part.at, `${where}'s position`),
          part.round === undefined ? 0 : number(part.round, `${where}'s corner radius`),
        ),
      };
    case "donut": {
      const sizes = part.donut;
      if (!Array.isArray(sizes) || sizes.length !== 2) {
        refuse(`${where} is a donut, so it needs [ringDiameter, tubeDiameter].`);
      }
      return {
        cut,
        field: donut(
          positive(sizes[0], `${where}'s ring diameter`),
          positive(sizes[1], `${where}'s tube diameter`),
          part.at === undefined ? [0, 0, 0] : readTriple(part.at, `${where}'s position`),
        ),
      };
    }
  }
}

/**
 * A shape built from lumps that blend into each other.
 *
 * The answer to everything the exact kernel is wrong for. Two spheres fused by
 * a boolean meet in a crease, and no fillet afterwards turns that crease into
 * the smooth swell where a leg joins a body — so this does not fuse them at
 * all. It combines their *distance fields* with a smooth minimum (D85), which
 * produces one continuous surface with no join in it, and meshes the result.
 *
 * Declarative rather than fluent on purpose: a list of lumps and one blend
 * radius is hard to get wrong, reads like a description of the thing, and is
 * what a model writes most reliably.
 */
function buildBlob(parts: unknown, options: { blend?: number; detail?: number } = {}): Solid {
  if (!Array.isArray(parts) || parts.length === 0) {
    refuse("blob needs a list of parts, as [{ ball: 40, at: [0, 0, 0] }, …].");
  }
  if (parts.length > BLOB_MAX_PARTS) {
    refuse(
      `blob was given ${parts.length} parts; the limit is ${BLOB_MAX_PARTS}. ` +
        "Every part is evaluated at every grid point, so this is where the time goes.",
    );
  }

  const blend = options.blend === undefined ? 0 : number(options.blend, "the blend radius");
  if (blend < 0) refuse(`The blend radius cannot be negative; got ${blend}.`);

  const read = parts.map((part, index) => blobPartField(part, index));
  const solid = read.filter((p) => !p.cut).map((p) => p.field);
  const hollow = read.filter((p) => p.cut).map((p) => p.field);

  if (solid.length === 0) {
    refuse("Every part of that blob is a cut, so there is nothing to cut from.");
  }

  const field = difference(union(solid, blend), hollow, blend);
  const detail = options.detail === undefined ? undefined : positive(options.detail, "the detail");
  return new Solid({ kind: "mesh", manifold: meshField(field, detail) });
}

/* ------------------------------------------------------------------ *
 * Lofting
 * ------------------------------------------------------------------ */

/**
 * Which plane a section lies in, for each axis the sections can march along.
 *
 * replicad names a plane by the two axes that span it, and the drawing's own
 * (x, y) maps onto them in that order. So a shape lofted along X has its
 * sections in "YZ", where the section's x is the part's width and its y is the
 * part's height — which is how anyone would draw a cross-section anyway.
 */
const SECTION_PLANE: Record<AxisName, PlaneName> = {
  X: "YZ",
  Y: "XZ",
  Z: "XY",
};

/** One station of a loft, as a script describes it. */
interface SectionInput {
  profile?: unknown;
  /** Where along the axis it sits. `z` is accepted as an alias for a Z loft. */
  at?: unknown;
  z?: unknown;
  /** Shift within the section's own plane — what makes a shape asymmetric. */
  offset?: unknown;
  /** Uniform scale of the profile. */
  scale?: unknown;
  /** Rotation of the profile within its plane, in degrees. */
  turn?: unknown;
}

const LOFT_MAX_SECTIONS = 60;

/**
 * Skin a solid through a series of cross-sections.
 *
 * This is the oldest trick in freeform design and still the best one for a shape
 * that has to stay editable: draw the stations, skin them, and every station is
 * a function of the part's parameters. Shoe lasts and boat hulls have been drawn
 * this way for a century, and OpenCascade's answer is an exact B-spline surface
 * — so the result fillets, shells and takes booleans like any other solid.
 *
 * Three things this does that the first version could not, each of which was a
 * named gap between here and a shoe (D76):
 *
 *  - **Any axis.** Sections can march along X or Y, not only stack up in Z. A
 *    shoe's stations run heel to toe.
 *  - **An offset per section.** Each station can be shifted within its own
 *    plane, which is what makes a shape asymmetric — a last is not a solid of
 *    revolution and its stations do not share a centreline.
 *  - **A scale and a turn per section**, so one drawn outline can serve as every
 *    station at a different size.
 */
function loftSections(
  sections: unknown,
  options: { ruled?: boolean; axis?: AxisName } = {},
): Solid {
  if (!Array.isArray(sections) || sections.length < 2) {
    refuse("loft needs at least two sections, as [{ profile, at }, { profile, at }].");
  }
  if (sections.length > LOFT_MAX_SECTIONS) {
    refuse(
      `loft was given ${sections.length} sections; the limit is ${LOFT_MAX_SECTIONS}. ` +
        "Skinning is smooth between stations, so a dozen is usually more than enough.",
    );
  }

  const axis = options.axis === undefined ? "Z" : (axisName(options.axis) as AxisName);
  const plane = SECTION_PLANE[axis];

  const positions: number[] = [];
  const sketches = sections.map((section, index) => {
    const entry = (section ?? {}) as SectionInput;
    const which = `Section ${index + 1} of the loft`;
    if (!(entry.profile instanceof Sketch)) {
      refuse(`${which} has no profile sketch. Each section is { profile, at }.`);
    }

    const at = number(entry.at ?? entry.z ?? 0, `${which}'s position along ${axis}`);
    positions.push(at);

    let drawing = copy(drawingOf(entry.profile));
    if (entry.scale !== undefined) {
      drawing = drawing.scale(positive(entry.scale, `${which}'s scale`));
    }
    if (entry.turn !== undefined) {
      drawing = drawing.rotate(number(entry.turn, `${which}'s turn`));
    }
    if (entry.offset !== undefined) {
      const [a, b] = readPoint(entry.offset, `${which}'s offset`);
      drawing = drawing.translate(a, b);
    }
    return drawing.sketchOnPlane(plane, at);
  });

  // Two sections at the same station have no distance to skin across, and
  // OpenCascade's complaint about it is not one anybody could act on.
  const sorted = [...positions].sort((a, b) => a - b);
  for (let i = 1; i < sorted.length; i++) {
    if (Math.abs(sorted[i] - sorted[i - 1]) < 1e-6) {
      refuse(
        `Two loft sections sit at the same place along ${axis} (${sorted[i]}). ` +
          "Each section needs its own station.",
      );
    }
  }

  const [first, ...rest] = sketches;
  return new Solid(
    asSolid(
      guard(
        () =>
          (first as { loftWith: (o: unknown[], c: unknown) => unknown }).loftWith(rest, {
            ruled: options.ruled === true,
          }),
        "loft between the sections",
        "Blending between very differently-shaped outlines can fail; try sections that " +
          "are more alike, or add one in between.",
      ),
      "loft",
    ),
  );
}

/** A pen for outlines that are not all straight lines. */
export class PathPen {
  constructor(pen: ReturnType<typeof draw>) {
    PENS.set(this, pen);
  }

  lineTo(x: number, y: number): PathPen {
    return new PathPen(penOf(this).lineTo([number(x, "x"), number(y, "y")]));
  }

  /** An arc to a point, bulging `sagitta` millimetres from the straight line. */
  arcTo(x: number, y: number, sagitta: number): PathPen {
    return new PathPen(
      penOf(this).sagittaArcTo([number(x, "x"), number(y, "y")], number(sagitta, "sagitta")),
    );
  }

  curveTo(x: number, y: number, control1: Point2, control2: Point2): PathPen {
    return new PathPen(
      penOf(this).cubicBezierCurveTo(
        [number(x, "x"), number(y, "y")],
        readPoint(control1, "the first control point"),
        readPoint(control2, "the second control point"),
      ),
    );
  }

  close(): Sketch {
    return new Sketch(
      guard(() => penOf(this).close(), "close the path", "Its segments may cross over each other."),
    );
  }
}

type Point2 = [number, number];

const PENS = new WeakMap<PathPen, ReturnType<typeof draw>>();

function penOf(pen: PathPen): ReturnType<typeof draw> {
  const inner = PENS.get(pen);
  if (!inner) refuse("That is not a path. Start one with `path(x, y)`.");
  return inner;
}

function readPoint(point: unknown, what: string): Point2 {
  if (!Array.isArray(point) || point.length !== 2) {
    refuse(`${what} must be an [x, y] pair; got ${describeValue(point)}.`);
  }
  return [number(point[0], `${what} x`), number(point[1], `${what} y`)];
}

function asOurSolid(value: unknown, what: string): Solid {
  if (!isSolid(value)) {
    refuse(`${what} needs a solid as its first argument; got ${describeValue(value)}.`);
  }
  return value;
}

function wholeCount(count: unknown, what: string): number {
  const n = number(count, `the ${what} count`);
  if (!Number.isInteger(n) || n < 1) refuse(`${what} needs a whole count of one or more; got ${count}.`);
  if (n > MAX_REPEAT) refuse(`${what} is capped at ${MAX_REPEAT} copies; asked for ${n}.`);
  return n;
}

/**
 * How many copies a pattern may make.
 *
 * Each one is a boolean, and booleans are the expensive part of a build. A
 * hundred is far more than any printable part needs and keeps a stray
 * `repeat(part, 10000, 1)` from locking the kernel up — which the page would
 * eventually kill (D70), but a clear refusal is better than a dead worker.
 */
const MAX_REPEAT = 100;

/**
 * How many points a curve may be drawn through.
 *
 * Three is the fewest that encloses anything. The ceiling is generous: a smooth
 * interpolation needs far fewer points than a polygon would, so anything past a
 * few dozen is a sign that someone is approximating a curve by hand rather than
 * describing it.
 */
const CURVE_MIN_POINTS = 3;
const CURVE_MAX_POINTS = 400;
const MAX_NOTES = 20;
const MAX_NOTE_CHARACTERS = 500;

/** Parameter keys look like identifiers, so the sidebar can label them. */
const PARAM_KEY = /^[a-zA-Z][a-zA-Z0-9_]{0,31}$/;

function declareParam(
  context: ScriptContext,
  name: unknown,
  defaultValue: unknown,
  options: { min?: number; max?: number; label?: string },
): number {
  if (typeof name !== "string" || !PARAM_KEY.test(name)) {
    refuse(
      `A parameter name must be a short identifier like "width"; got ${describeValue(name)}.`,
    );
  }
  const fallback = number(defaultValue, `the default for "${name}"`);
  const min = options.min === undefined ? -POSITION_LIMIT : number(options.min, `min for "${name}"`);
  const max = options.max === undefined ? POSITION_LIMIT : number(options.max, `max for "${name}"`);
  if (min > max) refuse(`Parameter "${name}" has a min above its max.`);

  const already = context.declared.find((p) => p.key === name);
  if (already) return already.value;

  // The user's value wins, but only within the range the script declares: a
  // stored value from an older version of the script may no longer make sense.
  const stored = context.values[name];
  const value = typeof stored === "number" && stored >= min && stored <= max ? stored : fallback;

  context.declared.push({
    key: name,
    label: typeof options.label === "string" && options.label !== "" ? options.label : name,
    value,
    default: fallback,
    min,
    max,
  });
  return value;
}

/** The widest a declared parameter may range without saying so. */
const POSITION_LIMIT = 1_000;

/* ------------------------------------------------------------------ *
 * Keeping the surface honest
 * ------------------------------------------------------------------ */

/** The names a script is given, in a fixed order. */
export function scriptApiNames(): string[] {
  return [...SCRIPT_GLOBALS].sort();
}

/** The API's values, in the same order as {@link scriptApiNames}. */
export function scriptApiValues(context: ScriptContext): unknown[] {
  const api = createScriptApi(context);
  return scriptApiNames().map((name) => api[name]);
}
