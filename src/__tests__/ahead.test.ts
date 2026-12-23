/** 2026-12-23, a long pause after every skip in a session: nothing was fetched before its turn (library/ahead.ts). */
import { describe, expect, it } from 'vitest';
import { BYTES_CHANNEL_ID } from '@/together/bytes/attach';
import { SessionCache } from '@/together/bytes/cache';
import type { ChannelLike } from '@/together/bytes/channel';
import { ByteHub } from '@/together/bytes/hub';
import { AHEAD_SONGS, createSoon, HEAD_BYTES, planAhead, SAFE_S, SOON_MS, WHOLE_MAX_BYTES, type AheadHave } from '@/together/library/ahead';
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
  it('the start of the next song before the rest of the playing one, then the one after, then all of them', () => {
    const q = { now, next: ['a', 'b', 'c'], soon: [] };
    expect(planAhead({ ...q, have: have({}) })).toEqual({ sid: 'a', bytes: HEAD_BYTES, prio: 1 });
    expect(planAhead({ ...q, have: have({ a: { here: HEAD_BYTES } }) })).toEqual({ sid: 'b', bytes: HEAD_BYTES, prio: 1 });
    const heads = { a: { here: HEAD_BYTES }, b: { here: HEAD_BYTES } };
    expect(planAhead({ ...q, have: have(heads) })).toEqual({ sid: 'a', bytes: null, prio: 3 });
    expect(planAhead({ ...q, have: have({ ...heads, a: done }) })).toEqual({ sid: 'b', bytes: null, prio: 3 });
    expect(planAhead({ ...q, have: have({ a: done, b: done }) })).toBeNull(); // (AHEAD_SONGS: not the whole list)
    expect(AHEAD_SONGS).toBe(2);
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
  it('a huge file: only its start; save data: only the next song; the one before is finished last', () => {
    expect(planAhead({ now, next: ['big'], soon: [], have: have({ big: { size: WHOLE_MAX_BYTES + 1, here: HEAD_BYTES } }) })).toBeNull();
    expect(planAhead({ now, next: ['a', 'b'], soon: [], save: true, have: have({ a: done }) })).toBeNull();
    expect(planAhead({ now, next: ['a'], soon: [], last: 'p', have: have({ a: done, p: { here: 2 * MB } }) })).toEqual({ sid: 'p', bytes: null, prio: 3 });
    expect(planAhead({ now, next: ['a'], soon: [], last: 'p', have: have({ a: done }) })).toBeNull();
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
  const song = (owner: ByteHub, sid: string, mb: number, seed: number) => owner.server.offer(sid, new Blob([bytesOf(mb * MB, seed)]), 'audio/mpeg');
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
    const before = recv.fetcher.headHere('song-late');
    await recv.fetcher.open('song-play', 'owner');
    await recv.fetcher.read('song-play', 0, 10);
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
