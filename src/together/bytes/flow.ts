/**
 * How much of a song may be under way on one channel. Without this a song fills every queue on the line (half a second and
 * more in a home router), and a chat line, a pause or the clock's question stands in it: the clock was then wrong by half of
 * it (2027-01-02). The receiver says how much has come (`got`); from that come the line's rate and how long a byte takes, and
 * only as much goes out as keeps about `queueMs` waiting. No `got` (an older app, or it stopped): no limit, as before.
 */
export const QUEUE_MS = 90;
/** A fast line may hold more: a song takes seconds there. */
const queueMs = (rate: number | null) => ((rate ?? 0) > 5e5 ? 250 : QUEUE_MS);
const LEAST = 4 * 1160;
const START = 48 * 1024;
/** So much more while somebody waits for the bytes. */
const NEEDED = 24 * 1024;
/** No answer for so long: no limit until the next one. */
const SILENT_MS = 1500;
/** No more than the limit is under way and it is slow all the same, for so long: others fill the line (or it is another line now). Waiting alone would only starve the song. */
const OTHERS_MS = 5000;
const OPEN_MS = 15_000;

export class Flow {
  /** Bytes a second, from what came; null: not known. */
  rate: number | null = null;
  private sent = 0;
  private got = 0;
  private marks: { n: number; t: number }[] = [];
  private seen: { n: number; t: number }[] = [];
  /** ms between two answers. */
  private gap = 50;
  private window = START;
  private least = Infinity;
  private heard = -Infinity;
  private slow: number | null = null;
  private open = 0;
  private full = false;
  private needed = false;

  out(n: number, t: number) {
    this.marks.push({ n: (this.sent += n), t });
    if (this.sent - this.got >= this.window / 2) this.full = true;
  }
  /** May more go out? `needed`: somebody hears nothing without it. Then a full line counts more than a right clock. */
  room(t: number, needed: boolean): boolean {
    this.needed = needed;
    return t - this.heard > SILENT_MS || t < this.open || this.sent - this.got < this.window + (needed ? NEEDED : 0);
  }
  /** The receiver has `n` bytes. */
  on(n: number, t: number) {
    if (n <= this.got || n > this.sent) return;
    const came = n - this.got;
    let at = t;
    while (this.marks.length && this.marks[0].n <= n) at = this.marks.shift()!.t;
    if (t - this.heard > SILENT_MS) this.seen = []; // (a pause is no slow line)
    else this.gap += (t - this.heard - this.gap) / 10;
    this.got = n;
    this.heard = t;
    this.least = Math.min(this.least, t - at);
    // The best rate over a fifth of a second and more within the last two seconds.
    this.seen.push({ n, t });
    while (this.seen.length > 2 && t - this.seen[1].t > 2000) this.seen.shift();
    const last = this.seen.filter((x) => t - x.t >= 200).at(-1), all = last && ((n - last.n) * 1000) / (t - last.t);
    if (all) this.rate = this.rate === null || all > this.rate ? all : this.rate * 0.97 + all * 0.03;
    const wait = t - at - this.least, most = queueMs(this.rate) + Math.min(400, Math.max(0, this.gap - 80)); // (a busy page answers late: more has to be under way)
    if (wait <= most) {
      if (this.full) this.window = Math.min(this.window + came, 8e6);
      this.slow = null;
    } else if (this.rate !== null) {
      this.window = Math.max(LEAST, Math.min(this.window, (this.rate * (this.least + most)) / 1000));
      const more = this.needed ? NEEDED : 0;
      if (this.sent - n > this.window * 1.5 + more || wait < 1.2 * most + (1000 * (LEAST + more)) / this.rate) this.slow = null;
      else if (t - (this.slow ??= t) > OTHERS_MS) [this.slow, this.least, this.window, this.open] = [null, Infinity, START, t + OPEN_MS];
    }
    this.full = false;
  }
}

/** The receiver's side: says what came, at most every 50 ms or 32 KB. */
export class Got {
  private n = 0;
  private told = 0;
  private at = -Infinity;
  private timer: ReturnType<typeof setTimeout> | null = null;
  constructor(private readonly tell: (n: number) => void) {}
  add(bytes: number) {
    this.n += bytes;
    const t = performance.now();
    if (t - this.at >= 50 || this.n - this.told >= 32 * 1024) this.say();
    else this.timer ??= setTimeout(() => this.say(), 50);
  }
  private say() {
    this.end();
    this.told = this.n;
    this.at = performance.now();
    this.tell(this.n);
  }
  end() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }
}
