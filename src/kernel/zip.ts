/**
 * A minimal zip writer, because 3MF is a zip.
 *
 * No dependency: `CompressionStream("deflate-raw")` is exactly the bit stream a
 * zip entry stores, and it exists both in the browser (where the worker runs)
 * and in Node 18+ (where the tests run). That is the whole reason this is
 * forty lines rather than a library — the compression, which is the hard part,
 * is already in both runtimes.
 *
 * Only what 3MF needs: no directories, no zip64, no encryption, no data
 * descriptors. Every entry's size and CRC are known before it is written, so
 * each local header is complete when it goes out.
 */

export interface ZipEntry {
  /** The path inside the archive, forward slashes, no leading slash. */
  path: string;
  data: Uint8Array;
}

/**
 * A fixed timestamp on every entry: 1980-01-01, the earliest a DOS date can
 * express.
 *
 * The same design exported twice gives byte-identical files, which makes the
 * output testable and means re-exporting an unchanged part does not look like a
 * change to anything downstream. The real time is of no use inside a mesh file
 * and is the only thing here that would vary.
 */
const DOS_DATE = (1 << 5) | 1; // year 1980, month 1, day 1
const DOS_TIME = 0;

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** Deflate without a zlib wrapper, which is what a zip entry holds. */
async function deflateRaw(bytes: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([bytes as BufferSource]).stream().pipeThrough(new CompressionStream("deflate-raw"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/**
 * Write a zip archive.
 *
 * Entries are deflated unless deflating made them bigger, which happens with
 * tiny XML files — a stored entry is perfectly legal and avoids a 60-byte file
 * growing to 70.
 */
export async function writeZip(entries: ZipEntry[]): Promise<ArrayBuffer> {
  const encoder = new TextEncoder();

  const prepared = await Promise.all(
    entries.map(async (entry) => {
      const name = encoder.encode(entry.path);
      const deflated = await deflateRaw(entry.data);
      const stored = deflated.length >= entry.data.length;
      return {
        name,
        crc: crc32(entry.data),
        uncompressed: entry.data.length,
        body: stored ? entry.data : deflated,
        method: stored ? 0 : 8,
      };
    }),
  );

  // The archive's total size, known up front so it can be written into one
  // buffer rather than concatenated.
  const localSize = prepared.reduce((sum, e) => sum + 30 + e.name.length + e.body.length, 0);
  const centralSize = prepared.reduce((sum, e) => sum + 46 + e.name.length, 0);
  const bytes = new Uint8Array(localSize + centralSize + 22);
  const view = new DataView(bytes.buffer);
  let at = 0;

  /** Where each entry's local header starts, for the central directory. */
  const offsets: number[] = [];

  for (const entry of prepared) {
    offsets.push(at);
    view.setUint32(at, 0x04034b50, true); // local file header
    view.setUint16(at + 4, 20, true); // version needed: 2.0, for deflate
    view.setUint16(at + 6, 0, true); // no flags: sizes are known here
    view.setUint16(at + 8, entry.method, true);
    view.setUint16(at + 10, DOS_TIME, true);
    view.setUint16(at + 12, DOS_DATE, true);
    view.setUint32(at + 14, entry.crc, true);
    view.setUint32(at + 18, entry.body.length, true);
    view.setUint32(at + 22, entry.uncompressed, true);
    view.setUint16(at + 26, entry.name.length, true);
    view.setUint16(at + 28, 0, true); // no extra field
    at += 30;
    bytes.set(entry.name, at);
    at += entry.name.length;
    bytes.set(entry.body, at);
    at += entry.body.length;
  }

  const centralStart = at;
  for (const [index, entry] of prepared.entries()) {
    view.setUint32(at, 0x02014b50, true); // central directory header
    view.setUint16(at + 4, 20, true); // version made by
    view.setUint16(at + 6, 20, true); // version needed
    view.setUint16(at + 8, 0, true);
    view.setUint16(at + 10, entry.method, true);
    view.setUint16(at + 12, DOS_TIME, true);
    view.setUint16(at + 14, DOS_DATE, true);
    view.setUint32(at + 16, entry.crc, true);
    view.setUint32(at + 20, entry.body.length, true);
    view.setUint32(at + 24, entry.uncompressed, true);
    view.setUint16(at + 28, entry.name.length, true);
    view.setUint16(at + 30, 0, true); // extra
    view.setUint16(at + 32, 0, true); // comment
    view.setUint16(at + 34, 0, true); // disk number
    view.setUint16(at + 36, 0, true); // internal attributes
    view.setUint32(at + 38, 0, true); // external attributes
    view.setUint32(at + 42, offsets[index], true);
    at += 46;
    bytes.set(entry.name, at);
    at += entry.name.length;
  }

  view.setUint32(at, 0x06054b50, true); // end of central directory
  view.setUint16(at + 4, 0, true); // this disk
  view.setUint16(at + 6, 0, true); // disk with the central directory
  view.setUint16(at + 8, prepared.length, true);
  view.setUint16(at + 10, prepared.length, true);
  view.setUint32(at + 12, centralSize, true);
  view.setUint32(at + 16, centralStart, true);
  view.setUint16(at + 20, 0, true); // no archive comment

  return bytes.buffer;
}
