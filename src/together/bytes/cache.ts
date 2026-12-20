import { blockCount, blockSpan, type Manifest } from './blocks';

/**
 * M13 WP-B: the session byte cache. Verified blocks only (the fetcher hashes before `put`).
 *
 *  - Memory first, with a budget (default 256 MB; phones ~200-300 MB, EDGE-CASES F5).
 *  - Over budget: the block FARTHEST from the play position goes first; it is spilled to OPFS when a spill store is
 *    there and has room, else dropped (it is fetched again if it is ever needed). Blocks behind the play position
 *    count 3x their distance (a listener rarely goes back), blocks of songs that are not playing are farthest.
 *  - A put that would itself be the farthest block (nothing nearer to make room from) is refused: a background fill
 *    then stops instead of fetching and dropping the same blocks forever.
 *  - Wiped on end / leave / kick (and the OPFS folder on the next start, since a closed tab cannot clean up).
 *  - `whole(sid)` hands back the complete verified file as a Blob (Q8 B "keep a copy", and the Blob fallback); OPFS
 *    blocks join it as File parts (no copy in memory).
 */
export interface SpillStore {
  put(sid: string, i: number, bytes: Uint8Array): Promise<boolean>;
  get(sid: string, i: number): Promise<Uint8Array | null>;
  /** The block as a Blob (a File on disk: not read into memory). */
  blob(sid: string, i: number): Promise<Blob | null>;
  remove(sid: string, i: number): Promise<void>;
  dropSid(sid: string): Promise<void>;
  wipe(): Promise<void>;
}

export type CacheOptions = { memBudget?: number; spill?: SpillStore | null; spillBudget?: number };
export const DEFAULT_MEM_BUDGET = 256 * 1024 * 1024;
export const DEFAULT_SPILL_BUDGET = 2 * 1024 * 1024 * 1024;

type Entry = { m: Manifest; mem: Map<number, Uint8Array>; spilled: Map<number, number>; lastUse: number };

export class SessionCache {
  private readonly entries = new Map<string, Entry>();
  private memBytes = 0;
  private spillBytes = 0;
  private active: string | null = null;
  private playhead = 0;
  private useTick = 0;
  readonly memBudget: number;
  readonly spillBudget: number;
  private spill: SpillStore | null;
  /** Counters for the report (spilled, evicted, refused). */
  readonly counts = { spilled: 0, evicted: 0, refused: 0, spillFailed: 0 };

  constructor(opts: CacheOptions = {}) {
    this.memBudget = opts.memBudget ?? DEFAULT_MEM_BUDGET;
    this.spillBudget = opts.spillBudget ?? DEFAULT_SPILL_BUDGET;
    this.spill = opts.spill ?? null;
  }

  open(m: Manifest) {
    const e = this.entries.get(m.sid);
    if (e) {
      // Same sid, different bytes (the owner re-offered a changed file): drop the old blocks.
      if (e.m.size === m.size && e.m.block === m.block && e.m.hashes.every((h, i) => h === m.hashes[i])) return;
      this.drop(m.sid);
    }
    this.entries.set(m.sid, { m, mem: new Map(), spilled: new Map(), lastUse: ++this.useTick });
  }
  manifest(sid: string): Manifest | null {
    return this.entries.get(sid)?.m ?? null;
  }
  has(sid: string, i: number): boolean {
    const e = this.entries.get(sid);
    return !!e && (e.mem.has(i) || e.spilled.has(i));
  }
  async get(sid: string, i: number): Promise<Uint8Array | null> {
    const e = this.entries.get(sid);
    if (!e) return null;
    e.lastUse = ++this.useTick;
    const m = e.mem.get(i);
    if (m) return m;
    if (e.spilled.has(i) && this.spill) {
      const b = await this.spill.get(sid, i);
      // Not there (still on its way, or the disk refused it): it counts as missing again, so it is fetched.
      if (!b) e.spilled.delete(i);
      return b;
    }
    return null;
  }

  /** Where the listener is (byte offset in `sid`): eviction keeps what is near it. */
  setPlayhead(sid: string, offset: number) {
    this.active = sid;
    this.playhead = offset;
    const e = this.entries.get(sid);
    if (e) e.lastUse = ++this.useTick;
  }

  /** Larger = evicted sooner. */
  distance(sid: string, i: number): number {
    const e = this.entries.get(sid);
    if (!e) return Infinity;
    if (sid !== this.active) return 1e15 + (this.useTick - e.lastUse) * 1e6 + i;
    const [s, end] = blockSpan(i, e.m.size, e.m.block);
    if (s <= this.playhead && this.playhead < end) return 0;
    if (s > this.playhead) return s - this.playhead;
    return (this.playhead - end) * 3 + 1;
  }

  /** Keep a verified block. False = refused (it would be the first thing to go: nothing nearer can make room). */
  put(sid: string, i: number, bytes: Uint8Array): boolean {
    const e = this.entries.get(sid);
    if (!e || e.mem.has(i)) return !!e;
    const n = bytes.byteLength;
    const mine = this.distance(sid, i);
    if (e.spilled.has(i)) this.forgetSpilled(e, i);
    while (this.memBytes + n > this.memBudget) {
      const far = this.farthest('mem');
      if (!far || far.d <= mine) {
        // This block is the farthest one in memory: it goes to disk itself, or nowhere.
        if (this.makeSpillRoom(n, mine)) {
          this.spillOut(sid, e, i, bytes);
          e.lastUse = ++this.useTick;
          return true;
        }
        this.counts.refused++;
        return false;
      }
      const fe = this.entries.get(far.sid)!;
      const fb = fe.mem.get(far.i)!;
      fe.mem.delete(far.i);
      this.memBytes -= fb.byteLength;
      if (this.makeSpillRoom(fb.byteLength, far.d)) this.spillOut(far.sid, fe, far.i, fb);
      else this.counts.evicted++;
    }
    e.mem.set(i, bytes);
    e.lastUse = ++this.useTick;
    this.memBytes += n;
    return true;
  }

  private farthest(where: 'mem' | 'spill'): { sid: string; i: number; d: number } | null {
    let far: { sid: string; i: number; d: number } | null = null;
    for (const [sid, e] of this.entries) {
      for (const i of where === 'mem' ? e.mem.keys() : e.spilled.keys()) {
        const d = this.distance(sid, i);
        if (!far || d > far.d) far = { sid, i, d };
      }
    }
    return far;
  }

  /** Room on disk for `n` bytes of a block at distance `d`, dropping spilled blocks farther than it if needed. */
  private makeSpillRoom(n: number, d: number): boolean {
    if (!this.spill || n > this.spillBudget) return false;
    while (this.spillBytes + n > this.spillBudget) {
      const far = this.farthest('spill');
      if (!far || far.d <= d) return false;
      this.forgetSpilled(this.entries.get(far.sid)!, far.i);
      this.counts.evicted++;
    }
    return true;
  }

  private spillOut(sid: string, e: Entry, i: number, bytes: Uint8Array) {
    // Counted as spilled at once (so the budget loop moves on); readable from disk once written. A read in between
    // finds neither and fetches again: rare, and harmless.
    e.spilled.set(i, bytes.byteLength);
    this.spillBytes += bytes.byteLength;
    this.counts.spilled++;
    void this.spill!.put(sid, i, bytes).then(
      (ok) => {
        if (!ok && this.entries.get(sid) === e && e.spilled.has(i)) (this.forgetSpilled(e, i), this.counts.spillFailed++);
      },
      () => {
        if (this.entries.get(sid) === e && e.spilled.has(i)) (this.forgetSpilled(e, i), this.counts.spillFailed++);
      },
    );
  }
  private forgetSpilled(e: Entry, i: number) {
    const n = e.spilled.get(i) ?? 0;
    e.spilled.delete(i);
    this.spillBytes -= n;
    void this.spill?.remove(e.m.sid, i).catch(() => {});
  }

  /** The first block >= from that is not here (-1: none). */
  nextMissing(sid: string, from = 0): number {
    const e = this.entries.get(sid);
    if (!e) return -1;
    const n = blockCount(e.m.size, e.m.block);
    for (let i = Math.max(0, from); i < n; i++) if (!e.mem.has(i) && !e.spilled.has(i)) return i;
    return -1;
  }
  /** The first block >= from that IS here (n when none). */
  nextPresent(sid: string, from: number): number {
    const e = this.entries.get(sid);
    if (!e) return 0;
    const n = blockCount(e.m.size, e.m.block);
    for (let i = Math.max(0, from); i < n; i++) if (e.mem.has(i) || e.spilled.has(i)) return i;
    return n;
  }
  /** Indices of the blocks this device holds (verified). */
  held(sid: string): number[] {
    const e = this.entries.get(sid);
    return e ? [...new Set([...e.mem.keys(), ...e.spilled.keys()])] : [];
  }
  complete(sid: string): boolean {
    const e = this.entries.get(sid);
    return !!e && this.nextMissing(sid, 0) === -1;
  }

  /** The whole verified file, or null while any block is missing. */
  async whole(sid: string): Promise<Blob | null> {
    const e = this.entries.get(sid);
    if (!e || !this.complete(sid)) return null;
    const parts: BlobPart[] = [];
    for (let i = 0; i < blockCount(e.m.size, e.m.block); i++) {
      const m = e.mem.get(i);
      if (m) parts.push(m as Uint8Array<ArrayBuffer>);
      else {
        const b = this.spill ? await this.spill.blob(sid, i) : null;
        if (!b) return null;
        parts.push(b);
      }
    }
    return new Blob(parts, { type: e.m.mime });
  }

  drop(sid: string) {
    const e = this.entries.get(sid);
    if (!e) return;
    for (const b of e.mem.values()) this.memBytes -= b.byteLength;
    for (const n of e.spilled.values()) this.spillBytes -= n;
    this.entries.delete(sid);
    if (e.spilled.size) void this.spill?.dropSid(sid).catch(() => {});
    if (this.active === sid) this.active = null;
  }

  /** Delete everything (memory and OPFS). */
  async wipe() {
    for (const sid of [...this.entries.keys()]) this.drop(sid);
    this.memBytes = 0;
    this.spillBytes = 0;
    await this.spill?.wipe().catch(() => {});
  }

  stats() {
    return { memBytes: this.memBytes, spillBytes: this.spillBytes, memBudget: this.memBudget, songs: this.entries.size, ...this.counts };
  }
}
