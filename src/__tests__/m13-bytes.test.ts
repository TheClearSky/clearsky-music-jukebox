import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { BLOCK_BYTES, SMALL_BLOCK, blockCount, blockSizeFor, blockSpan, manifestFor, MAX_BLOCKS, runsOf, sha256Hex, verifyBlock, type Manifest } from '@/together/bytes/blocks';
import { SessionCache, type SpillStore } from '@/together/bytes/cache';
import type { ChannelLike } from '@/together/bytes/channel';
import { CHUNK_BYTES, decodeFrame, encodeFrame, FRAME_HEADER } from '@/together/bytes/frame';
import { ByteHub } from '@/together/bytes/hub';
import { encodeByteMessage, newSid, parseByteMessage } from '@/together/bytes/protocol';
import { headFor, parseRange } from '@/together/bytes/range';
import * as flag from '@/together/bytes/flag';
import { isFragmentedMp4, playbackPathFor } from '@/together/bytes/swBridge';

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
async function blobBytes(b: Blob) {
  return new Uint8Array(await b.arrayBuffer());
}
const same = (a: Uint8Array, b: Uint8Array) => a.byteLength === b.byteLength && a.every((v, i) => v === b[i]);

// ───────────── the flag ─────────────
describe('M13 flag', () => {
  it('is gone (2026-12-22, option A): every session runs the library; only the knobs are left', () => {
    expect(Object.keys(flag).filter((k) => /sessionLibrary|SESSION_LIBRARY|SessionSw|SW_MARK/.test(k))).toEqual([]);
    // (the knob `sync: false` led to the stream-only session too)
    expect(readFileSync('src/together/library/attach.ts', 'utf8')).not.toMatch(/knobs\.sync\b/);
    expect(readFileSync('src/together/session.ts', 'utf8')).not.toMatch(/sessionLibraryOn|\.mix\b/);
  });
});

// ───────────── framing ─────────────
describe('M13 WP-A frames', () => {
  it('round-trips req, absolute offset and bytes', () => {
    const data = bytesOf(1000);
    const f = decodeFrame(encodeFrame(7, 5 * BLOCK_BYTES + 123, data))!;
    expect(f.req).toBe(7);
    expect(f.offset).toBe(5 * BLOCK_BYTES + 123);
    expect(same(f.bytes, data)).toBe(true);
  });
  it('keeps offsets past 4 GiB exact', () => {
    const f = decodeFrame(encodeFrame(1, 2 ** 40 + 65536, new Uint8Array(4)))!;
    expect(f.offset).toBe(2 ** 40 + 65536);
  });
  it('drops foreign or broken frames', () => {
    expect(decodeFrame(new ArrayBuffer(8))).toBeNull();
    expect(decodeFrame(new ArrayBuffer(FRAME_HEADER + CHUNK_BYTES + 1))).toBeNull();
    const bad = encodeFrame(1, 0, new Uint8Array(10));
    new DataView(bad).setUint32(4, 0xdeadbeef);
    expect(decodeFrame(bad)).toBeNull();
    const neg = encodeFrame(1, 0, new Uint8Array(10));
    new DataView(neg).setFloat64(8, -1);
    expect(decodeFrame(neg)).toBeNull();
    expect(() => encodeFrame(1, 0, new Uint8Array(CHUNK_BYTES + 1))).toThrow();
  });
});

// ───────────── blocks + hashes ─────────────
describe('M13 WP-A blocks', () => {
  it('splits at absolute 1 MiB boundaries', () => {
    expect(blockCount(0, BLOCK_BYTES)).toBe(0);
    expect(blockCount(BLOCK_BYTES, BLOCK_BYTES)).toBe(1);
    expect(blockCount(BLOCK_BYTES + 1, BLOCK_BYTES)).toBe(2);
    expect(blockSpan(2, 2.5 * BLOCK_BYTES, BLOCK_BYTES)).toEqual([2 * BLOCK_BYTES, 2.5 * BLOCK_BYTES]);
  });
  it('grows the block for huge files so the manifest stays small', () => {
    expect(blockSizeFor(4e6)).toBe(SMALL_BLOCK); // (a seek waits for one block)
    expect(SMALL_BLOCK).toBe(65536); // (versions in use refuse a smaller one)
    expect(blockSizeFor(10e6)).toBe(2 * SMALL_BLOCK);
    expect(blockCount(120e6, blockSizeFor(120e6))).toBeLessThanOrEqual(512); // (its list comes before the first byte)
    expect(blockSizeFor(900e6)).toBe(BLOCK_BYTES);
    const b = blockSizeFor(10e9);
    expect(blockCount(10e9, b)).toBeLessThanOrEqual(MAX_BLOCKS);
    expect(b & (b - 1)).toBe(0);
  });
  it('hashes each block; a changed byte fails its block only', async () => {
    const data = bytesOf(2.5 * BLOCK_BYTES);
    const m = await manifestFor('song-a1', new Blob([data]), 'audio/wav', BLOCK_BYTES);
    expect(m.hashes).toHaveLength(3);
    expect(m.hashes[0]).toBe(await sha256Hex(data.subarray(0, BLOCK_BYTES)));
    const b1 = data.slice(BLOCK_BYTES, 2 * BLOCK_BYTES);
    expect(await verifyBlock(m, 1, b1)).toBe(true);
    b1[5] ^= 1;
    expect(await verifyBlock(m, 1, b1)).toBe(false);
    expect(await verifyBlock(m, 2, data.slice(2 * BLOCK_BYTES))).toBe(true);
    expect(await verifyBlock(m, 2, data.slice(2 * BLOCK_BYTES, 2.4 * BLOCK_BYTES))).toBe(false); // truncated
  });
  it('runsOf compresses block lists', () => {
    expect(runsOf([5, 1, 2, 3, 7, 6])).toEqual([[1, 4], [5, 8]]);
    expect(runsOf([])).toEqual([]);
  });
});

// ───────────── protocol ─────────────
describe('M13 WP-A protocol', () => {
  it('drops malformed, foreign and oversized messages', () => {
    expect(parseByteMessage('not json')).toBeNull();
    expect(parseByteMessage(JSON.stringify({ t: 'get', v: 1, req: 1, sid: 'x', start: 0, end: 10, prio: 0 }))).toBeNull(); // sid too short
    expect(parseByteMessage(JSON.stringify({ t: 'get', v: 1, req: 1, sid: 'abcd', start: 10, end: 10, prio: 0 }))).toBeNull(); // empty
    expect(parseByteMessage(JSON.stringify({ t: 'get', v: 2, req: 1, sid: 'abcd', start: 0, end: 10, prio: 0 }))).toBeNull();
    expect(parseByteMessage('x'.repeat(300_000))).toBeNull();
    expect(parseByteMessage(JSON.stringify({ t: 'get', v: 1, req: 1, sid: 'abcd', start: 0, end: 10, prio: 0 }))).not.toBeNull();
  });
  it('a manifest must carry one hash per block', () => {
    const h = 'a'.repeat(64);
    const ok = { t: 'manifest', v: 1, sid: 'abcd', size: BLOCK_BYTES + 1, mime: 'audio/flac', block: BLOCK_BYTES, hashes: [h, h] };
    expect(parseByteMessage(JSON.stringify(ok))).not.toBeNull();
    expect(parseByteMessage(JSON.stringify({ ...ok, hashes: [h] }))).toBeNull();
    expect(parseByteMessage(JSON.stringify({ ...ok, block: 1000 }))).toBeNull();
  });
  it('a 3500-block manifest still fits one message', () => {
    const m = { t: 'manifest' as const, v: 1 as const, sid: newSid(), size: MAX_BLOCKS * BLOCK_BYTES, mime: 'audio/wav', block: BLOCK_BYTES, hashes: Array.from({ length: MAX_BLOCKS }, () => 'f'.repeat(64)) };
    expect(encodeByteMessage(m)).not.toBeNull();
  });
  it('sids are random and URL-safe', () => {
    const a = newSid();
    expect(a).toMatch(/^[a-z0-9]{20}$/);
    expect(newSid()).not.toBe(a);
  });
});

// ───────────── range math ─────────────
describe('M13 WP-B range math', () => {
  const size = 1000;
  it('parses the forms media elements send', () => {
    expect(parseRange(null, size)).toEqual({ kind: 'full' });
    expect(parseRange('bytes=0-', size)).toEqual({ kind: 'partial', start: 0, end: 999 });
    expect(parseRange('bytes=0-1', size)).toEqual({ kind: 'partial', start: 0, end: 1 }); // Safari's probe
    expect(parseRange('bytes=500-', size)).toEqual({ kind: 'partial', start: 500, end: 999 });
    expect(parseRange('bytes=-100', size)).toEqual({ kind: 'partial', start: 900, end: 999 });
    expect(parseRange('bytes=-5000', size)).toEqual({ kind: 'partial', start: 0, end: 999 });
    expect(parseRange('bytes=10-5000', size)).toEqual({ kind: 'partial', start: 10, end: 999 });
    expect(parseRange('bytes=0-9, 20-29', size)).toEqual({ kind: 'partial', start: 0, end: 9 });
  });
  it('unsatisfiable and malformed ranges', () => {
    expect(parseRange('bytes=1000-', size)).toEqual({ kind: 'unsatisfiable' });
    expect(parseRange('bytes=-0', size)).toEqual({ kind: 'unsatisfiable' });
    expect(parseRange('bytes=0-', 0)).toEqual({ kind: 'unsatisfiable' });
    expect(parseRange('items=0-5', size)).toEqual({ kind: 'full' });
    expect(parseRange('bytes=9-3', size)).toEqual({ kind: 'full' });
  });
  it('heads: 200 / 206 / 416 with the right headers', () => {
    const full = headFor({ kind: 'full' }, size, 'audio/mpeg');
    expect(full.status).toBe(200);
    expect(full.headers['Content-Length']).toBe('1000');
    expect(full.headers['Accept-Ranges']).toBe('bytes');
    const part = headFor(parseRange('bytes=900-', size), size, 'audio/mpeg');
    expect(part.status).toBe(206);
    expect(part.headers['Content-Range']).toBe('bytes 900-999/1000');
    expect(part.headers['Content-Length']).toBe('100');
    expect([part.start, part.end]).toEqual([900, 999]);
    const bad = headFor({ kind: 'unsatisfiable' }, size, 'audio/mpeg');
    expect(bad.status).toBe(416);
    expect(bad.headers['Content-Range']).toBe('bytes */1000');
  });
});

// ───────────── cache ─────────────
function manifest(sid: string, blocks: number, block = 64 * 1024): Manifest {
  return { sid, size: blocks * block, mime: 'audio/wav', block, hashes: Array.from({ length: blocks }, () => '0'.repeat(64)) };
}
class FakeSpill implements SpillStore {
  data = new Map<string, Uint8Array>();
  async put(sid: string, i: number, b: Uint8Array) {
    this.data.set(`${sid}/${i}`, b.slice());
    return true;
  }
  async get(sid: string, i: number) {
    return this.data.get(`${sid}/${i}`) ?? null;
  }
  async blob(sid: string, i: number) {
    const b = this.data.get(`${sid}/${i}`);
    return b ? new Blob([b as Uint8Array<ArrayBuffer>]) : null;
  }
  async remove(sid: string, i: number) {
    this.data.delete(`${sid}/${i}`);
  }
  async dropSid(sid: string) {
    for (const k of [...this.data.keys()]) if (k.startsWith(sid + '/')) this.data.delete(k);
  }
  async wipe() {
    this.data.clear();
  }
}
describe('M13 WP-B cache budget + eviction', () => {
  const B = 64 * 1024;
  it('evicts the block farthest from the play position, behind counting 3x', () => {
    const c = new SessionCache({ memBudget: 4 * B });
    c.open(manifest('songa', 20));
    c.setPlayhead('songa', 10 * B);
    for (const i of [6, 9, 10, 13]) expect(c.put('songa', i, new Uint8Array(B))).toBe(true);
    // Over budget with block 11: 6 is 3*B behind -> distance 9B+1, 13 is 3B ahead -> 6 goes.
    expect(c.put('songa', 11, new Uint8Array(B))).toBe(true);
    expect(c.has('songa', 6)).toBe(false);
    expect(c.held('songa').sort((a, b) => a - b)).toEqual([9, 10, 11, 13]);
    expect(c.stats().evicted).toBe(1);
    expect(c.stats().memBytes).toBe(4 * B);
  });
  it('refuses a block that would itself be evicted first (a fill stops instead of looping)', () => {
    const c = new SessionCache({ memBudget: 2 * B });
    c.open(manifest('songa', 20));
    c.setPlayhead('songa', 0);
    c.put('songa', 0, new Uint8Array(B));
    c.put('songa', 1, new Uint8Array(B));
    expect(c.put('songa', 15, new Uint8Array(B))).toBe(false);
    expect(c.stats().refused).toBe(1);
    expect(c.held('songa').sort()).toEqual([0, 1]);
  });
  it('a song that is not playing goes before the playing one', () => {
    const c = new SessionCache({ memBudget: 3 * B });
    c.open(manifest('oldsong', 4));
    c.open(manifest('nowsong', 4));
    c.put('oldsong', 0, new Uint8Array(B));
    c.setPlayhead('nowsong', 0);
    c.put('nowsong', 0, new Uint8Array(B));
    c.put('nowsong', 3, new Uint8Array(B));
    c.put('nowsong', 1, new Uint8Array(B));
    expect(c.has('oldsong', 0)).toBe(false);
    expect(c.held('nowsong').length).toBe(3);
  });
  it('spills to the spill store when over the memory budget, and reads back from it', async () => {
    const spill = new FakeSpill();
    const c = new SessionCache({ memBudget: 2 * B, spill, spillBudget: 10 * B });
    c.open(manifest('songa', 6));
    c.setPlayhead('songa', 0);
    for (let i = 0; i < 6; i++) expect(c.put('songa', i, bytesOf(B, i + 1))).toBe(true);
    await sleep(0);
    expect(c.stats().memBytes).toBe(2 * B);
    expect(c.stats().spillBytes).toBe(4 * B);
    expect(c.stats().spilled).toBe(4);
    expect(c.complete('songa')).toBe(true);
    for (let i = 0; i < 6; i++) expect(same((await c.get('songa', i))!, bytesOf(B, i + 1))).toBe(true);
    const whole = await c.whole('songa');
    expect(whole!.size).toBe(6 * B);
    const all = await blobBytes(whole!);
    expect(same(all.subarray(5 * B), bytesOf(B, 6))).toBe(true);
    await c.wipe();
    expect(spill.data.size).toBe(0);
    expect(c.stats().memBytes + c.stats().spillBytes).toBe(0);
  });
  it('drops spilled blocks too once the spill budget is full', async () => {
    const spill = new FakeSpill();
    const c = new SessionCache({ memBudget: 2 * B, spill, spillBudget: 2 * B });
    c.open(manifest('songa', 8));
    c.setPlayhead('songa', 0);
    // Far blocks first, near ones later: the near ones push the far ones out of memory, then off the disk.
    for (let i = 5; i >= 0; i--) expect(c.put('songa', i, new Uint8Array(B))).toBe(true);
    expect(c.stats().memBytes).toBe(2 * B);
    expect(c.stats().spillBytes).toBe(2 * B);
    expect(c.stats().evicted).toBe(2);
    expect(c.held('songa').sort()).toEqual([0, 1, 2, 3]);
    // A block farther than everything held is refused (memory and disk full of nearer blocks).
    expect(c.put('songa', 7, new Uint8Array(B))).toBe(false);
  });
  it('re-opening a sid with different bytes drops the old blocks', () => {
    const c = new SessionCache();
    c.open(manifest('songa', 2));
    c.put('songa', 0, new Uint8Array(B));
    c.open({ ...manifest('songa', 2), hashes: ['1'.repeat(64), '0'.repeat(64)] });
    expect(c.has('songa', 0)).toBe(false);
  });
});

// ───────────── the transport, end to end in memory ─────────────
async function setup(opts: { owner?: Parameters<typeof hub>[0]; receiver?: Parameters<typeof hub>[0] } = {}) {
  const owner = hub(opts.owner);
  const recv = hub(opts.receiver);
  const [a, b] = pair();
  owner.addPeer('p-recv', 'recv', a);
  recv.addPeer('p-owner', 'owner', b);
  return { owner, recv, a, b };
}

describe('a device that holds a whole song serves it when its owner lost it', () => {
  it('under another id, with the same blocks; not while a block is missing, nor once one is gone', async () => {
    const data = bytesOf(3.5 * BLOCK_BYTES, 9);
    const { owner, recv } = await setup();
    await owner.server.offer('song-lost', new Blob([data]), 'audio/flac', BLOCK_BYTES);
    expect(recv.keep('song-lost', 'keep-1')).toBe(false); // nothing of it here
    await recv.fetcher.open('song-lost', 'owner');
    await recv.fetcher.whole('song-lost');
    expect(recv.keep('song-lost', 'keep-1')).toBe(true);
    owner.server.withdraw('song-lost');
    const third = hub();
    const [c, d] = pair();
    recv.addPeer('p-third', 'third', c);
    third.addPeer('p-recv2', 'recv', d);
    third.fetcher.route('song-lost', 'recv', 'keep-1');
    const m = await third.fetcher.open('song-lost', 'owner');
    expect(m.sid).toBe('song-lost');
    expect(same(await blobBytes(await third.fetcher.whole('song-lost')), data)).toBe(true);
    recv.cache.drop('song-lost');
    expect(recv.keep('song-lost', 'keep-1')).toBe(false);
    for (const h of [owner, recv, third]) h.fetcher.end();
  });
});

describe('M13 WP-A transport', () => {
  it('reads a range in the middle without fetching the whole file first, then fills the rest', async () => {
    const data = bytesOf(5.5 * BLOCK_BYTES, 3);
    const { owner, recv } = await setup({ receiver: { fill: false } });
    await owner.server.offer('song-mid', new Blob([data]), 'audio/flac', BLOCK_BYTES);
    const m = await recv.fetcher.open('song-mid', 'owner');
    expect(m.hashes).toHaveLength(6);
    const at = 3 * BLOCK_BYTES + 1234;
    const got = await recv.fetcher.read('song-mid', at, 4096);
    expect(same(got, data.subarray(at, at + 4096))).toBe(true);
    await sleep(30);
    const s = recv.fetcher.stats('song-mid')!;
    expect(s.held).toBeLessThan(6); // blocks 3.. only
    expect(recv.cache.has('song-mid', 0)).toBe(false);
    recv.fetcher.fill = true;
    const whole = await recv.fetcher.whole('song-mid');
    expect(same(await blobBytes(whole), data)).toBe(true);
    recv.fetcher.end();
    owner.fetcher.end();
  });

  it('a bad block is fetched again and never handed out', async () => {
    const data = bytesOf(4 * BLOCK_BYTES, 5);
    const { owner, recv, a } = await setup();
    await owner.server.offer('song-bad', new Blob([data]), 'audio/wav', BLOCK_BYTES);
    let corrupted = 0;
    a.tamper = (d) => {
      if (typeof d === 'string' || corrupted) return d;
      const f = decodeFrame(d)!;
      if (f.offset !== 2 * BLOCK_BYTES + 3 * CHUNK_BYTES) return d;
      corrupted++;
      const copy = d.slice(0);
      new Uint8Array(copy)[FRAME_HEADER + 10] ^= 0xff;
      return copy;
    };
    await recv.fetcher.open('song-bad', 'owner');
    const whole = await recv.fetcher.whole('song-bad');
    expect(corrupted).toBe(1);
    expect(same(await blobBytes(whole), data)).toBe(true);
    const s = recv.fetcher.stats('song-bad')!;
    expect(s.badBlocks).toBe(1);
    // A second run fetched it: at once (`refetches`), or as the gap that was left when the first run had ended already.
    expect(s.runs).toBeGreaterThanOrEqual(2);
    recv.fetcher.end();
  });

  it('a lying owner (every copy of a block bad) fails the song after three tries', async () => {
    const data = bytesOf(3 * BLOCK_BYTES, 9);
    const { owner, recv } = await setup();
    const m = await manifestFor('song-lie', new Blob([data]), 'audio/wav', BLOCK_BYTES);
    owner.server.offerWith(new Blob([data]), { ...m, hashes: [m.hashes[0], 'e'.repeat(64), m.hashes[2]] });
    await recv.fetcher.open('song-lie', 'owner');
    await expect(recv.fetcher.read('song-lie', BLOCK_BYTES + 5, 10)).rejects.toThrow(/three times/);
    expect(recv.fetcher.stats('song-lie')!.badBlocks).toBe(3);
    recv.fetcher.end();
  });

  it('resumes after the connection drops: verified blocks are kept, the rest comes over a new channel', async () => {
    const data = bytesOf(8 * BLOCK_BYTES, 11);
    const { owner, recv, a, b } = await setup();
    await owner.server.offer('song-res', new Blob([data]), 'audio/wav', BLOCK_BYTES);
    await recv.fetcher.open('song-res', 'owner');
    void recv.fetcher.read('song-res', 0, 10).catch(() => {});
    await until(() => recv.fetcher.stats('song-res')!.held >= 3);
    a.close();
    b.close();
    const heldAtDrop = recv.fetcher.stats('song-res')!.held;
    expect(heldAtDrop).toBeLessThan(8);
    await sleep(20);
    // A new connection (restartTransport / network switch): a new channel pair under new peer keys.
    const [a2, b2] = pair();
    owner.addPeer('p-recv-2', 'recv', a2);
    recv.addPeer('p-owner-2', 'owner', b2);
    const whole = await recv.fetcher.whole('song-res');
    expect(same(await blobBytes(whole), data)).toBe(true);
    const s = recv.fetcher.stats('song-res')!;
    expect(s.resumes).toBeGreaterThanOrEqual(1);
    // Only the missing blocks crossed the new channel (plus at most the block that was in flight).
    expect(a2.sentBytes).toBeLessThanOrEqual((8 - heldAtDrop + 1) * BLOCK_BYTES + 64 * 1024);
    recv.fetcher.end();
  });

  it('a read far away cancels the running fetch (a seek wins)', async () => {
    const data = bytesOf(10 * BLOCK_BYTES, 13);
    const { owner, recv } = await setup();
    await owner.server.offer('song-seek', new Blob([data]), 'audio/wav', BLOCK_BYTES);
    await recv.fetcher.open('song-seek', 'owner');
    void recv.fetcher.read('song-seek', 0, 10).catch(() => {});
    await until(() => recv.fetcher.stats('song-seek')!.held >= 1); // the run is under way (more frames on the wire)
    const got = await recv.fetcher.read('song-seek', 8 * BLOCK_BYTES + 7, 100);
    expect(same(got, data.subarray(8 * BLOCK_BYTES + 7, 8 * BLOCK_BYTES + 107))).toBe(true);
    const st = recv.fetcher.stats('song-seek')!;
    expect(st.cancels).toBeGreaterThanOrEqual(1);
    // The cancelled run's frames already on the wire were still verified and kept (salvage), not thrown away.
    await sleep(50);
    expect(recv.fetcher.stats('song-seek')!.salvagedBlocks).toBeGreaterThanOrEqual(1);
    for (const i of recv.cache.held('song-seek')) expect(same((await recv.cache.get('song-seek', i))!, data.subarray(i * BLOCK_BYTES, (i + 1) * BLOCK_BYTES))).toBe(true);
    recv.fetcher.end();
  });

  it('shares the owner fairly between two receivers fetching at once', async () => {
    const data = bytesOf(16 * BLOCK_BYTES, 17);
    const owner = hub();
    const r1 = hub();
    const r2 = hub();
    const [a1, b1] = pair();
    const [a2, b2] = pair();
    owner.addPeer('to-1', 'one', a1);
    owner.addPeer('to-2', 'two', a2);
    r1.addPeer('from-o', 'owner', b1);
    r2.addPeer('from-o', 'owner', b2);
    await owner.server.offer('song-fair', new Blob([data]), 'audio/wav', BLOCK_BYTES);
    await Promise.all([r1.fetcher.open('song-fair', 'owner'), r2.fetcher.open('song-fair', 'owner')]);
    const p1 = r1.fetcher.whole('song-fair');
    const p2 = r2.fetcher.whole('song-fair');
    let first = false;
    void Promise.race([p1, p2]).then(() => (first = true));
    // Compare only the stretch where BOTH are being served (whichever get landed first had a head start).
    // Delivered bytes (the owner's own counter counts what it queued, up to 4 MiB ahead per channel).
    const sent = () => [r1.fetcher.stats('song-fair')?.bytes ?? 0, r2.fetcher.stats('song-fair')?.bytes ?? 0];
    await until(() => sent().every((x) => x > 0));
    const base = sent();
    await until(() => first);
    const [d1, d2] = sent().map((x, k) => x - base[k]);
    expect(Math.min(d1, d2) / Math.max(d1, d2)).toBeGreaterThan(0.8);
    const [w1, w2] = await Promise.all([p1, p2]);
    expect(same(await blobBytes(w1), data) && same(await blobBytes(w2), data)).toBe(true);
    r1.fetcher.end();
    r2.fetcher.end();
  });

  it('a per-receiver rate limit holds the owner to it', async () => {
    const data = bytesOf(3 * BLOCK_BYTES, 19);
    const { owner, recv } = await setup({ owner: { perPeerBps: 8 * 1024 * 1024 } });
    await owner.server.offer('song-rate', new Blob([data]), 'audio/wav', BLOCK_BYTES);
    await recv.fetcher.open('song-rate', 'owner');
    const t0 = performance.now();
    await recv.fetcher.whole('song-rate');
    const ms = performance.now() - t0;
    // 3 MiB at 8 MiB/s after a 2 MiB burst (a quarter second of the rate): about 125 ms.
    expect(ms).toBeGreaterThan(90);
    recv.fetcher.end();
  });

  it('an unknown song fails cleanly; malformed messages are dropped', async () => {
    const { recv, b } = await setup();
    await expect(recv.fetcher.open('nosuchsong', 'owner')).rejects.toThrow(/does not have/);
    b.dispatchEvent(new MessageEvent('message', { data: '{"t":"get"}' }));
    b.dispatchEvent(new MessageEvent('message', { data: new ArrayBuffer(4) }));
    expect(recv.dropped).toBe(2);
    recv.fetcher.end();
  });

  it('a request that arrives while the owner reads a block is served at once (no lost wake-up)', async () => {
    // Regression (e2e 2026-12-19): a get landing during `await loadBlock()` of a just-cancelled run waited for the
    // 500 ms fallback timer.
    const data = bytesOf(4 * BLOCK_BYTES, 23);
    const slow = new Blob([data]);
    const lagged = { size: slow.size, type: '', slice: (a?: number, b?: number) => { const part = slow.slice(a, b); return { arrayBuffer: () => sleep(40).then(() => part.arrayBuffer()) }; } } as unknown as Blob;
    const { owner, a, b } = await setup();
    owner.server.offerWith(lagged, await manifestFor('song-lag', slow, 'audio/wav'));
    const firstAt = new Map<number, number>();
    b.addEventListener('message', (e) => {
      const d = (e as MessageEvent).data;
      if (typeof d === 'string') return;
      const f = decodeFrame(d)!;
      if (!firstAt.has(f.req)) firstAt.set(f.req, performance.now());
    });
    b.send(JSON.stringify({ t: 'get', v: 1, req: 1, sid: 'song-lag', start: 0, end: BLOCK_BYTES, prio: 2 }));
    await sleep(10); // the owner is now reading block 0
    b.send(JSON.stringify({ t: 'cancel', v: 1, req: 1 }));
    const t0 = performance.now();
    b.send(JSON.stringify({ t: 'get', v: 1, req: 2, sid: 'song-lag', start: 2 * BLOCK_BYTES, end: 3 * BLOCK_BYTES, prio: 0 }));
    await until(() => firstAt.has(2), 2000);
    expect(firstAt.get(2)! - t0).toBeLessThan(300);
    void a;
  });

  it('the song being played is not starved by the previous song still downloading (slow owner uplink)', async () => {
    const old = bytesOf(8 * BLOCK_BYTES, 29);
    const now = bytesOf(3 * BLOCK_BYTES, 31);
    const { owner, recv } = await setup({ owner: { perPeerBps: 8 * 1024 * 1024 }, receiver: { fill: false } });
    await owner.server.offer('song-old', new Blob([old]), 'audio/wav', BLOCK_BYTES);
    await owner.server.offer('song-new', new Blob([now]), 'audio/wav', BLOCK_BYTES);
    await recv.fetcher.open('song-old', 'owner');
    await recv.fetcher.open('song-new', 'owner');
    await recv.fetcher.read('song-old', 0, 10); // the old song's run (blocks 0..8) is under way
    const t0 = performance.now();
    const got = await recv.fetcher.read('song-new', BLOCK_BYTES + 5, 100);
    const ms = performance.now() - t0;
    expect(same(got, now.subarray(BLOCK_BYTES + 5, BLOCK_BYTES + 105))).toBe(true);
    // One 1 MiB block at 8 MiB/s is ~125 ms; behind the old run's 7 MiB it would be ~900 ms.
    expect(ms).toBeLessThan(500);
    recv.fetcher.end();
  });

  it('a read the element dropped (SW body cancelled) stops waiting, so the song no longer counts as wanted', async () => {
    const data = bytesOf(4 * BLOCK_BYTES, 37);
    const { owner, recv } = await setup({ owner: { perPeerBps: 2 * 1024 * 1024 }, receiver: { fill: false } });
    await owner.server.offer('song-abt', new Blob([data]), 'audio/wav', BLOCK_BYTES);
    await recv.fetcher.open('song-abt', 'owner');
    const ac = new AbortController();
    const p = recv.fetcher.read('song-abt', 3 * BLOCK_BYTES, 10, 0, ac.signal);
    await sleep(20);
    ac.abort();
    await expect(p).rejects.toThrow(/cancelled/);
    expect((recv.fetcher as unknown as { downloads: Map<string, { waiters: Map<number, unknown> }> }).downloads.get('song-abt')!.waiters.size).toBe(0);
    recv.fetcher.end();
  });

  it('a get that is not on block boundaries is refused', async () => {
    const data = bytesOf(2 * BLOCK_BYTES);
    const { owner, a, b } = await setup();
    await owner.server.offer('song-ali', new Blob([data]), 'audio/wav', BLOCK_BYTES);
    const answers: string[] = [];
    b.addEventListener('message', (e) => typeof (e as MessageEvent).data === 'string' && answers.push((e as MessageEvent).data));
    b.send(JSON.stringify({ t: 'get', v: 1, req: 5, sid: 'song-ali', start: 100, end: BLOCK_BYTES, prio: 0 }));
    await until(() => answers.length > 0);
    expect(JSON.parse(answers[0])).toMatchObject({ t: 'err', req: 5, why: 'bad-request' });
    void a;
  });

  it('after end() the received songs wait for the question at the end; wipe() deletes every byte', async () => {
    const data = bytesOf(2 * BLOCK_BYTES);
    const { owner, recv } = await setup();
    await owner.server.offer('song-end', new Blob([data]), 'audio/wav', BLOCK_BYTES);
    await recv.fetcher.open('song-end', 'owner');
    await recv.fetcher.whole('song-end');
    expect(recv.cache.stats().memBytes).toBe(2 * BLOCK_BYTES);
    recv.end();
    expect((await recv.cache.whole('song-end'))?.size).toBe(2 * BLOCK_BYTES);
    await recv.cache.wipe();
    expect(recv.cache.stats().memBytes).toBe(0);
    expect(recv.cache.held('song-end')).toEqual([]);
  });
});

// ───────────── WP-B: which path plays a song progressively ─────────────
function box(type: string, body: Uint8Array = new Uint8Array(0)): Uint8Array {
  const out = new Uint8Array(8 + body.byteLength);
  new DataView(out.buffer).setUint32(0, out.byteLength);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(body, 8);
  return out;
}
const cat = (...parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.byteLength, 0));
  let at = 0;
  for (const p of parts) (out.set(p, at), (at += p.byteLength));
  return out;
};
describe('M13 WP-B fragmented mp4 sniff (MSE branch, stubbed)', () => {
  it('ordinary m4a (moov, then mdat) plays through the service worker', () => {
    const head = cat(box('ftyp', new Uint8Array(8)), box('moov', box('trak')), box('mdat', new Uint8Array(32)));
    expect(isFragmentedMp4(head)).toBe(false);
    expect(playbackPathFor(head)).toBe('sw');
  });
  it('fragmented mp4 (mvex in moov, or a moof) is flagged for MSE', () => {
    expect(isFragmentedMp4(cat(box('ftyp', new Uint8Array(8)), box('moov', cat(box('trak'), box('mvex')))))).toBe(true);
    expect(isFragmentedMp4(cat(box('ftyp', new Uint8Array(8)), box('moov', box('trak')), box('moof')))).toBe(true);
    expect(playbackPathFor(cat(box('ftyp', new Uint8Array(8)), box('moof')))).toBe('mse');
  });
  it('anything else (mp3, ogg, flac, wav, truncated) is not mp4', () => {
    expect(isFragmentedMp4(new TextEncoder().encode('OggS....'))).toBe(false);
    expect(isFragmentedMp4(new TextEncoder().encode('ID3\u0003'))).toBe(false);
    expect(isFragmentedMp4(new Uint8Array(3))).toBe(false);
  });
});

describe('M13 WP-G: the bytes when an owner goes', () => {
  /** A receiver connected to two owners of the same file (each shared it under its own sid). */
  async function two(size = 5.5 * BLOCK_BYTES) {
    const data = bytesOf(size, 9);
    const recv = hub({ keepWaiting: true, lostRetryMs: 50 });
    const mk = async (name: string, sid: string) => {
      const o = hub();
      const [a, b] = pair();
      o.addPeer('p-recv', 'recv', a);
      recv.addPeer(`p-${name}`, name, b);
      await o.server.offer(sid, new Blob([data]), 'audio/flac');
      return { o, a };
    };
    return { data, recv, one: await mk('one', 'song-one'), twoo: await mk('two', 'song-two') };
  }
  it('the same bytes from another owner: everything held stays, the rest comes from there', async () => {
    const { data, recv, one, twoo } = await two();
    recv.fetcher.fill = false;
    await recv.fetcher.open('song-one', 'one');
    await recv.fetcher.read('song-one', 0, 100);
    await until(() => recv.cache.has('song-one', 0));
    one.a.close(); // the first owner is gone
    const read = recv.fetcher.read('song-one', 4 * BLOCK_BYTES + 5, 1000); // waits
    const before = recv.fetcher.stats('song-one')!.held;
    recv.fetcher.route('song-one', 'two', 'song-two');
    expect(same(await read, data.subarray(4 * BLOCK_BYTES + 5, 4 * BLOCK_BYTES + 1005))).toBe(true);
    recv.fetcher.fill = true;
    expect(same(await blobBytes(await recv.fetcher.whole('song-one')), data)).toBe(true);
    const s = recv.fetcher.stats('song-one')!;
    expect(s).toMatchObject({ source: 'two', failed: null, badBlocks: 0 });
    expect(before).toBeGreaterThan(0);
    for (const x of [recv, one.o, twoo.o]) x.fetcher.end();
  });
  it('withdrawn while waiting: the song waits (it does not fail) and goes on when the owner has it again', async () => {
    const { data, recv, one, twoo } = await two();
    recv.fetcher.fill = false;
    const m = await recv.fetcher.open('song-one', 'one');
    one.o.server.withdraw('song-one');
    const read = recv.fetcher.read('song-one', 2 * BLOCK_BYTES, 10);
    await until(() => recv.fetcher.stats('song-one')!.lost as boolean);
    expect(recv.fetcher.stats('song-one')!.failed).toBeNull();
    one.o.server.offerWith(new Blob([data]), { ...m, sid: 'song-one' });
    expect(same(await read, data.subarray(2 * BLOCK_BYTES, 2 * BLOCK_BYTES + 10))).toBe(true);
    for (const x of [recv, one.o, twoo.o]) x.fetcher.end();
  });
  it('this device has the same file itself: the rest is read from it (checked); another file is not taken', async () => {
    const { data, recv, one, twoo } = await two();
    recv.fetcher.fill = false;
    await recv.fetcher.open('song-one', 'one');
    one.a.close();
    const wrong = data.slice();
    wrong[3 * BLOCK_BYTES] ^= 255;
    recv.fetcher.adopt('song-one', new Blob([wrong]));
    const read = recv.fetcher.read('song-one', 3 * BLOCK_BYTES, 10);
    await sleep(50);
    expect(recv.cache.has('song-one', 3)).toBe(false);
    recv.fetcher.adopt('song-one', new Blob([data]));
    expect(same(await read, data.subarray(3 * BLOCK_BYTES, 3 * BLOCK_BYTES + 10))).toBe(true);
    for (const x of [recv, one.o, twoo.o]) x.fetcher.end();
  });
  it('the right file comes while another one is still being checked: it is not thrown away with it', async () => {
    const { data, recv, one, twoo } = await two();
    recv.fetcher.fill = false;
    await recv.fetcher.open('song-one', 'one');
    one.a.close();
    const wrong = data.slice();
    wrong[3 * BLOCK_BYTES] ^= 255;
    // The wrong file's disk is slow: its bytes arrive only after the right file was adopted.
    const slow = new Blob([wrong]);
    let reading = false;
    let go = () => {};
    const gate = new Promise<void>((ok) => (go = ok));
    slow.slice = (from, to) => {
      const part = new Blob([wrong]).slice(from, to);
      const bytes = part.arrayBuffer.bind(part);
      part.arrayBuffer = async () => ((reading = true), await gate, bytes());
      return part;
    };
    recv.fetcher.adopt('song-one', slow);
    const read = recv.fetcher.read('song-one', 3 * BLOCK_BYTES, 10);
    await until(() => reading);
    recv.fetcher.adopt('song-one', new Blob([data]));
    go();
    expect(same(await read, data.subarray(3 * BLOCK_BYTES, 3 * BLOCK_BYTES + 10))).toBe(true);
    for (const x of [recv, one.o, twoo.o]) x.fetcher.end();
  });
});
