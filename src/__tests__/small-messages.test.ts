import { afterEach, describe, expect, it, vi } from 'vitest';
import { SMALL_BLOCK } from '@/together/bytes/blocks';
import { SessionCache } from '@/together/bytes/cache';
import type { ChannelLike } from '@/together/bytes/channel';
import { Flow, Got } from '@/together/bytes/flow';
import { ByteHub } from '@/together/bytes/hub';
import { pieceFor } from '@/together/bytes/server';

/**
 * 2027-01-02: while a song goes out, a chat line of the same connection was seconds late. One connection carries every channel:
 * whole messages in turn, one of each channel (as measured in Chrome).
 */
class Wire {
  chans: Chan[] = [];
  private on = false;
  private turn = 0;
  /** When the line is free again. */
  private free = 0;
  constructor(private readonly bps: number) {}
  pump() {
    if (this.on) return;
    const c = [...this.chans.slice(this.turn % this.chans.length), ...this.chans].find((x) => x.queue.length);
    if (!c) return;
    this.turn = this.chans.indexOf(c) + 1;
    this.on = true;
    const d = c.queue.shift()!, n = typeof d === 'string' ? d.length : d.byteLength, t = performance.now();
    this.free = Math.max(this.free, t - 20) + (n * 1000) / this.bps; // (a late timer is not a slow line)
    const go = () => {
      this.on = false;
      c.bufferedAmount -= n;
      c.sent.push(n);
      c.other?.dispatchEvent(new MessageEvent('message', { data: d }));
      if (c.bufferedAmount <= c.bufferedAmountLowThreshold) c.dispatchEvent(new Event('bufferedamountlow'));
      this.pump();
    };
    if (this.free > t) setTimeout(go, this.free - t);
    else setImmediate(go);
  }
}
class Chan extends EventTarget implements ChannelLike {
  readyState: RTCDataChannelState = 'open';
  bufferedAmount = 0;
  bufferedAmountLowThreshold = 0;
  binaryType: BinaryType = 'arraybuffer';
  other: Chan | null = null;
  queue: (ArrayBuffer | string)[] = [];
  sent: number[] = [];
  constructor(private readonly wire: Wire) {
    super();
    wire.chans.push(this);
  }
  send(d: ArrayBuffer | string) {
    this.bufferedAmount += typeof d === 'string' ? d.length : d.byteLength;
    this.queue.push(d);
    this.wire.pump();
  }
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (fn: () => boolean, ms = 9000) => {
  for (const end = Date.now() + ms; !fn(); await sleep(3)) if (Date.now() > end) throw new Error('timeout');
};
const ends: (() => void)[] = [];
afterEach(() => (vi.restoreAllMocks(), ends.splice(0).forEach((f) => f())));

async function sending(bps: number, blocks: number, older = false) {
  const up = new Wire(bps), down = new Wire(1e9), song = new Chan(up), back = new Chan(down), chat = new Chan(up), heard = new Chan(down);
  [song.other, back.other, chat.other] = [back, song, heard];
  const said: string[] = [], say = back.send.bind(back);
  back.send = (d) => {
    if (typeof d === 'string') said.push(d);
    if (!older || typeof d !== 'string' || !d.includes('"got"')) say(d);
  };
  const make = () => new ByteHub({ cache: new SessionCache({}), haveEveryMs: 0, keepWaiting: true });
  const [owner, guest] = [make(), make()];
  ends.push(() => (owner.end(), guest.end()));
  await owner.server.offer('song-a', new Blob([new Uint8Array(blocks * SMALL_BLOCK)]), 'audio/wav', SMALL_BLOCK);
  owner.addPeer('p', 'guest', song);
  guest.addPeer('p', 'owner', back);
  await guest.fetcher.open('song-a', 'owner');
  return { song, chat, heard, said: () => said, got: () => guest.fetcher.stats('song-a')?.bytes ?? 0 };
}

describe('small messages while a song goes out', () => {
  it('a piece fits the line: about 25 ms of it, in whole packets; small while the line is not known', () => {
    expect([40_000, 100_000, 300_000].map(pieceFor)).toEqual([1144, 2304, 6944]);
    expect([pieceFor(null), pieceFor(0), pieceFor(5e6)]).toEqual([2304, 1144, 16_384]);
  });
  it('on a slow line a chat line waits for one small piece, from the first moment on', async () => {
    const r = await sending(40_000, 20), late: number[] = [];
    r.heard.addEventListener('message', (e) => late.push(performance.now() - Number((e as MessageEvent).data)));
    await until(() => r.got() > 0);
    for (let i = 0; i < 20; i++) (r.chat.send(String(performance.now())), await sleep(60));
    await until(() => late.length === 20);
    expect(r.song.bufferedAmount).toBeGreaterThan(1000); // (the song kept the line full)
    expect(Math.max(...late)).toBeLessThan(200); // (16 KB pieces: 410 ms each)
  });
  it('a fast line gets large pieces, in an even flow', async () => {
    const r = await sending(1e9, 200), t = performance.now();
    await until(() => r.got() === 200 * SMALL_BLOCK);
    const ms = performance.now() - t; // (13.1 MB at 8 MB/s: 1.6 s. At once, megabytes are under way, see server.ts)
    expect(ms).toBeGreaterThan(1300);
    expect(ms).toBeLessThan(4000);
    expect(r.song.sent.slice(-20).filter((n) => n === 16_400).length).toBeGreaterThan(10);
  }, 20_000);
  it('timers that run once a second do not make a fast line slow', async () => {
    const real = globalThis.setTimeout;
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(((f: () => void, ms = 0) => real(f, ms < 1 ? ms : ms + 900)) as typeof setTimeout);
    const r = await sending(1e9, 60), t = performance.now();
    await new Promise<void>((ok) => { const i = setInterval(() => r.got() === 60 * SMALL_BLOCK && (clearInterval(i), ok()), 20); });
    expect(performance.now() - t).toBeLessThan(6500); // (3.9 MB; 128 KB a second would be half a minute)
  }, 40_000);
});

/** A line with a deep queue in front of it (a home router): what waits there, and how much came. `kBps(t)` may change, `extra(t)`: ms that others make it wait. */
function router(o: { kBps: (t: number) => number; oneWay: number; seconds: number; /** The listener's page is busy: it answers only every so many ms, sometimes at once. */ busy?: number; needed?: boolean; extra?: (t: number) => number; deaf?: boolean }) {
  const f = new Flow(), on: { t: number; n: number }[] = [], waits: number[] = [];
  let free = 0, sent = 0, came = 0, told = 0;
  for (let t = 0; t < o.seconds * 1000; t += 5) {
    while (on.length && on[0].t <= t) came = on.shift()!.n;
    if (!o.deaf && came > told && t % 50 === 0 && (!o.busy || t % 1000 < 50 || t % o.busy === 0)) f.on((told = came), t);
    for (let k = 0; k < 400 && f.room(t, !!o.needed) && free - t < 5000; k++) {
      free = Math.max(free, t) + 1144 / o.kBps(t);
      on.push({ t: free + 2 * o.oneWay + (o.extra?.(t) ?? 0), n: (sent += 1144) });
      f.out(1144, t);
    }
    waits.push(Math.max(0, free - t));
  }
  const late = waits.slice(waits.length / 2).sort((a, b) => a - b);
  return { f, wait: late[late.length >> 1], most: late[Math.floor(late.length * 0.95)], kBps: came / 1000 / o.seconds };
}

describe('how much of a song is under way', () => {
  it('little waits in front of a slow line, and the line stays full', () => {
    for (const [kBps, oneWay] of [[40, 15], [100, 15], [300, 15], [100, 100]]) {
      const r = router({ kBps: () => kBps, oneWay, seconds: 30 });
      expect(r.wait, `${kBps} kB/s, ${oneWay} ms`).toBeLessThan(190);
      expect(r.kBps, `${kBps} kB/s, ${oneWay} ms`).toBeGreaterThan(kBps * 0.9);
    }
  });
  it('a line that gets slow in the middle, and one that gets fast', () => {
    expect(router({ kBps: (t) => (t < 15_000 ? 400 : 60), oneWay: 20, seconds: 60 }).wait).toBeLessThan(250);
    const r = router({ kBps: (t) => (t < 15_000 ? 60 : 600), oneWay: 20, seconds: 60 });
    expect(r.f.rate!).toBeGreaterThan(450_000);
  });
  it('a busy page does not make a good line slow', () => {
    expect(router({ kBps: () => 300, oneWay: 15, seconds: 40, busy: 350 }).kBps).toBeGreaterThan(240); // (taken for a full line: 90)
  });
  it('a fast line has no limit worth a word', () => {
    expect(router({ kBps: () => 5000, oneWay: 20, seconds: 10 }).kBps).toBeGreaterThan(4300);
  });
  it('bytes that somebody waits for may queue more', () => {
    const a = router({ kBps: () => 40, oneWay: 100, seconds: 20 }), b = router({ kBps: () => 40, oneWay: 100, seconds: 20, needed: true });
    expect(b.wait).toBeGreaterThan(a.wait + 200);
  });
  it('the other side says nothing (an older app): no limit at all', () => {
    expect(router({ kBps: () => 40, oneWay: 15, seconds: 10, deaf: true }).wait).toBeGreaterThan(4000);
  });
  it('others fill the line: after some seconds the song takes its part again', () => {
    const r = router({ kBps: () => 200, oneWay: 15, seconds: 40, extra: (t) => (t > 5000 ? 700 : 0) });
    expect(r.kBps).toBeGreaterThan(130); // (only waiting: four packets in 0.7 s, 6 kB/s)
  });
  it('the receiver tells it in time, also about the last bytes', async () => {
    const said: number[] = [], g = new Got((n) => said.push(n));
    g.add(1000);
    g.add(1000);
    expect(said).toEqual([1000]);
    await sleep(90);
    expect(said).toEqual([1000, 2000]);
    for (let i = 0; i < 40; i++) g.add(16_384);
    expect(said.length).toBeGreaterThan(15);
    g.end();
  });
  it('over the channel: the listener says it; an app that does not gets the song all the same', async () => {
    const r = await sending(300_000, 10);
    await until(() => r.got() === 10 * SMALL_BLOCK);
    expect(r.said().filter((x) => x.includes('"got"')).length).toBeGreaterThan(5);
    const old = await sending(300_000, 10, true);
    await until(() => old.got() === 10 * SMALL_BLOCK);
  }, 20_000);
});
