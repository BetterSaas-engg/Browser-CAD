/**
 * What a design is: a plain list of placed shapes, each added to or cut from
 * the result so far.
 *
 * Deliberately JSON and nothing else — no classes, no ids, no functions. It can
 * be saved to a file, pasted into a prompt, or written by an AI, and it means
 * the same thing in all three cases. The UI holds one of these; the worker
 * receives a copy over postMessage.
 *
 * Coordinates are millimetres, Z up, matching the kernel.
 */
import { BED_SIZE_MM } from "./printer";
import type { NumberParamSpec, ParamSpec, ParamValues } from "./shapes/shapeLibrary";

export type Operation = "add" | "cut";

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface DesignItem {
  /** An id from the shape library. */
  shapeId: string;
  /** That shape's own parameters, keyed as the library declares them. */
  params: ParamValues;
  /** Where to put it, before the design is re-seated on z = 0. */
  position: Vec3;
  /** Degrees counter-clockwise about Z, applied before the translation. */
  rotationZ: number;
  /** What to do with it. The first item is always "add" — see D22. */
  operation: Operation;
}

/**
 * A design assembled from the shape library: the original lane, unchanged.
 */
export interface ItemDesign {
  /** Always {@link DESIGN_VERSION} on anything this app writes. */
  version: number;
  items: DesignItem[];
}

/** A design written as code. See `src/script/` and D71. */
export interface DesignScript {
  /** The script itself. It must return a solid. */
  source: string;
  /**
   * Values for the parameters the script declares with `param()`.
   *
   * Only the values live here. The label, the range and the default are
   * declared by the script, which is the only thing that knows them — so a
   * stored value whose script no longer declares it is simply unused, and one
   * outside the script's declared range falls back to the default rather than
   * building something the script says is impossible.
   */
  params: Record<string, number>;
}

/** A design written as a script rather than assembled from items. */
export interface ScriptDesign {
  version: number;
  script: DesignScript;
}

/**
 * A mesh brought in from a file, repaired and carried with the design.
 *
 * Not a shape this app built, so there are no parameters to change and nothing
 * to rebuild — an imported mesh is the part. It is kept *inside* the design
 * rather than beside it so that Save, Open and the autosave all work on it
 * without a special case, and so the sidebar can never be showing a design
 * other than the one on screen (D82).
 */
export interface DesignMesh {
  /** The file it came from. Shown in the sidebar; nothing depends on it. */
  filename: string;
  /** The triangles, base64-encoded. See `meshio/payload.ts`. */
  payload: string;
  /** What the repair found, as sentences, so it survives a save and reload. */
  notes: string[];
}

/** A design that is an imported mesh. */
export interface MeshDesign {
  version: number;
  mesh: DesignMesh;
}

/**
 * A design is exactly one of these, never two.
 *
 * Expressed as a union rather than as one type with optional fields so that
 * every place which reads a design has to say which kind it is dealing with —
 * the compiler finds them all, which is how the script lane was added without
 * guessing where `design.items` was assumed, and how the mesh lane was added
 * after it.
 */
export type Design = ItemDesign | ScriptDesign | MeshDesign;

export function isScriptDesign(design: Design): design is ScriptDesign {
  return "script" in design && design.script !== undefined;
}

export function isMeshDesign(design: Design): design is MeshDesign {
  return "mesh" in design && design.mesh !== undefined;
}

export function isItemDesign(design: Design): design is ItemDesign {
  return "items" in design && design.items !== undefined;
}

/**
 * The items of a design that must be an item design.
 *
 * For callers that have already established which kind they are dealing with —
 * a validator test feeding in items and expecting items back, say — and want to
 * say so once rather than narrowing at every use. Throws rather than returning
 * an empty array, because a script design arriving here means the caller's
 * assumption was wrong and an empty list would hide that.
 */
export function itemsOf(design: Design): DesignItem[] {
  if (!isItemDesign(design)) throw new Error("This design is a script, not a list of items.");
  return design.items;
}

/**
 * The format number carried by every saved design.
 *
 * Bump it whenever the meaning of the fields changes in a way that would make
 * an older file wrong rather than merely incomplete. A file whose version this
 * app does not recognise is refused outright rather than guessed at — see D28.
 *
 * **2 since the script lane (D72), 3 since imported meshes (D93).** Older files
 * are still read and upgraded on the way in: nothing about an item or a script
 * changed meaning between the versions, so the upgrade is only the number
 * changing. That is the route D28 left open, used twice now.
 */
export const DESIGN_VERSION = 3;

/** The oldest format this app still opens. */
export const OLDEST_READABLE_VERSION = 1;

/**
 * How far from the origin an item may be placed. The build volume in each
 * direction, so a shape can sit anywhere on the bed — the design is re-seated
 * afterwards anyway, and the envelope is not checked as a whole.
 */
export const POSITION_LIMIT_MM = BED_SIZE_MM;

/**
 * The placement fields, described the same way the shape library describes its
 * parameters, so the form and its validation treat them identically.
 *
 * Typed as numbers specifically, not as the general `ParamSpec`: where an item
 * sits is always four numbers, whatever kinds of parameter its shape has.
 */
export const TRANSFORM_PARAMS: NumberParamSpec[] = [
  { kind: "number", key: "x", label: "Position X", default: 0, min: -POSITION_LIMIT_MM, max: POSITION_LIMIT_MM },
  { kind: "number", key: "y", label: "Position Y", default: 0, min: -POSITION_LIMIT_MM, max: POSITION_LIMIT_MM },
  { kind: "number", key: "z", label: "Position Z", default: 0, min: -POSITION_LIMIT_MM, max: POSITION_LIMIT_MM },
  { kind: "number", key: "rotationZ", label: "Rotation about Z", default: 0, min: -360, max: 360, unit: "°" },
];

export const OPERATIONS: { value: Operation; label: string }[] = [
  { value: "add", label: "Add" },
  { value: "cut", label: "Cut" },
];

/** An item at a shape's defaults, sitting on the origin, unrotated. */
export function newItem(shapeId: string, params: ParamValues, operation: Operation = "add"): DesignItem {
  return { shapeId, params, position: { x: 0, y: 0, z: 0 }, rotationZ: 0, operation };
}

/**
 * Every parameter of a shape at its declared default.
 *
 * Object defaults — an outline — are cloned. Handing out the catalogue's own
 * object would give every new item a reference to the same one, so anything
 * that edited it in place would reach back into the library and into every
 * other item that had ever taken the default.
 */
export function defaultParams(params: ParamSpec[]): ParamValues {
  return Object.fromEntries(
    params.map((p) => [p.key, typeof p.default === "object" ? structuredClone(p.default) : p.default]),
  );
}

/**
 * What you get on a first visit, and what New goes back to: one of the first
 * shape in the catalogue, at its defaults.
 */
export function defaultDesign(catalog: { id: string; params: ParamSpec[] }[]): ItemDesign {
  const [first] = catalog;
  if (!first) throw new Error("The shape catalogue is empty");
  return { version: DESIGN_VERSION, items: [newItem(first.id, defaultParams(first.params))] };
}

/**
 * What the script lane opens with.
 *
 * Something that builds, rather than an empty editor: an empty script is an
 * error the moment the lane is switched to, and the lesson of D24 and D47 is
 * that a new thing should be a *thing* and not a message. It is also the
 * shortest possible demonstration of the three ideas a script needs — a
 * parameter, a chain of operations, and a return.
 */
export function defaultScriptDesign(): ScriptDesign {
  return {
    version: DESIGN_VERSION,
    script: {
      source: `// A rounded plate with a hole. Edit and it rebuilds.
const width = param("width", 60, { min: 20, max: 200 });
const depth = param("depth", 40, { min: 20, max: 200 });
const thickness = param("thickness", 6, { min: 2, max: 40 });

const plate = roundedRect(width, depth, 6)
  .cut(circle(8).move(width / 2 - 10, 0))
  .extrude(thickness);

return plate.fillet(1.5, e => e.inPlane("XY", thickness));
`,
      params: {},
    },
  };
}

