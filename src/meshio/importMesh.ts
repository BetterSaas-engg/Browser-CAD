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
    return { ...repairIndexed(indexed.vertices, indexed.triangles), filename, format: "3mf" };
  }

  const soup = parseStl(buffer);
  guardSize(soup.positions.length / 9, filename);
  return { ...repairSoup(soup.positions), filename, format: "stl" };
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
