import { eachPacket, goodIndex, type OggIndex } from './oggIndex';

/**
 * An Ogg Opus file as a WebM file with its table of places in front (oggIndex.ts). Nothing is encoded again and nothing is stored:
 * the header comes from the index alone, and a piece is made from the original bytes of that second when the player reads it. Every
 * size is known beforehand, so the player can be told where everything is before any of it is here.
 */
export type WebmView = {
  size: number;
  /** Bytes from `offset` on (never past the end of a piece), up to `max`. `ogg` reads [a, b) of the original file. Throws when the
   *  song is not what its index says. */
  read(offset: number, max: number, ogg: (a: number, b: number) => Promise<Uint8Array>): Promise<Uint8Array>;
};

const bytes = (n: number, len: number) => {
  const b = new Uint8Array(len);
  for (let i = len - 1, v = n; i >= 0; i--, v = Math.floor(v / 256)) b[i] = v % 256;
  return b;
};
const vint = (n: number, len: number) => {
  const b = bytes(n, len);
  b[0] |= 0x80 >> (len - 1);
  return b;
};
const hex = (h: string) => Uint8Array.from(h.match(/../g)!, (x) => parseInt(x, 16));
const text = (s: string) => new TextEncoder().encode(s);
const join = (...p: Uint8Array[]) => {
  const out = new Uint8Array(p.reduce((n, x) => n + x.length, 0));
  let at = 0;
  for (const x of p) out.set(x, at), (at += x.length);
  return out;
};
const el = (id: string, ...body: Uint8Array[]) => {
  const b = join(...body);
  return join(hex(id), vint(b.length, b.length < 127 ? 1 : 4), b);
};
const f64 = (x: number) => {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setFloat64(0, x);
  return b;
};
const ms = (samples: number) => Math.round(samples / 48);
const ns = (samples: number) => Math.round((samples / 48_000) * 1e9);
/** Cluster id + size, Timecode; a SimpleBlock's id, size, track, time and flags; a BlockGroup around the last one. */
const PIECE = 12 + 10, BLOCK = 9, GROUP = 5;

export function webmView(x: OggIndex, oggSize: number): WebmView | null {
  if (!goodIndex(x, oggSize)) return null;
  const skip = x.head[10] | (x.head[11] << 8), n = x.cuts.length / 4;
  const pieces: { t: number; packets: number; a: number; b: number; at: number; size: number }[] = [];
  let a = x.at, t = 0;
  for (let i = 0; i < n; i++) {
    const [len, packets, sound, long] = x.cuts.slice(i * 4, i * 4 + 4);
    pieces.push({ t, packets, a, b: a + len, at: 0, size: PIECE + packets * BLOCK + sound });
    a += len;
    t += long;
  }
  // The end of the last packet that is not part of the song.
  const over = t - x.total, trim = over ? join(hex('75a2'), vint(8, 1), bytes(ns(over), 8)) : new Uint8Array();
  pieces[n - 1].size += GROUP + trim.length;
  const info = el('1549a966', el('2ad7b1', bytes(1e6, 3)), el('4489', f64(Math.max(0, x.total - skip) / 48)), el('4d80', text('jukebox')), el('5741', text('jukebox')));
  const tracks = el('1654ae6b', el('ae', el('d7', bytes(1, 1)), el('73c5', bytes(1, 1)), el('83', bytes(2, 1)), el('9c', bytes(0, 1)), el('86', text('A_OPUS')), el('63a2', x.head), el('56aa', bytes(ns(skip), 4)), el('56bb', bytes(80_000_000, 4)), el('e1', el('b5', f64(48_000)), el('9f', bytes(x.head[9], 1)))));
  const cues = (base: number) => {
    let at = base;
    return el('1c53bb6b', ...pieces.map((c) => {
      const e = el('bb', el('b3', bytes(ms(c.t), 4)), el('b7', el('f7', bytes(1, 1)), el('f1', bytes(at, 8))));
      at += c.size;
      return e;
    }));
  };
  const before = info.length + tracks.length + cues(0).length, body = pieces.reduce((s, c) => s + c.size, before);
  const front = join(el('1a45dfa3', el('4286', bytes(1, 1)), el('42f7', bytes(1, 1)), el('42f2', bytes(4, 1)), el('42f3', bytes(8, 1)), el('4282', text('webm')), el('4287', bytes(4, 1)), el('4285', bytes(2, 1))), hex('18538067'), vint(body, 8), info, tracks, cues(before));
  let size = front.length;
  for (const c of pieces) (c.at = size), (size += c.size);

  const make = (k: number, ogg: Uint8Array) => {
    const c = pieces[k], out = new Uint8Array(c.size);
    let at = 0, i = 0, now = c.t;
    const put = (b: Uint8Array) => {
      if (at + b.length > out.length) throw new Error('not what the index says');
      out.set(b, at);
      at += b.length;
    };
    put(hex('1f43b675')), put(vint(c.size - 12, 8)), put(hex('e788')), put(bytes(ms(c.t), 8));
    const whole = eachPacket(ogg, (parts, len, samples) => {
      const end = k === n - 1 && ++i === c.packets;
      if (end) put(hex('a0')), put(vint(BLOCK + len + trim.length, 4));
      put(hex(end ? 'a1' : 'a3')), put(vint(4 + len, 4)), put(vint(1, 1)), put(bytes(ms(now) - ms(c.t), 2)), put(bytes(end ? 0 : 0x80, 1));
      parts.forEach(put);
      if (end) put(trim);
      now += samples;
    });
    if (!whole || at !== out.length) throw new Error('not what the index says');
    return out;
  };
  // (the player reads a piece in several goes)
  let kept: { k: number; b: Uint8Array } | null = null;
  return {
    size,
    async read(offset, max, ogg) {
      if (offset < front.length) return front.slice(offset, offset + max);
      let k = 0;
      for (let hi = n - 1; k < hi; ) {
        const mid = (k + hi + 1) >> 1;
        if (pieces[mid].at <= offset) k = mid;
        else hi = mid - 1;
      }
      const b = kept?.k === k ? kept.b : make(k, await ogg(pieces[k].a, pieces[k].b));
      kept = { k, b };
      return b.slice(offset - pieces[k].at, offset - pieces[k].at + max);
    },
  };
}
