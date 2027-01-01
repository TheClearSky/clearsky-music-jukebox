import type { LightReply } from '../bytes/protocol';
import { needOf, type Kbps } from './level';

/**
 * The OWNER's side: the lighter copies of its songs, made when a listener asks, one at a time. Only in memory, within a budget, and gone
 * with the session. A copy is offered like any song (its own block hashes), under an id made from the song's. The
 * answer "no" is never a problem: that listener takes the song as it is.
 */
export const lightId = (sid: string, kbps: Kbps) => `l${kbps}-${sid}`;
/** A copy must be clearly smaller than the song, or it is not worth it. */
export const SMALLER = 0.8;
const WAIT_MAX = 4;
const NO_ROOM = 'no room';
/** A copy somebody took bytes of this lately is not thrown away. */
const IN_USE_MS = 120_000;
/** Making one takes some seconds. An encoder that has not answered after this long, and a quarter of the song, never will. */
const MAKE_MS = 30_000;
const STUCK = 'the encoder did not answer';

export type ShelfDeps = {
  /** One of this device's shared songs: its file and length (s). */
  song(sid: string): { blob: Blob; sec: number } | null;
  can(): Promise<boolean>;
  make(blob: Blob, kbps: Kbps, sec: number, signal: AbortSignal): Promise<Blob>;
  offer(id: string, copy: Blob): Promise<unknown>;
  withdraw(id: string): void;
  tell(member: string, m: LightReply): void;
  /** Resolves when this device has nothing better to do. */
  idle(): Promise<void>;
  longest: number;
  budget: number;
  log(event: string, data?: Record<string, unknown>): void;
  now(): number;
};
type Copy = { sid: string; kbps: Kbps; for: Set<string>; state: 'wait' | 'ready' | 'no'; why?: string; size: number; usedAt: number };

export class Shelf {
  private readonly copies = new Map<string, Copy>();
  private busy: { id: string; stop: AbortController } | null = null;
  private ended = false;
  constructor(private readonly d: ShelfDeps) {}

  ask(member: string, sid: string, kbps: Kbps) {
    if (this.ended) return;
    const id = lightId(sid, kbps), had = this.copies.get(id);
    if (had) {
      if (had.state === 'wait') had.for.add(member);
      had.usedAt = this.d.now();
      return this.answer(member, had);
    }
    const s = this.d.song(sid);
    const c: Copy = { sid, kbps, for: new Set([member]), state: 'wait', size: 0, usedAt: this.d.now() };
    // (a song that is still being read after a reload may come: that "no" is not for good)
    if (!s) return this.answer(member, { ...c, state: 'no', why: 'later' });
    const no = !(s.sec > 0) ? 'length unknown' : s.sec > this.d.longest ? 'too long' : needOf(kbps) * s.sec > SMALLER * s.blob.size ? 'small already' : null;
    if (no) return this.answer(member, { ...c, state: 'no', why: no });
    this.copies.set(id, c);
    // One listener asks for a few songs at a time; what it asked for first is not wanted any more.
    const mine = [...this.copies].filter(([k, x]) => x.state === 'wait' && x.for.has(member) && k !== this.busy?.id);
    for (const [k, x] of mine.slice(0, Math.max(0, mine.length - WAIT_MAX))) {
      x.for.delete(member);
      this.answer(member, { ...x, state: 'no', why: 'later' });
      if (!x.for.size) this.copies.delete(k);
    }
    this.answer(member, c);
    void this.work();
  }
  private answer(member: string, c: Copy) {
    this.d.tell(member, { t: 'lited', v: 1, sid: c.sid, kbps: c.kbps, is: c.state, ...(c.why ? { why: c.why.slice(0, 60) } : {}) });
  }
  private async work() {
    if (this.busy) return;
    for (;;) {
      const next = [...this.copies].find(([, c]) => c.state === 'wait');
      if (!next || this.ended) return;
      const [id, c] = next, stop = new AbortController();
      this.busy = { id, stop };
      const t0 = this.d.now();
      let copy: Blob | null = null;
      try {
        if (!(await this.d.can())) throw new Error('this browser makes none');
        await this.d.idle();
        const s = this.d.song(c.sid);
        if (!s) throw new Error('not here');
        let timer: ReturnType<typeof setTimeout> | undefined;
        const stuck = new Promise<never>((_, no) => (timer = setTimeout(() => (no(new Error(STUCK)), stop.abort()), MAKE_MS + s.sec * 250)));
        copy = await Promise.race([this.d.make(s.blob, c.kbps, s.sec, stop.signal), stuck]).finally(() => clearTimeout(timer));
        if (copy.size > SMALLER * s.blob.size) throw new Error('small already');
        if (!this.room(copy.size)) throw new Error(NO_ROOM);
        await this.d.offer(id, copy);
        c.state = 'ready';
        c.size = copy.size;
      } catch (e) {
        c.state = 'no';
        c.why = e instanceof Error ? e.message : 'failed';
      }
      this.busy = null;
      // (there may be room again later, and the encoder may work again)
      if ((c.why === NO_ROOM || c.why === STUCK) && this.copies.get(id) === c) {
        this.copies.delete(id);
        for (const m of c.for) this.answer(m, { ...c, why: 'later' });
        this.d.log('light: copy', { kbps: c.kbps, is: 'no', why: c.why });
        continue;
      }
      if (this.ended || this.copies.get(id) !== c) {
        if (c.state === 'ready') this.d.withdraw(id);
        continue;
      }
      c.usedAt = this.d.now();
      this.d.log('light: copy', { kbps: c.kbps, is: c.state, ...(c.why ? { why: c.why } : { kB: Math.round(c.size / 1000) }), ms: Math.round(this.d.now() - t0) });
      for (const m of c.for) this.answer(m, c);
      c.for.clear();
    }
  }
  /** Throws away the copies that were not used for the longest time. False: everything here is in use. */
  private room(size: number): boolean {
    const ready = [...this.copies].filter(([, c]) => c.state === 'ready').sort(([, a], [, b]) => a.usedAt - b.usedAt);
    let sum = ready.reduce((n, [, c]) => n + c.size, size);
    for (const [id, c] of ready) {
      if (sum <= this.d.budget) break;
      if (this.d.now() - c.usedAt < IN_USE_MS) continue;
      this.copies.delete(id);
      this.d.withdraw(id);
      sum -= c.size;
    }
    return sum <= this.d.budget;
  }
  /** Somebody takes bytes of a copy. */
  used(id: string) {
    const c = this.copies.get(id);
    if (c) c.usedAt = this.d.now();
  }
  /** The song is not shared any more. */
  drop(sid: string) {
    for (const [id, c] of this.copies) {
      if (c.sid !== sid) continue;
      this.copies.delete(id);
      if (this.busy?.id === id) this.busy.stop.abort();
      if (c.state === 'ready') this.d.withdraw(id);
      for (const m of c.for) this.answer(m, { ...c, state: 'no', why: 'later' });
    }
  }
  end() {
    this.ended = true;
    this.busy?.stop.abort();
    for (const [id, c] of this.copies) if (c.state === 'ready') this.d.withdraw(id);
    this.copies.clear();
  }
  stats() {
    return [...this.copies].map(([id, c]) => ({ id, is: c.state, why: c.why, size: c.size }));
  }
}
