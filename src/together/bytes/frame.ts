/**
 * M13 WP-A: binary frames on the byte channel. One frame = a 16-byte header + up to 64 KiB of file bytes.
 *
 *   0       4       8               16
 *   | req   | magic | offset (f64)  | bytes ...
 *
 * `req` is the receiver's request id (u32), `magic` marks our format and version (a frame without it is dropped),
 * `offset` is the ABSOLUTE byte offset in the file (f64: exact up to 2^53). 64 KiB because Chromium closes a data
 * channel on a 1 MiB send and caps a message at 256 KiB (watch-together R2).
 */
export const CHUNK_BYTES = 64 * 1024;
/** What is sent at once: a request that is needed now waits for one of these. (CHUNK_BYTES is the most that is taken.) */
export const SEND_BYTES = 16 * 1024;
export const FRAME_HEADER = 16;
export const FRAME_MAGIC = 0x4a420001; // 'JB' + format 1

export type Frame = { req: number; offset: number; bytes: Uint8Array };

export function encodeFrame(req: number, offset: number, bytes: Uint8Array): ArrayBuffer {
  if (bytes.byteLength > CHUNK_BYTES) throw new RangeError('frame too large');
  const out = new ArrayBuffer(FRAME_HEADER + bytes.byteLength);
  const dv = new DataView(out);
  dv.setUint32(0, req >>> 0);
  dv.setUint32(4, FRAME_MAGIC);
  dv.setFloat64(8, offset);
  new Uint8Array(out, FRAME_HEADER).set(bytes);
  return out;
}

/** Null for anything that is not one of our frames (too short, too long, wrong magic, a bad offset). */
export function decodeFrame(data: ArrayBuffer): Frame | null {
  if (!(data instanceof ArrayBuffer) || data.byteLength < FRAME_HEADER || data.byteLength > FRAME_HEADER + CHUNK_BYTES) return null;
  const dv = new DataView(data);
  if (dv.getUint32(4) !== FRAME_MAGIC) return null;
  const offset = dv.getFloat64(8);
  if (!Number.isSafeInteger(offset) || offset < 0) return null;
  return { req: dv.getUint32(0), offset, bytes: new Uint8Array(data, FRAME_HEADER) };
}
