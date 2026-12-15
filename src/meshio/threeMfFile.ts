/**
 * Reading a 3MF.
 *
 * Unzip the package, find the model part, and pull the vertices and triangles
 * out of its XML. `txml` does the parsing — pure JavaScript, already here for
 * the SVG importer, and it never executes anything it reads (D43).
 *
 * What this deliberately does *not* read: materials, colours, textures, slicer
 * settings, and the production and beam-lattice extensions. None of them have
 * anywhere to go in this app, and a reader is required to ignore what it does
 * not understand rather than refuse the file.
 *
 * What it does not handle and says so: several objects, and components placed
 * with a transform. Both are perfectly legal 3MF and both mean "this file is
 * more than one part", which is a question about assemblies rather than about
 * importing a mesh.
 */
import { parse as parseXml } from "txml";
import type { TNode } from "txml";
import { unzip } from "./unzip";
import { refuse } from "../refusal";

/** An indexed mesh, as the file stored it. */
export interface IndexedMesh {
  /** Flat x, y, z. */
  vertices: Float64Array;
  triangles: Uint32Array;
}

/** Elements only — txml also yields text, comments and processing instructions. */
function elements(node: TNode): TNode[] {
  return (node.children ?? []).filter(
    (child): child is TNode =>
      typeof child === "object" && child !== null && typeof (child as TNode).tagName === "string",
  );
}

/** Find the first descendant with this tag name, ignoring any namespace prefix. */
function find(node: TNode, tag: string): TNode | null {
  for (const child of elements(node)) {
    const name = child.tagName.includes(":") ? child.tagName.split(":").pop()! : child.tagName;
    if (name === tag) return child;
    const nested = find(child, tag);
    if (nested) return nested;
  }
  return null;
}

/** Find every descendant with this tag name. */
function findAll(node: TNode, tag: string, into: TNode[] = []): TNode[] {
  for (const child of elements(node)) {
    const name = child.tagName.includes(":") ? child.tagName.split(":").pop()! : child.tagName;
    if (name === tag) into.push(child);
    findAll(child, tag, into);
  }
  return into;
}

/**
 * How a declared unit converts to millimetres.
 *
 * The one field that makes 3MF worth preferring to STL, so it is honoured
 * rather than assumed. A micron-unit file read as millimetres comes out a
 * thousand times too big, and the only clue would be a part that will not fit
 * on any bed ever made.
 */
const TO_MM: Record<string, number> = {
  micron: 0.001,
  millimeter: 1,
  centimeter: 10,
  inch: 25.4,
  foot: 304.8,
  meter: 1000,
};

function attribute(node: TNode, name: string): string | undefined {
  const value = (node.attributes as Record<string, string | undefined>)[name];
  return typeof value === "string" ? value : undefined;
}

function coordinate(node: TNode, name: string, where: string): number {
  const raw = attribute(node, name);
  const value = Number(raw);
  if (raw === undefined || !Number.isFinite(value)) {
    refuse(`This 3MF has a ${where} with no usable ${name} ("${raw ?? "missing"}").`);
  }
  return value;
}

export async function parseThreeMf(buffer: ArrayBuffer): Promise<IndexedMesh> {
  const entries = await unzip(buffer);

  /*
   * The model part is named by the package's root relationship. Reading
   * `_rels/.rels` properly would be the correct way round; in practice every
   * writer puts it at `3D/3dmodel.model`, and the fallback below — any entry
   * ending in `.model` — covers the ones that do not. Parsing the relationship
   * graph to find a part that is always in the same place is ceremony.
   */
  const model =
    entries.find((entry) => entry.path === "3D/3dmodel.model") ??
    entries.find((entry) => entry.path.toLowerCase().endsWith(".model"));

  if (!model) {
    refuse(
      "This 3MF contains no model. The archive opened, but there is no .model part in it — " +
        `it holds ${entries.length} file${entries.length === 1 ? "" : "s"}, none of them geometry.`,
    );
  }

  /*
   * The first real element, not the first node.
   *
   * txml surfaces the `<?xml ... ?>` declaration and any doctype as nodes of
   * their own, so the document element is rarely the first thing in the list —
   * taking it blind finds the declaration, which has no children, and every
   * model then looks empty. The SVG importer skips them the same way.
   */
  const roots = parseXml(new TextDecoder().decode(model.data));
  const root = roots.find(
    (node): node is TNode =>
      typeof node === "object" &&
      node !== null &&
      typeof (node as TNode).tagName === "string" &&
      !(node as TNode).tagName.startsWith("?") &&
      !(node as TNode).tagName.startsWith("!"),
  );
  if (!root) refuse("This 3MF's model part is not XML that could be read.");

  const unit = attribute(root, "unit") ?? "millimeter";
  const scale = TO_MM[unit];
  if (scale === undefined) {
    refuse(
      `This 3MF declares its unit as "${unit}", which is not one 3MF allows ` +
        `(${Object.keys(TO_MM).join(", ")}).`,
    );
  }

  const objects = findAll(root, "object");
  if (objects.length === 0) refuse("This 3MF declares no objects.");

  /*
   * One mesh object, or nothing doing.
   *
   * A file with several objects, or one assembled from components, is an
   * assembly — and importing "the first one" would silently throw away the
   * rest, which is precisely the kind of quiet partial result that is worse
   * than a refusal.
   */
  const meshes = objects.filter((object) => find(object, "mesh") !== null);
  if (meshes.length === 0) {
    const components = objects.some((object) => find(object, "components") !== null);
    refuse(
      components
        ? "This 3MF is an assembly: its objects are built from components placed with " +
            "transforms, rather than being meshes in their own right. This app imports a " +
            "single mesh."
        : "This 3MF has objects but none of them contains a mesh.",
    );
  }
  if (meshes.length > 1) {
    refuse(
      `This 3MF contains ${meshes.length} separate objects. This app imports one mesh at a ` +
        "time — split them in whatever wrote the file, and import them one by one.",
    );
  }

  const mesh = find(meshes[0], "mesh")!;
  const vertexNodes = findAll(find(mesh, "vertices") ?? mesh, "vertex");
  const triangleNodes = findAll(find(mesh, "triangles") ?? mesh, "triangle");

  if (vertexNodes.length === 0) refuse("This 3MF's mesh has no vertices.");
  if (triangleNodes.length === 0) refuse("This 3MF's mesh has no triangles.");

  const vertices = new Float64Array(vertexNodes.length * 3);
  for (const [index, node] of vertexNodes.entries()) {
    vertices[index * 3] = coordinate(node, "x", "vertex") * scale;
    vertices[index * 3 + 1] = coordinate(node, "y", "vertex") * scale;
    vertices[index * 3 + 2] = coordinate(node, "z", "vertex") * scale;
  }

  const triangles = new Uint32Array(triangleNodes.length * 3);
  for (const [index, node] of triangleNodes.entries()) {
    for (const [corner, name] of (["v1", "v2", "v3"] as const).entries()) {
      const value = coordinate(node, name, "triangle");
      // An index past the end of the vertex list is the failure that matters in
      // an indexed format: it is not recoverable, and everything downstream
      // would read whatever happened to be in memory.
      if (!Number.isInteger(value) || value < 0 || value >= vertexNodes.length) {
        refuse(
          `This 3MF has a triangle pointing at vertex ${value}, but the file only has ` +
            `${vertexNodes.length}. It is damaged.`,
        );
      }
      triangles[index * 3 + corner] = value;
    }
  }

  return { vertices, triangles };
}
