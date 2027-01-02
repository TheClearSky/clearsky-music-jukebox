/** 2026-12-23, a long pause after every skip in a session: nothing was fetched before its turn (library/ahead.ts). */
import { describe, expect, it } from 'vitest';
import { BYTES_CHANNEL_ID } from '@/together/bytes/attach';
import { SessionCache } from '@/together/bytes/cache';
import type { ChannelLike } from '@/together/bytes/channel';
import { ByteHub } from '@/together/bytes/hub';
import { AHEAD_SONGS, createSoon, HEAD_BYTES, headBytes, MORE_S, NEAR_END_S, NEXT_MAX_BYTES, WHOLE_SONGS, planAhead, SAFE_S, soundStart, SOON_MS, WHOLE_MAX_BYTES, type AheadHave } from '@/together/library/ahead';
import { createGovernor } from '@/together/library/sync';
import type { LibRow } from '@/together/library/protocol';
import type { Timeline } from '@/together/library/timeline';

const MB = 1024 * 1024;
describe('what to fetch ahead (planAhead)', () => {
  const have = (m: Record<string, Partial<AheadHave>>) => (sid: string): AheadHave => ({ size: 8 * MB, here: 0, over: false, ...m[sid] });
  const now = { sid: 'now', ahead: 60, toEnd: false };
  const done = { here: 8 * MB, over: true };
  it('nothing while the playing song still needs the link', () => {
    expect(planAhead({ now: { ...now, ahead: SAFE_S - 1 }, next: ['a'], soon: ['b'], have: have({}) })).toBeNull();
    expect(planAhead({ now: { ...now, ahead: 3, toEnd: true }, next: ['a'], soon: [], have: have({}) })?.sid).toBe('a');
  });
  const head = HEAD_BYTES;
  const h = { here: head };
  it('the start of the next two, then of the next ten once the playing song has a minute; none of them whole', () => {
    const next = Array.from({ length: 14 }, (_, i) => `n${i}`);
    const heads: Record<string, Partial<AheadHave>> = {};
    const got: string[] = [];
    for (;;) {
      const it = planAhead({ now: { ...now, ahead: MORE_S, left: 200 }, next, soon: [], have: have(heads) });
      if (!it) break;
      expect(it).toMatchObject({ bytes: head, prio: got.length < 2 ? 1 : 3 });
      got.push(it.sid);
      heads[it.sid] = h;
    }
    expect(got).toEqual(next.slice(0, AHEAD_SONGS));
    expect(AHEAD_SONGS).toBe(10);
    expect(planAhead({ now: { ...now, ahead: MORE_S - 1, left: 200 }, next, soon: [], have: have({ n0: h, n1: h }) })).toBeNull();
  });
  it('the next song whole: near the end of the playing one, and before that once the playing one is here to its end (a drop is not heard then)', () => {
    const q = { next: ['a', 'b', 'c'], soon: [], have: have({ a: h, b: h, c: h }) };
    const whole = { sid: 'a', bytes: null, prio: 3 };
    expect(planAhead({ now: { ...now, left: NEAR_END_S + 1 }, ...q })).toBeNull();
    expect(planAhead({ now: { ...now, left: NEAR_END_S - 1 }, ...q })).toEqual(whole);
    expect(planAhead({ now: { ...now, left: NEAR_END_S - 1 }, ...q, have: have({ a: done, b: h, c: h }) })).toBeNull();
    const here = { ...now, left: 200, toEnd: true };
    expect(planAhead({ now: here, ...q })).toEqual(whole);
    expect(planAhead({ now: here, ...q, have: have({ a: h, b: h }) })?.sid).toBe('c'); // (every start first)
    expect(planAhead({ now: here, ...q, seen: ['v'] })).toEqual(whole);
    expect(planAhead({ now: here, ...q, have: have({ a: done, b: h, c: h }) })).toEqual({ ...whole, sid: 'b' }); // (then the one after it)
    expect(planAhead({ now: here, ...q, few: true, have: have({ a: done, b: h, c: h }) })).toBeNull(); // (a slow line: only the very next one)
    expect(planAhead({ now: here, ...q, have: have({ a: { ...h, size: NEXT_MAX_BYTES + 1 }, b: h, c: h }) })).toBeNull();
    for (const off of [{ save: true }, { whole: false }]) expect(planAhead({ now: here, ...q, ...off })).toBeNull();
  });
  it('2027-01-03 a phone without internet with its screen off: five songs are here whole, in their order, together up to 60 MB', () => {
    for (const [size, most] of [[4 * MB, WHOLE_SONGS], [15 * MB, 4]] as const) {
      const next = Array.from({ length: 30 }, (_, i) => `n${i}`);
      const all: Record<string, Partial<AheadHave>> = Object.fromEntries(next.map((s) => [s, { ...h, size }]));
      const got: string[] = [];
      for (;;) {
        const it = planAhead({ now: { ...now, left: 200, toEnd: true }, next, soon: [], have: have(all) });
        if (!it || got.length > 40) break;
        expect(it.bytes).toBeNull();
        got.push(it.sid);
        all[it.sid] = { size, here: size, over: true };
      }
      expect(got).toEqual(next.slice(0, most));
    }
  });
  it('songs on a screen come last and have a budget; one with a huge cover is passed over there, not as the next song', () => {
    const x = { now: { ...now, left: 200 }, next: ['a'], soon: [], seen: ['v', 'w'] };
    expect(planAhead({ ...x, have: have({}) })?.sid).toBe('a');
    expect(planAhead({ ...x, have: have({ a: h }) })).toEqual({ sid: 'v', bytes: head, prio: 3 });
    expect(planAhead({ ...x, budget: head - 1, have: have({ a: h }) })).toBeNull();
    const big = { size: 40 * MB, head: 6 * MB };
    expect(planAhead({ ...x, have: have({ a: h, v: big }) })?.sid).toBe('w');
    expect(planAhead({ ...x, have: have({ a: big }) })).toEqual({ sid: 'a', bytes: 6 * MB, prio: 1 });
  });
  it('the owner of the playing song is gone: nothing to wait for, the next song is fetched at once', () => {
    expect(planAhead({ now: { ...now, ahead: 5, lost: true }, next: ['a'], soon: [], have: have({}) })?.sid).toBe('a');
  });
  it('ten seconds in bytes: whatever is in front of the sound, then the seconds', () => {
    const plain = headBytes(9_600_000, 240_000, 0); // 320 kbit/s
    expect(plain).toBeGreaterThan(500_000);
    expect(plain).toBeLessThan(700_000);
    expect(headBytes(9_600_000 + 3 * MB, 240_000, 3 * MB)).toBe(plain + 3 * MB); // a cover is not sound
    expect(headBytes(300_000, 5000, 0)).toBe(300_000);
    expect(headBytes(9_600_000, 240_000, 0, 1.5)).toBeGreaterThan(plain);
    const id3 = new Uint8Array(64);
    id3.set([0x49, 0x44, 0x33, 4, 0, 0, 0, 1, 0, 0]);
    expect(soundStart(id3)).toBe(10 + 16384);
    const flac = new Uint8Array(64);
    flac.set([0x66, 0x4c, 0x61, 0x43, 0, 0, 0, 4, 0, 0, 0, 0, 0x86, 0x10, 0, 0]);
    expect(soundStart(flac)).toBe(12 + 4 + 0x100000); // (a picture that runs past this block)
    const mp4 = new Uint8Array(64);
    mp4.set([0, 0, 0, 16, 0x66, 0x74, 0x79, 0x70, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 8, 0, 0x6d, 0x6f, 0x6f, 0x76]);
    expect(soundStart(mp4)).toBe(16 + 2048);
  });
  it('a song somebody is about to play goes first, its start only', () => {
    expect(planAhead({ now, next: ['a'], soon: ['s'], have: have({}) })).toEqual({ sid: 's', bytes: HEAD_BYTES, prio: 1 });
    expect(planAhead({ now, next: [], soon: ['s'], have: have({ s: { here: HEAD_BYTES } }) })).toBeNull();
    expect(planAhead({ now: null, next: [], soon: ['s'], have: have({}) })?.sid).toBe('s'); // (nothing plays yet)
  });
  it('passes over songs that cannot come or are here, and never the playing one', () => {
    expect(planAhead({ now, next: ['now', 'gone', 'b'], soon: ['now'], have: have({ gone: { over: true } }) })?.sid).toBe('b');
    expect(planAhead({ now, next: ['small'], soon: [], have: have({ small: { size: MB, here: MB, over: true } }) })).toBeNull();
  });
  it('a huge file: only its start; save data: only the next two', () => {
    const end = { ...now, left: 10 };
    expect(planAhead({ now: end, next: ['big'], soon: [], have: have({ big: { size: WHOLE_MAX_BYTES + 1, here: HEAD_BYTES } }) })).toBeNull();
    expect(planAhead({ now: end, next: ['a', 'b', 'c'], soon: [], seen: ['v'], save: true, have: have({ a: h, b: h }) })).toBeNull();
  });
  it('"about to play" is said once per rest, and forgotten', () => {
    let t = 0;
    const s = createSoon(() => t);
    expect(s.add(['a'])).toBe(true);
    expect(s.add(['a'])).toBe(false);
    expect(s.add(['b'])).toBe(true);
    expect(s.list()).toEqual(['b', 'a']);
    t = SOON_MS + 1;
    expect(s.list()).toEqual([]);
  });
});

type Tamper = (data: ArrayBuffer | string) => ArrayBuffer | string;
class FakeChannel extends EventTarget implements ChannelLike {
  readyState: RTCDataChannelState = 'open';
  bufferedAmount = 0;
  bufferedAmountLowThreshold = 0;
  binaryType: BinaryType = 'arraybuffer';
  other: FakeChannel | null = null;
  tamper: Tamper | null = null;
  sentBytes = 0;
  private queue: (ArrayBuffer | string)[] = [];
  private flushing = false;
  send(data: ArrayBuffer | string) {
    if (this.readyState !== 'open') throw new Error('closed');
    const size = typeof data === 'string' ? data.length : data.byteLength;
    this.bufferedAmount += size;
    this.sentBytes += size;
    this.queue.push(this.tamper ? this.tamper(data) : data);
    if (!this.flushing) {
      this.flushing = true;
      setTimeout(() => this.flush(), 0);
    }
  }
  private flush() {
    this.flushing = false;
    // Deliver a few messages per tick (a link with some speed), firing bufferedamountlow as the queue drains.
    for (let n = 0; n < 8 && this.queue.length; n++) {
      const data = this.queue.shift()!;
      const size = typeof data === 'string' ? data.length : data.byteLength;
      const before = this.bufferedAmount;
      this.bufferedAmount -= size;
      if (this.other && this.other.readyState === 'open') this.other.dispatchEvent(new MessageEvent('message', { data }));
      if (before > this.bufferedAmountLowThreshold && this.bufferedAmount <= this.bufferedAmountLowThreshold) this.dispatchEvent(new Event('bufferedamountlow'));
      if (this.readyState !== 'open') return;
    }
    if (this.queue.length) {
      this.flushing = true;
      setTimeout(() => this.flush(), 0);
    }
  }
  close() {
    if (this.readyState === 'closed') return;
    this.readyState = 'closed';
    this.queue = [];
    this.bufferedAmount = 0;
    this.dispatchEvent(new Event('close'));
    if (this.other && this.other.readyState !== 'closed') this.other.close();
  }
}
function pair(): [FakeChannel, FakeChannel] {
  const a = new FakeChannel();
  const b = new FakeChannel();
  a.other = b;
  b.other = a;
  return [a, b];
}
function bytesOf(n: number, seed = 1): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(n);
  let x = seed;
  for (let i = 0; i < n; i++) {
    x = (x * 1103515245 + 12345) & 0x7fffffff;
    out[i] = x >>> 16;
  }
  return out;
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(fn: () => boolean, ms = 5000) {
  const end = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > end) throw new Error('timeout');
    await sleep(5);
  }
}
const hub = (opts: Partial<ConstructorParameters<typeof ByteHub>[0]> = {}) => new ByteHub({ cache: new SessionCache({ memBudget: 512 * 1024 * 1024 }), haveEveryMs: 0, adaptiveWater: false, ...opts });

describe('the transport fetches one song ahead (fetcher.ahead)', () => {
  const setup = (perPeerBps?: number) => {
    const owner = hub({ perPeerBps }), recv = hub();
    const [a, b] = pair();
    owner.addPeer('p', 'recv', a);
    recv.addPeer('p', 'owner', b);
    return { owner, recv };
  };
  const song = (owner: ByteHub, sid: string, mb: number, seed: number) => owner.server.offer(sid, new Blob([bytesOf(mb * MB, seed)]), 'audio/mpeg', MB);
  const item = (sid: string, bytes: number | null, prio: 1 | 3) => ({ sid, source: 'owner', bytes, prio });
  it('only the start when told so, then the rest; reading it then waits for nothing', async () => {
    const { owner, recv } = setup();
    await song(owner, 'song-next', 6, 3);
    recv.fetcher.ahead(null, item('song-next', 2 * MB, 1));
    await until(() => recv.fetcher.headHere('song-next') >= 2 * MB);
    await sleep(80);
    expect(recv.fetcher.stats('song-next')).toMatchObject({ held: 2, complete: false, running: null });
    recv.fetcher.ahead(null, item('song-next', null, 3));
    await until(() => recv.fetcher.stats('song-next')!.complete);
    const runs = recv.fetcher.stats('song-next')!.runs;
    await recv.fetcher.open('song-next', 'owner');
    expect((await recv.fetcher.read('song-next', 0, 100)).byteLength).toBe(100);
    expect(recv.fetcher.stats('song-next')!.runs).toBe(runs);
  });
  it('a song no longer wanted stops, and its turn makes it whole again', async () => {
    const { owner, recv } = setup(8 * MB);
    await song(owner, 'song-aaaa', 8, 5);
    await song(owner, 'song-bbbb', 2, 7);
    recv.fetcher.ahead(null, item('song-aaaa', null, 3));
    await until(() => recv.fetcher.headHere('song-aaaa') >= MB);
    recv.fetcher.ahead(null, item('song-bbbb', null, 3)); // the queue changed
    await until(() => recv.fetcher.stats('song-bbbb')!.complete);
    await sleep(60);
    expect(recv.fetcher.stats('song-aaaa')).toMatchObject({ complete: false, running: null });
    await recv.fetcher.open('song-aaaa', 'owner');
    await recv.fetcher.read('song-aaaa', 0, 10); // it plays
    await until(() => recv.fetcher.stats('song-aaaa')!.complete, 8000);
  });
  it('the playing song wins over one fetched for later', async () => {
    const { owner, recv } = setup(4 * MB);
    await song(owner, 'song-late', 8, 9);
    await song(owner, 'song-play', 3, 11);
    recv.fetcher.ahead(null, item('song-late', null, 3));
    await until(() => recv.fetcher.headHere('song-late') >= MB);
    await recv.fetcher.open('song-play', 'owner');
    await recv.fetcher.read('song-play', 0, 10);
    // (counted from here: opening it takes as long as the computer is busy, and the other song rightly goes on until then)
    const before = recv.fetcher.headHere('song-late');
    await until(() => recv.fetcher.stats('song-play')!.complete, 8000);
    expect(recv.fetcher.headHere('song-late') - before).toBeLessThanOrEqual(2 * MB);
  });
});

describe('the song channel', () => {
  it('has an id every browser takes (older Chromium: at most 1023)', () => expect(BYTES_CHANNEL_ID).toBeLessThan(1024));
});

describe('repeat all: the first song of the next round is known before it is needed', () => {
  const row = (n: number): LibRow => ({ key: `k${n}`, title: `S${n}`, artist: 'A', ms: 60_000, src: [{ sid: `sid-000${n}`, owner: 'host', size: 1, mime: 'audio/mpeg', hash: 'h', snd: { ref: 'x', ver: 1 } }] }) as unknown as LibRow;
  const world = () => {
    const out: Timeline[] = [];
    const rows = [1, 2, 3, 4].map(row);
    const g = createGovernor({ now: () => 0, me: () => 'host', members: () => [], rowOf: (sid: string) => rows.find((r) => r.src[0].sid === sid) ?? null, publish: (t: Timeline) => void out.push(t), beat: () => {}, media: () => null, knobs: { syncGateMs: 0 }, log: () => {}, epoch: 'epoch-1' } as unknown as Parameters<typeof createGovernor>[0]);
    return { g, out, rows };
  };
  it.each([false, true])('shuffle %s: `nx` on the last song is what then plays', (shuffle) => {
    for (let k = 0; k < 20; k++) {
      const { g, rows } = world();
      g.setModes({ repeat: 'all' });
      g.setQueue(rows, shuffle ? 0 : 3, shuffle);
      if (shuffle) for (let i = 0; i < 3; i++) g.request('next');
      const last = g.timeline().row!.src[0].sid, nx = g.timeline().nx;
      expect(nx).toBeDefined();
      expect(nx).not.toBe(last);
      g.request('next');
      expect(g.timeline().row!.src[0].sid).toBe(nx);
    }
  });
  it('no repeat: nothing comes after the last song', () => {
    const { g, rows } = world();
    g.setQueue(rows, 3, false);
    expect(g.timeline().nx).toBeUndefined();
  });
});

describe('a jump to a part that is not here (the quick load)', () => {
  const KB = 1024;
  /** One uplink of 500 KB/s, three devices. Two have enough and fetch the rest of the song; the third jumps. How long until it can play there? */
  const jump = async (quick: boolean) => {
    const owner = hub({ totalBps: 500 * KB });
    const devs = [hub(), hub(), hub()];
    const waits = new Set<number>();
    devs.forEach((d, i) => {
      const [a, b] = pair();
      owner.addPeer(`p${i}`, `m${i}`, a);
      d.addPeer('p', 'owner', b);
      if (quick) d.fetcher.urgent = () => (waits.has(i) ? 400 * KB : null);
    });
    await owner.server.offer('song-jump', new Blob([bytesOf(8 * MB, 3)]), 'audio/mpeg', quick ? undefined : MB);
    for (const d of devs) await d.fetcher.open('song-jump', 'owner');
    for (const d of devs.slice(0, 2)) void d.fetcher.read('song-jump', 0, 10).catch(() => {}); // they play
    await sleep(400);
    waits.add(2);
    const t = performance.now();
    await devs[2].fetcher.read('song-jump', 5 * MB + 1000, 100);
    const first = performance.now() - t;
    waits.delete(2);
    // (the others go on once it has its seconds)
    const had = devs[0].fetcher.stats('song-jump')!.bytes;
    if (quick) await until(() => devs[0].fetcher.stats('song-jump')!.bytes > had, 4000);
    for (const d of devs) d.fetcher.end();
    return first;
  };
  it('plays much sooner than with big blocks and an even share, and nobody else is stopped for long', async () => {
    const [before, after] = [await jump(false), await jump(true)];
    console.info(`first sound after a jump: ${Math.round(before)} ms before, ${Math.round(after)} ms now`);
    expect(after).toBeLessThan(before / 3);
  }, 20_000);
  it('asks for the few seconds it needs, not for the whole rest of the song', async () => {
    const owner = hub(), recv = hub({ fill: false });
    const gets: { start: number; end: number; prio: number }[] = [];
    const [a, b] = pair();
    b.tamper = (d) => (typeof d === 'string' && JSON.parse(d).t === 'get' && gets.push(JSON.parse(d)), d);
    owner.addPeer('p', 'recv', a);
    recv.addPeer('p', 'owner', b);
    let need: number | null = 300 * KB;
    recv.fetcher.urgent = () => need;
    await owner.server.offer('song-few1', new Blob([bytesOf(4 * MB, 5)]), 'audio/mpeg');
    await recv.fetcher.open('song-few1', 'owner');
    await recv.fetcher.read('song-few1', 2 * MB, 10);
    expect(gets.find((g) => g.prio === 0)).toMatchObject({ start: 2 * MB, end: 2 * MB + 320 * KB }); // (whole 64 KB blocks)
    need = null;
    await recv.fetcher.read('song-few1', 3 * MB, 10);
    expect(gets.at(-1)!.prio).toBeGreaterThan(0); // (enough is here: the rest waits its turn)
    recv.fetcher.end();
    owner.fetcher.end();
  });
  it('back on a new channel, the first request lost: asked again within a second or so, and nothing is sent twice', async () => {
    for (const lost of [true, false]) {
      const owner = hub(), recv = hub({ fill: false });
      const [a, b] = pair();
      owner.addPeer('p', 'recv', a);
      recv.addPeer('p', 'owner', b);
      await owner.server.offer('song-back1', new Blob([bytesOf(2 * MB, 11)]), 'audio/mpeg');
      await recv.fetcher.open('song-back1', 'owner');
      await recv.fetcher.read('song-back1', 0, 10);
      const had = recv.fetcher.stats('song-back1')!.bytes;
      recv.removePeer('p');
      owner.removePeer('p');
      const reading = recv.fetcher.read('song-back1', MB, 10); // (it waits: there is no way to the owner)
      const [c, d] = pair();
      let gets = 0;
      d.tamper = (x) => (typeof x === 'string' && JSON.parse(x).t === 'get' && ++gets === 1 && lost ? '{}' : x);
      owner.addPeer('q', 'recv', c);
      const t = performance.now();
      recv.addPeer('q', 'owner', d);
      await reading;
      expect(performance.now() - t).toBeLessThan(2400);
      expect(gets).toBe(lost ? 2 : 1);
      await sleep(300);
      expect(recv.fetcher.stats('song-back1')!.bytes - had).toBeLessThanOrEqual(MB);
      recv.fetcher.end();
      owner.fetcher.end();
    }
  }, 20_000);
  it('two slow lines that wait again and again do not stop a healthy one', async () => {
    // (each new short request used to begin a new turn before all others)
    const owner = hub();
    const [slow, good] = [hub(), hub()];
    const [a, b] = pair();
    const [c, d] = pair();
    owner.addPeer('slow', 'slow', a);
    slow.addPeer('p', 'owner', b);
    owner.addPeer('good', 'good', c);
    good.addPeer('p', 'owner', d);
    owner.server.setPeerLimit('slow', 40 * KB);
    slow.fetcher.urgent = () => 128 * KB; // (it never has enough)
    good.fetcher.urgent = () => null;
    await owner.server.offer('song-slow', new Blob([bytesOf(4 * MB, 7)]), 'audio/mpeg');
    await Promise.all([slow, good].map((x) => x.fetcher.open('song-slow', 'owner')));
    let on = true;
    void (async () => { for (let i = 0; on; i++) await slow.fetcher.read('song-slow', i * 128 * KB, 10).catch(() => {}); })();
    await sleep(8500); // (its first turn is over)
    const had = good.fetcher.stats('song-slow')!.bytes;
    if (had < 4 * MB) await until(() => good.fetcher.stats('song-slow')!.bytes >= 4 * MB, 3000);
    on = false;
    for (const x of [slow, good, owner]) x.fetcher.end();
  }, 20_000);
  it('a song that starts from nothing is not sent twice', async () => {
    const owner = hub(), recv = hub();
    const gets: { t: string; prio?: number; until?: number }[] = [];
    const [a, b] = pair();
    b.tamper = (d) => (typeof d === 'string' && gets.push(JSON.parse(d)), d);
    owner.addPeer('p', 'recv', a);
    recv.addPeer('p', 'owner', b);
    recv.fetcher.urgent = () => 300 * KB;
    await owner.server.offer('song-once', new Blob([bytesOf(3 * MB, 9)]), 'audio/mpeg');
    await recv.fetcher.open('song-once', 'owner'); // (it fills from the start at once)
    for (let at = 0; at < 3 * MB; at += 128 * KB) await recv.fetcher.read('song-once', at, 10);
    expect(gets.filter((g) => g.t === 'get' || g.t === 'cancel').length).toBe(1);
    expect(gets.find((g) => g.t === 'prio')).toMatchObject({ prio: 0, until: 320 * KB });
    expect(recv.fetcher.stats('song-once')!.bytes).toBe(3 * MB);
    recv.fetcher.end();
    owner.fetcher.end();
  });
});
