/**
 * How fast song bytes arrive, counted only while something is really on its way: the time without an open request is no slow line.
 * Measured from piece to piece (the first one only starts the clock: nobody knows how long it took), and handed on once
 * there is enough of it. What comes at once after the page stood still says nothing and is left out.
 */
export const ENOUGH_MS = 4000;
export const ENOUGH_BYTES = 256 * 1024;
/** Two beats further apart than this: the page stood still. */
const STOOD_MS = 3000;

export class Meter {
  private last: number | null = null;
  private ms = 0;
  private bytes = 0;
  private n = 0;
  private beat: number | null = null;
  constructor(private readonly tell: (x: { bps: number; ms: number; at: number }) => void) {}

  private clear() {
    this.last = null;
    this.ms = this.bytes = this.n = 0;
  }
  /** Nothing was on its way until now: that time does not count. */
  pause() {
    this.last = null;
  }
  frame(bytes: number, t: number) {
    if (this.beat !== null && t - this.beat > STOOD_MS) return this.clear();
    if (this.last !== null) {
      this.ms += t - this.last;
      this.bytes += bytes;
      this.n++;
    }
    this.last = t;
    if (this.n < 3 || (this.ms < ENOUGH_MS && this.bytes < ENOUGH_BYTES)) return;
    const x = { bps: (this.bytes * 1000) / Math.max(1, this.ms), ms: this.ms, at: t };
    this.ms = this.bytes = this.n = 0;
    this.tell(x);
  }
  /** About twice a second, from a timer. */
  tick(t: number) {
    if (this.beat !== null && t - this.beat > STOOD_MS) this.clear();
    this.beat = t;
  }
}
