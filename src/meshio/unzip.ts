/**
 * Reading a zip, so a 3MF can be opened.
 *
 * The mirror of `kernel/zip.ts`, and for the same reason: a 3MF is an OPC
 * package, and `DecompressionStream("deflate-raw")` is exactly what a zip entry
 * holds. No dependency, and it works in both the worker and Node.
 *
 * Read from the end, the way a zip reader is supposed to: the
 * end-of-central-directory record is the only fixed landmark and everything
 * else is found by following offsets from it. Reading forwards from the start
 * happens to work on archives we wrote and fails on plenty of real ones — any
 * writer that streamed its output puts the real sizes in a data descriptor
 * *after* each entry, leaving zeros in the local header.
 */

export interface UnzippedEntry {
  path: string;
  data: Uint8Array;
}

/** What a zip can be wrong in, as a message rather than an exception. */
export class ZipError extends Error {}

/** Decompress a raw deflate stream. */
async function inflateRaw(bytes: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([bytes as BufferSource])
    .stream()
    .pipeThrough(new DecompressionStream("deflate-raw"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/**
 * The offset of the end-of-central-directory record.
 *
 * Normally the last 22 bytes, but the record ends with a variable-length
 * comment, so it has to be searched for. The comment can be 65,535 bytes, which
 * bounds how far back to look.
 */
function findEndRecord(view: DataView, length: number): number {
  const earliest = Math.max(0, length - 22 - 0xffff);
  for (let at = length - 22; at >= earliest; at--) {
    if (view.getUint32(at, true) !== 0x06054b50) continue;
    // The signature can occur inside a comment or inside compressed data, so
    // the candidate is only accepted if its own comment length lands exactly
    // on the end of the file.
    if (at + 22 + view.getUint16(at + 20, true) === length) return at;
  }
  throw new ZipError("This is not a zip archive: it has no end-of-central-directory record.");
}

/**
 * Read every entry in an archive.
 *
 * Directories — entries whose name ends in a slash — are skipped: they carry no
 * data and nothing here has any use for them.
 */
export async function unzip(buffer: ArrayBuffer): Promise<UnzippedEntry[]> {
  const bytes = new Uint8Array(buffer);
  if (bytes.length < 22) throw new ZipError("This file is too small to be a zip archive.");
  const view = new DataView(buffer);

  const end = findEndRecord(view, bytes.length);
  const count = view.getUint16(end + 10, true);
  const centralStart = view.getUint32(end + 16, true);
  if (centralStart >= bytes.length) {
    throw new ZipError("This archive's directory points outside the file; it is truncated.");
  }

  const entries: UnzippedEntry[] = [];
  let at = centralStart;

  for (let i = 0; i < count; i++) {
    if (at + 46 > bytes.length || view.getUint32(at, true) !== 0x02014b50) {
      throw new ZipError(`This archive's directory is damaged at entry ${i + 1} of ${count}.`);
    }
    const method = view.getUint16(at + 10, true);
    const compressedSize = view.getUint32(at + 20, true);
    const uncompressedSize = view.getUint32(at + 24, true);
    const nameLength = view.getUint16(at + 28, true);
    const extraLength = view.getUint16(at + 30, true);
    const commentLength = view.getUint16(at + 32, true);
    const localOffset = view.getUint32(at + 42, true);
    const path = new TextDecoder().decode(bytes.subarray(at + 46, at + 46 + nameLength));
    at += 46 + nameLength + extraLength + commentLength;

    if (path.endsWith("/")) continue;

    if (localOffset + 30 > bytes.length || view.getUint32(localOffset, true) !== 0x04034b50) {
      throw new ZipError(`This archive's entry for "${path}" points at nothing.`);
    }
    // The local header's own name and extra lengths, which may differ from the
    // directory's — the extra field in particular often does.
    const dataStart =
      localOffset + 30 + view.getUint16(localOffset + 26, true) + view.getUint16(localOffset + 28, true);
    if (dataStart + compressedSize > bytes.length) {
      throw new ZipError(`This archive is truncated: "${path}" runs past the end of the file.`);
    }
    const body = bytes.subarray(dataStart, dataStart + compressedSize);

    if (method !== 0 && method !== 8) {
      throw new ZipError(
        `"${path}" is compressed with method ${method}, which this app cannot read. ` +
          "Only stored and deflated entries are supported.",
      );
    }

    let data: Uint8Array;
    if (method === 0) {
      data = body;
    } else {
      try {
        data = await inflateRaw(body);
      } catch (error) {
        throw new ZipError(`"${path}" could not be decompressed: ${String(error)}`);
      }
    }

    // A size that disagrees with the data means a corrupt archive, and
    // everything downstream would be parsing rubble.
    if (uncompressedSize !== 0 && data.length !== uncompressedSize) {
      throw new ZipError(
        `"${path}" unpacked to ${data.length} bytes where the archive says ${uncompressedSize}.`,
      );
    }

    entries.push({ path, data });
  }

  return entries;
}
