import { blockCount, blockOf, blockSizeFor, blockSpan, manifestFor, MAX_BLOCK, MAX_BLOCKS, MIN_BLOCK, verifyBlock, type Manifest } from './blocks';
import { HIGH_WATER, LOW_WATER, type ChannelLike } from './channel';
import { Flow } from './flow';
import { CHUNK_BYTES, encodeFrame, FRAME_HEADER, SEND_BYTES } from './frame';
import { indexOfFile, type OggIndex } from './oggIndex';
import { encodeByteMessage, packIndex, type ByteMessage, type GetMessage } from './protocol';

/**
 * M13 WP-A, the OWNER side: serves byte ranges of the files this device offers to every receiver that asks.
 *
 *  - One scheduler for all receivers: round robin, one frame per receiver per turn (fair sharing of the
 *    owner's uplink when several members fetch at once, EDGE-CASES M7); inside one receiver the lowest `prio` wins,
 *    then the newest request (a seek, prio 0, overtakes a prefetch or an older run at the next frame).
 *  - Backpressure per channel on `bufferedAmount` (high 4 MiB / low 1 MiB). With `adaptiveWater` the high mark
 *    follows a quarter second of the measured drain rate (min 32 KiB; `shortQueue: false`: 1 s, min 256 KiB), so a seek on a
 *    slow link does not wait behind what was queued before it (2026-12-30: 3.8 s of every seek at 80 KB/s).
 *  - Small pieces on a slow line (`pieceFor`): the browser puts one whole message of each channel on the line in turn, so a
 *    chat line or a clock question waits for the song piece before it (2027-01-02: 16 KB pieces made it 1.5 to 4 s at 40 kB/s).
 *  - Optional rate limits: per receiver and in total (token buckets).
 *  - Reads the file one block at a time (Blob.slice: a File from a folder is never copied whole).
 *  - M13 WP-G: `verifyOwn` checks each block it reads against the manifest, so a file that changed on this device is never
 *    sent (`onBad`); `hold()` ... `release()` parks requests for songs it does not have yet (a reloaded owner reading its
 *    files again) instead of answering `unknown`.
 */
export type ServerOptions = {
  perPeerBps?: number | null;
  totalBps?: number | null;
  adaptiveWater?: boolean;
  /** Queue little (default on). */
  shortQueue?: boolean;
  /** Send where each second is with the song (default on). */
  sendIndex?: boolean;
  verifyOwn?: boolean;
  /** A receiver asks for this song (the owner may check that the file is still the same). */
  onServe?: (sid: string) => void;
  /** A piece of it is on its way to somebody. */
  onRead?: (sid: string) => void;
  /** A block could not be read, or is not what was shared (F7). */
  onBad?: (sid: string, why: 'read' | 'changed') => void;
  log?: (event: string, data?: Record<string, unknown>) => void;
};

/** `part`: only some of its blocks are here (a song its owner left behind): the others are "not here", not a read error. */
type Offer = { blob: Blob; manifest: Manifest; part?: boolean; /** Made when somebody first asks for the song. */ index?: Promise<OggIndex | null> };
type Job = { req: number; sid: string; next: number; end: number; prio: number; seq: number; buf: { start: number; bytes: Uint8Array } | null; at: number; sentFirst: boolean; /** Its priority holds up to this byte, then `low` again. */ until?: number; low?: number };
type Bucket = { rate: number; tokens: number; last: number; cap: number };
type PeerOut = {
  key: string;
  chan: ChannelLike;
  jobs: Job[];
  sent: number;
  bucket: Bucket | null;
  even: Bucket | null;
  flow: Flow | null;
  high: number;
  low: number;
  drain: { t: number; acked: number; buffered: number; bps: number | null };
  /** How fast its bytes go out (null: not known yet), also when the line never fills up. */
  rate: number | null;
  onLow: () => void;
  /** Songs whose index it has. */
  told: Set<string>;
  /** The requests it made on this channel: a repeat (its first copy was only slow) starts nothing twice. */
  asked: Set<number>;
  /** What its bytes waited for since it was last told (ms): its own full line, or others. And how it looked last. */
  pace: { full: number; else: number; was: 'full' | 'else' | null; at: number; acked: number; last: { full: boolean; bps: number; at: number } | null };
  /** When its turn before the others began, and when it last asked for one. */
  firstSince: number;
  firstSeen: number;
};

const now = () => performance.now();
const START_HIGH = 32 * 1024;
const LONG_HIGH = 256 * 1024;
/** What one packet of a data channel carries in Chrome (the rest of a packet would go out empty). */
const PACKET = 1160;
/** A piece takes the line for about so long. */
const PIECE_MS = 25;
/** How much goes out at once on a line of `bps` bytes/s (null: not known yet, so small). */
export function pieceFor(bps: number | null): number {
  const n = bps === null ? 2 : Math.max(1, Math.round((bps * PIECE_MS) / 1000 / PACKET));
  return Math.min(SEND_BYTES, n * PACKET - FRAME_HEADER);
}
function bucket(rate: number | null | undefined): Bucket | null {
  if (!rate || rate <= 0) return null;
  const cap = Math.max(CHUNK_BYTES, rate / 4);
  return { rate, tokens: cap, last: now(), cap };
}
/** One receiver gets at most this (bytes/s), in an even flow. Without it a very fast line (the same network, the same computer) has
 *  megabytes under way; on a busy computer the whole connection then stood still for up to 7 s, and every small message with it (2027-01-02). */
const EVEN_BPS = 8e6;
/** So much at once: what goes out between two turns of a slow timer. */
const EVEN_BURST = 128 * 1024;
/** A turn that comes this late: the page's timers run once a second. Then more goes out at once. */
const LATE_MS = 700;
function refill(b: Bucket) {
  const t = now();
  b.tokens = Math.max(b.tokens, Math.min(b.cap, b.tokens + ((t - b.last) / 1000) * b.rate));
  b.last = t;
}
/** A receiver hears this often what holds its bytes back (light/level.ts: a slow line makes its songs lighter). */
const PACE_MS = 2000;
/** What others got before counts for so long. */
const PACE_OLD_MS = 6000;
/** So long the seconds that somebody waits for go before everything else. */
const FIRST_MS = 8000;
/** ... and it gets such a turn again after so long without asking. */
const FIRST_REST_MS = 3000;
/** ms until `n` bytes may go (0 = now). */
function waitFor(b: Bucket | null, n: number): number {
  if (!b) return 0;
  refill(b);
  return b.tokens >= n ? 0 : ((n - b.tokens) / b.rate) * 1000;
}

export class ByteServer {
  private readonly offers = new Map<string, Offer>();
  private readonly peers = new Map<string, PeerOut>();
  private total: Bucket | null;
  private perPeerBps: number | null;
  private readonly adaptive: boolean;
  private readonly least: number;
  private readonly short: boolean;
  private running = false;
  private wakeUp: (() => void) | null = null;
  /** A wake that came while the loop was busy (reading a block): the loop looks again instead of sleeping. */
  private kicked = false;
  private seq = 0;
  private rr = 0;
  /** Bytes sent per receiver key (stats). */
  readonly sentBy = new Map<string, number>();

  private readonly log: ServerOptions['log'];
  private holding = false;
  private parked: { key: string; m: ByteMessage }[] = [];
  constructor(private readonly opts: ServerOptions = {}) {
    this.log = opts.log;
    this.total = bucket(opts.totalBps);
    this.perPeerBps = opts.perPeerBps ?? null;
    this.adaptive = opts.adaptiveWater ?? true;
    const short = opts.shortQueue ?? true;
    this.least = short ? START_HIGH : LONG_HIGH;
    this.short = short;
  }

  /** Offer a file under `sid`; hashes every block (the manifest). */
  async offer(sid: string, blob: Blob, mime: string, block?: number): Promise<Manifest> {
    // A requested block size must be a power of two in [64 KiB, 64 MiB] and keep the hash list within MAX_BLOCKS.
    const ok = block && block >= MIN_BLOCK && block <= MAX_BLOCK && (block & (block - 1)) === 0 && blockCount(blob.size, block) <= MAX_BLOCKS;
    const manifest = await manifestFor(sid, blob, mime, ok ? block : blockSizeFor(blob.size));
    this.offers.set(sid, { blob, manifest });
    return manifest;
  }
  /** Offer with a manifest made elsewhere (tests: a lying manifest; later WP-C may hash once at share time). */
  offerWith(blob: Blob, manifest: Manifest, part = false, index?: OggIndex | null) {
    this.offers.set(manifest.sid, { blob, manifest, part, index: index === undefined ? undefined : Promise.resolve(index) });
  }
  manifest(sid: string): Manifest | null {
    return this.offers.get(sid)?.manifest ?? null;
  }
  isPart(sid: string): boolean {
    return !!this.offers.get(sid)?.part;
  }
  withdraw(sid: string) {
    this.offers.delete(sid);
    for (const p of this.peers.values()) {
      for (const j of p.jobs.filter((x) => x.sid === sid)) this.send(p, { t: 'err', v: 1, req: j.req, sid, why: 'withdrawn' });
      p.jobs = p.jobs.filter((x) => x.sid !== sid);
    }
  }
  /** M13 WP-G: songs are coming back (a reload): requests for unknown ones wait until `release`. */
  hold() {
    this.holding = true;
  }
  release() {
    this.holding = false;
    for (const { key, m } of this.parked.splice(0)) this.handle(key, m);
  }
  setLimits(limits: { perPeerBps?: number | null; totalBps?: number | null }) {
    if ('totalBps' in limits) this.total = bucket(limits.totalBps);
    if ('perPeerBps' in limits) {
      this.perPeerBps = limits.perPeerBps ?? null;
      for (const p of this.peers.values()) if (!this.keyBps.has(p.key)) p.bucket = bucket(this.perPeerBps);
    }
    this.wake();
  }
  /** M13 WP-E (tests / the e2e's "slow device"): one receiver's own cap (bytes/s; null = none; undefined = back to the
   *  shared per-receiver cap). Kept for that key if it reconnects. */
  private readonly keyBps = new Map<string, number | null>();
  setPeerLimit(key: string, bps: number | null | undefined) {
    if (bps === undefined) this.keyBps.delete(key);
    else this.keyBps.set(key, bps);
    const p = this.peers.get(key);
    if (p) p.bucket = bucket(bps === undefined ? this.perPeerBps : bps);
    this.wake();
  }

  attach(key: string, chan: ChannelLike) {
    this.detach(key);
    const p: PeerOut = {
      key,
      chan,
      jobs: [],
      told: new Set(),
      asked: new Set(),
      pace: { full: 0, else: 0, was: null, at: 0, acked: 0, last: null },
      firstSince: 0,
      firstSeen: -1e9,
      sent: 0,
      bucket: bucket(this.keyBps.has(key) ? this.keyBps.get(key) : this.perPeerBps),
      even: this.adaptive ? { rate: EVEN_BPS, tokens: EVEN_BURST, last: now(), cap: EVEN_BURST } : null,
      flow: this.adaptive ? new Flow() : null,
      // Adaptive: start small (a cold channel drains slowly; a seek must not wait behind a queued megabyte), then
      // grow to ~1 s of the measured drain rate.
      high: this.adaptive ? this.least : HIGH_WATER,
      low: this.adaptive ? this.least / 4 : LOW_WATER,
      drain: { t: now(), acked: 0, buffered: 0, bps: null },
      rate: null,
      onLow: () => this.wake(),
    };
    chan.bufferedAmountLowThreshold = p.low;
    chan.addEventListener('bufferedamountlow', p.onLow);
    chan.addEventListener('close', p.onLow);
    this.peers.set(key, p);
  }
  detach(key: string) {
    const p = this.peers.get(key);
    if (!p) return;
    p.chan.removeEventListener('bufferedamountlow', p.onLow);
    p.chan.removeEventListener('close', p.onLow);
    p.jobs = [];
    this.peers.delete(key);
  }

  /** A message from receiver `key` (already parsed by the schema). */
  handle(key: string, m: ByteMessage) {
    const p = this.peers.get(key);
    if (!p) return;
    if (this.holding && (m.t === 'meta' || m.t === 'get') && !this.offers.has(m.sid)) {
      this.parked = this.parked.filter((x) => !(x.key === key && x.m.t === m.t && (x.m as { sid?: string }).sid === m.sid)).slice(-500);
      return void this.parked.push({ key, m });
    }
    if ((m.t === 'meta' || m.t === 'get') && this.offers.has(m.sid)) this.opts.onServe?.(m.sid);
    if (m.t === 'meta') {
      const o = this.offers.get(m.sid);
      if (!o) return void this.send(p, { t: 'err', v: 1, sid: m.sid, why: 'unknown' });
      return void this.describe(p, o);
    }
    if (m.t === 'got') {
      p.flow?.on(m.n, now());
      return void this.wake();
    }
    if (m.t === 'cancel') {
      p.jobs = p.jobs.filter((j) => j.req !== m.req);
      return;
    }
    if (m.t === 'prio') {
      const j = p.jobs.find((x) => x.req === m.req);
      if (!j) return;
      if (m.until <= j.next) return; // (too late: those bytes are on their way)
      // Up to its end: it stays there. Else back to what it had last, not to what it had first.
      if (m.until >= j.end) [j.prio, j.low, j.until] = [m.prio, undefined, undefined];
      else [j.low, j.prio, j.until] = [j.until === undefined ? j.prio : j.low, m.prio, m.until];
      if (m.prio === 0) this.wantsFirst(p);
      return void this.wake();
    }
    if (m.t === 'get') return this.onGet(p, m);
  }

  /** The manifest, and once for each device the index with it (it asks again every 2 s until an answer comes). */
  private async describe(p: PeerOut, o: Offer) {
    const { sid } = o.manifest;
    let ix: OggIndex | null = null;
    if (this.opts.sendIndex !== false && !p.told.has(sid)) {
      p.told.add(sid);
      ix = await (o.index ??= indexOfFile(o.blob));
      if (this.peers.get(p.key) !== p || this.offers.get(sid) !== o) return;
    }
    this.send(p, { t: 'manifest', v: 1, ...o.manifest, ...(ix ? { ix: packIndex(ix) } : {}) });
  }

  /** Somebody waits: its turn before the others starts, unless it had one just now (a slow line asks again and again). */
  private wantsFirst(p: PeerOut) {
    const t = now();
    if (t - p.firstSeen > FIRST_REST_MS) p.firstSince = t;
    p.firstSeen = t;
  }

  private onGet(p: PeerOut, m: GetMessage) {
    const o = this.offers.get(m.sid);
    if (!o) return void this.send(p, { t: 'err', v: 1, req: m.req, sid: m.sid, why: 'unknown' });
    const { size, block } = o.manifest;
    // Whole blocks only: a range must start on a block boundary and end on one (or at the end of the file).
    if (m.start % block !== 0 || m.end > size || (m.end % block !== 0 && m.end !== size)) {
      return void this.send(p, { t: 'err', v: 1, req: m.req, sid: m.sid, why: 'bad-request' });
    }
    if (p.asked.has(m.req)) return;
    if (p.asked.size > 5000) p.asked.clear();
    p.asked.add(m.req);
    if (!p.jobs.length) this.saw(p, null);
    p.jobs.push({ req: m.req, sid: m.sid, next: m.start, end: m.end, prio: m.prio, seq: ++this.seq, buf: null, at: now(), sentFirst: false });
    if (m.prio === 0) this.wantsFirst(p);
    this.log?.('bytes: serve get', { req: m.req, prio: m.prio, buffered: p.chan.bufferedAmount, high: Math.round(p.high), running: this.running });
    this.wake();
    void this.loop();
  }

  private send(p: PeerOut, m: ByteMessage): boolean {
    const s = encodeByteMessage(m);
    if (!s || p.chan.readyState !== 'open') return false;
    try {
      p.chan.send(s);
      return true;
    } catch {
      return false;
    }
  }

  private wake() {
    const w = this.wakeUp;
    this.wakeUp = null;
    if (w) w();
    else this.kicked = true;
  }

  /** So much of the measured drain rate (only while the queue is non-empty, so it measures the link, not us). */
  private adapt(p: PeerOut) {
    if (!this.adaptive) return;
    const t = now();
    const d = p.drain;
    if (t - d.t < 250) return;
    const acked = p.sent - p.chan.bufferedAmount, went = ((acked - d.acked) * 1000) / (t - d.t);
    // (a line that ran empty can do at least this; only a full one says that it got slower)
    if (d.buffered > 0 && p.chan.bufferedAmount > 0) p.rate = p.rate === null ? went : p.rate * 0.7 + went * 0.3;
    else p.rate = Math.max(p.rate ?? 0, went) || null;
    if (d.buffered > 0 && p.chan.bufferedAmount > 0) {
      d.bps = d.bps === null ? went : d.bps * 0.7 + went * 0.3;
      const high = Math.max(this.least, Math.min(HIGH_WATER, this.least === START_HIGH ? d.bps / 4 : d.bps));
      if (Math.abs(high - p.high) > this.least / 4) {
        p.high = high;
        p.low = high / 4;
        p.chan.bufferedAmountLowThreshold = p.low;
      }
    }
    d.t = t;
    d.acked = acked;
    d.buffered = p.chan.bufferedAmount;
  }

  /** How this receiver looks now; the time since the last look counts for how it looked then. */
  private saw(p: PeerOut, how: PeerOut['pace']['was']) {
    const t = now(), c = p.pace;
    if (c.was) c[c.was] += t - c.at;
    c.was = how;
    c.at = t;
    const all = c.full + c.else;
    if (all < PACE_MS) return;
    const acked = p.sent - p.chan.bufferedAmount, full = c.full >= 0.7 * all, got = ((acked - c.acked) * 1000) / all;
    // (on a slow line two seconds are one or two frames: over several looks, or the same line looks fast and slow in turn)
    const old = c.last && t - c.last.at < 2 * PACE_OLD_MS ? c.last.bps : null, bps = old === null ? got : old * 0.75 + got * 0.25;
    [c.full, c.else, c.acked, c.last] = [0, 0, acked, { full, bps, at: t }];
    // Several full lines at once are this device's own line, shared: unless another one gets clearly more meanwhile.
    const others = [...this.peers.values()].filter((o) => o !== p && o.chan.readyState === 'open' && (o.jobs.length || (o.pace.last && t - o.pace.last.at < PACE_OLD_MS)));
    const most = Math.max(0, ...others.map((o) => (o.pace.last && t - o.pace.last.at < 2 * PACE_OLD_MS ? o.pace.last.bps : 0)));
    this.send(p, { t: 'pace', v: 1, line: full && (!others.length || most > 2 * bps) });
  }

  private isFull(p: PeerOut): boolean {
    return p.chan.bufferedAmount > p.high || (!!p.flow && !p.flow.room(now(), p.jobs.some((j) => j.prio === 0)));
  }

  private pick(p: PeerOut): Job {
    let best = p.jobs[0];
    // Lowest prio first; within a prio the NEWEST request (a seek or the song that just started beats an older run).
    for (const j of p.jobs) if (j.prio < best.prio || (j.prio === best.prio && j.seq > best.seq)) best = j;
    return best;
  }

  private async loadBlock(job: Job): Promise<boolean> {
    const o = this.offers.get(job.sid);
    if (!o) return false;
    this.opts.onRead?.(job.sid);
    const [a, b] = blockSpan(blockOf(job.next, o.manifest.block), o.manifest.size, o.manifest.block);
    try {
      job.buf = { start: a, bytes: new Uint8Array(await o.blob.slice(a, b).arrayBuffer()) };
      if (job.buf.bytes.byteLength !== b - a) return (this.opts.onBad?.(job.sid, 'read'), false);
      if (this.opts.verifyOwn && !(await verifyBlock(o.manifest, blockOf(job.next, o.manifest.block), job.buf.bytes))) {
        this.opts.onBad?.(job.sid, 'changed');
        return false;
      }
      return true;
    } catch {
      if (!o.part) this.opts.onBad?.(job.sid, 'read');
      return false;
    }
  }

  private async loop() {
    if (this.running) return;
    this.running = true;
    try {
      for (;;) {
        const active = [...this.peers.values()].filter((p) => p.jobs.length);
        if (!active.length) return;
        let sent = false;
        let minWait = Infinity;
        // (before anybody is compared: a raise that is over must not hold the others back)
        for (const p of active) for (const j of p.jobs) if (j.until !== undefined && j.next >= j.until) [j.prio, j.until] = [j.low!, undefined];
        // Songs for later (prio 3) wait while anybody still needs one that plays or comes next: the uplink is one.
        const urgent = active.some((p) => p.chan.readyState === 'open' && p.jobs.some((j) => j.prio < 3));
        // The seconds somebody waits for go before the rest of the others' songs (not for ever: its line may be dead).
        // Only a line that takes bytes now counts: while its own buffer is full, the others use the time.
        const first = active.some((p) => {
          if (!p.jobs.some((j) => j.prio === 0)) return false;
          p.firstSeen = now();
          return p.chan.readyState === 'open' && !this.isFull(p) && now() - p.firstSince < FIRST_MS;
        });
        for (let k = 0; k < active.length; k++) {
          const p = active[(this.rr + k) % active.length];
          if (!this.peers.has(p.key) || !p.jobs.length) continue;
          if (p.chan.readyState !== 'open') {
            p.jobs = []; // the receiver resumes from its verified blocks on a new channel
            continue;
          }
          this.adapt(p);
          const isFull = this.isFull(p);
          this.saw(p, isFull ? 'full' : 'else');
          if (isFull) continue; // (bufferedamountlow or the receiver's `got` wakes us)
          const job = this.pick(p);
          if ((urgent && job.prio >= 3) || (first && job.prio > 0)) continue;
          if (!job.buf || job.next >= job.buf.start + job.buf.bytes.byteLength || job.next < job.buf.start) {
            if (!(await this.loadBlock(job))) {
              p.jobs = p.jobs.filter((j) => j !== job);
              this.send(p, { t: 'err', v: 1, req: job.req, sid: job.sid, why: this.offers.has(job.sid) && !this.offers.get(job.sid)!.part ? 'read-failed' : 'withdrawn' });
              continue;
            }
            if (!p.jobs.includes(job)) continue; // cancelled while reading
          }
          const buf = job.buf!;
          const n = Math.min(!this.short ? CHUNK_BYTES : this.adaptive ? pieceFor(p.flow?.rate ?? p.rate) : SEND_BYTES, job.end - job.next, buf.start + buf.bytes.byteLength - job.next);
          const own = waitFor(p.bucket, n), wait = Math.max(own, waitFor(this.total, n), waitFor(p.even, n));
          if (wait > 0) {
            if (own && own === wait) this.saw(p, 'full'); // (its own cap stands for its line)
            minWait = Math.min(minWait, wait);
            continue;
          }
          const from = job.next - buf.start;
          try {
            p.chan.send(encodeFrame(job.req, job.next, buf.bytes.subarray(from, from + n)));
          } catch {
            p.jobs = [];
            continue;
          }
          if (p.even) p.even.tokens -= n;
          if (p.bucket) p.bucket.tokens -= n;
          if (this.total) this.total.tokens -= n;
          if (!job.sentFirst) {
            job.sentFirst = true;
            this.log?.('bytes: serve first', { req: job.req, ms: Math.round(now() - job.at), buffered: p.chan.bufferedAmount });
          }
          p.sent += n;
          p.flow?.out(n, now());
          this.sentBy.set(p.key, (this.sentBy.get(p.key) ?? 0) + n);
          job.next += n;
          sent = true;
          if (p.chan.bufferedAmount > p.high) this.saw(p, 'full');
          if (job.next >= job.end) {
            p.jobs = p.jobs.filter((j) => j !== job);
            this.send(p, { t: 'done', v: 1, req: job.req });
          }
        }
        this.rr++;
        if (!sent && this.kicked) {
          // Something changed while we were busy (a new request, a drained queue): look again before sleeping.
          this.kicked = false;
          continue;
        }
        this.kicked = false;
        if (!sent) {
          const due = now() + minWait;
          await new Promise<void>((res) => {
            const t = Number.isFinite(minWait) ? setTimeout(() => this.wake(), Math.max(1, Math.ceil(minWait))) : setTimeout(() => this.wake(), 500);
            this.wakeUp = () => (clearTimeout(t), res());
          });
          if (now() - due > LATE_MS) for (const p of active) if (p.even) p.even.tokens = 8 * EVEN_BURST;
        }
      }
    } finally {
      this.running = false;
    }
  }

  stats() {
    return {
      offers: this.offers.size,
      peers: [...this.peers.values()].map((p) => ({ key: p.key, jobs: p.jobs.length, sent: p.sent, high: Math.round(p.high), drainBps: p.drain.bps === null ? null : Math.round(p.drain.bps) })),
    };
  }
}
