/**
 * Reading and writing designs: validation, JSON, and the autosave slot.
 *
 * No DOM and no kernel. It validates against the plain-data shape catalogue the
 * worker hands over, so it can run in the page without pulling replicad in, and
 * in Vitest without a browser.
 *
 * The rule throughout is that a design is either accepted exactly as written or
 * refused with a reason. Nothing is repaired, defaulted, or dropped on the way
 * in — a file that loses an item silently is worse than one that will not load.
 */
import { DESIGN_VERSION, OLDEST_READABLE_VERSION, TRANSFORM_PARAMS } from "./design";
import type { AttachedMesh, Design, DesignItem, DesignMesh, Operation, Vec3 } from "./design";
import { decodeMesh } from "./meshio/payload";
import { MAX_SCRIPT_CHARACTERS } from "./script/sandbox";

/**
 * How many meshes one script may carry.
 *
 * Each is a few hundred kilobytes of base64 and the whole design has to fit in
 * `localStorage`. Eight is more parts than the hybrid workflow needs — a figure
 * and a stand, not a scene.
 */
const MAX_ATTACHED_MESHES = 8;
import type {
  ChoiceParamSpec,
  NumberParamSpec,
  OutlineParamSpec,
  ParamSpec,
  ParamValue,
  ParamValues,
  ShapeCatalogEntry,
  TextParamSpec,
} from "./shapes/shapeLibrary";

/** Where the autosave lives. Namespaced so it cannot collide on localhost. */
export const AUTOSAVE_KEY = "browser-cad:design:v1";

/** Just the part of the Storage API we use, so tests can pass a fake. */
export interface DesignStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export type LoadResult =
  | { ok: true; design: Design }
  | { ok: false; problem: string };

const fail = (problem: string): LoadResult => ({ ok: false, problem });

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** List unexpected keys, so a typo is reported rather than quietly ignored. */
function unknownKeys(value: Record<string, unknown>, allowed: string[]): string[] {
  return Object.keys(value).filter((key) => !allowed.includes(key));
}

function checkNumber(value: unknown, spec: NumberParamSpec, where: string): string | null {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return `${where}: ${spec.label} must be a number, but it is ${JSON.stringify(value)}.`;
  }
  if (value < spec.min || value > spec.max) {
    const unit = spec.unit ?? " mm";
    return `${where}: ${spec.label} is ${value}${unit}, outside the allowed ${spec.min} to ${spec.max}${unit}.`;
  }
  return null;
}

function checkText(value: unknown, spec: TextParamSpec, where: string): string | null {
  if (typeof value !== "string") {
    return `${where}: ${spec.label} must be a string, but it is ${JSON.stringify(value)}.`;
  }
  // Blank is refused rather than quietly accepted. There is no geometry in an
  // empty string, and substituting something would be inventing content the
  // file did not ask for (D29).
  if (value.trim() === "") {
    return `${where}: ${spec.label} is blank, so there is nothing to build.`;
  }
  if (value.length > spec.maxLength) {
    return `${where}: ${spec.label} is ${value.length} characters, over the ${spec.maxLength} allowed.`;
  }
  // Deliberately not checked here: whether the chosen font can draw every
  // character. Only the kernel has the font — see fonts.ts, assertFontCanDraw.
  return null;
}

function checkChoice(value: unknown, spec: ChoiceParamSpec, where: string): string | null {
  if (typeof value !== "string") {
    return `${where}: ${spec.label} must be a string, but it is ${JSON.stringify(value)}.`;
  }
  if (!spec.options.some((option) => option.value === value)) {
    const known = spec.options.map((option) => option.value).join(", ");
    return `${where}: unknown ${spec.label.toLowerCase()} ${JSON.stringify(value)}. This app has: ${known}.`;
  }
  return null;
}

/**
 * Validate an imported outline.
 *
 * Structure and limits only — the loops are checked for shape, not redrawn. The
 * path data itself is verified by `readLoop` the moment the kernel reads it,
 * which is the one place that knows what it can draw; duplicating a path parser
 * here would be a second opinion that could disagree with the first.
 */
function checkOutline(value: unknown, spec: OutlineParamSpec, where: string): string | null {
  if (!isPlainObject(value)) {
    return `${where}: ${spec.label} must be an object with a "loops" array.`;
  }
  const extra = unknownKeys(value, ["loops"]);
  if (extra.length) {
    return `${where}: ${spec.label} has unexpected fields: ${extra.join(", ")}.`;
  }
  if (!Array.isArray(value.loops)) return `${where}: ${spec.label} needs a "loops" array.`;
  if (value.loops.length === 0) {
    return `${where}: ${spec.label} has no loops, so there is nothing to extrude.`;
  }

  let characters = 0;
  for (const [index, raw] of value.loops.entries()) {
    const which = `${where}: ${spec.label} loop ${index + 1}`;
    if (!isPlainObject(raw)) return `${which} is not an object.`;
    const loopExtra = unknownKeys(raw, ["d", "hole"]);
    if (loopExtra.length) return `${which} has unexpected fields: ${loopExtra.join(", ")}.`;
    if (typeof raw.d !== "string" || raw.d.trim() === "") {
      return `${which} has no path data.`;
    }
    if (typeof raw.hole !== "boolean") {
      return `${which}: hole must be true or false, but it is ${JSON.stringify(raw.hole)}.`;
    }
    characters += raw.d.length;
  }

  if (value.loops[0] !== null && (value.loops[0] as Record<string, unknown>).hole === true) {
    return `${where}: ${spec.label} starts with a hole, so there is nothing for it to be a hole in.`;
  }
  if (characters > spec.maxCharacters) {
    return (
      `${where}: ${spec.label} holds ${characters.toLocaleString()} characters of path data, ` +
      `over the ${spec.maxCharacters.toLocaleString()} a design allows.`
    );
  }
  return null;
}

/** Check one value against its own spec, whatever kind of parameter it is. */
function checkParam(value: unknown, spec: ParamSpec, where: string): string | null {
  switch (spec.kind) {
    case "number":
      return checkNumber(value, spec, where);
    case "text":
      return checkText(value, spec, where);
    case "choice":
      return checkChoice(value, spec, where);
    case "outline":
      return checkOutline(value, spec, where);
  }
}

const axisSpec = (key: "x" | "y" | "z"): NumberParamSpec => {
  const spec = TRANSFORM_PARAMS.find((p) => p.key === key);
  if (!spec) throw new Error(`TRANSFORM_PARAMS is missing "${key}"`);
  return spec;
};

/** Validate one item, returning either the item or the first problem with it. */
function readItem(
  raw: unknown,
  where: string,
  catalog: ShapeCatalogEntry[],
): { item: DesignItem } | { problem: string } {
  if (!isPlainObject(raw)) return { problem: `${where} is not an object.` };

  const extra = unknownKeys(raw, ["shapeId", "params", "position", "rotationZ", "operation"]);
  if (extra.length) return { problem: `${where} has unexpected fields: ${extra.join(", ")}.` };

  // --- shape ---
  if (typeof raw.shapeId !== "string") {
    return { problem: `${where}: shapeId must be a string.` };
  }
  const shape = catalog.find((s) => s.id === raw.shapeId);
  if (!shape) {
    const known = catalog.map((s) => s.id).join(", ");
    return { problem: `${where}: unknown shape "${raw.shapeId}". This app knows: ${known}.` };
  }

  // --- parameters ---
  if (!isPlainObject(raw.params)) return { problem: `${where}: params must be an object.` };
  const expected = shape.params.map((p) => p.key);
  const spurious = unknownKeys(raw.params, expected);
  if (spurious.length) {
    return { problem: `${where}: ${shape.label} has no parameter ${spurious.join(" or ")}.` };
  }
  const params: ParamValues = {};
  for (const spec of shape.params) {
    if (!(spec.key in raw.params)) {
      return { problem: `${where}: ${shape.label} is missing ${spec.label}.` };
    }
    const problem = checkParam(raw.params[spec.key], spec, where);
    if (problem) return { problem };
    params[spec.key] = raw.params[spec.key] as ParamValue;
  }

  // --- placement ---
  if (!isPlainObject(raw.position)) return { problem: `${where}: position must be an object.` };
  const axesExtra = unknownKeys(raw.position, ["x", "y", "z"]);
  if (axesExtra.length) {
    return { problem: `${where}: position has unexpected fields: ${axesExtra.join(", ")}.` };
  }
  const position = {} as Vec3;
  for (const axis of ["x", "y", "z"] as const) {
    const spec = axisSpec(axis);
    const problem = checkNumber(raw.position[axis], spec, where);
    if (problem) return { problem };
    position[axis] = raw.position[axis] as number;
  }

  const rotationSpec = TRANSFORM_PARAMS.find((p) => p.key === "rotationZ");
  if (!rotationSpec) throw new Error('TRANSFORM_PARAMS is missing "rotationZ"');
  const rotationProblem = checkNumber(raw.rotationZ, rotationSpec, where);
  if (rotationProblem) return { problem: rotationProblem };

  // --- operation ---
  if (raw.operation !== "add" && raw.operation !== "cut") {
    return { problem: `${where}: operation must be "add" or "cut", but it is ${JSON.stringify(raw.operation)}.` };
  }

  return {
    item: {
      shapeId: raw.shapeId,
      params,
      position,
      rotationZ: raw.rotationZ as number,
      operation: raw.operation as Operation,
    },
  };
}

/**
 * Validate the script half of a design.
 *
 * Deliberately shallow: that the source is a string of a sane length, and that
 * the stored parameter values are finite numbers. **Nothing here tries to judge
 * the script itself.** Whether it parses, whether it returns a solid, whether
 * that solid is sound — those are answered by running it, in the worker, where
 * the sandbox and the kernel are (D71). A second opinion here could only ever
 * be a worse one, and a validator that refused a script the runner would have
 * accepted would be the most annoying kind of wrong.
 */
function readScript(raw: unknown): { script: { source: string; params: Record<string, number> } } | { problem: string } {
  if (!isPlainObject(raw)) return { problem: `"script" must be an object with a "source".` };

  const extra = unknownKeys(raw, ["source", "params", "meshes"]);
  if (extra.length) return { problem: `The script has unexpected fields: ${extra.join(", ")}.` };

  if (typeof raw.source !== "string") return { problem: `The script's "source" must be a string.` };
  if (raw.source.trim() === "") return { problem: "The script is empty, so there is nothing to build." };
  if (raw.source.length > MAX_SCRIPT_CHARACTERS) {
    return {
      problem:
        `The script is ${raw.source.length.toLocaleString()} characters, over the ` +
        `${MAX_SCRIPT_CHARACTERS.toLocaleString()} a design allows.`,
    };
  }

  // Absent is fine: a script that declares no parameters has none to store.
  if (raw.params !== undefined && !isPlainObject(raw.params)) {
    return { problem: `The script's "params" must be an object of numbers.` };
  }
  const params: Record<string, number> = {};
  for (const [key, value] of Object.entries(raw.params ?? {})) {
    if (typeof value !== "number" || !Number.isFinite(value)) {
      return { problem: `The script parameter "${key}" must be a number, but it is ${JSON.stringify(value)}.` };
    }
    params[key] = value;
  }

  // Meshes the script can pick up with importMesh(). Absent on nearly every
  // script, so absent is fine.
  if (raw.meshes !== undefined && !isPlainObject(raw.meshes)) {
    return { problem: `The script's "meshes" must be an object of attached meshes.` };
  }
  const attachedNames = Object.keys(raw.meshes ?? {});
  if (attachedNames.length > MAX_ATTACHED_MESHES) {
    return {
      problem:
        `This design has ${attachedNames.length} attached meshes, over the ` +
        `${MAX_ATTACHED_MESHES} a script may carry.`,
    };
  }
  const meshes: Record<string, AttachedMesh> = {};
  for (const [name, value] of Object.entries(raw.meshes ?? {})) {
    if (!isPlainObject(value)) {
      return { problem: `The attached mesh "${name}" must be an object with a "payload".` };
    }
    const unexpected = unknownKeys(value, ["payload", "notes"]);
    if (unexpected.length) {
      return { problem: `The attached mesh "${name}" has unexpected fields: ${unexpected.join(", ")}.` };
    }
    if (typeof value.payload !== "string") {
      return { problem: `The attached mesh "${name}" must have a "payload" string.` };
    }
    const notes = (value.notes ?? []) as unknown[];
    if (!Array.isArray(notes) || notes.some((note) => typeof note !== "string")) {
      return { problem: `The attached mesh "${name}" must have "notes" as an array of strings.` };
    }
    /*
     * Decoded here, as an imported mesh design is (D93), so a damaged payload
     * is rejected at the door with a reason rather than failing partway through
     * a script that was perfectly fine.
     */
    const decoded = decodeMesh(value.payload);
    if (!decoded.ok) {
      return { problem: `The attached mesh "${name}" could not be read. ${decoded.problem}` };
    }
    meshes[name] = { payload: value.payload, notes: notes as string[] };
  }

  const script: { source: string; params: Record<string, number>; meshes?: Record<string, AttachedMesh> } =
    { source: raw.source, params };
  // Only written when there is something to write, so a design with no meshes
  // looks exactly as it did before this existed.
  if (attachedNames.length > 0) script.meshes = meshes;
  return { script };
}

/**
 * Check an imported mesh carried in a design.
 *
 * The payload is decoded here rather than only when it is built, because the
 * whole point of validation is that a file which will not work is rejected at
 * the door with a reason, not several steps later as a kernel error. Decoding a
 * few hundred thousand floats to check them is not cheap, but it happens once
 * per Open rather than once per keystroke.
 */
function readMesh(raw: unknown): { mesh: DesignMesh } | { problem: string } {
  if (!isPlainObject(raw)) return { problem: `"mesh" must be an object with a "payload".` };

  const extra = unknownKeys(raw, ["filename", "payload", "notes"]);
  if (extra.length) return { problem: `The mesh has unexpected fields: ${extra.join(", ")}.` };

  if (typeof raw.payload !== "string") return { problem: `The mesh's "payload" must be a string.` };
  if (raw.filename !== undefined && typeof raw.filename !== "string") {
    return { problem: `The mesh's "filename" must be a string.` };
  }
  if (raw.notes !== undefined && !Array.isArray(raw.notes)) {
    return { problem: `The mesh's "notes" must be an array of strings.` };
  }
  const notes = (raw.notes ?? []) as unknown[];
  if (notes.some((note) => typeof note !== "string")) {
    return { problem: `The mesh's "notes" must be an array of strings.` };
  }

  const decoded = decodeMesh(raw.payload);
  if (!decoded.ok) return { problem: decoded.problem };

  return {
    mesh: {
      filename: raw.filename ?? "an imported mesh",
      payload: raw.payload,
      notes: notes as string[],
    },
  };
}

/**
 * Check an unknown value really is a design this app can build, against the
 * live shape catalogue. Returns the design or the first thing wrong with it.
 *
 * A design holds **either** `items` or a `script`, never both and never
 * neither, and the message says so rather than complaining about whichever one
 * it happened to look for first.
 */
export function validateDesign(value: unknown, catalog: ShapeCatalogEntry[]): LoadResult {
  if (!isPlainObject(value)) return fail("A design must be a JSON object.");

  const extra = unknownKeys(value, ["version", "items", "script", "mesh"]);
  if (extra.length) return fail(`Unexpected fields at the top level: ${extra.join(", ")}.`);

  if (!("version" in value)) {
    return fail(`No "version" field. This app writes version ${DESIGN_VERSION}.`);
  }
  const version = value.version;
  if (typeof version !== "number" || version < OLDEST_READABLE_VERSION || version > DESIGN_VERSION) {
    return fail(
      `This design is version ${JSON.stringify(version)}; ` +
        `this app reads versions ${OLDEST_READABLE_VERSION} to ${DESIGN_VERSION}.`,
    );
  }

  const kinds = (["items", "script", "mesh"] as const).filter((key) => key in value);
  if (kinds.length > 1) {
    return fail(`A design is one of "items", a "script" or a "mesh" — this one has ${kinds.join(" and ")}.`);
  }
  if (kinds.length === 0) {
    return fail(`A design needs either "items", a "script" or a "mesh".`);
  }

  if (kinds[0] === "mesh") {
    // Imported meshes arrived in version 3, so a file claiming an earlier
    // version and carrying one is wrong about what it contains.
    if (version < DESIGN_VERSION) {
      return fail(
        `This design says version ${version}, but version ${version} has no imported meshes. ` +
          `A design with a mesh is version ${DESIGN_VERSION}.`,
      );
    }
    const result = readMesh(value.mesh);
    if ("problem" in result) return fail(`This design's mesh could not be read. ${result.problem}`);
    return { ok: true, design: { version: DESIGN_VERSION, mesh: result.mesh } };
  }

  if (kinds[0] === "script") {
    // Version 1 predates the script lane, so a file claiming both is either
    // hand-written or from somewhere else, and its version number is wrong
    // about what it contains.
    if (version < 2) {
      return fail(
        `This design says version ${version}, but version ${version} has no scripts. ` +
          "A design with a script is version 2 or later.",
      );
    }
    const result = readScript(value.script);
    if ("problem" in result) return fail(result.problem);
    return { ok: true, design: { version: DESIGN_VERSION, script: result.script } };
  }

  if (!Array.isArray(value.items)) return fail(`"items" must be an array.`);
  if (value.items.length === 0) return fail("A design needs at least one item.");

  const items: DesignItem[] = [];
  for (const [index, raw] of value.items.entries()) {
    const result = readItem(raw, `Item ${index + 1}`, catalog);
    if ("problem" in result) return fail(result.problem);
    items.push(result.item);
  }

  if (items[0].operation !== "add") {
    return fail("Item 1 is a Cut. The first item must be Add — there is nothing to cut from yet.");
  }

  /*
   * A version-1 file comes back as version 2.
   *
   * This is the upgrade D28 left room for, and it is as small as an upgrade can
   * be: nothing about an item changed meaning between the versions, so the only
   * difference is the number. Saving afterwards writes 2, which is correct —
   * the file now says what this app means by it.
   */
  return { ok: true, design: { version: DESIGN_VERSION, items } };
}

/** A design as the bytes that go in a file. Indented, because people read it. */
export function serialiseDesign(design: Design): string {
  return `${JSON.stringify(design, null, 2)}\n`;
}

/** Parse and validate in one step, distinguishing bad JSON from a bad design. */
export function parseDesign(text: string, catalog: ShapeCatalogEntry[]): LoadResult {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    // Deliberately says nothing about where the text came from: the same
    // function reads files and the autosave slot, and the caller adds context.
    return fail(`Not valid JSON: ${error instanceof Error ? error.message : error}`);
  }
  return validateDesign(value, catalog);
}

export type SaveResult = { ok: true } | { ok: false; problem: string };

/**
 * Write the autosave slot, and say whether it worked.
 *
 * A failure is not fatal — a full quota or a private window costs you the
 * convenience of autosave, not the ability to keep modelling — so this returns
 * rather than throwing. But it does not swallow it either: silently stopping
 * saving is how an afternoon's work disappears on the next refresh, and the one
 * moment the user could have acted on it is while they are still in the tab.
 * The caller shows the notice (D31, revising D30).
 */
export function autosave(design: Design, store: DesignStore): SaveResult {
  try {
    store.setItem(AUTOSAVE_KEY, serialiseDesign(design));
    return { ok: true };
  } catch (error) {
    // Name the usual suspect. Browsers raise QuotaExceededError both when
    // storage is genuinely full and when a private window refuses to persist
    // at all, which are the two cases worth telling apart in the message.
    const name = error instanceof Error ? error.name : "";
    const cause =
      name === "QuotaExceededError"
        ? "browser storage is full, or this window does not allow it"
        : `the browser refused (${name || error})`;
    return { ok: false, problem: `Your work is not being saved automatically: ${cause}.` };
  }
}

export type RestoreResult =
  | { status: "restored"; design: Design }
  | { status: "empty" }
  | { status: "unreadable"; problem: string };

/**
 * Read the autosave slot back.
 *
 * A damaged entry is reported, not deleted: the caller falls back to a default
 * design, and the bad text stays where it is until the next real edit replaces
 * it. Throwing it away would destroy the only copy of whatever was in there.
 */
export function restoreAutosave(catalog: ShapeCatalogEntry[], store: DesignStore): RestoreResult {
  let text: string | null;
  try {
    text = store.getItem(AUTOSAVE_KEY);
  } catch (error) {
    return { status: "unreadable", problem: `Could not read saved work: ${error}` };
  }
  if (text === null || text.trim() === "") return { status: "empty" };

  const result = parseDesign(text, catalog);
  if (!result.ok) return { status: "unreadable", problem: result.problem };
  return { status: "restored", design: result.design };
}
