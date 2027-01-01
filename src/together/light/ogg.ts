import { packetSamples } from '../bytes/oggIndex';

/**
 * Opus packets as an Ogg Opus file (RFC 7845): about a second in a page, the granule position of a page counts every sample up to
 * its last packet's end, the skipped ones at the start too, and the last page's says where the song really ends. So the
 * file is exactly `frames` samples long and its sample n is sample n of what was encoded.
 */
const CRC = new Uint32Array(256).map((_, i) => {
  let r = i << 24;
  for (let k = 0; k < 8; k++) r = r & 0x80000000 ? (r << 1) ^ 0x04c11db7 : r << 1;
  return r >>> 0;
});
export function oggCrc(b: Uint8Array): number {
  let c = 0;
  for (const x of b) c = ((c << 8) ^ CRC[((c >>> 24) ^ x) & 255]) >>> 0;
  return c;
}
const text = (s: string) => new TextEncoder().encode(s);
const PAGE_SAMPLES = 48_000;

export function opusHead(channels: number, skip: number): Uint8Array {
  const h = new Uint8Array(19), v = new DataView(h.buffer);
  h.set(text('OpusHead'));
  h[8] = 1;
  h[9] = channels;
  v.setUint16(10, skip, true);
  v.setUint32(12, 48_000, true);
  return h;
}

/** Null: these packets do not hold `frames` samples, or are no Opus. Packets that are not needed are left out. */
export function oggOpus(packets: readonly Uint8Array[], o: { channels: number; skip: number; frames: number; serial?: number }): Uint8Array<ArrayBuffer>[] | null {
  const end = o.skip + o.frames, serial = o.serial ?? 1, pages: Uint8Array<ArrayBuffer>[] = [];
  if (!(o.frames > 0)) return null;
  const page = (body: readonly Uint8Array[], gran: number, flags: number) => {
    const laces = body.flatMap((p) => [...Array<number>(Math.floor(p.length / 255)).fill(255), p.length % 255]);
    const b = new Uint8Array(27 + laces.length + body.reduce((n, p) => n + p.length, 0)), v = new DataView(b.buffer);
    b.set(text('OggS'));
    b[5] = flags;
    v.setUint32(6, gran % 2 ** 32, true);
    v.setUint32(10, Math.floor(gran / 2 ** 32), true);
    v.setUint32(14, serial, true);
    v.setUint32(18, pages.length, true);
    b[26] = laces.length;
    b.set(laces, 27);
    let at = 27 + laces.length;
    for (const p of body) b.set(p, at), (at += p.length);
    v.setUint32(22, oggCrc(b), true);
    pages.push(b);
  };
  page([opusHead(o.channels, o.skip)], 0, 2);
  const by = text('jukebox'), tags = new Uint8Array(16 + by.length);
  tags.set(text('OpusTags'));
  tags[8] = by.length;
  tags.set(by, 12);
  page([tags], 0, 0);
  let t = 0, from = 0, body: Uint8Array[] = [], laces = 0;
  for (const p of packets) {
    const n = packetSamples(p, 0, p.length), l = Math.floor(p.length / 255) + 1;
    if (!n || l > 255) return null;
    if (body.length && (laces + l > 255 || t - from >= PAGE_SAMPLES)) page(body, t, 0), (body = []), (laces = 0), (from = t);
    body.push(p);
    laces += l;
    t += n;
    if (t >= end) return page(body, end, 4), pages;
  }
  return null;
}
