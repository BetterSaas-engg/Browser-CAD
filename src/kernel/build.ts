/**
 * Builds whatever the shape library describes, and tessellates it for display.
 * No worker, no DOM — so Vitest can drive it in plain Node once the caller has
 * handed replicad an OpenCascade instance via `setOC`.
 */
import { measureVolume } from "replicad";
import type { Shape3D } from "replicad";
import { shapeById } from "../shapes/shapeLibrary";
import type { ParamValues } from "../shapes/shapeLibrary";
import { isMeshDesign, isScriptDesign } from "../design";
import type { AttachedMesh, Design, DesignItem, ItemDesign, MeshDesign } from "../design";
import type { PartMesh } from "../mesh";
import type { SizeMm } from "../printer";
import { footprintOfVertices } from "../footprint";
import type { Footprint } from "../footprint";
import { refuse } from "../refusal";
import { runDesignScript } from "../script/run";
import { decodeMesh } from "../meshio/payload";
import { partMeshToManifold } from "../organic/meshing";
import type { DeclaredParam } from "../script/api";
import {
  bodyBounds,
  bodyDisplayMesh,
  bodyVolume,
  exactBody,
  meshBody,
  meshStatus,
  seatBody,
} from "../organic/body";
import type { Body } from "../organic/body";
import { assertShapeIsSound, findMeshProblem } from "./soundness";

/**
 * How finely to tessellate for display, as a fraction of the part's own size.
 *
 * **A fixed tolerance does not scale, and the shoe benchmark proved it.** The
 * old figure was a flat 0.01 mm, chosen for a 40 mm plate with a 5 mm hole,
 * where it costs nothing. On a 285 mm lofted sole it produced **222,000
 * triangles and took 3.5 seconds** — ten times longer than building the geometry
 * itself, which took 39 ms. Every keystroke paid it, and the browser then had to
 * upload and draw all of it.
 *
 * One four-thousandth of the longest dimension keeps the old behaviour for small
 * parts (a 40 mm part lands on the floor below) and gives a 285 mm part 0.071 mm
 * — about a fifth of a nozzle width, and invisible on screen at any zoom the
 * part fits in. This is the *display* mesh only; the STL is tessellated
 * separately and far more finely (D17), because those bytes are the part.
 */
const DISPLAY_TOLERANCE_FRACTION = 1 / 4000;

/** Never coarser than this, however small the part. */
const DISPLAY_TOLERANCE_FLOOR_MM = 0.01;

/**
 * The angular limit stays fixed.
 *
 * It is what keeps a small hole round — a 2 mm bore in a 300 mm part would be a
 * hexagon if only the chord tolerance had a say.
 */
const DISPLAY_ANGULAR_TOLERANCE = 0.1;

/** Tessellate a solid into the plain mesh format the viewport consumes. */
export function toPartMesh(shape: Shape3D): PartMesh {
  const [min, max] = shape.boundingBox.bounds;
  const longest = Math.max(max[0] - min[0], max[1] - min[1], max[2] - min[2]);
  const options = {
    tolerance: Math.max(DISPLAY_TOLERANCE_FLOOR_MM, longest * DISPLAY_TOLERANCE_FRACTION),
    angularTolerance: DISPLAY_ANGULAR_TOLERANCE,
  };

  const { vertices, triangles, normals } = shape.mesh(options);
  const { lines } = shape.meshEdges(options);
  return {
    vertices: new Float32Array(vertices),
    triangles: new Uint32Array(triangles),
    normals: new Float32Array(normals),
    edges: new Float32Array(lines),
  };
}

/** The bounding box size of a built part, in X, Y and Z, whichever kernel made it. */
function sizeOf(body: Body): SizeMm {
  const { min, max } = bodyBounds(body);
  return [max[0] - min[0], max[1] - min[1], max[2] - min[2]];
}

/** Everything the page needs from a shape. */
export interface PartData {
  volumeMm3: number;
  /**
   * How big it came out. Read off the exact solid, not the mesh: it is what a
   * caliper would find, and it is what decides whether the part fits the bed.
   */
  sizeMm: SizeMm;
  /**
   * The outline the part casts on the bed, as a convex hull.
   *
   * Carried back so the page can work out whether the part fits turned, which
   * its bounding box cannot answer: a shoe sole is narrow and rounded exactly
   * where a diagonal placement needs the room (D78).
   */
  footprint: Footprint;
  mesh: PartMesh;
  /** Parameters a script declared. Absent for a design built from items. */
  declared?: DeclaredParam[];
  /** Anything a script said with `note()`. Absent for a design built from items. */
  notes?: string[];
}

/**
 * Build a shape and derive both its volume and its display mesh. One function
 * rather than two so the solid is only constructed once — by far the expensive
 * step.
 */
export function buildShape(shapeId: string, params: ParamValues): PartData {
  const body = exactBody(shapeById(shapeId).build(params));
  const mesh = bodyDisplayMesh(body, toPartMesh);
  return {
    volumeMm3: bodyVolume(body),
    sizeMm: sizeOf(body),
    footprint: footprintOfVertices(mesh.vertices),
    mesh,
  };
}

/** Build one item from the library and put it where the design says. */
function placeItem(item: DesignItem, index: number): Shape3D {
  const shape = shapeById(item.shapeId).build(item.params);
  // Checked before it is combined with anything, so the message can name the
  // item that is wrong rather than the design that contains it. A boolean
  // against invalid geometry produces nonsense without complaining.
  assertShapeIsSound(shape, `Item ${index + 1} (${item.operation} ${item.shapeId})`);
  // Rotate about the origin first, then translate — so position means "where
  // the shape's own origin ends up", regardless of how it is turned.
  const rotated = item.rotationZ ? shape.rotate(item.rotationZ, [0, 0, 0], [0, 0, 1]) : shape;
  const { x, y, z } = item.position;
  return x || y || z ? rotated.translate([x, y, z]) : rotated;
}

/**
 * Build whichever kind of design this is.
 *
 * The two lanes meet here and nowhere else: a script and a list of items are
 * different ways of describing a part, and everything downstream — the
 * re-seating, the soundness checks, the mesh, the STL — is the same for both.
 */
export function buildDesignShape(design: Design): Body {
  if (isScriptDesign(design)) {
    return buildScriptShape(design.script.source, design.script.params, design.script.meshes).body;
  }
  if (isMeshDesign(design)) return buildImportedMesh(design);
  return buildItemsShape(design);
}

/**
 * Turn a carried mesh back into a body.
 *
 * There is no geometry to *build* here — the triangles are the part, and they
 * were repaired when the file was opened. The work is handing them to Manifold,
 * which is what makes the mesh a body the rest of the pipeline can measure,
 * seat, show and export like any other.
 *
 * Manifold is strict about what it will accept, and that is the point: it is
 * the last check that the repair actually produced something printable. A mesh
 * with holes in it gets through `repairSoup` with the holes reported, and
 * Manifold is where that stops being a warning.
 */
function buildImportedMesh(design: MeshDesign): Body {
  const decoded = decodeMesh(design.mesh.payload);
  if (!decoded.ok) {
    refuse(`${design.mesh.filename} could not be read back. ${decoded.problem}`);
  }

  const body = meshBody(partMeshToManifold(decoded.mesh));
  const problem = meshStatus(body);
  if (problem) {
    refuse(
      `${design.mesh.filename} is not a printable surface: ${problem}. ` +
        "The repair report in the sidebar says what is wrong with it.",
    );
  }
  return seatBody(body);
}

/** What a script run produced, beyond the geometry. */
export interface ScriptOutput {
  body: Body;
  declared: DeclaredParam[];
  notes: string[];
}

/**
 * Run a script and seat what it built, with the same checks an item design gets.
 *
 * A script is free to build its part wherever it likes in Z — it may well have
 * cut material off the underside — so it is re-seated on z = 0 exactly as a
 * combination of items is (D21), and checked for soundness the same way (D51).
 * Nothing about a script's geometry is taken on trust.
 */
export function buildScriptShape(
  source: string,
  params: Record<string, number>,
  meshes: Record<string, AttachedMesh> = {},
): ScriptOutput {
  const { body, declared, notes } = runDesignScript(source, params, decodeAttached(meshes));
  assertBodyIsSound(body, "This script");
  return { body: seatBody(body), declared, notes };
}

/**
 * Decode the meshes attached to a script, before it runs.
 *
 * Up front rather than lazily inside `importMesh`, so a damaged payload is
 * reported as a damaged payload rather than as a failure somewhere in the
 * middle of a script. The decode is a buffer walk — no parsing, no welding —
 * because the repair already happened when the file was attached.
 */
function decodeAttached(meshes: Record<string, AttachedMesh>): Record<string, PartMesh> {
  const decoded: Record<string, PartMesh> = {};
  for (const [name, attached] of Object.entries(meshes)) {
    const result = decodeMesh(attached.payload);
    if (!result.ok) {
      refuse(`The attached mesh "${name}" could not be read back. ${result.problem}`);
    }
    decoded[name] = result.mesh;
  }
  return decoded;
}

/**
 * Is this part sound, whichever kernel made it?
 *
 * The two kernels answer differently and both answers matter. OpenCascade's own
 * `BRepCheck_Analyzer` is the only thing that can see a self-intersecting face
 * (D51). Manifold, by contrast, cannot *produce* a non-manifold result — it
 * would have thrown — so for a mesh the question is only whether it reports an
 * error status and has triangles at all. The mesh check in `buildDesign` then
 * asks the slicer's question of both.
 */
function assertBodyIsSound(body: Body, where: string): void {
  if (body.kind === "exact") {
    assertShapeIsSound(body.shape, where);
    return;
  }
  const problem = meshStatus(body);
  if (problem) {
    refuse(
      `${where} did not build a sound mesh: ${problem}. ` +
        "It has not been shown or exported, because the result would not be printable.",
    );
  }
}

/**
 * Combine a design into a single solid.
 *
 * Items apply strictly in list order, each fused onto or subtracted from the
 * result so far, and the finished solid is dropped so its lowest point is on
 * z = 0 (D21).
 */
export function buildItemsShape(design: ItemDesign): Body {
  const items = design.items;
  if (items.length === 0) {
    refuse("The design is empty. Add a shape to start.");
  }
  if (items[0].operation !== "add") {
    refuse("The first item must be added, not cut — there is nothing to cut from yet.");
  }

  let result = placeItem(items[0], 0);
  for (let i = 1; i < items.length; i++) {
    const item = items[i];
    const piece = placeItem(item, i);
    result = item.operation === "add" ? result.fuse(piece) : result.cut(piece);

    // Check as we go rather than only at the end, so the message can name the
    // item that emptied the part. An empty result is a Compound whose
    // boundingBox throws, so this has to happen before anything measures it.
    if (measureVolume(result) <= 0) {
      refuse(
        `Item ${i + 1} (${item.operation} ${item.shapeId}) removed everything. ` +
          "Nothing is left to show.",
      );
    }
  }

  if (measureVolume(result) <= 0) {
    refuse("The design came out empty.");
  }

  // Re-seat on the bed. Items are positioned relative to each other; where the
  // combined result lands is not something the user should have to manage.
  const seated = seatBody(exactBody(result));

  // And once more on the finished part. Every item can be a sound solid and the
  // combination still not be — a boolean between two valid shapes can leave a
  // zero-thickness wall or a face that touches itself.
  assertBodyIsSound(seated, "This design");
  return seated;
}

/** A whole design, ready for the viewport. */
export function buildDesign(design: Design): PartData {
  let declared: DeclaredParam[] | undefined;
  let notes: string[] | undefined;
  let body: Body;

  if (isScriptDesign(design)) {
    const run = buildScriptShape(design.script.source, design.script.params, design.script.meshes);
    body = run.body;
    // Carried back so the sidebar can show the sliders the script asked for and
    // whatever it had to say. Only a script produces these.
    declared = run.declared;
    notes = run.notes;
  } else if (isMeshDesign(design)) {
    body = buildImportedMesh(design);
    // The repair report, which is what an imported mesh has to say for itself.
    notes = design.mesh.notes;
  } else {
    body = buildItemsShape(design);
  }

  const mesh = bodyDisplayMesh(body, toPartMesh);

  // The last check, on the actual triangles. Free here, because the mesh had to
  // be made anyway, and it is the only one that speaks for what a slicer will
  // see rather than for what the kernel believes.
  const problem = findMeshProblem(mesh);
  if (problem) {
    refuse(
      `This design built a solid, but its surface is not sound: ${problem}. ` +
        "It has not been shown or exported.",
    );
  }

  return {
    volumeMm3: bodyVolume(body),
    sizeMm: sizeOf(body),
    footprint: footprintOfVertices(mesh.vertices),
    mesh,
    declared,
    notes,
  };
}
