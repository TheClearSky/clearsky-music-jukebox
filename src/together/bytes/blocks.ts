/**
 * M13 WP-A: fixed blocks at ABSOLUTE offsets, one SHA-256 each (EDGE-CASES F4). The owner hashes its file once when it
 * offers it; the list travels in the manifest; a receiver verifies every block before anything reads it, and fetches a
 * bad block again. Fixed boundaries keep a range read verifiable (a seek lands in a block whose hash is known).
 *
 * Content-agnostic: a manifest says only how many bytes, what MIME type, the block size and the hashes.
 */
export const BLOCK_BYTES = 1024 * 1024;
/** An ordinary song's block. Nothing of a block can play before all of it is here and checked: a seek into a part that is
 *  not here waits for one block, so a small one gets everybody going sooner. */
export const SMALL_BLOCK = 64 * 1024;
/** Up to this size a file gets them; a bigger one starts at twice that. */
const SMALL_FILE = 8 * 1024 * 1024;
/** Small blocks only while the list of hashes stays short (it comes before the first byte). */
const SOFT_BLOCKS = 512;
/** The most blocks a manifest may list (its JSON stays under the byte channel's message cap). A file bigger than
 *  MAX_BLOCKS x 1 MiB gets a bigger block (a power of two), see `blockSizeFor`. */
export const MAX_BLOCKS = 3500;
export const MIN_BLOCK = 64 * 1024;
export const MAX_BLOCK = 64 * 1024 * 1024;

export type Manifest = { sid: string; size: number; mime: string; block: number; hashes: string[] };

export const blockCount = (size: number, block: number) => (size <= 0 ? 0 : Math.ceil(size / block));
/** [start, end) of block `i`. */
export function blockSpan(i: number, size: number, block: number): [number, number] {
  const start = i * block;
  return [start, Math.min(size, start + block)];
}
export const blockOf = (offset: number, block: number) => Math.floor(offset / block);

export function blockSizeFor(size: number): number {
  let b = size <= SMALL_FILE ? SMALL_BLOCK : 2 * SMALL_BLOCK;
  while (blockCount(size, b) > SOFT_BLOCKS && b < BLOCK_BYTES) b *= 2;
  while (blockCount(size, b) > MAX_BLOCKS && b < MAX_BLOCK) b *= 2;
  return b;
}

export function toHex(buf: ArrayBuffer): string {
  const a = new Uint8Array(buf);
  let s = '';
  for (let i = 0; i < a.length; i++) s += a[i].toString(16).padStart(2, '0');
  return s;
}

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  // A view over part of a bigger buffer must be hashed as exactly its own bytes.
  const view = bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength ? bytes : bytes.slice();
  return toHex(await crypto.subtle.digest('SHA-256', view as Uint8Array<ArrayBuffer>));
}

/** The owner's manifest: one hash per block (WebCrypto, ~1 GB/s; a 120 MB file in a fraction of a second). */
export async function manifestFor(sid: string, blob: Blob, mime: string, block = blockSizeFor(blob.size)): Promise<Manifest> {
  const hashes: string[] = [];
  const n = blockCount(blob.size, block);
  for (let i = 0; i < n; i++) {
    const [a, b] = blockSpan(i, blob.size, block);
    hashes.push(await sha256Hex(new Uint8Array(await blob.slice(a, b).arrayBuffer())));
  }
  return { sid, size: blob.size, mime, block, hashes };
}

/** Is this block exactly what the owner hashed? */
export async function verifyBlock(m: Manifest, i: number, bytes: Uint8Array): Promise<boolean> {
  const [a, b] = blockSpan(i, m.size, m.block);
  if (bytes.byteLength !== b - a) return false;
  return (await sha256Hex(bytes)) === m.hashes[i];
}

/** Block runs [a, b) from a sorted list of block indices (for `have` messages and stats). */
export function runsOf(blocks: Iterable<number>): [number, number][] {
  const sorted = [...blocks].sort((x, y) => x - y);
  const out: [number, number][] = [];
  for (const i of sorted) {
    const last = out[out.length - 1];
    if (last && i === last[1]) last[1] = i + 1;
    else if (!last || i > last[1]) out.push([i, i + 1]);
  }
  return out;
}
