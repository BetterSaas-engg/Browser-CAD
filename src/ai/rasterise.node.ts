/**
 * Rendering a part to PNGs without a browser.
 *
 * `ui/snapshot.ts` does this with three.js, in the page, which is right for the
 * app — the canvas and the WebGL context are already there. Node has neither,
 * and the look-at-it round (D88) is exactly the sort of thing that should be
 * measurable outside a browser: comparing how a prompt behaves before and after
 * a change means running the whole loop, pictures included.
 *
 * So this is a small software rasteriser: orthographic projection, a depth
 * buffer, flat Lambert shading, and a minimal PNG encoder on top of Node's own
 * zlib. It is not pretty and does not need to be — the question it serves is
 * "does this read as a cat", and a grey clay render answers that.
 *
 * `.node.ts`, so the app's tsconfig excludes it and nothing in the page can
 * import it by accident (D40's convention).
 */
import { deflateSync } from "node:zlib";
import type { PartMesh } from "../mesh";

const SIZE = 320;

/** The same three angles the browser takes, as directions to look from. */
const VIEWS: { name: string; from: [number, number, number] }[] = [
  { name: "front", from: [1, 0, 0] },
  { name: "side", from: [0, -1, 0] },
  { name: "three-quarter", from: [0.85, -0.85, 0.6] },
];

export interface Rendered {
  name: string;
  base64: string;
}

type Vec = [number, number, number];

const subtract = (a: Vec, b: Vec): Vec => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: Vec, b: Vec): Vec => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const dot = (a: Vec, b: Vec): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

function normalise(v: Vec): Vec {
  const length = Math.hypot(...v) || 1;
  return [v[0] / length, v[1] / length, v[2] / length];
}

/** Render one view: project, depth-test, shade. */
function renderOne(mesh: PartMesh, from: Vec, centre: Vec, radius: number): Buffer {
  // A camera basis looking at the centre from `from`, with Z up.
  const forward = normalise(from);
  const worldUp: Vec = Math.abs(forward[2]) > 0.95 ? [0, 1, 0] : [0, 0, 1];
  const right = normalise(cross(worldUp, forward));
  const up = cross(forward, right);

  const scale = SIZE / (2.3 * radius);
  const pixels = new Uint8Array(SIZE * SIZE * 3).fill(0xf2);
  const depth = new Float32Array(SIZE * SIZE).fill(-Infinity);

  // One key light, from over the viewer's shoulder.
  const light = normalise([forward[0] + right[0] * 0.5 + up[0] * 0.7, forward[1] + right[1] * 0.5 + up[1] * 0.7, forward[2] + right[2] * 0.5 + up[2] * 0.7]);

  const project = (v: Vec): [number, number, number] => {
    const d = subtract(v, centre);
    return [SIZE / 2 + dot(d, right) * scale, SIZE / 2 - dot(d, up) * scale, dot(d, forward)];
  };

  for (let t = 0; t < mesh.triangles.length; t += 3) {
    const corners = [0, 1, 2].map((k) => {
      const v = mesh.triangles[t + k] * 3;
      return [mesh.vertices[v], mesh.vertices[v + 1], mesh.vertices[v + 2]] as Vec;
    });

    const normal = normalise(cross(subtract(corners[1], corners[0]), subtract(corners[2], corners[0])));
    // Facing away from the camera: the depth buffer would sort it out anyway,
    // but skipping it halves the work.
    if (dot(normal, forward) >= 0) continue;

    const shade = Math.max(0.15, Math.min(1, -dot(normal, light) * 0.85 + 0.3));
    const grey = Math.round(shade * 215);

    const p = corners.map(project);
    const minX = Math.max(0, Math.floor(Math.min(p[0][0], p[1][0], p[2][0])));
    const maxX = Math.min(SIZE - 1, Math.ceil(Math.max(p[0][0], p[1][0], p[2][0])));
    const minY = Math.max(0, Math.floor(Math.min(p[0][1], p[1][1], p[2][1])));
    const maxY = Math.min(SIZE - 1, Math.ceil(Math.max(p[0][1], p[1][1], p[2][1])));

    // Edge functions, for the inside test and the barycentric depth.
    const area =
      (p[1][0] - p[0][0]) * (p[2][1] - p[0][1]) - (p[1][1] - p[0][1]) * (p[2][0] - p[0][0]);
    if (area === 0) continue;

    for (let y = minY; y <= maxY; y++) {
      for (let x = minX; x <= maxX; x++) {
        const px = x + 0.5;
        const py = y + 0.5;
        const w0 = ((p[1][0] - px) * (p[2][1] - py) - (p[1][1] - py) * (p[2][0] - px)) / area;
        const w1 = ((p[2][0] - px) * (p[0][1] - py) - (p[2][1] - py) * (p[0][0] - px)) / area;
        const w2 = 1 - w0 - w1;
        if (w0 < 0 || w1 < 0 || w2 < 0) continue;

        const z = w0 * p[0][2] + w1 * p[1][2] + w2 * p[2][2];
        const at = y * SIZE + x;
        // Looking down +forward, so nearer means a *smaller* dot product.
        if (-z <= depth[at]) continue;
        depth[at] = -z;
        pixels[at * 3] = grey;
        pixels[at * 3 + 1] = grey;
        pixels[at * 3 + 2] = grey;
      }
    }
  }

  return encodePng(pixels);
}

/** Render the standard views of a mesh. */
export function rasterise(mesh: PartMesh): Rendered[] {
  if (mesh.triangles.length === 0) return [];

  let min: Vec = [Infinity, Infinity, Infinity];
  let max: Vec = [-Infinity, -Infinity, -Infinity];
  for (let v = 0; v + 2 < mesh.vertices.length; v += 3) {
    for (let axis = 0; axis < 3; axis++) {
      min[axis] = Math.min(min[axis], mesh.vertices[v + axis]);
      max[axis] = Math.max(max[axis], mesh.vertices[v + axis]);
    }
  }
  const centre: Vec = [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2];
  const radius = Math.max(...subtract(max, min)) / 2 || 1;

  return VIEWS.map((view) => ({
    name: view.name,
    base64: renderOne(mesh, view.from, centre, radius).toString("base64"),
  }));
}

/* ------------------------------------------------------------------ *
 * A minimal PNG encoder
 *
 * Four chunks, 8-bit RGB, no interlacing, one filter byte per row set to zero.
 * Node's zlib produces the deflate stream IDAT wants, so what is left is the
 * chunk framing and a CRC.
 * ------------------------------------------------------------------ */

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Buffer): number {
  let c = 0xffffffff;
  for (const byte of bytes) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Buffer): Buffer {
  const head = Buffer.alloc(4);
  head.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const tail = Buffer.alloc(4);
  tail.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([head, body, tail]);
}

function encodePng(rgb: Uint8Array): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(SIZE, 0);
  header.writeUInt32BE(SIZE, 4);
  header[8] = 8; // bit depth
  header[9] = 2; // colour type: truecolour
  // 10, 11, 12 stay zero: deflate, adaptive filtering, no interlace.

  // One zero filter byte in front of each row.
  const raw = Buffer.alloc(SIZE * (SIZE * 3 + 1));
  for (let y = 0; y < SIZE; y++) {
    raw[y * (SIZE * 3 + 1)] = 0;
    Buffer.from(rgb.buffer, y * SIZE * 3, SIZE * 3).copy(raw, y * (SIZE * 3 + 1) + 1);
  }

  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}
