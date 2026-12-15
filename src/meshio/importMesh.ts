/**
 * Importing a mesh: work out what the file is, read it, repair it, report.
 *
 * The one entry point the app uses. Everything it can refuse, it refuses by
 * name — a file that half-imports is worse than one that does not, which is the
 * same rule the SVG importer follows.
 */
import { parseStl } from "./stlFile";
import { parseThreeMf } from "./threeMfFile";
import { repairIndexed, repairSoup } from "./repair";
import type { Repaired } from "./repair";
import { ZipError } from "./unzip";
import { refuse } from "../refusal";

/**
 * The largest mesh this will take, in triangles.
 *
 * Not arbitrary. Every triangle costs memory three times over — in the repaired
 * mesh, in the Manifold the kernel builds from it, and in the buffers the
 * viewport uploads — and the repair walks the surface twice more on top of
 * that. Half a million is far more detail than a printed part can hold (at
 * 0.4 mm it is a surface the size of a car) and is where a browser tab starts
 * to struggle rather than merely being slow.
 *
 * Refused with the number, so a file just over the line is obviously just over
 * the line rather than mysteriously unacceptable.
 */
export const MAX_IMPORT_TRIANGLES = 500_000;

export interface MeshImport extends Repaired {
  /** The file it came from, for the panel. */
  filename: string;
  /** What it turned out to be, which may not be what the extension claimed. */
  format: "stl" | "3mf";
}

/**
 * Put an imported mesh where the app puts everything else.
 *
 * Centred on the origin in X and Y, with its underside on z = 0. That is the
 * first of this app's stated conventions (`SCRIPT_CONVENTIONS`), and it is not
 * decoration: every shape the library and the script API produce obeys it, so
 * every example, every script and every instinct about `move(0, 0, …)` assumes
 * it.
 *
 * A file does not. An STL carries whatever coordinates its author happened to
 * use — the sample cube in this repo runs from 0 to 20 mm rather than ±10 — so
 * an import left where it was found makes `cut(cylinder(6, 60).move(0, 0, -20))`
 * drill a notch out of one *corner* instead of a hole through the middle. That
 * was not hypothetical: it is what the first version of this did, and the
 * hybrid-workflow test caught it by removing exactly a quarter of the material
 * it should have.
 *
 * The cost is that an exported mesh is not byte-identical in position to the
 * file it came from. For printing that is irrelevant — a slicer places the part
 * on the plate itself — and it is the same trade D21 already made for every
 * other design, which is re-seated on z = 0 whatever the user built.
 */
function centreOnOrigin(mesh: Repaired["mesh"]): Repaired["mesh"] {
  if (mesh.vertices.length === 0) return mesh;

  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let v = 0; v + 2 < mesh.vertices.length; v += 3) {
    if (mesh.vertices[v] < minX) minX = mesh.vertices[v];
    if (mesh.vertices[v] > maxX) maxX = mesh.vertices[v];
    if (mesh.vertices[v + 1] < minY) minY = mesh.vertices[v + 1];
    if (mesh.vertices[v + 1] > maxY) maxY = mesh.vertices[v + 1];
    if (mesh.vertices[v + 2] < minZ) minZ = mesh.vertices[v + 2];
  }

  const shiftX = -(minX + maxX) / 2;
  const shiftY = -(minY + maxY) / 2;
  const shiftZ = -minZ;
  if (shiftX === 0 && shiftY === 0 && shiftZ === 0) return mesh;

  const moved = new Float32Array(mesh.vertices.length);
  for (let v = 0; v + 2 < mesh.vertices.length; v += 3) {
    moved[v] = mesh.vertices[v] + shiftX;
    moved[v + 1] = mesh.vertices[v + 1] + shiftY;
    moved[v + 2] = mesh.vertices[v + 2] + shiftZ;
  }
  // Normals are directions, so a translation leaves them alone.
  return { ...mesh, vertices: moved };
}

/**
 * Does this look like a zip?
 *
 * Checked rather than trusted from the extension, because the extension is the
 * least reliable thing about a downloaded model — plenty of files called `.stl`
 * are 3MFs, and the other way round. "PK\x03\x04" is a zip's local file header,
 * so a 3MF always starts with it.
 */
function looksZipped(buffer: ArrayBuffer): boolean {
  const bytes = new Uint8Array(buffer, 0, Math.min(4, buffer.byteLength));
  return bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04;
}

export async function importMesh(filename: string, buffer: ArrayBuffer): Promise<MeshImport> {
  if (buffer.byteLength === 0) refuse(`${filename} is empty.`);

  if (looksZipped(buffer)) {
    let indexed;
    try {
      indexed = await parseThreeMf(buffer);
    } catch (error) {
      // A damaged archive is a refusal, not a crash: the file is the problem,
      // and the message already says what is wrong with it.
      if (error instanceof ZipError) refuse(`${filename} could not be opened. ${error.message}`);
      throw error;
    }
    guardSize(indexed.triangles.length / 3, filename);
    const repaired = repairIndexed(indexed.vertices, indexed.triangles);
    return { ...repaired, mesh: centreOnOrigin(repaired.mesh), filename, format: "3mf" };
  }

  const soup = parseStl(buffer);
  guardSize(soup.positions.length / 9, filename);
  const repaired = repairSoup(soup.positions);
  return { ...repaired, mesh: centreOnOrigin(repaired.mesh), filename, format: "stl" };
}

function guardSize(triangles: number, filename: string): void {
  if (triangles > MAX_IMPORT_TRIANGLES) {
    refuse(
      `${filename} has ${triangles.toLocaleString()} triangles, and this app imports at most ` +
        `${MAX_IMPORT_TRIANGLES.toLocaleString()}. That is already far more detail than a ` +
        "printed part can hold — reduce it in whatever wrote the file and import it again.",
    );
  }
}
