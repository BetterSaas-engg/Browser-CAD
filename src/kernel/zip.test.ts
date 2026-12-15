/**
 * The zip writer, checked against Node's own inflate.
 *
 * A zip that one tool reads and another rejects is the classic failure here,
 * and it is almost always the bookkeeping rather than the compression: an
 * offset that points at the wrong byte, a CRC over the compressed data instead
 * of the original, a central directory whose size disagrees with its contents.
 * Those are all things a reader checks and a naive round-trip does not, so the
 * headers are read back field by field.
 */
import { describe, expect, it } from "vitest";
import { inflateRawSync } from "node:zlib";
import { crc32, writeZip } from "./zip";

const encoder = new TextEncoder();
const entry = (path: string, text: string) => ({ path, data: encoder.encode(text) });

/**
 * Read an archive the way a reader does: from the end.
 *
 * The end-of-central-directory record is the only fixed landmark, and
 * everything else is found by following offsets from it. Doing the same here
 * means a wrong offset fails this parse rather than being quietly skipped.
 */
function readZip(buffer: ArrayBuffer) {
  const bytes = new Uint8Array(buffer);
  const view = new DataView(buffer);

  const eocd = bytes.length - 22;
  expect(view.getUint32(eocd, true), "no end-of-central-directory record").toBe(0x06054b50);
  const count = view.getUint16(eocd + 8, true);
  const centralSize = view.getUint32(eocd + 12, true);
  const centralStart = view.getUint32(eocd + 16, true);
  // The directory must end exactly where the record begins.
  expect(centralStart + centralSize).toBe(eocd);

  const files: {
    path: string;
    method: number;
    crc: number;
    uncompressedSize: number;
    contents: Uint8Array;
  }[] = [];

  let at = centralStart;
  for (let i = 0; i < count; i++) {
    expect(view.getUint32(at, true), `central header ${i}`).toBe(0x02014b50);
    const method = view.getUint16(at + 10, true);
    const crc = view.getUint32(at + 16, true);
    const compressedSize = view.getUint32(at + 20, true);
    const uncompressedSize = view.getUint32(at + 24, true);
    const nameLength = view.getUint16(at + 28, true);
    const localOffset = view.getUint32(at + 42, true);
    const path = new TextDecoder().decode(bytes.subarray(at + 46, at + 46 + nameLength));
    at += 46 + nameLength;

    // Follow the offset to the local header and check it agrees with the
    // directory entry — a reader that trusts one over the other will disagree
    // with one that trusts the opposite.
    expect(view.getUint32(localOffset, true), `local header for ${path}`).toBe(0x04034b50);
    expect(view.getUint16(localOffset + 8, true)).toBe(method);
    expect(view.getUint32(localOffset + 14, true)).toBe(crc);
    expect(view.getUint32(localOffset + 18, true)).toBe(compressedSize);
    expect(view.getUint32(localOffset + 22, true)).toBe(uncompressedSize);
    const localNameLength = view.getUint16(localOffset + 26, true);
    const extraLength = view.getUint16(localOffset + 28, true);
    expect(localNameLength).toBe(nameLength);
    const body = bytes.subarray(
      localOffset + 30 + localNameLength + extraLength,
      localOffset + 30 + localNameLength + extraLength + compressedSize,
    );

    const contents = method === 0 ? body : new Uint8Array(inflateRawSync(body));
    files.push({ path, method, crc, uncompressedSize, contents });
  }

  expect(at).toBe(eocd);
  return files;
}

describe("writing a zip", () => {
  it("stores a file so it comes back unchanged", async () => {
    const text = "hello, 3MF";
    const files = readZip(await writeZip([entry("a.txt", text)]));
    expect(files).toHaveLength(1);
    expect(files[0].path).toBe("a.txt");
    expect(new TextDecoder().decode(files[0].contents)).toBe(text);
  });

  it("keeps several entries in the order they were given", async () => {
    const files = readZip(
      await writeZip([entry("[Content_Types].xml", "<Types/>"), entry("_rels/.rels", "<R/>"), entry("3D/m.model", "<model/>")]),
    );
    expect(files.map((f) => f.path)).toEqual(["[Content_Types].xml", "_rels/.rels", "3D/m.model"]);
  });

  it("deflates anything big enough to be worth it", async () => {
    // Highly repetitive, like the coordinate lists a 3MF is mostly made of.
    const repetitive = '<vertex x="1" y="2" z="3"/>'.repeat(500);
    const files = readZip(await writeZip([entry("big.xml", repetitive)]));
    expect(files[0].method, "a 13 kB repetitive file was not deflated").toBe(8);
    expect(new TextDecoder().decode(files[0].contents)).toBe(repetitive);
  });

  it("stores rather than deflates when compression would not help", async () => {
    // Deflate adds a few bytes of framing, so on a tiny or already-dense file
    // it loses. Storing is legal and avoids a file growing on the way out.
    const files = readZip(await writeZip([entry("tiny.txt", "no")]));
    expect(files[0].method).toBe(0);
    expect(new TextDecoder().decode(files[0].contents)).toBe("no");
  });

  it("writes the CRC of the original bytes, not the compressed ones", async () => {
    /*
     * The mistake that produces an archive every reader rejects, and which a
     * round-trip through our own code would never notice.
     */
    const repetitive = "ABCD".repeat(2000);
    const data = encoder.encode(repetitive);
    const files = readZip(await writeZip([{ path: "x", data }]));
    expect(files[0].crc).toBe(crc32(data));
    expect(files[0].uncompressedSize).toBe(data.length);
  });

  it("writes byte-identical archives for identical input", async () => {
    // Nothing in here reads the clock, so exporting the same part twice gives
    // the same file. See the fixed DOS timestamp in zip.ts.
    const once = await writeZip([entry("a", "one"), entry("b", "two")]);
    const twice = await writeZip([entry("a", "one"), entry("b", "two")]);
    expect(new Uint8Array(once)).toEqual(new Uint8Array(twice));
  });

  it("handles an empty archive without producing nonsense", async () => {
    const empty = await writeZip([]);
    expect(empty.byteLength).toBe(22);
    expect(readZip(empty)).toEqual([]);
  });

  it("agrees with a known CRC32", () => {
    // The standard check value, so a mistake in the table is caught rather than
    // being consistently wrong everywhere.
    expect(crc32(encoder.encode("123456789"))).toBe(0xcbf43926);
    expect(crc32(new Uint8Array())).toBe(0);
  });
});
