import { describe, expect, it } from 'vitest';
import { BLOCK_BYTES } from '@/together/bytes/blocks';
import { SessionCache, type SpillStore } from '@/together/bytes/cache';
import type { ChannelLike } from '@/together/bytes/channel';
import { CHUNK_BYTES, encodeFrame } from '@/together/bytes/frame';
import { ByteHub } from '@/together/bytes/hub';

// ───────────── an in-memory data channel pair (ordered, reliable, with bufferedAmount) ─────────────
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

// ───────────── the flag ─────────────
class SlowSpill implements SpillStore {
  data = new Map<string, Uint8Array>();
  constructor(private mode: 'slow' | 'wiped') {}
  async put(sid: string, i: number, b: Uint8Array) { if (this.mode === 'slow') await sleep(300); this.data.set(`${sid}/${i}`, b.slice()); return true; }
  async get(sid: string, i: number) { return this.data.get(`${sid}/${i}`) ?? null; }
  async blob() { return null; }
  async remove(sid: string, i: number) { this.data.delete(`${sid}/${i}`); }
  async dropSid() {}
  async wipe() { this.data.clear(); }
}
const race = <T,>(p: Promise<T>, ms: number) => Promise.race([p.then(() => 'answered' as const, (e: Error) => 'rejected: ' + e.message), sleep(ms).then(() => 'HUNG' as const)]);

describe('song transfer: comes back, and only listens to who it asked', () => {
  it('a song that got no answer opens again once its owner is back', async () => {
    const recv = hub({ metaRetryMs: 10, keepWaiting: true });
    expect(await race(recv.fetcher.open('song-x1', 'owner'), 1000)).toMatch(/no answer from the owner/);
    const owner = hub();
    await owner.server.offer('song-x1', new Blob([bytesOf(1000)]), 'audio/wav');
    const [a, b] = pair();
    owner.addPeer('p-r', 'recv', a);
    recv.addPeer('p-o', 'owner', b); // the owner is back, direct
    expect(await race(recv.fetcher.open('song-x1', 'owner'), 1500)).toBe('answered');
    recv.fetcher.end(); owner.fetcher.end();
  });
  it('an early "unknown" (the owner still reads its files after a reload) is not final', async () => {
    const recv = hub({ metaRetryMs: 10, keepWaiting: true });
    const owner = hub();
    const [a, b] = pair();
    owner.addPeer('p-r', 'recv', a); recv.addPeer('p-o', 'owner', b);
    expect(await race(recv.fetcher.open('song-x2', 'owner'), 1000)).toMatch(/no answer from the owner/);
    await owner.server.offer('song-x2', new Blob([bytesOf(1000)]), 'audio/wav');
    expect(await race(recv.fetcher.open('song-x2', 'owner'), 1500)).toBe('answered');
    recv.fetcher.end(); owner.fetcher.end();
  });
  it(`two owners of one file: the song opens under the other owner's id too`, async () => {
    const data = bytesOf(3 * BLOCK_BYTES, 9);
    const recv = hub({ metaRetryMs: 10, keepWaiting: true });
    const mk = async (name: string, sid: string) => { const o = hub(); const [a, b] = pair(); o.addPeer('p-recv', 'recv', a); recv.addPeer(`p-${name}`, name, b); await o.server.offer(sid, new Blob([data]), 'audio/flac'); return { o, a }; };
    const one = await mk('one', 'song-one'); const two = await mk('two', 'song-two');
    await recv.fetcher.open('song-one', 'one');
    one.a.close();
    recv.fetcher.route('song-one', 'two', 'song-two');
    expect(await race(recv.fetcher.open('song-two', 'two'), 2000)).toBe('answered');
    for (const x of [recv, one.o, two.o]) x.fetcher.end();
  });
  it(`another member's "withdrawn" for somebody else's request is ignored`, async () => {
    const data = bytesOf(6 * BLOCK_BYTES, 3);
    const recv = hub();
    const owner = hub({ perPeerBps: 2 * 1024 * 1024 });
    const [a, b] = pair();
    owner.addPeer('p-r', 'recv', a); recv.addPeer('p-o', 'owner', b);
    const [ma, mb] = pair();
    recv.addPeer('p-m', 'mallory', mb);
    await owner.server.offer('song-v', new Blob([data]), 'audio/wav');
    await recv.fetcher.open('song-v', 'owner');
    const read = race(recv.fetcher.read('song-v', 5 * BLOCK_BYTES, 10), 3000);
    for (let r = 1; r < 10; r++) ma.send(JSON.stringify({ t: 'err', v: 1, req: r, why: 'withdrawn' }));
    expect(await read).toBe('answered');
    recv.fetcher.end(); owner.fetcher.end();
  });
  it(`another member's frames for somebody else's request are ignored`, async () => {
    const data = bytesOf(6 * BLOCK_BYTES, 3);
    const recv = hub({ keepWaiting: true });
    const owner = hub({ perPeerBps: 300 * 1024 });
    const [a, b] = pair();
    owner.addPeer('p-r', 'recv', a); recv.addPeer('p-o', 'owner', b);
    const [ma, mb] = pair();
    recv.addPeer('p-m', 'mallory', mb);
    await owner.server.offer('song-v', new Blob([data]), 'audio/wav');
    await recv.fetcher.open('song-v', 'owner');
    const read = race(recv.fetcher.read('song-v', 0, 10), 8000);
    const R = recv.fetcher as unknown as { runs: Map<number, { run: { next: number } }> };
    const t = setInterval(() => { for (const [req, { run }] of R.runs) { const left = BLOCK_BYTES - (run.next % BLOCK_BYTES); for (let o = 0; o < left; o += CHUNK_BYTES) mb.dispatchEvent(new MessageEvent('message', { data: encodeFrame(req, run.next, new Uint8Array(Math.min(CHUNK_BYTES, left - o))) })); } }, 20);
    const r = await read; clearInterval(t); void ma;
    expect([r, recv.fetcher.stats('song-v')!.failed]).toEqual(['answered', null]);
    recv.fetcher.end(); owner.fetcher.end();
  });
  for (const mode of ['slow', 'wiped'] as const) it(`a block that is ${mode === 'slow' ? 'still being written to' : 'gone from'} the disk is fetched again`, async () => {
    const data = bytesOf(3 * BLOCK_BYTES, 3);
    const spill = new SlowSpill(mode);
    const recv = hub({ cache: new SessionCache({ memBudget: BLOCK_BYTES, spill }), fill: true });
    const owner = hub(); const [a, b] = pair();
    owner.addPeer('p-r', 'recv', a); recv.addPeer('p-o', 'owner', b);
    await owner.server.offer('song-s', new Blob([data]), 'audio/wav');
    await recv.fetcher.open('song-s', 'owner');
    await recv.fetcher.read('song-s', 0, 10);
    await until(() => recv.cache.complete('song-s'));
    if (mode === 'wiped') { await sleep(10); await spill.wipe(); }
    expect(await race(recv.fetcher.read('song-s', 2 * BLOCK_BYTES, 10), 4000)).toBe('answered');
    recv.fetcher.end(); owner.fetcher.end();
  });
});
