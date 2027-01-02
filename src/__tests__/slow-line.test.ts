import { describe, expect, it } from 'vitest';
import { SMALL_BLOCK } from '@/together/bytes/blocks';
import { SessionCache } from '@/together/bytes/cache';
import type { ChannelLike } from '@/together/bytes/channel';
import { ByteHub } from '@/together/bytes/hub';

/**
 * 2027-01-01, "data isn't downloading for phone": a phone behind a slow relay (about 10 KB/s). Which song comes next kept
 * changing there, and every change threw away the piece that was half here: nothing was ever finished.
 */
class SlowChannel extends EventTarget implements ChannelLike {
  readyState: RTCDataChannelState = 'open';
  bufferedAmount = 0;
  bufferedAmountLowThreshold = 0;
  binaryType: BinaryType = 'arraybuffer';
  other: SlowChannel | null = null;
  /** So much of the song went out, counted in pieces of 16 KB (the real ones are smaller on a slow line). */
  get frames() {
    return Math.floor(this.bytes / 16_384);
  }
  private bytes = 0;
  private queue: (ArrayBuffer | string)[] = [];
  private timer: ReturnType<typeof setTimeout> | null = null;
  constructor(private readonly frameMs: number) {
    super();
  }
  send(data: ArrayBuffer | string) {
    this.bufferedAmount += typeof data === 'string' ? data.length : data.byteLength;
    this.queue.push(data);
    this.next();
  }
  private next() {
    if (this.timer || !this.queue.length) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      const data = this.queue.shift()!;
      const before = this.bufferedAmount;
      this.bufferedAmount -= typeof data === 'string' ? data.length : data.byteLength;
      if (typeof data !== 'string') this.bytes += data.byteLength - 16;
      this.other?.dispatchEvent(new MessageEvent('message', { data }));
      if (before > this.bufferedAmountLowThreshold && this.bufferedAmount <= this.bufferedAmountLowThreshold) this.dispatchEvent(new Event('bufferedamountlow'));
      this.next();
    }, typeof this.queue[0] === 'string' ? 0 : (this.frameMs * this.queue[0].byteLength) / 16_400);
  }
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (fn: () => boolean, ms = 4000) => {
  for (const end = Date.now() + ms; !fn(); await sleep(2)) if (Date.now() > end) throw new Error('timeout');
};
const song = (n: number) => new Blob([new Uint8Array(n * SMALL_BLOCK).map((_, i) => (i * 31 + n) & 255)]);
async function line(frameMs: number, stallMs?: number) {
  const make = () => new ByteHub({ cache: new SessionCache({ memBudget: 64 * 1024 * 1024 }), haveEveryMs: 0, adaptiveWater: true, keepWaiting: true, ...(stallMs ? { stallMs } : {}) });
  const [owner, phone, a, b] = [make(), make(), new SlowChannel(frameMs), new SlowChannel(0)];
  [a.other, b.other] = [b, a];
  owner.addPeer('p-phone', 'phone', a);
  phone.addPeer('p-owner', 'owner', b);
  await owner.server.offer('song-a', song(2), 'audio/wav', SMALL_BLOCK);
  await owner.server.offer('song-b', song(2), 'audio/wav', SMALL_BLOCK);
  return { owner, phone, wire: a, back: b, end: () => (phone.fetcher.end(), owner.fetcher.end()) };
}
const ahead = (sid: string) => ({ sid, source: 'owner', bytes: null, prio: 3 as const });

describe('a slow line to a phone', () => {
  it('a piece that is half here is finished, however often the next song changes', async () => {
    const { phone, wire, end } = await line(20);
    const held = () => phone.cache.held('song-a').length + phone.cache.held('song-b').length;
    for (let i = 0; i < 10; i++) {
      phone.fetcher.ahead(null, ahead(i % 2 ? 'song-b' : 'song-a'));
      const from = wire.frames;
      await until(() => wire.frames >= from + 2 || held() === 4); // (a piece is 4 frames and more)
    }
    expect(held()).toBeGreaterThanOrEqual(3);
    end();
  });
  it('nothing is sent twice for it', async () => {
    const { phone, wire, end } = await line(5);
    phone.fetcher.ahead(null, ahead('song-a'));
    await until(() => wire.frames >= 2);
    phone.fetcher.ahead(null, ahead('song-b'));
    await until(() => phone.cache.complete('song-b'));
    phone.fetcher.ahead(null, ahead('song-a'));
    await until(() => phone.cache.complete('song-a'));
    await sleep(60);
    expect(wire.frames).toBeLessThanOrEqual(4 * Math.ceil(SMALL_BLOCK / 16_384) + 3);
    end();
  });
  it('the song somebody waits for still goes first', async () => {
    const { phone, end } = await line(10);
    phone.fetcher.ahead(null, ahead('song-a'));
    await until(() => (phone.fetcher.stats('song-a')?.bytes ?? 0) > 0);
    await phone.fetcher.open('song-b', 'owner');
    await phone.fetcher.read('song-b', 0, 10);
    expect(phone.cache.held('song-a').length).toBeLessThan(2);
    end();
  });
});

describe('2027-01-01: a line that goes quiet, or is only slow', () => {
  it('quiet for a moment and back on the same channel: what was asked for comes, nothing is sent twice', async () => {
    const { phone, wire, back, end } = await line(15);
    phone.fetcher.ahead(null, ahead('song-a'));
    await until(() => wire.frames >= 2);
    phone.quietPeer('p-owner');
    expect(phone.channelOf('owner')).toBeNull(); // (nothing new is asked on it)
    await sleep(40);
    phone.addPeer('p-owner', 'owner', back);
    expect(phone.channelOf('owner')).not.toBeNull();
    await until(() => phone.cache.complete('song-a'));
    await sleep(60);
    expect(wire.frames).toBeLessThanOrEqual(2 * Math.ceil(SMALL_BLOCK / 16_384) + 3);
    end();
  });
  it('a channel that closed while it was quiet is gone for good', async () => {
    const { phone, back, end } = await line(5);
    back.readyState = 'closed';
    phone.quietPeer('p-owner');
    expect(phone.peerList()).toHaveLength(0);
    end();
  });
  it('the first bytes take longer than the patience for a stall: waited for, not thrown away and asked for anew', async () => {
    const { phone, wire, end } = await line(450, 200);
    const asks: number[] = [];
    const send = (phone.channelOf('owner')!.chan as SlowChannel).send;
    (phone.channelOf('owner')!.chan as SlowChannel).send = function (d: ArrayBuffer | string) {
      if (typeof d === 'string' && d.includes('"get"')) asks.push((JSON.parse(d) as { req: number }).req);
      send.call(this, d);
    };
    phone.fetcher.ahead(null, ahead('song-a'));
    await until(() => wire.frames >= 1);
    await sleep(10);
    expect(new Set(asks).size).toBe(1);
    end();
  });
});
