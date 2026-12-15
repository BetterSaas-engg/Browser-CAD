/**
 * Carrying a mesh inside a design.
 *
 * The round trip has to be exact: these are the bytes a saved design holds, and
 * a corner that comes back slightly different is a part that comes back
 * slightly different. The other half is the damaged-payload cases — a design
 * file is text, and text gets edited, truncated and pasted badly.
 */
import { describe, expect, it } from "vitest";
import { decodeMesh, encodeMesh } from "./payload";
import type { PartMesh } from "../mesh";

const CUBE: PartMesh = {
  vertices: new Float32Array([
    0, 0, 0, 10, 0, 0, 10, 10, 0, 0, 10, 0, 0, 0, 10, 10, 0, 10, 10, 10, 10, 0, 10, 10,
  ]),
  triangles: new Uint32Array([
    0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 2, 3, 7, 2, 7, 6, 1, 2, 6, 1, 6, 5, 3, 0,
    4, 3, 4, 7,
  ]),
  normals: new Float32Array(24),
  edges: new Float32Array(),
};

describe("a mesh in a design", () => {
  it("comes back exactly as it went in", () => {
    const decoded = decodeMesh(encodeMesh(CUBE));
    expect(decoded.ok).toBe(true);
    if (!decoded.ok) return;
    expect([...decoded.mesh.vertices]).toEqual([...CUBE.vertices]);
    expect([...decoded.mesh.triangles]).toEqual([...CUBE.triangles]);
  });

  it("keeps float32 coordinates bit-exact", () => {
    /*
     * The payload stores float32 and the mesh is float32, so nothing should be
     * rounded on the way through. A value that cannot be written exactly in
     * decimal is the one that catches a payload that went via text.
     */
    const awkward = new Float32Array([1 / 3, Math.PI, -0.1, 1e-20, 1e20, 0, 0, 0, 0, 0, 0, 0]);
    const mesh: PartMesh = {
      vertices: awkward,
      triangles: new Uint32Array([0, 1, 2, 1, 2, 3]),
      normals: new Float32Array(12),
      edges: new Float32Array(),
    };
    const decoded = decodeMesh(encodeMesh(mesh));
    expect(decoded.ok).toBe(true);
    if (!decoded.ok) return;
    expect([...decoded.mesh.vertices]).toEqual([...awkward]);
  });

  it("recomputes normals rather than storing them", () => {
    // Half the payload, and they are derivable from the triangles. The cube
    // above carries zeros; what comes back must be real.
    const decoded = decodeMesh(encodeMesh(CUBE));
    expect(decoded.ok).toBe(true);
    if (!decoded.ok) return;
    expect(decoded.mesh.normals).toHaveLength(CUBE.vertices.length);
    let longest = 0;
    for (const value of decoded.mesh.normals) longest = Math.max(longest, Math.abs(value));
    expect(longest).toBeGreaterThan(0.1);
  });

  it("survives a mesh with many triangles", () => {
    // A hundred thousand, which is a realistic scan: the encoder must not rely
    // on spreading an array into a function call, which breaks a few hundred
    // thousand arguments in.
    const count = 100_000;
    const vertices = new Float32Array(count * 3);
    for (let i = 0; i < vertices.length; i++) vertices[i] = i % 997;
    const triangles = new Uint32Array(count * 3);
    for (let i = 0; i < triangles.length; i++) triangles[i] = i % count;

    const decoded = decodeMesh(
      encodeMesh({ vertices, triangles, normals: new Float32Array(), edges: new Float32Array() }),
    );
    expect(decoded.ok).toBe(true);
    if (!decoded.ok) return;
    expect(decoded.mesh.triangles).toHaveLength(triangles.length);
    expect(decoded.mesh.triangles[triangles.length - 1]).toBe(triangles[triangles.length - 1]);
  }, 60_000);
});

describe("a payload that cannot be trusted", () => {
  it("rejects text that is not base64", () => {
    const result = decodeMesh("this is not base64 at all ***");
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.problem).toMatch(/not valid base64/);
  });

  it("rejects a payload too short to hold its own header", () => {
    const result = decodeMesh("AAAA");
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.problem).toMatch(/too short/);
  });

  it("rejects a payload whose counts disagree with its length", () => {
    /*
     * The case that matters most: a truncated payload whose header still says
     * how much there should be. Without this check the decoder would read
     * whatever happened to follow in memory and hand back a plausible mesh.
     */
    const full = encodeMesh(CUBE);
    const result = decodeMesh(full.slice(0, full.length - 8));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.problem).toMatch(/which needs .* bytes, but it carries/);
  });

  it("rejects a payload with no triangles", () => {
    const result = decodeMesh(
      encodeMesh({
        vertices: new Float32Array([0, 0, 0]),
        triangles: new Uint32Array(),
        normals: new Float32Array(),
        edges: new Float32Array(),
      }),
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.problem).toMatch(/no triangles/);
  });

  it("rejects an index pointing past the end of the corners", () => {
    // Forged by hand: a header claiming one corner, and a triangle using three.
    const bytes = new ArrayBuffer(8 + 12 + 12);
    const view = new DataView(bytes);
    view.setUint32(0, 1, true); // one vertex
    view.setUint32(4, 1, true); // one triangle
    view.setUint32(8 + 12, 0, true);
    view.setUint32(8 + 16, 1, true); // out of range
    view.setUint32(8 + 20, 2, true);

    /*
     * Padded properly, with `=`. The first version of this helper left the
     * padding off, which made the payload decode to one byte more than it
     * should — and the length check caught *that* instead, which is the right
     * answer to the wrong question.
     */
    const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    const array = new Uint8Array(bytes);
    let base64 = "";
    let i = 0;
    for (; i + 2 < array.length; i += 3) {
      const triple = (array[i] << 16) | (array[i + 1] << 8) | array[i + 2];
      base64 +=
        alphabet[(triple >> 18) & 63] +
        alphabet[(triple >> 12) & 63] +
        alphabet[(triple >> 6) & 63] +
        alphabet[triple & 63];
    }
    if (i < array.length) {
      const remaining = array.length - i;
      const triple = (array[i] << 16) | (remaining === 2 ? array[i + 1] << 8 : 0);
      base64 += alphabet[(triple >> 18) & 63] + alphabet[(triple >> 12) & 63];
      base64 += remaining === 2 ? `${alphabet[(triple >> 6) & 63]}=` : "==";
    }

    const result = decodeMesh(base64);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.problem).toMatch(/pointing at corner 1, but it only has 1/);
  });
});
