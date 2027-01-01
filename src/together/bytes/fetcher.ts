import { blockCount, blockOf, blockSpan, runsOf, verifyBlock, type Manifest } from './blocks';
import type { SessionCache } from './cache';
import type { Frame } from './frame';
import { goodIndex, type OggIndex } from './oggIndex';
import { unpackIndex, type ByteMessage } from './protocol';

/**
 * M13 WP-A, the RECEIVER side: gets the blocks a reader needs from the song's owner, verifies each against the
 * owner's hash list, and keeps them in the session cache.
 *
 *  - A "run" is one `get` for a stretch of missing blocks (from the block a reader needs up to the next block already
 *    here, or the end). One run per song at a time: a read far from the running one cancels it (a seek wins).
 *  - A block is handed to the cache only after its SHA-256 matches; a bad block is fetched again (3 tries, then the
 *    song fails on this device).
 *  - Resume: verified blocks stay when the connection drops; when a channel to the owner opens again the fetcher
 *    continues from what is still missing (EDGE-CASES M4, M11). A run without progress for `stallMs` is restarted.
 *  - Fill: after the needed bytes, keep fetching the rest of the song (prio 2), so the current song ends up buffered
 *    in full when the link allows (FLOW step 5); it stops when the cache refuses more.
 *  - M13 WP-G: `route(sid, member, wireSid)` carries on with the same bytes from ANOTHER owner (same content hash), or from
 *    this device's own file (`adopt`): everything held stays. With `keepWaiting`, an owner that no longer has the song
 *    does not fail it here: reads wait, held blocks keep playing, it asks again every few seconds, and the host decides.
 */
export type Link = {
  /** Send to a member over its byte channel; the key of the channel used, or null when none is open. */
  send(member: string, m: ByteMessage): string | null;
  /** Send on one specific channel (a cancel goes where its get went). */
  sendOn(key: string, m: ByteMessage): boolean;
  isOpen(member: string): boolean;
  /** The channel that is used for a member now. */
  keyOf?(member: string): string | null;
};

export type FetcherOptions = {
  /** The owner queues little (server.ts), so a running fetch that is not close is worth stopping (default on). */
  shortQueue?: boolean;
  fill?: boolean;
  stallMs?: number;
  metaRetryMs?: number;
  log?: (event: string, data?: Record<string, unknown>) => void;
  /** Throttled `have` reports (default 2 s); 0 = off. */
  haveEveryMs?: number;
  /** M13 WP-G: `unknown` / `withdrawn` makes the song wait for another source instead of failing (the synced session). */
  keepWaiting?: boolean;
  /** Ask a lost owner again after this long (default 3 s). */
  lostRetryMs?: number;
  /** Bytes of a song came; nothing was asked for until now (light/meter.ts measures the line with these). */
  onBytes?: (n: number, at: number) => void;
  onRest?: () => void;
};

type Waiter = { res: (b: Uint8Array) => void; rej: (e: Error) => void };
type Run = {
  req: number;
  key: string;
  member: string;
  endBlock: number;
  /** The owner sends it first up to this byte. */
  lifted: number;
  prio: number;
  next: number; // next expected byte offset
  cur: { i: number; bytes: Uint8Array; filled: number } | null;
  verifying: Promise<void>;
  lastProgress: number;
  doneSeen: boolean;
  /** Cancelled, but its frames already on the wire are still assembled, verified and kept (salvage). */
  draining: boolean;
  /** Given up for another song with a piece half here: it goes on, after everything else, until that piece is whole. */
  parked?: boolean;
  startedAt: number;
  firstAt?: number;
  /** When it was last asked for again. */
  askedAt?: number;
};
/** A block this close to where the running fetch is comes by itself. */
const NEAR_BYTES = 128 * 1024;
const NEAR_LONG = 512 * 1024;
const LOST_RETRY_MAX_MS = 15_000;
/** A parked run is given up after this long without a byte. */
const PARK_MS = 60_000;
/** On a channel that has just opened: no byte came by then, the same request goes out again (ms after the first). */
const AGAIN_MS = [1000, 2500];
const NEW_LINK_MS = 3000;
/** A new channel is there, and nothing came on the old one for this long: what was asked on that is asked on the new one. */
const MOVE_MS = 2000;
type Download = {
  sid: string;
  /** Who serves it now, and the song's id THERE (another owner of the same bytes shared it under its own sid). */
  source: string;
  wire: string;
  /** M13 WP-G: this device has the same file itself: the rest is read from it. */
  local: Blob | null;
  pumping: boolean;
  /** M13 WP-G: the source no longer has it (local ms); null = fine. */
  lostAt: number | null;
  /** How often in a row it said so (the pause before asking again doubles, up to LOST_RETRY_MAX_MS). */
  lostN: number;
  manifest: Manifest | null;
  /** Where each second is, when its owner said so and it holds together. */
  index: OggIndex | null;
  metaWaiters: { res: (m: Manifest) => void; rej: (e: Error) => void }[];
  metaTries: number;
  metaTimer: ReturnType<typeof setTimeout> | null;
  run: Run | null;
  waiters: Map<number, Waiter[]>;
  /** Blocks that came and are being checked: here in a moment, so nobody asks for them again. */
  landing: Set<number>;
  tries: Map<number, number>;
  failed: string | null;
  /** Only its owner has it (a lighter copy): when that has it no more, it fails here at once. */
  only: boolean;
  fillOn: boolean;
  /** Fetching ahead (library/ahead.ts): fill up to this byte only (null: all), at this priority. */
  upTo: number | null;
  fillPrio: number;
  fillBlocked: boolean;
  /** The block the last read was in (the play position, for fill order). */
  at: number;
  stats: { bytes: number; badBlocks: number; refetches: number; runs: number; cancels: number; resumes: number; salvagedBlocks: number; firstByteAt: number | null; startedAt: number };
};

export class FetchError extends Error {}
/** Why a song failed: its owner has it no more, or says nothing. (It may have it again later.) */
const GONE = { unknown: 'the owner does not have this song', withdrawn: 'the owner withdrew the song', silent: 'no answer from the owner' };

export class ByteFetcher {
  private readonly downloads = new Map<string, Download>();
  private readonly runs = new Map<number, { dl: Download; run: Run }>();
  private reqSeq = 1;
  private readonly stallMs: number;
  /** When the channel to each member last opened. */
  private readonly upAt = new Map<string, number>();
  /** When the last frame came on each channel. */
  private readonly cameAt = new Map<string, number>();
  private readonly metaRetryMs: number;
  private readonly haveEveryMs: number;
  private haveTimer: ReturnType<typeof setTimeout> | null = null;
  private haveDirty = new Set<string>();
  private watchdog: ReturnType<typeof setInterval> | null = null;
  /** `have` reports received from others: member -> sid -> runs. */
  readonly haves = new Map<string, Map<string, [number, number][]>>();
  fill: boolean;
  /** Every song byte received in this session (WP-H "Data used"); control messages are not counted. */
  bytesIn = 0;
  /**
   * The seconds around the play position that everybody waits for: how many bytes to ask for before anything else, or null
   * when this device has enough to go on. Those come first (prio 0), in one short run, and the owner serves them before
   * the rest of anybody's song: one device that waits holds up all. Not set: every read is such a one.
   */
  urgent: ((sid: string) => number | null) | null = null;
  /** The song the last read was for (the one playing). */
  private playing: string | null = null;
  /** M13 WP-G: songs whose bytes come from another member than the one the row names. */
  private readonly routes = new Map<string, { source: string; wire: string }>();

  constructor(
    private readonly cache: SessionCache,
    private readonly link: Link,
    private readonly opts: FetcherOptions = {},
  ) {
    this.fill = opts.fill ?? true;
    this.stallMs = opts.stallMs ?? 10_000;
    this.metaRetryMs = opts.metaRetryMs ?? 2000;
    this.haveEveryMs = opts.haveEveryMs ?? 2000;
  }

  private log(event: string, data?: Record<string, unknown>) {
    this.opts.log?.(event, data);
  }

  /** Start knowing a song: ask its owner for the manifest. Resolves when the manifest is here. */
  open(sid: string, source: string, only = false): Promise<Manifest> {
    const r = this.routes.get(sid);
    const wire = r?.wire ?? sid;
    if (r) source = r.source;
    let dl = this.downloads.get(sid);
    if (dl?.failed) {
      // Asked for again after it failed (its owner was away): a fresh start, blocks already here are kept.
      dl.failed = null;
      dl.metaTries = 0;
      dl.tries.clear();
      if (!dl.manifest) {
        dl.source = source;
        dl.wire = wire;
        const again = dl;
        const p = new Promise<Manifest>((res, rej) => again.metaWaiters.push({ res, rej }));
        this.askMeta(dl);
        return p;
      }
    }
    if (dl?.manifest) {
      if (dl.source !== source || dl.wire !== wire || dl.lostAt !== null) this.switchTo(dl, source, wire);
      return Promise.resolve(dl.manifest);
    }
    if (!dl) {
      dl = {
        sid,
        source,
        wire,
        local: null,
        pumping: false,
        lostAt: null,
        lostN: 0,
        manifest: null,
        index: null,
        metaWaiters: [],
        metaTries: 0,
        metaTimer: null,
        run: null,
        waiters: new Map(),
        landing: new Set(),
        tries: new Map(),
        failed: null,
        only,
        fillOn: this.fill,
        upTo: null,
        fillPrio: 2,
        fillBlocked: false,
        at: 0,
        stats: { bytes: 0, badBlocks: 0, refetches: 0, runs: 0, cancels: 0, resumes: 0, salvagedBlocks: 0, firstByteAt: null, startedAt: performance.now() },
      };
      this.downloads.set(sid, dl);
    }
    dl.source = source;
    dl.wire = wire;
    const d = dl;
    const p = new Promise<Manifest>((res, rej) => d.metaWaiters.push({ res, rej }));
    this.askMeta(d);
    this.startWatchdog();
    return p;
  }

  /**
   * The one song to fetch before its turn (null: none), next to `now`, the playing one. Every other song stops, unless
   * somebody reads it: it must not take the link from these two.
   */
  ahead(now: string | null, item: { sid: string; source: string; bytes: number | null; prio: number; only?: boolean } | null) {
    if (!this.fill) return;
    for (const dl of this.downloads.values()) {
      if (dl.sid === item?.sid) continue;
      if (dl.sid === now) {
        this.wholeNow(dl);
        continue;
      }
      if (!dl.fillOn) continue;
      dl.fillOn = false;
      if (dl.run && !dl.waiters.size) this.cancelRun(dl, 'yield');
    }
    if (!item) return;
    const had = this.downloads.get(item.sid);
    if (!had || had.failed) void this.open(item.sid, item.source, item.only).catch(() => {}); // (it is asked again when it plays)
    const dl = this.downloads.get(item.sid);
    if (!dl || dl.sid === this.playing) return;
    const same = dl.fillOn && dl.upTo === item.bytes && dl.fillPrio === item.prio;
    dl.fillOn = true;
    dl.upTo = item.bytes;
    dl.fillPrio = item.prio;
    if (same) return;
    if (dl.run && !dl.waiters.size && dl.run.prio !== item.prio) this.cancelRun(dl, 'yield');
    this.continueRun(dl);
  }
  /** Its turn has come: all of it, ahead of anything fetched for later. */
  private wholeNow(dl: Download) {
    if (dl.fillOn && dl.upTo === null && dl.fillPrio === 2) return;
    dl.fillOn = this.fill;
    dl.upTo = null;
    dl.fillPrio = 2;
    this.continueRun(dl);
  }
  /** Bytes here from the start on (of the sound, when that is known), without a gap. */
  headHere(sid: string): number {
    const m = this.downloads.get(sid)?.manifest;
    if (!m) return 0;
    const i = this.cache.nextMissing(sid, blockOf(this.index(sid)?.at ?? 0, m.block));
    return i < 0 ? m.size : i * m.block;
  }
  index(sid: string): OggIndex | null {
    return this.downloads.get(sid)?.index ?? null;
  }

  /** M13 WP-G: from now on fetch `sid` from `source` (which calls it `wire`); every verified block stays. */
  route(sid: string, source: string, wire: string) {
    if (wire === sid) this.routes.delete(sid);
    else this.routes.set(sid, { source, wire });
    const dl = this.downloads.get(sid);
    if (dl && !dl.failed && (dl.source !== source || dl.wire !== wire || dl.lostAt !== null)) this.switchTo(dl, source, wire);
  }
  /** Its source has a channel open to this device. */
  reachable(sid: string): boolean {
    const dl = this.downloads.get(sid);
    return !!dl && this.link.isOpen(this.routes.get(sid)?.source ?? dl.source);
  }
  /** Something was asked from this member that has not all come yet. */
  asking(member: string): boolean {
    return [...this.runs.values()].some((x) => x.run.member === member);
  }
  /** The song comes from another device than its owner now. */
  routed(sid: string): boolean {
    return this.routes.has(sid);
  }
  /** M13 WP-G: this device has the same bytes in its own file: the missing blocks come from it. */
  adopt(sid: string, file: Blob) {
    const dl = this.downloads.get(sid);
    if (!dl?.manifest || dl.failed || dl.manifest.size !== file.size) return;
    this.cancelRun(dl, 'reroute');
    dl.local = file;
    dl.lostAt = null;
    this.continueRun(dl);
  }
  private switchTo(dl: Download, source: string, wire: string) {
    this.log('bytes: other source', { sid: dl.sid.slice(0, 6), held: this.cache.held(dl.sid).length });
    this.cancelRun(dl, 'reroute');
    dl.source = source;
    dl.wire = wire;
    dl.local = null;
    dl.lostAt = null;
    dl.lostN = 0;
    if (dl.manifest) return this.continueRun(dl);
    dl.metaTries = 0;
    this.askMeta(dl);
  }
  /** The source does not have it (any more): wait for another one, or for it to come back. */
  private lose(dl: Download) {
    if (dl.lostN++ === 0) this.log('bytes: source lost', { sid: dl.sid.slice(0, 6), held: this.cache.held(dl.sid).length });
    dl.lostAt = performance.now();
  }
  private async pumpLocal(dl: Download) {
    if (dl.pumping || !dl.manifest) return;
    dl.pumping = true;
    try {
      const m = dl.manifest;
      for (;;) {
        const file = dl.local;
        if (!file || dl.failed) return;
        const waited = [...dl.waiters.keys()].filter((i) => !this.cache.has(dl.sid, i) && !dl.landing.has(i)).sort((a, b) => a - b);
        let i = waited[0] ?? -1;
        if (i < 0 && dl.fillOn && this.fill && !dl.fillBlocked) i = this.cache.nextMissing(dl.sid, dl.at) >= 0 ? this.cache.nextMissing(dl.sid, dl.at) : this.cache.nextMissing(dl.sid, 0);
        if (i < 0) return;
        const [a, b] = blockSpan(i, m.size, m.block);
        const bytes = new Uint8Array(await file.slice(a, b).arrayBuffer().catch(() => new ArrayBuffer(0)));
        if (!(await verifyBlock(m, i, bytes))) {
          // Not the same file after all. (Another one may have been adopted meanwhile: that one gets its own check.)
          if (dl.local === file) dl.local = null;
          continue;
        }
        const kept = this.cache.put(dl.sid, i, bytes);
        const wanted = dl.waiters.has(i);
        this.resolve(dl, i, bytes);
        if (!kept && !wanted) return void (dl.fillBlocked = true);
      }
    } finally {
      dl.pumping = false;
    }
  }

  private askMeta(dl: Download) {
    if (dl.manifest || dl.failed) return;
    if (dl.metaTimer) clearTimeout(dl.metaTimer);
    dl.metaTries++;
    if (dl.metaTries > 8) return this.fail(dl, GONE.silent);
    this.link.send(dl.source, { t: 'meta', v: 1, sid: dl.wire });
    // A negotiated channel can drop a first message sent before the other side made its end: ask again.
    dl.metaTimer = setTimeout(() => this.askMeta(dl), this.metaRetryMs);
  }

  manifest(sid: string): Manifest | null {
    return this.downloads.get(sid)?.manifest ?? null;
  }

  /** Read up to `max` bytes at `offset` (never across a block end). Waits for the block; fetches it first if needed. */
  async read(sid: string, offset: number, max: number, prio = 0, signal?: AbortSignal): Promise<Uint8Array> {
    const dl = this.downloads.get(sid);
    if (!dl?.manifest) throw new FetchError('unknown song');
    const m = dl.manifest;
    if (offset >= m.size) return new Uint8Array(0);
    const i = blockOf(offset, m.block);
    this.cache.setPlayhead(sid, offset);
    const [a] = blockSpan(i, m.size, m.block);
    this.yieldOthers(dl);
    this.wholeNow(dl);
    if (i !== dl.at) {
      dl.at = i;
      // The play position moved to another block: a fill the cache refused may fit now.
      if (dl.fillBlocked) ((dl.fillBlocked = false), this.continueRun(dl));
    }
    let bytes = await this.cache.get(sid, i);
    if (!bytes) bytes = await this.need(dl, i, prio, signal);
    return bytes.subarray(offset - a, Math.min(bytes.byteLength, offset - a + max));
  }

  /**
   * A read on `dl` means it is the song being played: other songs' runs that nobody waits for stop competing for the
   * owner's uplink at prio 0/1 (found on a 640 KB/s link: the previous song's run starved the new one for 13-53 s).
   * With fill on they come back as prio-2 fill runs.
   */
  private yieldOthers(dl: Download) {
    if (this.playing === dl.sid) return;
    this.playing = dl.sid;
    for (const other of this.downloads.values()) {
      if (other === dl || !other.run || other.run.prio >= 2 || other.waiters.size) continue;
      other.fillPrio = 3;
      this.cancelRun(other, 'yield');
      setTimeout(() => this.continueRun(other), 0);
    }
  }

  /** Block `i`, fetched first if missing. */
  need(dl: Download, i: number, prio = 0, signal?: AbortSignal): Promise<Uint8Array> {
    if (dl.failed) return Promise.reject(new FetchError(dl.failed));
    if (signal?.aborted) return Promise.reject(new FetchError('cancelled'));
    const p = new Promise<Uint8Array>((res, rej) => {
      const w: Waiter = { res, rej };
      const list = dl.waiters.get(i) ?? [];
      list.push(w);
      dl.waiters.set(i, list);
      // The reader went away (the element seeked or stopped): nobody waits for this block any more, so the song stops
      // counting as wanted (other songs' runs can then yield to the one playing).
      signal?.addEventListener(
        'abort',
        () => {
          const l = dl.waiters.get(i);
          if (!l) return;
          const rest = l.filter((x) => x !== w);
          if (rest.length) dl.waiters.set(i, rest);
          else dl.waiters.delete(i);
          rej(new FetchError('cancelled'));
        },
        { once: true },
      );
    });
    this.want(dl, i, prio);
    return p;
  }

  /** Make sure block `i` is coming. */
  private want(dl: Download, i: number, prio: number) {
    if (!dl.manifest || dl.failed) return;
    if (this.cache.has(dl.sid, i)) {
      // Here (memory or disk): serve the waiters from the cache.
      void this.cache.get(dl.sid, i).then((b) => (b ? this.resolve(dl, i, b) : this.want2(dl, i, prio)));
      return;
    }
    this.want2(dl, i, prio);
  }
  private want2(dl: Download, i: number, prio: number) {
    if (dl.landing.has(i)) return;
    this.unpark(dl);
    const few = prio === 0 && this.urgent ? this.urgent(dl.sid) : undefined;
    if (few === null) prio = 1;
    const r = dl.run;
    if (r) {
      const at = blockOf(r.next, dl.manifest!.block);
      // The running fetch is nearly there: let it come, sooner if somebody waits. (Asking again would send twice what is
      // on its way already.)
      if (i >= at && i < r.endBlock && (i - at <= 1 || (i - at) * dl.manifest!.block <= (this.opts.shortQueue === false ? NEAR_LONG : NEAR_BYTES))) return this.lift(dl, r, i, prio, few);
      this.cancelRun(dl, 'seek');
    }
    this.startRun(dl, i, prio, few ? i + Math.max(1, Math.ceil(few / dl.manifest!.block)) : Infinity);
  }

  /** The running fetch gets this priority: for the few bytes somebody waits for, or for all of it. */
  private lift(dl: Download, r: Run, i: number, prio: number, few?: number | null) {
    if (prio >= r.prio) return;
    const m = dl.manifest!;
    const until = few ? Math.min(m.size, (i + Math.max(1, Math.ceil(few / m.block))) * m.block) : m.size;
    if (few) {
      if (i * m.block < r.lifted) return;
      r.lifted = until;
    } else r.prio = prio;
    this.link.sendOn(r.key, { t: 'prio', v: 1, req: r.req, prio, until });
  }

  private startRun(dl: Download, from: number, prio: number, limit = Infinity) {
    if (dl.local) return void this.pumpLocal(dl);
    if (dl.lostAt !== null) return; // the watchdog asks again
    const m = dl.manifest!;
    let first = this.cache.nextMissing(dl.sid, from);
    while (first >= 0 && dl.landing.has(first)) first = this.cache.nextMissing(dl.sid, first + 1);
    if (first < 0 || first >= blockCount(m.size, m.block)) return;
    if (!this.link.isOpen(dl.source)) return; // resumes on onLinkUp
    const endBlock = Math.min(limit, this.cache.nextPresent(dl.sid, first + 1));
    if (first >= endBlock) return;
    if (![...this.runs.values()].some((x) => !x.run.draining || x.run.parked)) this.opts.onRest?.();
    const req = this.reqSeq++;
    const start = first * m.block;
    const end = Math.min(m.size, endBlock * m.block);
    const key = this.link.send(dl.source, { t: 'get', v: 1, req, sid: dl.wire, start, end, prio });
    if (!key) return;
    const run: Run = { req, key, member: dl.source, endBlock, prio, lifted: 0, next: start, cur: null, verifying: Promise.resolve(), lastProgress: performance.now(), doneSeen: false, draining: false, startedAt: performance.now() };
    dl.run = run;
    dl.stats.runs++;
    this.runs.set(req, { dl, run });
    if (performance.now() - (this.upAt.get(dl.source) ?? -Infinity) < NEW_LINK_MS) this.askAgain(dl, run, end);
    this.log('bytes: run', { sid: dl.sid.slice(0, 6), from: first, to: endBlock, prio });
  }

  private cancelRun(dl: Download, why: string) {
    const r = dl.run;
    if (!r) return;
    dl.run = null;
    // Up to the owner's high-water mark of this run is already on the wire: keep assembling it (a seek's bisection
    // reads then often find their block already here), unless the run went wrong.
    if (why === 'seek' || why === 'yield' || why === 'stall') {
      r.draining = true;
      r.lastProgress = performance.now();
    } else this.runs.delete(r.req);
    dl.stats.cancels++;
    // On a slow line a piece takes many seconds. Thrown away half here at every change of plan, none was ever finished
    // (2026-12-31, a phone at 10 KB/s): it stays asked for, behind everything else.
    if (why === 'yield') {
      r.parked = true;
      r.prio = 3;
      this.link.sendOn(r.key, { t: 'prio', v: 1, req: r.req, prio: 3, until: dl.manifest!.size });
    } else this.link.sendOn(r.key, { t: 'cancel', v: 1, req: r.req });
    this.log('bytes: cancel', { sid: dl.sid.slice(0, 6), why, ...(r.parked ? { parked: true } : {}) });
  }
  /** The song is wanted again: its parked run goes on where it is. */
  private unpark(dl: Download) {
    if (dl.run) return;
    for (const [req, hit] of this.runs) {
      if (hit.dl !== dl || !hit.run.parked) continue;
      hit.run.parked = false;
      if (hit.run.member !== dl.source || dl.local || dl.lostAt !== null) {
        this.link.sendOn(hit.run.key, { t: 'cancel', v: 1, req });
        this.runs.delete(req);
        continue;
      }
      hit.run.draining = false;
      hit.run.lifted = 0;
      hit.run.lastProgress = performance.now();
      dl.run = hit.run;
      return;
    }
  }

  /** After a run ends (or there is none): the lowest block someone waits for, else fill the rest. */
  private continueRun(dl: Download) {
    if (dl.run || !dl.manifest || dl.failed) return;
    const waited = [...dl.waiters.keys()].filter((i) => !this.cache.has(dl.sid, i) && !dl.landing.has(i)).sort((a, b) => a - b);
    if (waited.length) return this.want2(dl, waited[0], 0);
    if (!dl.fillOn || !this.fill || dl.fillBlocked) return;
    this.unpark(dl);
    if (dl.run) return this.lift(dl, dl.run, blockOf((dl.run as Run).next, dl.manifest.block), dl.fillPrio);
    // Fill: from the play position onwards first, then from the start.
    const m = dl.manifest;
    const limit = dl.upTo === null ? Infinity : Math.ceil(dl.upTo / m.block);
    let next = this.cache.nextMissing(dl.sid, dl.at);
    if (next < 0 || next >= limit) next = this.cache.nextMissing(dl.sid, 0);
    if (next >= limit) return;
    if (next < 0) return this.log('bytes: complete', { sid: dl.sid.slice(0, 6), ms: Math.round(performance.now() - dl.stats.startedAt), bytes: m.size });
    this.startRun(dl, next, dl.fillPrio, limit);
  }
  /** A text message from `member` (already schema-checked). */
  onMessage(member: string, m: ByteMessage, key?: string) {
    if (m.t === 'manifest') {
      for (const dl of this.byWire(member, m.sid)) {
        if (dl.metaTimer) clearTimeout(dl.metaTimer);
        dl.metaTimer = null;
        if (dl.manifest || dl.failed) continue;
        const { size, mime, block, hashes } = m;
        dl.manifest = { sid: dl.sid, size, mime, block, hashes };
        this.cache.open(dl.manifest);
        const x = m.ix ? unpackIndex(m.ix) : null;
        if (x && goodIndex(x, size)) {
          dl.index = x;
          dl.at = blockOf(x.at, block); // (the player needs nothing before the sound: no tags, no cover)
        }
        for (const w of dl.metaWaiters.splice(0)) w.res(dl.manifest);
        this.continueRun(dl);
      }
      return;
    }
    if (m.t === 'done') {
      const hit = this.runOf(m.req, key);
      if (!hit) return;
      if (hit.run.draining) return void this.runs.delete(m.req);
      hit.run.doneSeen = true;
      // The last block is verified in the chain; finish after it.
      void hit.run.verifying.then(() => this.finishRun(hit.dl, hit.run));
      return;
    }
    if (m.t === 'err') {
      if (m.req !== undefined) {
        const hit = this.runOf(m.req, key);
        if (!hit) return;
        this.runs.delete(m.req);
        if (hit.run.draining) return;
        if (hit.dl.run === hit.run) hit.dl.run = null;
        if ((m.why === 'unknown' || m.why === 'withdrawn') && this.opts.keepWaiting && !hit.dl.only) return this.lose(hit.dl);
        if (m.why === 'unknown' || m.why === 'withdrawn') return this.fail(hit.dl, GONE[m.why]);
        // read-failed / bad-request: try again shortly.
        setTimeout(() => this.continueRun(hit.dl), 500);
        return;
      }
      if (m.sid) {
        for (const dl of this.byWire(member, m.sid)) {
          if (dl.manifest) continue;
          // (An owner that just reloaded is still reading its files: it is asked again, as long as any other silence.)
          if (!this.opts.keepWaiting || dl.only) this.fail(dl, GONE.unknown);
        }
      }
      return;
    }
    if (m.t === 'have') {
      const byMember = this.haves.get(member) ?? new Map();
      byMember.set(m.sid, m.runs);
      this.haves.set(member, byMember);
    }
  }

  /** Every download that waits for this answer (two owners of one file: a song routed to the other one's copy). */
  private byWire(member: string, wire: string): Download[] {
    return [...this.downloads.values()].filter((dl) => dl.wire === wire && dl.source === member);
  }
  /** A run, only for the channel it was asked on: request numbers are easy to guess, another member must not answer. */
  private runOf(req: number, key?: string) {
    const hit = this.runs.get(req);
    return hit && (key === undefined || hit.run.key === key) ? hit : undefined;
  }

  private finishRun(dl: Download, run: Run) {
    if (dl.run !== run) return;
    this.runs.delete(run.req);
    dl.run = null;
    this.continueRun(dl);
  }

  /** A binary frame (from any channel: frames carry the request id). */
  onFrame(f: Frame, key?: string) {
    if (key !== undefined) this.cameAt.set(key, performance.now());
    this.opts.onBytes?.(f.bytes.byteLength, performance.now());
    const hit = this.runOf(f.req, key);
    if (!hit) return; // an old run's frames still in flight
    const { dl, run } = hit;
    const m = dl.manifest!;
    if (!run.draining) {
      // The channel is ordered: once a newer run's frame is here, older cancelled runs on it send nothing more.
      for (const [req, other] of this.runs) if (other.run.draining && !other.run.parked && other.run.key === run.key && req < run.req) this.runs.delete(req);
    } else if (f.offset !== run.next) return void this.runs.delete(f.req);
    if (f.offset !== run.next) {
      // Out of order on an ordered channel: a bug or a lying peer. Restart from the current block.
      this.log('bytes: out of order', { at: f.offset, expected: run.next });
      const from = blockOf(run.next, m.block);
      this.cancelRun(dl, 'out-of-order');
      return this.startRun(dl, from, run.prio);
    }
    if (run.next === blockSpan(blockOf(run.next, m.block), m.size, m.block)[0] && !run.cur && !run.firstAt) {
      run.firstAt = performance.now();
      this.log('bytes: first frame', { sid: dl.sid.slice(0, 6), req: run.req, ms: Math.round(run.firstAt - run.startedAt), draining: run.draining });
    }
    run.lastProgress = performance.now();
    dl.stats.firstByteAt ??= performance.now();
    let off = 0;
    while (off < f.bytes.byteLength) {
      if (!run.cur) {
        const i = blockOf(run.next, m.block);
        const [a, b] = blockSpan(i, m.size, m.block);
        if (i >= run.endBlock || a !== run.next) {
          // More bytes than asked for: a lying peer.
          if (run.draining) return void this.runs.delete(run.req);
          this.cancelRun(dl, 'overrun');
          return;
        }
        run.cur = { i, bytes: new Uint8Array(b - a), filled: 0 };
      }
      const cur = run.cur;
      const n = Math.min(cur.bytes.byteLength - cur.filled, f.bytes.byteLength - off);
      cur.bytes.set(f.bytes.subarray(off, off + n), cur.filled);
      cur.filled += n;
      off += n;
      run.next += n;
      dl.stats.bytes += n;
      this.bytesIn += n;
      if (cur.filled === cur.bytes.byteLength) {
        run.cur = null;
        if (run.parked) {
          run.parked = false;
          this.link.sendOn(run.key, { t: 'cancel', v: 1, req: run.req });
        }
        const block = cur;
        if (this.cache.has(dl.sid, block.i)) continue; // here already (an overlapping salvaged run)
        if (dl.landing.has(block.i)) continue;
        dl.landing.add(block.i);
        run.verifying = run.verifying.then(() => this.landBlock(dl, run, block.i, block.bytes));
      }
    }
  }

  private async landBlock(dl: Download, run: Run, i: number, bytes: Uint8Array) {
    const ok = !!dl.manifest && (await verifyBlock(dl.manifest, i, bytes));
    dl.landing.delete(i);
    if (!dl.manifest || dl.failed) return;
    if (!ok) {
      dl.stats.badBlocks++;
      const n = (dl.tries.get(i) ?? 0) + 1;
      dl.tries.set(i, n);
      this.log('bytes: bad block', { sid: dl.sid.slice(0, 6), block: i, try: n });
      if (n >= 3) return this.fail(dl, 'a block failed its check three times');
      if (dl.run === run) {
        this.cancelRun(dl, 'bad-block');
        dl.stats.refetches++;
        this.startRun(dl, i, Math.min(run.prio, dl.waiters.has(i) ? 0 : run.prio));
      } else if (dl.waiters.has(i)) this.want2(dl, i, 0);
      return;
    }
    dl.tries.delete(i);
    dl.lostN = 0;
    if (run.draining) dl.stats.salvagedBlocks++;
    const kept = this.cache.put(dl.sid, i, bytes);
    this.resolve(dl, i, bytes);
    this.markHave(dl.sid);
    if (!kept && dl.run === run && run.prio >= 2 && !dl.waiters.size) {
      // The cache is full of nearer blocks: stop filling (a read near the play position starts it again).
      dl.fillBlocked = true;
      this.cancelRun(dl, 'cache-full');
    }
  }

  private resolve(dl: Download, i: number, bytes: Uint8Array) {
    const list = dl.waiters.get(i);
    if (!list) return;
    dl.waiters.delete(i);
    for (const w of list) w.res(bytes);
  }

  private fail(dl: Download, why: string) {
    if (dl.failed) return;
    dl.failed = why;
    this.log('bytes: song failed', { sid: dl.sid.slice(0, 6), why });
    if (dl.metaTimer) clearTimeout(dl.metaTimer);
    if (dl.run) this.cancelRun(dl, 'failed');
    for (const w of dl.metaWaiters.splice(0)) w.rej(new FetchError(why));
    for (const list of dl.waiters.values()) for (const w of list) w.rej(new FetchError(why));
    dl.waiters.clear();
  }

  /** A byte channel to `member` opened (first time, or again after a drop / restart): resume. */
  onLinkUp(member: string) {
    this.upAt.set(member, performance.now());
    for (const dl of this.downloads.values()) {
      if (dl.source !== member || dl.failed) continue;
      dl.lostAt = null;
      dl.lostN = 0; // a new connection: maybe it has the song again (it came back from a reload)
      if (!dl.manifest) {
        dl.metaTries = 0;
        this.askMeta(dl);
        continue;
      }
      if (!dl.run && (dl.waiters.size || (dl.fillOn && this.fill && !this.cache.complete(dl.sid)))) {
        dl.stats.resumes++;
        this.log('bytes: resume', { sid: dl.sid.slice(0, 6), missingFrom: this.cache.nextMissing(dl.sid, 0) });
        this.continueRun(dl);
      }
    }
  }

  /** A negotiated channel drops what is sent before the other side has made its end, and then nothing came until the run
   *  counted as stalled, 10 s later (2026-12-31, a phone back on another network). The owner ignores a second copy. */
  private askAgain(dl: Download, run: Run, end: number) {
    const { req, next: start } = run;
    for (const ms of AGAIN_MS)
      setTimeout(() => {
        if (dl.run !== run || run.firstAt || run.next !== start || !this.link.isOpen(dl.source)) return;
        this.log('bytes: no answer yet, asked again', { sid: dl.sid.slice(0, 6), req });
        this.link.send(dl.source, { t: 'get', v: 1, req, sid: dl.wire, start, end, prio: run.prio });
      }, ms);
  }

  /** The channel `key` closed: its runs are gone (verified blocks stay; the partial block is dropped). */
  onLinkDown(key: string) {
    for (const [req, { dl, run }] of [...this.runs]) {
      if (run.key !== key) continue;
      this.runs.delete(req);
      if (dl.run === run) dl.run = null;
    }
    // Another open channel to the same member: carry on there.
    for (const dl of this.downloads.values()) if (!dl.run && this.link.isOpen(dl.source)) this.onLinkUp(dl.source);
  }

  private startWatchdog() {
    if (this.watchdog) return;
    let last = performance.now();
    this.watchdog = setInterval(() => {
      const t = performance.now();
      // (the page stood still: what came meanwhile is only now being handed over, nothing has stalled)
      if (t - last > 3000) for (const { run } of this.runs.values()) run.lastProgress = Math.max(run.lastProgress, t - 1000);
      last = t;
      for (const [req, { run }] of this.runs) if (run.draining && t - run.lastProgress > (run.parked ? PARK_MS : 5000)) {
        if (run.parked) this.link.sendOn(run.key, { t: 'cancel', v: 1, req });
        this.runs.delete(req);
      }
      for (const dl of this.downloads.values()) {
        const r = dl.run;
        if (dl.lostAt !== null && t - dl.lostAt > Math.min(LOST_RETRY_MAX_MS, (this.opts.lostRetryMs ?? 3000) * 2 ** Math.max(0, dl.lostN - 1))) dl.lostAt = null;
        if (r && !this.link.isOpen(r.member)) r.lastProgress = t; // (a quiet link: what was asked comes when it is back, or the channel closes)
        // The channel loses nothing and keeps the order: a request waits behind other bytes (a slow line, a song that goes first), or
        // the owner never got it. Asked for again under its own number it costs nothing; a new one throws away what is on its way.
        const idle = r ? t - r.lastProgress : 0;
        // The owner reloaded: its old channel still looks open, and nobody answers on it (2026-12-31: six seconds lost with the link up).
        const up = this.upAt.get(dl.source) ?? 0, moved = !!r && Math.min(idle, t - up) > MOVE_MS && up > (this.cameAt.get(r.key) ?? 0) && (this.link.keyOf?.(dl.source) ?? r.key) !== r.key;
        const waits = !!r && idle <= 3 * this.stallMs && (!r.firstAt || t - (this.cameAt.get(r.key) ?? -Infinity) < this.stallMs);
        if (r && idle > this.stallMs && waits && !moved) {
          if (!r.firstAt && t - (r.askedAt ?? -Infinity) > this.stallMs) {
            r.askedAt = t;
            const m = dl.manifest!;
            this.link.sendOn(r.key, { t: 'get', v: 1, req: r.req, sid: dl.wire, start: r.next, end: Math.min(m.size, r.endBlock * m.block), prio: r.prio });
          }
        } else if (r && (moved || idle > this.stallMs)) {
          this.log(moved ? 'bytes: asked again on the new channel' : 'bytes: stalled, restarting', { sid: dl.sid.slice(0, 6) });
          const from = blockOf(r.next, dl.manifest!.block);
          this.cancelRun(dl, 'stall');
          dl.stats.resumes++;
          this.startRun(dl, from, r.prio);
        } else if (r && r.prio > 0 && dl.waiters.size) {
          // Somebody has waited since there was plenty here: is it short now?
          const few = this.urgent?.(dl.sid);
          if (few) this.lift(dl, r, Math.max(blockOf(r.next, dl.manifest!.block), Math.min(...dl.waiters.keys())), 0, few);
        } else if (!r && dl.manifest && !dl.failed && this.link.isOpen(dl.source) && (dl.waiters.size || (dl.fillOn && this.fill && !dl.fillBlocked && !this.cache.complete(dl.sid)))) {
          this.continueRun(dl);
        }
      }
    }, 1000);
  }

  private markHave(sid: string) {
    if (!this.haveEveryMs) return;
    this.haveDirty.add(sid);
    if (this.haveTimer) return;
    this.haveTimer = setTimeout(() => {
      this.haveTimer = null;
      for (const s of this.haveDirty) {
        const dl = this.downloads.get(s);
        if (!dl) continue;
        const runs = runsOf(this.cache.held(s)).slice(0, 1000);
        this.link.send(dl.source, { t: 'have', v: 1, sid: dl.wire, runs });
      }
      this.haveDirty.clear();
    }, this.haveEveryMs);
  }

  /** Fetch every block of the song, then hand back the whole verified file (Q8 B, the Blob fallback). */
  async whole(sid: string): Promise<Blob> {
    const dl = this.downloads.get(sid);
    if (!dl?.manifest) throw new FetchError('unknown song');
    const m = dl.manifest;
    for (;;) {
      const done = await this.cache.whole(sid);
      if (done) return done;
      const i = this.cache.nextMissing(sid, 0);
      if (i < 0) throw new FetchError('a cached block could not be read back');
      await this.need(dl, i, 1);
      if (blockCount(m.size, m.block) > 0 && this.cache.nextMissing(sid, 0) === i) throw new FetchError('the cache cannot hold the whole song');
    }
  }

  /** No more of it is fetched; what is here still plays. */
  giveUp(sid: string) {
    const dl = this.downloads.get(sid);
    if (dl) this.fail(dl, 'given up');
  }

  /** Stop and forget one song (its cached blocks too). */
  drop(sid: string) {
    const dl = this.downloads.get(sid);
    if (!dl) return;
    this.fail(dl, 'dropped');
    this.downloads.delete(sid);
    this.cache.drop(sid);
  }

  stats(sid: string) {
    const dl = this.downloads.get(sid);
    if (!dl) return null;
    const m = dl.manifest;
    return {
      ...dl.stats,
      size: m?.size ?? null,
      held: this.cache.held(sid).length,
      blocks: m ? blockCount(m.size, m.block) : null,
      complete: this.cache.complete(sid),
      failed: dl.failed,
      gone: Object.values(GONE).includes(dl.failed ?? ''),
      lost: dl.lostAt !== null,
      /** The cache takes no more of it. */
      full: dl.fillBlocked,
      source: dl.source,
      local: dl.local !== null,
      running: dl.run ? { prio: dl.run.prio, next: dl.run.next, endBlock: dl.run.endBlock } : null,
    };
  }

  end() {
    for (const dl of this.downloads.values()) this.fail(dl, 'session ended');
    this.downloads.clear();
    this.routes.clear();
    this.runs.clear();
    if (this.watchdog) clearInterval(this.watchdog);
    this.watchdog = null;
    if (this.haveTimer) clearTimeout(this.haveTimer);
    this.haveTimer = null;
  }
}
