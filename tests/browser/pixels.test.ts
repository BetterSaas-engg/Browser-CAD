/**
 * The screenshot decoder, under Vitest.
 *
 * It is the thing the browser tests' most interesting assertion rests on — "the
 * part is on screen" is only as true as this is correct. A decoder that
 * mishandled a filter would not fail loudly; it would produce plausible noise,
 * and `clayFraction` would quietly answer with nonsense. So each of the five
 * PNG row filters is round-tripped here against bytes built by hand.
 */
import { describe, expect, it } from "vitest";
import { deflateSync } from "node:zlib";
import { clayFraction, decodePng } from "./pixels";

const SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function chunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  let c = 0xffffffff;
  for (const byte of body) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE((c ^ 0xffffffff) >>> 0, 0);
  return Buffer.concat([length, body, crc]);
}

/**
 * Encode an RGBA image, applying one filter type to every row.
 *
 * Deliberately the naive encoder: it computes what the filter says, so decoding
 * it has to undo exactly that. Real encoders pick a filter per row, which the
 * decoder handles too — `mixed` below covers that.
 */
function encode(width: number, height: number, rgba: Uint8Array, filterOf: (y: number) => number): Buffer {
  const stride = width * 4;
  const raw = Buffer.alloc(height * (stride + 1));
  for (let y = 0; y < height; y++) {
    const filter = filterOf(y);
    raw[y * (stride + 1)] = filter;
    for (let x = 0; x < stride; x++) {
      const value = rgba[y * stride + x];
      const a = x >= 4 ? rgba[y * stride + x - 4] : 0;
      const b = y > 0 ? rgba[(y - 1) * stride + x] : 0;
      const c = x >= 4 && y > 0 ? rgba[(y - 1) * stride + x - 4] : 0;
      let encoded: number;
      switch (filter) {
        case 0: encoded = value; break;
        case 1: encoded = value - a; break;
        case 2: encoded = value - b; break;
        case 3: encoded = value - ((a + b) >> 1); break;
        case 4: {
          const p = a + b - c;
          const pa = Math.abs(p - a);
          const pb = Math.abs(p - b);
          const pc = Math.abs(p - c);
          const predictor = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
          encoded = value - predictor;
          break;
        }
        default: throw new Error(`no such filter ${filter}`);
      }
      raw[y * (stride + 1) + 1 + x] = encoded & 0xff;
    }
  }

  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; // bit depth
  header[9] = 6; // RGBA
  return Buffer.concat([
    Buffer.from(SIGNATURE),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/** A small image with gradients in every direction, so no filter is trivial. */
function sampleImage(width: number, height: number): Uint8Array {
  const rgba = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const at = (y * width + x) * 4;
      rgba[at] = (x * 7 + y * 3) & 0xff;
      rgba[at + 1] = (x * 11 + 40) & 0xff;
      rgba[at + 2] = (y * 13 + 90) & 0xff;
      rgba[at + 3] = 0xff;
    }
  }
  return rgba;
}

describe("decoding a screenshot", () => {
  const WIDTH = 9;
  const HEIGHT = 7;
  const original = sampleImage(WIDTH, HEIGHT);

  for (const [name, filter] of [
    ["none", 0],
    ["sub", 1],
    ["up", 2],
    ["average", 3],
    ["paeth", 4],
  ] as const) {
    it(`reads back a ${name}-filtered image exactly`, () => {
      const image = decodePng(encode(WIDTH, HEIGHT, original, () => filter));
      expect(image.width).toBe(WIDTH);
      expect(image.height).toBe(HEIGHT);
      expect([...image.rgba]).toEqual([...original]);
    });
  }

  it("reads back an image whose rows use different filters", () => {
    // What a real encoder produces: a filter chosen per row.
    const image = decodePng(encode(WIDTH, HEIGHT, original, (y) => y % 5));
    expect([...image.rgba]).toEqual([...original]);
  });

  it("refuses what it cannot read rather than guessing", () => {
    expect(() => decodePng(Buffer.from("not a png at all"))).toThrow(/not a PNG/);

    // An interlaced file decodes to something plausible if you ignore the flag,
    // and every assertion built on it would then be quietly wrong.
    const interlaced = encode(WIDTH, HEIGHT, original, () => 0);
    // IHDR's interlace byte is the 13th of its data, which starts at offset 16.
    interlaced[16 + 12] = 1;
    expect(() => decodePng(recrc(interlaced))).toThrow(/interlaced/);
  });
});

/** Fix up IHDR's CRC after poking at its bytes, so the edit is the only change. */
function recrc(bytes: Buffer): Buffer {
  const header = bytes.subarray(16, 16 + 13);
  return Buffer.concat([
    bytes.subarray(0, 8),
    chunk("IHDR", Buffer.from(header)),
    bytes.subarray(8 + 12 + 13),
  ]);
}

describe("telling the part from the scenery", () => {
  /** A one-colour image, as the quickest way to ask "is this colour clay?". */
  function solid(r: number, g: number, b: number): number {
    const rgba = new Uint8Array(4 * 4 * 4);
    for (let at = 0; at < rgba.length; at += 4) {
      rgba[at] = r;
      rgba[at + 1] = g;
      rgba[at + 2] = b;
      rgba[at + 3] = 0xff;
    }
    return clayFraction(decodePng(encode(4, 4, rgba, () => 0)));
  }

  it("counts the part's own grey", () => {
    // #b4b8bd, the part material, and a darker shaded face of it.
    expect(solid(0xb4, 0xb8, 0xbd)).toBe(1);
    expect(solid(0x8a, 0x8d, 0x90)).toBe(1);
  });

  it("ignores the background and both grid colours", () => {
    expect(solid(0x1e, 0x22, 0x28)).toBe(0); // background
    expect(solid(0x30, 0x37, 0x3f)).toBe(0); // fine grid
    expect(solid(0x4a, 0x55, 0x60)).toBe(0); // heavy grid
  });

  it("ignores the axis helpers, however bright", () => {
    // Saturated, and the part never is: a grey material under white light
    // stays grey.
    expect(solid(0xff, 0x00, 0x00)).toBe(0);
    expect(solid(0x00, 0xff, 0x00)).toBe(0);
    expect(solid(0x00, 0x00, 0xff)).toBe(0);
  });

  it("gives a fraction, not a count", () => {
    const rgba = new Uint8Array(4 * 4 * 4);
    // A quarter of the pixels light grey, the rest background.
    for (let at = 0; at < rgba.length; at += 4) {
      const light = at / 4 < 4;
      rgba[at] = light ? 0xb4 : 0x1e;
      rgba[at + 1] = light ? 0xb8 : 0x22;
      rgba[at + 2] = light ? 0xbd : 0x28;
      rgba[at + 3] = 0xff;
    }
    expect(clayFraction(decodePng(encode(4, 4, rgba, () => 0)))).toBeCloseTo(0.25, 6);
  });
});
