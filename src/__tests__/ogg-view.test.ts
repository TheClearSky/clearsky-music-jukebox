import { describe, expect, it } from 'vitest';
import { bytesAt, eachPacket, goodIndex, oggIndex, packetSamples, secondsTo, type OggIndex } from '@/together/bytes/oggIndex';
import { ByteHub } from '@/together/bytes/hub';
import { SessionCache } from '@/together/bytes/cache';
import { ManifestSchema, packIndex, unpackIndex } from '@/together/bytes/protocol';
import { webmView } from '@/together/bytes/virtualWebm';

// ───────────── a small Ogg Opus writer ─────────────
const word = (s: string) => [...s].map((c) => c.charCodeAt(0));
const HEAD = [...word('OpusHead'), 1, 2, 0x38, 1, 0x80, 0xbb, 0, 0, 0, 0, 0]; // two channels, 312 samples skipped
const laces = (n: number) => [...Array(Math.floor(n / 255)).fill(255), n % 255];
type Opts = { perPage?: number; seconds?: number; len?: (i: number) => number; shift?: number; trim?: number; serial?: (page: number) => number; tags?: number; head?: number[]; split?: boolean };
/** 20 ms packets (toc 0xfc). `split`: every page ends in the middle of a packet. */
function ogg({ perPage = 50, seconds = 12, len = (i) => 300 + ((i * 37) % 200), shift = 0, trim = 0, serial = () => 7, tags = 700, head = HEAD, split = false }: Opts = {}) {
  const out: number[] = [], packets: Uint8Array[] = [];
  let n = 0;
  const page = (lace: number[], body: number[] | Uint8Array, gran: number, flags: number) => {
    const g = new DataView(new ArrayBuffer(8));
    g.setBigInt64(0, BigInt(gran), true);
    const s = serial(n);
    out.push(...word('OggS'), 0, flags, ...new Uint8Array(g.buffer), s, 0, 0, 0, n++, 0, 0, 0, 0, 0, 0, 0, lace.length, ...lace, ...body);
  };
  page(laces(head.length), head, 0, 2);
  const t = [...word('OpusTags'), ...Array(tags).fill(65)], tl = laces(t.length);
  // (a cover: the tags go over several pages)
  for (let i = 0, at = 0; i < tl.length; i += 255) {
    const part = tl.slice(i, i + 255), size = part.reduce((a, b) => a + b, 0);
    page(part, t.slice(at, (at += size)), 0, i ? 1 : 0);
  }
  const count = Math.round(seconds * 50);
  for (let i = 0; i < count; i++) packets.push(Uint8Array.from({ length: len(i) }, (_, j) => (j === 0 ? 0xfc : (i * 31 + j * 7) & 255)));
  if (split) {
    const all = packets.flatMap((p, i) => laces(p.length).map((l, k, a) => ({ i, l, end: k === a.length - 1 })));
    const ats = packets.map(() => 0);
    let open = false, done = 0;
    for (let i = 0; i < all.length; i += 60) {
      const part = all.slice(i, i + 60), body: number[] = [];
      for (const x of part) body.push(...packets[x.i].subarray(ats[x.i], (ats[x.i] += x.l))), x.end && done++;
      page(part.map((x) => x.l), body, done * 960, open ? 1 : 0);
      open = !part[part.length - 1].end;
    }
  } else
    for (let i = 0; i < count; i += perPage) {
      const part = packets.slice(i, i + perPage), last = i + perPage >= count;
      page(part.flatMap((p) => laces(p.length)), part.flatMap((p) => [...p]), (i + part.length) * 960 + shift - (last ? trim : 0), last ? 4 : 0);
    }
  return { file: Uint8Array.from(out), packets };
}
const flat = (parts: Uint8Array[]) => parts.flatMap((p) => [...p]);

/** What a WebM reader sees: the elements by id, one level at a time. */
function* elements(b: Uint8Array, from: number, to: number) {
  const num = (at: number, keep: boolean) => {
    const len = Math.clz32(b[at]) - 23;
    let v = keep ? b[at] : b[at] & (255 >> len);
    for (let i = 1; i < len; i++) v = v * 256 + b[at + i];
    return [v, len];
  };
  for (let at = from; at < to; ) {
    const [id, a] = num(at, true), [size, c] = num(at + a, false);
    yield { id: id.toString(16), at, from: at + a + c, to: at + a + c + size };
    at += a + c + size;
  }
}
const uint = (b: Uint8Array, x: { from: number; to: number }) => b.subarray(x.from, x.to).reduce((v, y) => v * 256 + y, 0);
async function wholeView(x: OggIndex, file: Uint8Array, max = 1 << 20) {
  const v = webmView(x, file.length)!, out = new Uint8Array(v.size);
  for (let at = 0; at < v.size; ) {
    const got = await v.read(at, max, async (a, b) => file.subarray(a, b));
    expect(got.length).toBeGreaterThan(0);
    out.set(got, at);
    at += got.length;
  }
  return out;
}

describe('the table of places of an Ogg Opus file', () => {
  it('covers every byte and every packet, whatever the pages are like', () => {
    for (const o of [{}, { perPage: 1 }, { perPage: 120 }, { split: true }, { tags: 200_000 }, { trim: 500 }, { len: () => 255 }, { shift: 24 }] as Opts[]) {
      const { file, packets } = ogg(o), x = oggIndex(file)!;
      expect(x, JSON.stringify(o)).not.toBeNull();
      expect(goodIndex(x, file.length)).toBe(true);
      const sum = (k: number) => x.cuts.filter((_, i) => i % 4 === k).reduce((a, b) => a + b, 0);
      expect([x.at + sum(0), sum(1), sum(3)]).toEqual([file.length, packets.length, packets.length * 960]);
      expect(x.total).toBe(packets.length * 960 - (o.trim ?? 0));
      const got: number[][] = [];
      expect(eachPacket(file.subarray(x.at), (p, len, n) => (got.push(flat(p)), expect([len, n]).toEqual([p.reduce((a, b) => a + b.length, 0), 960])))).toBe(true);
      expect(got).toEqual(packets.map((p) => [...p]));
    }
  });
  it('says nothing about a file that is not one plain, whole stream', () => {
    const { file } = ogg();
    const no: [string, Uint8Array][] = [
      ['cut short', file.subarray(0, file.length - 40)],
      ['a page is missing', (() => { const s = ogg({ split: true }).file, x = oggIndex(s)!; return Uint8Array.from([...s.subarray(0, x.at), ...s.subarray(x.at + 30)]); })()],
      ['another file behind it', Uint8Array.from([...file, ...file])],
      ['two streams', ogg({ serial: (n) => (n > 4 ? 9 : 7) }).file],
      ['cut out of a longer song', ogg({ shift: 48_000 * 30 }).file],
      ['more taken off the end than its last packet', ogg({ trim: 15_048 }).file],
      ['Vorbis', ogg({ head: [1, ...word('vorbis'), ...Array(23).fill(0)] }).file],
      ['six channels', ogg({ head: [...HEAD.slice(0, 9), 6, ...HEAD.slice(10, 18), 1] }).file],
      ['not Ogg', Uint8Array.from(word('fLaC').concat(Array(500).fill(3)))],
      ['nothing', new Uint8Array()],
    ];
    for (const [why, f] of no) expect(oggIndex(f), why).toBeNull();
  });
  it('knows packet lengths, and what is no packet', () => {
    const n = (...b: number[]) => packetSamples(Uint8Array.from(b), 0, b.length);
    expect([n(0xfc, 1), n(0xfd, 1), n(0xe0, 1), n(0x18), n(0xff, 3), n(0xff), n(), n(0x1b, 63)]).toEqual([960, 1920, 120, 2880, 2880, 0, 0, 0]);
  });
  it('seconds to bytes and back', () => {
    const { file } = ogg({ tags: 90_000 }), x = oggIndex(file)!;
    expect(bytesAt(x, 0)[0]).toBe(x.at);
    expect(bytesAt(x, 500)[1]).toBe(file.length);
    for (const s of [0.5, 3.2, 7.9]) {
      const [a, b] = bytesAt(x, s);
      expect(secondsTo(x, a)).toBeLessThanOrEqual(s);
      expect(secondsTo(x, b)).toBeGreaterThan(s);
    }
    expect(secondsTo(x, x.at)).toBe(0);
    expect(secondsTo(x, file.length)).toBeCloseTo(12 - 312 / 48_000, 5);
  });
  it('one that does not hold together is not taken', () => {
    const { file } = ogg(), x = oggIndex(file)!, bad = (y: Partial<OggIndex>) => goodIndex({ ...x, ...y }, file.length);
    expect(goodIndex(x, file.length + 1)).toBe(false);
    expect([bad({ at: x.at - 1 }), bad({ cuts: [] }), bad({ cuts: x.cuts.slice(1) }), bad({ total: 1 }), bad({ head: new Uint8Array(19) }), bad({ cuts: x.cuts.map((c, i) => (i === 1 ? 1e7 : c)) })]).toEqual(Array(6).fill(false));
  });
});

describe('the same bytes as a WebM file with the table in front', () => {
  it('is as long as it said, every place in the table is a piece, and every packet is there unchanged', async () => {
    for (const o of [{}, { split: true }, { trim: 500, perPage: 7 }, { shift: 24 }] as Opts[]) {
      const { file, packets } = ogg(o), x = oggIndex(file)!, w = await wholeView(x, file), segment = [...elements(w, 0, w.length)][1];
      expect(segment.to).toBe(w.length);
      const parts = [...elements(w, segment.from, segment.to)], pieces = parts.filter((p) => p.id === '1f43b675'), cues = [...elements(w, parts[2].from, parts[2].to)];
      expect(parts.slice(0, 3).map((p) => p.id)).toEqual(['1549a966', '1654ae6b', '1c53bb6b']);
      expect(cues.length).toBe(pieces.length);
      const got: number[][] = [], times: number[] = [];
      pieces.forEach((p, i) => {
        const [time, place] = [...elements(w, cues[i].from, cues[i].to)], inside = [...elements(w, place.from, place.to)];
        expect(segment.from + uint(w, inside[1])).toBe(p.at);
        const [clock, ...blocks] = elements(w, p.from, p.to);
        expect(uint(w, time)).toBe(uint(w, clock));
        for (const b of blocks) {
          const at = b.id === 'a0' ? [...elements(w, b.from, b.to)][0] : b;
          times.push(uint(w, clock) + w[at.from + 1] * 256 + w[at.from + 2]);
          got.push([...w.subarray(at.from + 4, at.to)]);
        }
      });
      expect(got).toEqual(packets.map((p) => [...p]));
      expect(times).toEqual(packets.map((_, i) => i * 20));
    }
  });
  it('gives the same bytes wherever a read begins, and reads only the piece it needs', async () => {
    const { file } = ogg(), x = oggIndex(file)!, w = await wholeView(x, file), v = webmView(x, file.length)!;
    const asked: number[] = [];
    for (let at = 5; at < v.size; at += 7919) {
      const got = await v.read(at, 5000, async (a, b) => (asked.push(b - a), file.subarray(a, b)));
      expect([...got]).toEqual([...w.subarray(at, at + got.length)]);
    }
    expect(Math.max(...asked)).toBeLessThan(file.length / 8);
    await v.read(0, 100, () => Promise.reject(new Error('the header needs nothing')));
  });
  it('a piece that is not what the table says is an error, not noise', async () => {
    const { file } = ogg(), other = ogg({ len: () => 333 }).file, x = oggIndex(file)!, v = webmView(x, file.length)!;
    await expect(v.read(v.size - 10, 10, async (a, b) => other.subarray(a - 9000, b - 9000))).rejects.toThrow();
  });
});

describe('the table goes with the song', () => {
  class Chan extends EventTarget {
    readyState: RTCDataChannelState = 'open';
    bufferedAmount = 0;
    bufferedAmountLowThreshold = 0;
    binaryType: BinaryType = 'arraybuffer';
    other!: Chan;
    said: string[] = [];
    send(data: string | ArrayBuffer) {
      if (typeof data === 'string') this.said.push(data);
      setTimeout(() => this.other.dispatchEvent(new MessageEvent('message', { data })), 0);
    }
  }
  const pair = () => { const a = new Chan(), b = new Chan(); a.other = b; b.other = a; return [a, b] as const; };
  const hub = (o = {}) => new ByteHub({ cache: new SessionCache({ memBudget: 1e8 }), haveEveryMs: 0, ...o });
  const until = async (fn: () => boolean) => { for (const t = performance.now(); performance.now() - t < 15_000 && !fn(); ) await new Promise((r) => setTimeout(r, 5)); expect(fn()).toBe(true); };

  it('there and back; a version that does not know it reads the rest', () => {
    const { file } = ogg(), x = oggIndex(file)!, m = { t: 'manifest', v: 1, sid: 'song-ix', size: file.length, mime: 'audio/ogg', block: 65536, hashes: Array(Math.ceil(file.length / 65536)).fill('a'.repeat(64)) } as const;
    const got = ManifestSchema.parse(JSON.parse(JSON.stringify({ ...m, ix: packIndex(x) })));
    expect(unpackIndex(got.ix!)).toEqual(x);
    expect(ManifestSchema.parse(m).ix).toBeUndefined();
    expect(unpackIndex({ h: '%%', n: 1, a: 1, c: [] })).toBeNull();
  });
  it('comes once, is passed on with a kept copy, and a wrong one is left out', async () => {
    const { file } = ogg({ seconds: 20 }), owner = hub(), keeper = hub(), late = hub(), [a, b] = pair(), [c, d] = pair();
    await owner.server.offer('song-ix', new Blob([file]), 'audio/ogg');
    owner.addPeer('p', 'keeper', a);
    keeper.addPeer('p', 'owner', b);
    await keeper.fetcher.open('song-ix', 'owner');
    expect(keeper.fetcher.index('song-ix')).toEqual(oggIndex(file));
    b.send(JSON.stringify({ t: 'meta', v: 1, sid: 'song-ix' })); // (asked again)
    await until(() => a.said.filter((s) => s.includes('manifest')).length === 2);
    expect(a.said.filter((s) => s.includes('"ix"')).length).toBe(1);
    await until(() => keeper.cache.complete('song-ix'));
    expect(keeper.keep('song-ix', 'song-ix')).toBe(true);
    keeper.addPeer('q', 'late', c);
    late.addPeer('q', 'keeper', d);
    await late.fetcher.open('song-ix', 'keeper');
    expect(late.fetcher.index('song-ix')).toEqual(oggIndex(file));
    for (const h of [owner, keeper, late]) h.end();

    const liar = hub(), me = hub(), [e, f] = pair(), m = await liar.server.offer('song-lie', new Blob([file]), 'audio/ogg');
    liar.server.offerWith(new Blob([file]), m, false, { ...oggIndex(file)!, at: 5 });
    liar.addPeer('p', 'me', e);
    me.addPeer('p', 'liar', f);
    await me.fetcher.open('song-lie', 'liar');
    expect(me.fetcher.index('song-lie')).toBeNull();
    for (const h of [liar, me]) h.end();
  });
  it('what is needed now waits for little: a short queue in small pieces', async () => {
    const data = new Uint8Array(3e6), owner = hub(), me = hub(), [a, b] = pair();
    let most = 0, biggest = 0;
    const send = a.send.bind(a);
    a.send = (x) => {
      if (typeof x !== 'string') (biggest = Math.max(biggest, x.byteLength)), (a.bufferedAmount += x.byteLength), (most = Math.max(most, a.bufferedAmount)), setTimeout(() => ((a.bufferedAmount -= x.byteLength), a.dispatchEvent(new Event('bufferedamountlow'))), 20 + most / 80);
      send(x);
    };
    await owner.server.offer('song-q', new Blob([data]), 'audio/flac');
    owner.addPeer('p', 'me', a);
    me.addPeer('p', 'owner', b);
    await me.fetcher.open('song-q', 'owner');
    await until(() => (me.fetcher.stats('song-q')?.bytes ?? 0) > 300_000);
    expect(biggest).toBeLessThanOrEqual(16 * 1024 + 16);
    expect(most).toBeLessThanOrEqual(64 * 1024);
    for (const h of [owner, me]) h.end();
  }, 20_000);
});
