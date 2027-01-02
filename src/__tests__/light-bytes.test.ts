import { afterEach, describe, expect, it } from 'vitest';
import { SMALL_BLOCK } from '@/together/bytes/blocks';
import { SessionCache } from '@/together/bytes/cache';
import type { ChannelLike } from '@/together/bytes/channel';
import { ByteHub } from '@/together/bytes/hub';
import { parseByteMessage, type ByteMessage } from '@/together/bytes/protocol';
import { planAhead } from '@/together/library/ahead';

/** A line that carries one message of `ms(bytes)` at a time; `turn`: lines that share one uplink. */
class Line extends EventTarget implements ChannelLike {
  readyState: RTCDataChannelState = 'open';
  bufferedAmount = 0;
  bufferedAmountLowThreshold = 0;
  binaryType: BinaryType = 'arraybuffer';
  other: Line | null = null;
  private queue: (ArrayBuffer | string)[] = [];
  private busy = false;
  constructor(private readonly bps: number, private readonly up: { free: number } = { free: 0 }) {
    super();
  }
  send(d: ArrayBuffer | string) {
    this.bufferedAmount += size(d);
    this.queue.push(d);
    this.next();
  }
  private next() {
    if (this.busy || !this.queue.length) return;
    this.busy = true;
    const d = this.queue.shift()!, t = performance.now();
    this.up.free = Math.max(this.up.free, t - 20) + // (a late timer is not a slow line)
      (size(d) * 1000) / this.bps;
    const go = () => {
      this.busy = false;
      const before = this.bufferedAmount;
      this.bufferedAmount -= size(d);
      this.other?.dispatchEvent(new MessageEvent('message', { data: d }));
      if (before > this.bufferedAmountLowThreshold && this.bufferedAmount <= this.bufferedAmountLowThreshold) this.dispatchEvent(new Event('bufferedamountlow'));
      this.next();
    };
    if (this.up.free > t) setTimeout(go, this.up.free - t);
    else setImmediate(go);
  }
}
const size = (d: ArrayBuffer | string) => (typeof d === 'string' ? d.length : d.byteLength);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (fn: () => boolean, ms = 9000) => {
  for (const end = Date.now() + ms; !fn(); await sleep(5)) if (Date.now() > end) throw new Error('timeout');
};
const ends: (() => void)[] = [];
afterEach(() => ends.splice(0).forEach((f) => f()));
const song = new Blob([new Uint8Array(40 * SMALL_BLOCK).map((_, i) => (i * 31) & 255)]);

async function room(lines: { bps: number; up?: { free: number } }[], o: { totalBps?: number } = {}) {
  const asked: string[] = [];
  const owner = new ByteHub({ cache: new SessionCache({}), haveEveryMs: 0, onLight: (m, x) => void (x.t === 'lite' && asked.push(`${m} ${x.sid} ${x.kbps}`)), ...o });
  await owner.server.offer('song-a', song, 'audio/wav', SMALL_BLOCK);
  const guests = lines.map((l, i) => {
    const pace: boolean[] = [], other: ByteMessage[] = [], [a, b] = [new Line(l.bps, l.up), new Line(1e9)];
    [a.other, b.other] = [b, a];
    const g = new ByteHub({ cache: new SessionCache({}), haveEveryMs: 0, keepWaiting: true, lostRetryMs: 50, metaRetryMs: 50, onLight: (_m, x) => void (x.t === 'pace' ? pace.push(x.line) : other.push(x)) });
    owner.addPeer(`p${i}`, `guest${i}`, a);
    g.addPeer('owner', 'owner', b);
    ends.push(() => g.fetcher.end());
    return { g, pace, other };
  });
  ends.push(() => owner.fetcher.end());
  return { owner, guests, asked };
}

describe('the messages of lighter sound', () => {
  it('a question reaches the owner, its answer the listener; nonsense is dropped', async () => {
    const r = await room([{ bps: 1e9 }]), [x] = r.guests;
    expect(x.g.sendTo('owner', { t: 'lite', v: 1, sid: 'song-a', kbps: 64 })).toBe(true);
    expect(x.g.sendTo('nobody', { t: 'lite', v: 1, sid: 'song-a', kbps: 64 })).toBe(false);
    await until(() => r.asked.length > 0);
    expect(r.asked).toEqual(['guest0 song-a 64']);
    r.owner.sendTo('guest0', { t: 'lited', v: 1, sid: 'song-a', kbps: 64, is: 'ready' });
    await until(() => x.other.length > 0);
    for (const bad of [{ t: 'lite', v: 1, sid: 'song-a', kbps: 320 }, { t: 'lited', v: 1, sid: 'song-a', kbps: 64, is: 'maybe' }, { t: 'pace', v: 1 }]) expect(parseByteMessage(JSON.stringify(bad))).toBeNull();
  });
  it('the owner says "your line" to one that is alone on a slow line', async () => {
    const r = await room([{ bps: 100_000 }]), [x] = r.guests;
    await x.g.fetcher.open('song-a', 'owner');
    await until(() => x.pace.length > 1);
    expect(x.pace.every((v) => v)).toBe(true);
  });
  it('... not when the owner itself is the limit, or when several share its uplink', async () => {
    const capped = await room([{ bps: 1e9 }], { totalBps: 100_000 });
    const up = { free: 0 }, shared = await room([{ bps: 200_000, up }, { bps: 200_000, up }]);
    const all = [...capped.guests, ...shared.guests];
    await Promise.all(all.map((x) => x.g.fetcher.open('song-a', 'owner')));
    await until(() => all.every((x) => x.pace.length > 1));
    expect(all.flatMap((x) => x.pace)).not.toContain(true);
  }, 15_000);
  it('... but yes to the slow one of two when the other gets much more', async () => {
    const r = await room([{ bps: 60_000 }, { bps: 400_000 }]), [slow] = r.guests;
    await Promise.all(r.guests.map((x) => x.g.fetcher.open('song-a', 'owner')));
    await until(() => slow.pace.length > 1);
    expect(slow.pace.at(-1)).toBe(true);
  }, 15_000);
  it('a copy its owner has no more fails at once (the song itself waits for it)', async () => {
    const r = await room([{ bps: 1e6 }]), [x] = r.guests;
    await r.owner.server.offer('l64-song-a', song, 'audio/ogg', SMALL_BLOCK);
    await x.g.fetcher.open('l64-song-a', 'owner', true);
    await until(() => x.g.cache.has('l64-song-a', 0));
    await x.g.fetcher.open('song-a', 'owner');
    r.owner.server.withdraw('l64-song-a');
    r.owner.server.withdraw('song-a');
    await until(() => !!x.g.fetcher.stats('l64-song-a')?.failed && !!x.g.fetcher.stats('song-a')?.lost);
    expect(x.g.fetcher.stats('song-a')?.failed).toBeNull();
    expect((await x.g.fetcher.read('l64-song-a', 0, 100)).byteLength).toBe(100); // (what is here still plays)
    await expect(x.g.fetcher.read('l64-song-a', 39 * SMALL_BLOCK, 100)).rejects.toThrow();
    await expect(x.g.fetcher.open('l48-song-a', 'owner', true)).rejects.toThrow();
  });
  it('on a slow line only the next two songs are fetched ahead, the next one whole', () => {
    const have = (m: Record<string, number>) => (sid: string) => ({ size: 1_600_000, here: m[sid] ?? 0, over: false, head: 100_000 });
    const x = { now: { sid: 'now', ahead: 100, toEnd: true, left: 100 }, next: ['a', 'b', 'c'], soon: [], seen: ['d'], few: true };
    expect(planAhead({ ...x, have: have({}) })).toEqual({ sid: 'a', bytes: 100_000, prio: 1 });
    expect(planAhead({ ...x, have: have({ a: 100_000, b: 100_000 }) })).toEqual({ sid: 'a', bytes: null, prio: 3 });
    expect(planAhead({ ...x, few: false, have: have({ a: 100_000, b: 100_000 }) })?.sid).toBe('c');
  });
});
