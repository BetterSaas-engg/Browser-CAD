/**
 * Running a design script.
 *
 * Three steps and no cleverness: check the source, compile it, call it. What
 * comes back has to be one of our solids or it is refused — a script that
 * forgets its `return` is the single most likely mistake, so it gets a message
 * that says exactly that rather than "cannot read properties of undefined".
 *
 * Errors from inside a script are **refusals**, not failures: whether it was
 * written by hand or by Claude, a `TypeError` in it is the script's fault and
 * the person reading the screen is the one who can fix it. They carry the line
 * number where one can be worked out, because an error in code without a line
 * number is a worse message than no error at all.
 */
import { refuse } from "../refusal";
import { Solid, bodyOf, createScriptApi, isSolid, scriptApiNames } from "./api";
import type { Body } from "../organic/body";
import type { DeclaredParam, ScriptContext } from "./api";
import type { PartMesh } from "../mesh";
import { SHADOWED, checkSource, compileScript } from "./sandbox";

export interface ScriptResult {
  /** What was built, exact or mesh — the script does not say which (D85). */
  body: Body;
  /** Parameters the script declared, in the order it declared them. */
  declared: DeclaredParam[];
  /** Anything the script said with `note()`. */
  notes: string[];
}

/**
 * How many lines `new Function` puts before the body.
 *
 * It wraps the source as `function anonymous(a,b,c\n) {\n<body>\n}`, so the
 * body starts on line 3, and our own `"use strict";` takes the first line of it.
 * A script's line 1 therefore reports as line 4. Pinned by a test, because this
 * is engine behaviour rather than anything specified.
 */
const LINE_OFFSET = 3;

/** The line of the script an error came from, if the stack gives one away. */
export function scriptLine(error: unknown): number | null {
  if (!(error instanceof Error) || typeof error.stack !== "string") return null;
  // Both V8 and SpiderMonkey name the frame `<anonymous>` and follow it with
  // `:line:column`.
  const match = /<anonymous>:(\d+):\d+/.exec(error.stack);
  if (!match) return null;
  const line = Number(match[1]) - LINE_OFFSET;
  return line >= 1 ? line : null;
}

/** A script's own error, phrased for whoever has to fix the script. */
function refuseFromScript(error: unknown, context: string): never {
  const message = error instanceof Error ? error.message : String(error);
  const line = scriptLine(error);
  refuse(`${context}${line === null ? "" : ` on line ${line}`}: ${message}`);
}

/**
 * Run a script and return what it built.
 *
 * `values` are the parameter values the user has set; the script declares the
 * rest. `meshes` are whatever has been attached to the design, decoded, for
 * `importMesh` to pick up — handed in rather than fetched, because the sandbox
 * has no I/O. Nothing here touches the design: the caller decides what to store.
 */
export function runDesignScript(
  source: string,
  values: Record<string, number> = {},
  meshes: Record<string, PartMesh> = {},
): ScriptResult {
  const problem = checkSource(source);
  if (problem) refuse(problem);

  const context: ScriptContext = { values, declared: [], notes: [], meshes };
  const names = scriptApiNames();
  const api = createScriptApi(context);

  let run: (...args: unknown[]) => unknown;
  try {
    run = compileScript(source, names);
  } catch (error) {
    // A syntax error has a line number in its message on V8 but not in a form
    // worth parsing, so the engine's own words go through unchanged.
    refuseFromScript(error, "The script could not be read");
  }

  let returned: unknown;
  try {
    returned = run(...names.map((name) => api[name]), ...SHADOWED.map(() => undefined));
  } catch (error) {
    // A refusal from inside the API — a fillet that would not take, a selector
    // that matched nothing — is already written for the user and already says
    // which operation failed. Passing it through a second wrapper would bury it.
    if (error instanceof Error && error.name === "DesignRefusal") throw error;
    refuseFromScript(error, "The script failed");
  }

  if (returned === undefined) {
    refuse(
      "The script did not return anything. End it with `return` and the solid you built, " +
        "for example `return part;`.",
    );
  }
  if (!isSolid(returned)) {
    refuse(
      `The script returned ${describeReturn(returned)} rather than a solid. ` +
        "Extrude or revolve a sketch, or start from box, cylinder, sphere, cone or loft.",
    );
  }

  return { body: bodyOf(returned), declared: context.declared, notes: context.notes };
}

/** What a script returned, in words, so the message can name it. */
function describeReturn(value: unknown): string {
  if (value === null) return "null";
  if (typeof value === "number") return `the number ${value}`;
  if (typeof value === "string") return "a piece of text";
  if (Array.isArray(value)) return "an array";
  if (value instanceof Solid) return "a solid from another run";
  // The one genuinely common case: a sketch that was never extruded.
  if (typeof value === "object" && value.constructor?.name === "Sketch") {
    return "a sketch — call .extrude(height) or .revolve() on it";
  }
  return `a ${typeof value}`;
}
