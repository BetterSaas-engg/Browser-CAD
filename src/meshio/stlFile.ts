/**
 * Reading an STL.
 *
 * An STL is a bag of triangles with no shared vertices, no units, no
 * orientation and no structure: every triangle carries its own three corners,
 * so a cube arrives as 36 independent points with 8 distinct positions among
 * them. Welding that back together is `repair.ts`' job; this only gets the
 * numbers out.
 *
 * Both encodings, because both are common. Binary is what every tool writes;
 * ASCII is what you get out of older software and out of anything that
 * generated the file by hand.
 */
import { refuse } from "../refusal";

/** Triangle corners, three vertices each, in the file's own order. */
export interface TriangleSoup {
  /** Flat x, y, z — nine numbers per triangle, unshared. */
  positions: Float64Array;
  /** How the file was encoded, so the report can say. */
  encoding: "binary" | "ascii";
}

/**
 * Is this binary?
 *
 * The usual test — "does it start with the word solid" — is wrong, because
 * plenty of binary writers put "solid" in the 80-byte header that nobody reads.
 * The reliable test is arithmetic: a binary STL is exactly 84 bytes of preamble
 * plus 50 per triangle, and the count is in the header. If that equation holds,
 * it is binary, whatever the first five bytes say.
 */
function looksBinary(bytes: Uint8Array): boolean {
  if (bytes.length < 84) return false;
  const count = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(80, true);
  return bytes.length === 84 + count * 50;
}

function parseBinary(bytes: Uint8Array): TriangleSoup {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const count = view.getUint32(80, true);
  const positions = new Float64Array(count * 9);

  let at = 84;
  for (let t = 0; t < count; t++) {
    // The 12 bytes of stored face normal are skipped deliberately. They are
    // frequently wrong — zero, or disagreeing with the winding — and the normal
    // is recoverable from the corners, so there is nothing to gain by trusting
    // them. See the note on winding in repair.ts.
    at += 12;
    for (let corner = 0; corner < 3; corner++) {
      positions[t * 9 + corner * 3] = view.getFloat32(at, true);
      positions[t * 9 + corner * 3 + 1] = view.getFloat32(at + 4, true);
      positions[t * 9 + corner * 3 + 2] = view.getFloat32(at + 8, true);
      at += 12;
    }
    at += 2; // the attribute byte count, which nothing uses
  }

  return { positions, encoding: "binary" };
}

function parseAscii(bytes: Uint8Array): TriangleSoup {
  const text = new TextDecoder().decode(bytes);
  const numbers: number[] = [];

  /*
   * Only the `vertex` lines matter. `facet normal`, `outer loop`, `endloop`,
   * `endfacet`, `solid` and `endsolid` are all either ignorable or recoverable,
   * and tolerating a file that omits or misspells them is strictly better than
   * refusing it — an STL that is merely untidy still describes a part.
   */
  const vertex = /^\s*vertex\s+(\S+)\s+(\S+)\s+(\S+)/gim;
  for (const match of text.matchAll(vertex)) {
    for (let axis = 1; axis <= 3; axis++) {
      const value = Number(match[axis]);
      if (!Number.isFinite(value)) {
        refuse(
          `This STL has a corner that is not a number ("${match[axis]}"). The file is damaged.`,
        );
      }
      numbers.push(value);
    }
  }

  if (numbers.length % 9 !== 0) {
    refuse(
      `This STL ends mid-triangle: it has ${numbers.length / 3} corners, which is not a whole ` +
        "number of triangles. The file is truncated.",
    );
  }

  return { positions: new Float64Array(numbers), encoding: "ascii" };
}

/** Read an STL, whichever way it is encoded. */
export function parseStl(buffer: ArrayBuffer): TriangleSoup {
  const bytes = new Uint8Array(buffer);
  if (bytes.length === 0) refuse("This STL file is empty.");

  if (looksBinary(bytes)) {
    const soup = parseBinary(bytes);
    if (soup.positions.length === 0) refuse("This STL contains no triangles.");
    return soup;
  }

  /*
   * Not arithmetically binary, so it should be ASCII — but if it does not look
   * like ASCII either, say so rather than returning zero triangles. A truncated
   * binary file lands here, and "no triangles" would be a confusing way to
   * report it.
   */
  const soup = parseAscii(bytes);
  if (soup.positions.length === 0) {
    const header = new TextDecoder().decode(bytes.subarray(0, 5)).toLowerCase();
    if (header === "solid") refuse("This STL contains no triangles.");
    refuse(
      "This does not look like an STL file. A binary STL's length must match the triangle " +
        "count in its header, and this one's does not — it may be truncated, or it may be " +
        "something else entirely.",
    );
  }
  return soup;
}
