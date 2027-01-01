/**
 * Where each second of an Ogg Opus file is. An Ogg file has no such table: a player looks for a place by guessing, reading and
 * guessing again, and over a slow link every guess is a wait (measured 2026-12-30: 9-15 blocks for one seek, 2-3 with the table). The
 * owner makes it once from the page headers; it travels with the song's manifest, and the guest shows its player the SAME bytes in
 * a wrapper that has the table in front (virtualWebm.ts). Null for anything unusual: that song then plays as it always did.
 */
export type OggIndex = {
  /** The OpusHead packet. */
  head: Uint8Array;
  /** Samples (48 kHz) as the last page counts them, with the ones skipped at the start. */
  total: number;
  /** Where the sound begins in the file. */
  at: number;
  /** Per piece: bytes, packets, packet bytes, samples. A piece begins with a page that begins with a new packet. */
  cuts: number[];
};
const RATE = 48_000;
/** A wrapper's times inside a piece are 16 bit milliseconds. */
const MOST = 30 * RATE;
const ROUNDED = 48;
export const MAX_CUTS = 1000;
const SILK = [480, 960, 1920, 2880], CELT = [120, 240, 480, 960];

/** Samples in an Opus packet, from its first two bytes; 0 = not a packet. */
export function packetSamples(b: Uint8Array, at: number, len: number): number {
  if (len < 1) return 0;
  const c = b[at] >> 3, k = b[at] & 3;
  if (k === 3 && len < 2) return 0;
  const frames = k === 0 ? 1 : k < 3 ? 2 : b[at + 1] & 63, one = c < 12 ? SILK[c & 3] : c < 16 ? (c & 1 ? 960 : 480) : CELT[c & 3];
  return frames * one > 5760 ? 0 : frames * one;
}

const is = (b: Uint8Array, at: number, word: string) => at + word.length <= b.length && [...word].every((ch, i) => b[at + i] === ch.charCodeAt(0));
type Page = { at: number; flags: number; gran: number; serial: number; laces: Uint8Array; body: number; end: number };
function pageAt(b: Uint8Array, at: number): Page | null {
  if (!is(b, at, 'OggS') || at + 27 > b.length || b[at + 4] !== 0) return null;
  const v = new DataView(b.buffer, b.byteOffset + at), body = at + 27 + b[at + 26];
  if (body > b.length) return null;
  const laces = b.subarray(at + 27, body);
  let end = body;
  for (const l of laces) end += l;
  return end > b.length ? null : { at, flags: b[at + 5], gran: v.getInt32(10, true) * 2 ** 32 + v.getUint32(6, true), serial: v.getUint32(14, true), laces, body, end };
}

/** Could this be one? From the first bytes, so that other files are not read for it. */
export const looksOggOpus = (b: Uint8Array) => is(b, 0, 'OggS') && b.length > 36 && is(b, 27 + b[26], 'OpusHead');

export function oggIndex(b: Uint8Array): OggIndex | null {
  if (!looksOggOpus(b)) return null;
  const pages: Page[] = [];
  for (let at = 0; at < b.length; ) {
    const p = pageAt(b, at);
    // (one stream only, whole to its last byte)
    if (!p || p.serial !== (pages[0] ?? p).serial || !!(p.flags & 2) !== (pages.length === 0)) return null;
    pages.push(p);
    at = p.end;
  }
  const head = b.slice(pages[0].body, pages[0].end), last = pages[pages.length - 1];
  if (!goodHead(head) || pages.length < 3 || !is(b, pages[1].body, 'OpusTags')) return null;
  let k = 1;
  // The tags (with the cover) can go over many pages; they end where a packet ends.
  while (k < pages.length && pages[k].laces.at(-1) === 255) k++;
  if (pages[k]?.laces.subarray(0, -1).some((l) => l < 255)) return null;
  const from = ++k, step = Math.max(RATE, Math.ceil(last.gran / (MAX_CUTS - 1)));
  if (from >= pages.length || !(last.gran > 0)) return null;
  const cuts: number[] = [];
  let t = 0, began = 0, open = false, starts = 0, tail = 0, late = 0;
  for (; k < pages.length; k++) {
    const p = pages[k], goesOn = !!(p.flags & 1);
    if (goesOn !== open) return null; // a page is missing
    if (!goesOn && (!cuts.length || t - began >= step)) {
      cuts.push(0, 0, 0, 0);
      began = t;
    }
    const c = cuts.length - 4;
    let at = p.body, s = at;
    cuts[c] += p.end - p.at;
    for (const l of p.laces) {
      if (!open) (starts = packetSamples(b, s, l)), (open = true);
      if (!starts) return null;
      at += l;
      cuts[c + 2] += l;
      if (l === 255) continue;
      cuts[c + 1]++;
      t += tail = starts;
      open = false;
      s = at;
    }
    cuts[c + 3] = t - began;
    if (cuts[c + 3] > MOST) return null;
    // Its own clock begins at 0 (a piece cut out of a longer song does not), or a rounded millisecond off: many files were
    // made from a WebM, whose times are whole milliseconds.
    if (k === from && !open && k < pages.length - 1 && Math.abs((late = p.gran - t)) > ROUNDED) return null;
  }
  const total = Math.min(t, last.gran - late);
  if (open || last.gran - late - t > ROUNDED || t - total > tail) return null;
  return { head, total, at: pages[from].at, cuts };
}

/** A bigger file is not read whole for it. */
const READ_MOST = 64 * 1024 * 1024;
/** From a file. Null too when it cannot be read: the song is sent all the same. */
export async function indexOfFile(f: Blob): Promise<OggIndex | null> {
  try {
    if (f.size > READ_MOST || !looksOggOpus(new Uint8Array(await f.slice(0, 512).arrayBuffer()))) return null;
    return oggIndex(new Uint8Array(await f.arrayBuffer()));
  } catch {
    return null;
  }
}

const goodHead = (h: Uint8Array) => h.length === 19 && is(h, 0, 'OpusHead') && h[8] < 16 && (h[9] === 1 || h[9] === 2) && h[18] === 0;

/** An index someone sent: does it hold together, for a file of `size` bytes? */
export function goodIndex(x: OggIndex, size: number): boolean {
  if (!goodHead(x.head) || !x.cuts.length || x.cuts.length % 4 || x.cuts.length > MAX_CUTS * 4) return false;
  let bytes = x.at, samples = 0;
  for (let i = 0; i < x.cuts.length; i += 4) {
    const [len, packets, sound, long] = x.cuts.slice(i, i + 4);
    if (!(packets > 0 && sound >= packets && len > sound && long >= packets * 120 && long <= MOST)) return false;
    bytes += len;
    samples += long;
  }
  const over = samples - x.total;
  return x.at > 0 && bytes === size && x.total > 0 && over >= 0 && over <= 5760;
}

/** How long it is. */
export const secondsOf = (x: OggIndex) => (x.total - (x.head[10] | (x.head[11] << 8))) / RATE;
/** Seconds of sound that are here when every byte before `to` is. */
export function secondsTo(x: OggIndex, to: number): number {
  let at = x.at, t = 0;
  for (let i = 0; i < x.cuts.length && at + x.cuts[i] <= to; i += 4) (at += x.cuts[i]), (t += x.cuts[i + 3]);
  return Math.max(0, (Math.min(t, x.total) - (x.head[10] | (x.head[11] << 8))) / RATE);
}

/** The packets of one piece, in order. False: these bytes are not what the index says. */
export function eachPacket(b: Uint8Array, take: (parts: Uint8Array[], len: number, samples: number) => void): boolean {
  let parts: Uint8Array[] = [], len = 0;
  for (let at = 0; at < b.length; ) {
    const p = pageAt(b, at);
    if (!p || !!(p.flags & 1) !== parts.length > 0) return false;
    let o = p.body, s = o;
    for (const l of p.laces) {
      o += l;
      if (l === 255) continue;
      parts.push(b.subarray(s, o));
      len += o - s;
      take(parts, len, packetSamples(parts[0], 0, parts[0].length));
      parts = [];
      len = 0;
      s = o;
    }
    if (s < o) parts.push(b.subarray(s, o)), (len += o - s);
    at = p.end;
  }
  return !parts.length;
}

/** The byte of the file where the sound of `sec` begins, and up to where its piece goes. */
export function bytesAt(x: OggIndex, sec: number): [number, number] {
  const want = sec * RATE + (x.head[10] | (x.head[11] << 8));
  let at = x.at, t = 0;
  for (let i = 0; ; i += 4) {
    if (i + 4 >= x.cuts.length || t + x.cuts[i + 3] > want) return [at, at + x.cuts[i]];
    at += x.cuts[i];
    t += x.cuts[i + 3];
  }
}
