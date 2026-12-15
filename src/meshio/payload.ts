/**
 * Carrying an imported mesh inside a design document.
 *
 * A design is JSON — it goes in a file, in `localStorage`, and over
 * `postMessage` — and a mesh is a few hundred thousand floats. So it travels
 * base64-encoded: vertex count, triangle count, then the two typed arrays
 * exactly as they sit in memory.
 *
 * **Not compressed, on purpose.** `CompressionStream` is the obvious thing to
 * reach for and it is asynchronous, which would make `buildDesignShape` — a
 * synchronous function called from the worker, from the exporter and from a
 * dozen tests — asynchronous all the way down. The cost of not compressing is
 * that a large import makes a large design file, and a very large one will not
 * fit in `localStorage`; autosave already reports that and points at Save
 * (D30), so the failure is one the app knows how to describe.
 *
 * Little-endian throughout, which is what every machine this runs on uses and
 * what the format therefore fixes, so a design written on one is readable on
 * another.
 */
import type { PartMesh } from "../mesh";
import { smoothNormals } from "../organic/meshing";

/** Bytes before the arrays: two counts. */
const HEADER_BYTES = 8;

/** A mesh as base64, for storing in a design. */
export function encodeMesh(mesh: PartMesh): string {
  const vertexCount = mesh.vertices.length / 3;
  const triangleCount = mesh.triangles.length / 3;
  const bytes = new ArrayBuffer(
    HEADER_BYTES + mesh.vertices.length * 4 + mesh.triangles.length * 4,
  );
  const view = new DataView(bytes);
  view.setUint32(0, vertexCount, true);
  view.setUint32(4, triangleCount, true);

  // Written through DataView rather than by `set`, because a Float32Array view
  // onto an arbitrary byte offset requires that offset to be a multiple of 4 —
  // true here, but only by arithmetic that a later change to the header would
  // silently break.
  let at = HEADER_BYTES;
  for (let i = 0; i < mesh.vertices.length; i++, at += 4) view.setFloat32(at, mesh.vertices[i], true);
  for (let i = 0; i < mesh.triangles.length; i++, at += 4) view.setUint32(at, mesh.triangles[i], true);

  return base64Of(new Uint8Array(bytes));
}

/** What a payload can be wrong in. Returned, never thrown, so callers can report. */
export type DecodeResult = { ok: true; mesh: PartMesh } | { ok: false; problem: string };

/**
 * Read a mesh back out of a design.
 *
 * Every field is checked against the buffer's actual length before it is used.
 * The payload may have come from a file somebody edited, and a count that does
 * not match its data would otherwise read whatever happened to be next in
 * memory.
 */
export function decodeMesh(payload: string): DecodeResult {
  let bytes: Uint8Array;
  try {
    bytes = bytesOf(payload);
  } catch {
    return { ok: false, problem: "Its mesh is not valid base64." };
  }

  if (bytes.length < HEADER_BYTES) return { ok: false, problem: "Its mesh is too short to read." };
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const vertexCount = view.getUint32(0, true);
  const triangleCount = view.getUint32(4, true);

  const expected = HEADER_BYTES + vertexCount * 12 + triangleCount * 12;
  if (bytes.length !== expected) {
    return {
      ok: false,
      problem:
        `Its mesh says it has ${vertexCount.toLocaleString()} corners and ` +
        `${triangleCount.toLocaleString()} triangles, which needs ${expected.toLocaleString()} ` +
        `bytes, but it carries ${bytes.length.toLocaleString()}.`,
    };
  }
  if (triangleCount === 0) return { ok: false, problem: "Its mesh has no triangles." };

  const vertices = new Float32Array(vertexCount * 3);
  const triangles = new Uint32Array(triangleCount * 3);
  let at = HEADER_BYTES;
  for (let i = 0; i < vertices.length; i++, at += 4) vertices[i] = view.getFloat32(at, true);
  for (let i = 0; i < triangles.length; i++, at += 4) {
    const index = view.getUint32(at, true);
    if (index >= vertexCount) {
      return {
        ok: false,
        problem: `Its mesh has a triangle pointing at corner ${index}, but it only has ${vertexCount}.`,
      };
    }
    triangles[i] = index;
  }

  return {
    ok: true,
    // Normals are recomputed rather than stored: they are derivable from the
    // triangles, and half the payload.
    mesh: { vertices, triangles, normals: smoothNormals(vertices, triangles), edges: new Float32Array() },
  };
}

/**
 * Base64, without `btoa`.
 *
 * `btoa` takes a string of code points below 256, so using it means building a
 * megabyte-long string first and hoping no argument limit is hit — which
 * `String.fromCharCode(...bytes)` does hit, at a few hundred thousand
 * arguments. This walks the bytes instead.
 */
const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

function base64Of(bytes: Uint8Array): string {
  let out = "";
  let i = 0;
  for (; i + 2 < bytes.length; i += 3) {
    const triple = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2];
    out +=
      ALPHABET[(triple >> 18) & 63] +
      ALPHABET[(triple >> 12) & 63] +
      ALPHABET[(triple >> 6) & 63] +
      ALPHABET[triple & 63];
  }
  if (i < bytes.length) {
    const remaining = bytes.length - i;
    const triple = (bytes[i] << 16) | (remaining === 2 ? bytes[i + 1] << 8 : 0);
    out += ALPHABET[(triple >> 18) & 63] + ALPHABET[(triple >> 12) & 63];
    out += remaining === 2 ? ALPHABET[(triple >> 6) & 63] : "=";
    out += "=";
  }
  return out;
}

const REVERSE = (() => {
  const table = new Int8Array(128).fill(-1);
  for (let i = 0; i < ALPHABET.length; i++) table[ALPHABET.charCodeAt(i)] = i;
  return table;
})();

function bytesOf(text: string): Uint8Array {
  const clean = text.endsWith("==") ? text.slice(0, -2) : text.endsWith("=") ? text.slice(0, -1) : text;
  const bytes = new Uint8Array(Math.floor((clean.length * 3) / 4));
  let out = 0;
  let accumulator = 0;
  let bits = 0;
  for (let i = 0; i < clean.length; i++) {
    const code = clean.charCodeAt(i);
    const value = code < 128 ? REVERSE[code] : -1;
    if (value < 0) throw new Error("not base64");
    accumulator = (accumulator << 6) | value;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      bytes[out++] = (accumulator >> bits) & 0xff;
    }
  }
  return bytes.subarray(0, out);
}
