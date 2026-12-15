/**
 * Reading a screenshot, so a browser test can say what is on screen.
 *
 * "The status line reported 64,000 mm³" proves the kernel built something. It
 * does not prove a single triangle reached the screen — `showPart` could throw,
 * the mesh could arrive with no indices, the material could fail to compile,
 * and the status line would read exactly the same. That gap is the one the mesh
 * kernel has never been watched through: a blended part has no edge lines, so
 * the wireframe that makes an exact solid obviously present is not there to
 * reassure anyone.
 *
 * So: decode the PNG Playwright hands back and count the part's own pixels. The
 * viewport's palette makes that easy and unambiguous (`viewport.ts`):
 *
 *   - background  #1e2228  — very dark, neutral
 *   - grid lines  #30373f and #4a5560 — dark, neutral
 *   - axes        pure red, green, blue — saturated
 *   - the part    #b4b8bd under two lights — light, neutral
 *
 * Nothing but the part is both light and grey, so "light and grey" is a test.
 */
import { inflateSync } from "node:zlib";

export interface Image {
  width: number;
  height: number;
  /** Four bytes per pixel, RGBA, row-major from the top. */
  rgba: Uint8Array;
}

/**
 * Decode a non-interlaced 8-bit PNG.
 *
 * Only what Chromium's screenshots actually are: colour type 6 (RGBA) or 2
 * (RGB), bit depth 8, no interlacing. Anything else throws rather than being
 * silently misread — a decoder that guesses would make every assertion built on
 * it meaningless.
 */
export function decodePng(bytes: Buffer): Image {
  const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  for (const [index, byte] of signature.entries()) {
    if (bytes[index] !== byte) throw new Error("not a PNG");
  }

  let width = 0;
  let height = 0;
  let channels = 0;
  const deflated: Buffer[] = [];

  // Chunks: length, type, data, CRC. The CRC is not checked — these bytes came
  // from the browser over a pipe, not off a network.
  for (let at = 8; at + 8 <= bytes.length; ) {
    const length = bytes.readUInt32BE(at);
    const type = bytes.subarray(at + 4, at + 8).toString("ascii");
    const data = bytes.subarray(at + 8, at + 8 + length);
    at += 12 + length;

    if (type === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      const depth = data[8];
      const colourType = data[9];
      const interlace = data[12];
      if (depth !== 8) throw new Error(`unsupported PNG bit depth ${depth}`);
      if (interlace !== 0) throw new Error("interlaced PNGs are not supported");
      if (colourType === 6) channels = 4;
      else if (colourType === 2) channels = 3;
      else throw new Error(`unsupported PNG colour type ${colourType}`);
    } else if (type === "IDAT") {
      // Several IDATs are one deflate stream split across chunks, so they are
      // joined before inflating rather than inflated one at a time.
      deflated.push(Buffer.from(data));
    } else if (type === "IEND") {
      break;
    }
  }

  if (width === 0 || height === 0) throw new Error("PNG had no IHDR");
  const raw = inflateSync(Buffer.concat(deflated));

  const stride = width * channels;
  const rgba = new Uint8Array(width * height * 4);
  // The previous row, already unfiltered — what the Up/Average/Paeth filters
  // refer back to. Zeroed for the first row, as the spec requires.
  let previous = new Uint8Array(stride);
  let current = new Uint8Array(stride);

  for (let y = 0; y < height; y++) {
    const rowStart = y * (stride + 1);
    const filter = raw[rowStart];
    const row = raw.subarray(rowStart + 1, rowStart + 1 + stride);

    for (let x = 0; x < stride; x++) {
      // `a` is the byte of the pixel to the left, `b` above, `c` above-left.
      const a = x >= channels ? current[x - channels] : 0;
      const b = previous[x];
      const c = x >= channels ? previous[x - channels] : 0;
      let value: number;
      switch (filter) {
        case 0:
          value = row[x];
          break;
        case 1:
          value = row[x] + a;
          break;
        case 2:
          value = row[x] + b;
          break;
        case 3:
          value = row[x] + ((a + b) >> 1);
          break;
        case 4:
          value = row[x] + paeth(a, b, c);
          break;
        default:
          throw new Error(`unknown PNG filter ${filter} on row ${y}`);
      }
      current[x] = value & 0xff;
    }

    for (let x = 0; x < width; x++) {
      const from = x * channels;
      const to = (y * width + x) * 4;
      rgba[to] = current[from];
      rgba[to + 1] = current[from + 1];
      rgba[to + 2] = current[from + 2];
      rgba[to + 3] = channels === 4 ? current[from + 3] : 0xff;
    }

    // Swap rather than allocate: a 1,200 x 800 screenshot is 800 rows.
    const spare = previous;
    previous = current;
    current = spare;
  }

  return { width, height, rgba };
}

/** The PNG predictor: whichever of a, b, c the gradient a + b − c is nearest. */
function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  return pb <= pc ? b : c;
}

/**
 * The fraction of pixels that look like the part: light and neutral.
 *
 * Light, because the background and both grid colours are far darker than the
 * part's darkest shaded face. Neutral, because the axis helpers are fully
 * saturated and the part never is — under white light a grey material stays
 * grey. The thresholds sit in the wide gap between #4a5560 (the brightest grid
 * line, 0x60 at most) and the part's lit surface, so neither antialiasing nor
 * the exact camera angle moves the answer.
 */
export function clayFraction(image: Image): number {
  let clay = 0;
  for (let at = 0; at < image.rgba.length; at += 4) {
    const r = image.rgba[at];
    const g = image.rgba[at + 1];
    const b = image.rgba[at + 2];
    const min = Math.min(r, g, b);
    const max = Math.max(r, g, b);
    if (min >= 0x78 && max - min <= 0x18) clay++;
  }
  return clay / (image.width * image.height);
}
