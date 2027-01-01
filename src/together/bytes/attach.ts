import { z } from 'zod';
import type { PeerRoom } from '@theclearsky/easy-peer-room';
import type { Manifest } from './blocks';
import { SessionCache } from './cache';
import { heldAhead, type Held } from '../library/lifecycle';
import { readKnobs } from './flag';
import { ByteHub } from './hub';
import { opfsSpill, spillBudgetFor, wipeSpillDir } from './opfs';
import { bytesAt, secondsOf, secondsTo } from './oggIndex';
import { newSid } from './protocol';
import { mediaUrlFor, serveToServiceWorker, swControls, type ByteProvider, type MediaSource_ } from './swBridge';
import { webmView, type WebmView } from './virtualWebm';
import { lightStore } from '../light/store';
import { LightListener, type LightSong } from '../light/listener';
import { Shelf } from '../light/shelf';
import { canEncode, encodeLight, isPhone, LIGHT_MIME, LONGEST_S, NoCopy } from '../light/encode';

/**
 * M13 WP-A + WP-B wired to a Listen-together room (only when the session-library flag is on; session.ts imports this
 * lazily). Nothing user-visible yet: WP-C (the session library index) and WP-D (the player playing remote songs) will
 * call `offer` / `open` / `mediaUrl`. Until then the e2e drives it through `window.__jukeboxBytes`.
 *
 * Byte channel: easy-peer-room 0.0.3 has no per-member data-channel API (library ask #19), so, like watch-together's
 * `downloads.ts openChannel`, a NEGOTIATED RTCDataChannel (id 1000, ordered) is opened on the library's own
 * RTCPeerConnection for each direct peer (`transportRoom.media.getPeers()`). The library's rescued links use id 0.
 * Both sides open it when the peer turns `active` + direct, and again on every new connection (restart, rescue).
 */
/** Below 1024: Chromium 147 refuses any higher id (159 takes them), and that device then got no song at all (2026-12-23). */
export const BYTES_CHANNEL_ID = 1000;
export const BYTES_CHANNEL_LABEL = 'jb-bytes';
export const PING = 'jb.bping';
export const PingSchema = z.object({ t: z.enum(['ping', 'pong']), n: z.number().int().min(0).max(1e9), at: z.number() });

/** M13 WP-G: at most this long do requests wait for a reloaded owner's files. */
const HOLD_MAX_MS = 15_000;

/** The view's address: a song's id with this in front. */
const VIEW = 'view-';
/** Tried with Chromium only (2026-12-30). Everywhere else the file is played as it is. */
const canView = () => typeof navigator !== 'undefined' && /\bChrom(e|ium)\//.test(navigator.userAgent) && document.createElement('audio').canPlayType('audio/webm; codecs="opus"') !== '';

/** The level a page had, for its reload. */
const LEVEL_KEY = 'jb.light';
/** All lighter copies an owner keeps at once (a four-minute song takes about 2 MB). */
const COPIES_MAX = 64 * 1024 * 1024;
const COPIES_MAX_PHONE = 20 * 1024 * 1024;
const readLevel = () => {
  try {
    const n = Number(sessionStorage.getItem(LEVEL_KEY));
    return n === 64 || n === 48 ? n : 0;
  } catch {
    return 0;
  }
};
/** A moment in which this page has nothing to do (at the latest after some seconds: a hidden page has few such moments). */
const idle = async (careful: boolean) => {
  if (careful) await new Promise((r) => setTimeout(r, 1500)); // (the song that has just started first)
  if (typeof requestIdleCallback === 'function') await new Promise<void>((r) => requestIdleCallback(() => r(), { timeout: 4000 }));
};

type Log = (event: string, data?: Record<string, unknown>) => void;

export type SessionBytes = {
  readonly hub: ByteHub;
  /** Offer a file this device has (returns its manifest; the sid is new unless given; block = verified block size). */
  offer(blob: Blob, mime: string, sid?: string, block?: number): Promise<Manifest>;
  /** WP-C: offer a file with a manifest made already (the share pass hashes blocks and the whole file at once). */
  /** `ms`: how long it is (without it no lighter copy is made of it). */
  offerWith(blob: Blob, manifest: Manifest, ms?: number): void;
  /** WP-C: stop offering a song (unshared or refused): later requests for it get `withdrawn`. */
  withdraw(sid: string): void;
  /** M13 WP-G: this device's shared files are all back (or known to be gone) after a reload: answer what waited. */
  release(): void;
  /** M13 WP-G: carry on with `sid` from `owner`, who shared the same bytes as `wire` (`owner` = me: from my own file). */
  route(sid: string, owner: string, wire: string): void;
  /** M13 WP-G: what this device can play of `sid` from `posSec` with the bytes it has. */
  held(sid: string, posSec: number, durSec: number): Held;
  /** M13 WP-G: told when a shared file is asked for / could not be read as it was shared (F7). */
  onOwn(h: { serve: (sid: string) => void; bad: (sid: string, why: 'read' | 'changed') => void } | null): void;
  /** Start receiving a song from `owner` (gets the manifest). */
  open(sid: string, owner: string): Promise<Manifest>;
  /** Which copy of a song this device fetches and plays (light/). `whole`, `kept` and `complete` are always about the song as it is. */
  readonly light: LightListener;
  /** A song starts: the id to play it under, its lighter copy when that is what it plays in. Null: as it is. */
  lightFor(x: LightSong): Promise<string | null>;
  /** The URL to play a session song from (SW URL, or a Blob URL fallback). */
  mediaUrl(sid: string): Promise<MediaSource_>;
  /** The player gave up on the view of this song: from now on the file as it is. False: it was not a view. */
  plain(sid: string): boolean;
  /** The bytes from the start of the file that hold its first `sec` seconds; null: not known. */
  headFor(sid: string, sec: number): number | null;
  /** The whole verified file (Q8 B "keep a copy" later). */
  whole(sid: string): Promise<Blob>;
  /** Control-message round trips to `member` over the room's own channel (n samples, ms). */
  rtt(member: string, n?: number, gapMs?: number): Promise<number[]>;
  stats(): Record<string, unknown>;
  /** Every block of a received song is here. */
  complete(sid: string): boolean;
  /** A received song, also after `end({ keep: true })`. */
  kept(sid: string): Promise<Blob | null>;
  /** `keep`: what was received stays until `wipe()` (the question at the end of a session, leftover.ts). */
  end(o?: { keep?: boolean }): Promise<void>;
  wipe(): Promise<void>;
};

export async function attachSessionBytes(room: PeerRoom, log: Log, opts: { /** the page reloaded in this session */ resumed?: boolean } = {}): Promise<SessionBytes> {
  // The next start wipes whatever a closed tab left on disk (EDGE-CASES F5).
  await wipeSpillDir();
  const knobs = readKnobs();
  const spill = knobs.spill === false ? null : await opfsSpill();
  const cache = new SessionCache({ memBudget: knobs.memBudget, spill, spillBudget: spill ? await spillBudgetFor(knobs.spillBudget) : 0 });
  const hub = new ByteHub({
    cache,
    order: (m) => room.routeTo(m),
    perPeerBps: knobs.perPeerBps ?? null,
    totalBps: knobs.totalBps ?? null,
    adaptiveWater: knobs.adaptiveWater ?? true,
    fill: knobs.fill ?? true,
    shortQueue: knobs.shortQueue ?? true,
    sendIndex: knobs.virtualView ?? true,
    keepWaiting: true, // (the synced session decides for a waiting song)
    verifyOwn: knobs.ownVerify ?? true,
    onServe: (sid) => (shelf.used(sid), own?.serve(sid)),
    onRead: (sid) => shelf.used(sid),
    onBad: (sid, why) => own?.bad(sid, why),
    log,
    onBytes: (n, at) => light.meter.frame(n, at),
    onRest: () => light.meter.pause(),
    onLight(member, m) {
      if (m.t === 'lite') shelf.ask(member, m.sid, m.kbps);
      else if (m.t === 'lited') light.onReply(m, member);
      else if (hub.fetcher.asking(member)) light.onPace(m.line);
    },
  });
  const careful = isPhone();
  const lengths = new Map<string, number>();
  /** This device as an owner: the lighter copies of its songs. */
  const shelf = new Shelf({
    song: (sid) => (owned.has(sid) ? { blob: owned.get(sid)!, sec: lengths.get(sid) ?? 0 } : null),
    can: canEncode,
    make: (blob, kbps, sec, signal) => encodeLight(blob, kbps, sec, { careful, signal }).catch((e: unknown) => Promise.reject(e instanceof NoCopy ? e : new NoCopy('the browser could not do it'))),
    offer: (id, copy) => hub.server.offer(id, copy, LIGHT_MIME),
    withdraw: (id) => hub.server.withdraw(id),
    tell: (member, m) => void hub.sendTo(member, m),
    idle: () => idle(careful),
    longest: LONGEST_S,
    budget: careful ? COPIES_MAX_PHONE : COPIES_MAX,
    log,
    now: () => performance.now(),
  });
  const oggPlays = typeof document !== 'undefined' && document.createElement('audio').canPlayType?.('audio/ogg; codecs="opus"') !== '';
  /** This device as a listener. */
  const light = new LightListener({
    tell: (owner, m) => hub.sendTo(owner, m),
    canPlay: () => oggPlays,
    quality: () => lightStore.get().quality,
    here(id) {
      const m = hub.fetcher.manifest(id), st = hub.fetcher.stats(id);
      return { bytes: m ? Math.min(m.size, cache.held(id).length * m.block) : 0, complete: cache.complete(id), failed: !!st?.failed, gone: !!st?.gone };
    },
    routed: (sid) => hub.fetcher.routed(sid),
    async open(id, owner) {
      const m = await hub.fetcher.open(id, owner, true), x = hub.fetcher.index(id);
      return { size: m.size, mime: m.mime, ms: x && secondsOf(x) * 1000 };
    },
    giveUp: (id) => hub.fetcher.giveUp(id),
    forget: (id) => (views.delete(id), hub.fetcher.drop(id)),
    log,
    now: () => performance.now(),
    saved: opts.resumed ? readLevel() : 0,
    save(l) {
      try {
        sessionStorage.setItem(LEVEL_KEY, String(l));
      } catch {
        // (only for a reload)
      }
    },
    told: () => lightStore.playing(light.playing()),
  });
  let own: Parameters<SessionBytes['onOwn']>[0] = null;
  let holdTimer: ReturnType<typeof setTimeout> | undefined;
  if (opts.resumed) {
    hub.server.hold();
    holdTimer = setTimeout(() => hub.server.release(), HOLD_MAX_MS);
  }
  const owned = new Map<string, Blob>();
  let ended = false;
  let wiped = false;

  // ── byte channels ──
  const chans = new WeakMap<RTCPeerConnection, RTCDataChannel>();
  const peersOf = () => (room.transportRoom?.media as { getPeers?: () => Record<string, RTCPeerConnection> } | null | undefined)?.getPeers?.() ?? {};
  const openFor = (peerId: string, member: string) => {
    if (ended || peerId.startsWith('bus:')) return;
    const pc = peersOf()[peerId];
    if (!pc || pc.connectionState === 'closed') return;
    let ch = chans.get(pc);
    if (!ch || ch.readyState === 'closed' || ch.readyState === 'closing') {
      try {
        ch = pc.createDataChannel(BYTES_CHANNEL_LABEL, { negotiated: true, id: BYTES_CHANNEL_ID, ordered: true });
      } catch (e) {
        log('bytes: channel failed', { error: e instanceof Error ? e.message : String(e) });
        return;
      }
      chans.set(pc, ch);
      log('bytes: channel', { peer: peerId.slice(0, 6) });
    }
    hub.addPeer(peerId, member, ch);
  };
  const scan = () => {
    const snap = room.getSnapshot();
    if (!snap.room) return;
    for (const m of Object.keys(snap.room.members)) {
      if (m === snap.me.memberId) continue;
      for (const p of room.routeTo(m)) openFor(p, m);
    }
  };
  const offs: (() => void)[] = [];
  offs.push(
    room.onPeer((e) => {
      if (e.type === 'active' && e.direct && e.memberId) openFor(e.peerId, e.memberId);
      if (e.type === 'gone') hub.quietPeer(e.peerId);
    }),
  );
  const scanTimer = setInterval(scan, 2000);
  scan();
  // Kicked / rejected: delete every received byte at once. Ended: once the question at the end is answered.
  offs.push(
    room.subscribe(() => {
      const k = room.getSnapshot().status.kind;
      if (k === 'kicked' || k === 'ended' || k === 'rejected') void api.end({ keep: k === 'ended' });
    }),
  );

  // ── control round trips (to measure control latency while bytes flow) ──
  const ping = room.channel(PING, PingSchema);
  const pongs = new Map<number, (ms: number) => void>();
  let pingN = 0;
  offs.push(
    ping.on((m, from) => {
      if (m.t === 'ping' && from.memberId) ping.send({ t: 'pong', n: m.n, at: m.at }, from.memberId);
      else if (m.t === 'pong') pongs.get(m.n)?.(performance.now() - m.at);
    }),
  );

  // ── the service-worker bridge's source ──
  const views = new Map<string, WebmView | null>(); // (null: it did not play)
  const viewOf = (sid: string): WebmView | null => {
    if (knobs.virtualView === false || owned.has(sid) || !canView()) return null;
    const had = views.get(sid), x = hub.fetcher.index(sid), m = hub.fetcher.manifest(sid);
    if (had !== undefined || !x || !m) return had ?? null;
    const made = webmView(x, m.size);
    views.set(sid, made);
    return made;
  };
  const provider: ByteProvider = {
    head(sid) {
      const v = sid.startsWith(VIEW) ? viewOf(sid.slice(VIEW.length)) : null;
      if (v) return { size: v.size, mime: 'audio/webm' };
      const own = owned.get(sid);
      if (own) return { size: own.size, mime: hub.server.manifest(sid)?.mime ?? own.type };
      const m = hub.fetcher.manifest(sid);
      return m ? { size: m.size, mime: m.mime } : null;
    },
    async read(sid, offset, max, signal) {
      const song = sid.startsWith(VIEW) ? sid.slice(VIEW.length) : null, v = song ? viewOf(song) : null;
      if (song && v)
        return v.read(offset, max, async (a, b) => {
          const out = new Uint8Array(b - a);
          for (let at = a; at < b; ) {
            const got = await hub.fetcher.read(song, at, b - at, 0, signal);
            if (!got.byteLength) throw new Error('no bytes');
            out.set(got, at - a);
            at += got.byteLength;
          }
          return out;
        });
      const own = owned.get(sid);
      if (own) return new Uint8Array(await own.slice(offset, offset + max).arrayBuffer());
      return hub.fetcher.read(sid, offset, max, 0, signal);
    },
    async whole(sid) {
      return owned.get(sid) ?? hub.fetcher.whole(sid);
    },
  };
  const offSw = serveToServiceWorker(provider, log);

  const api: SessionBytes = {
    hub,
    async offer(blob, mime, sid = newSid(), block = knobs.blockBytes) {
      const m = await hub.server.offer(sid, blob, mime, block);
      owned.set(sid, blob);
      return m;
    },
    offerWith(blob, manifest, ms) {
      if (ms) lengths.set(manifest.sid, ms / 1000);
      hub.server.offerWith(blob, manifest);
      owned.set(manifest.sid, blob);
    },
    withdraw(sid) {
      shelf.drop(sid);
      hub.server.withdraw(sid);
      owned.delete(sid);
    },
    release() {
      clearTimeout(holdTimer);
      hub.server.release();
    },
    route(sid, owner, wire) {
      if (wire !== sid) light.rerouted(sid);
      const mine = owner === room.me ? owned.get(wire) : undefined;
      if (mine) hub.fetcher.adopt(sid, mine);
      else if (owner !== room.me) hub.fetcher.route(sid, owner, wire);
    },
    held(sid, posSec, durSec) {
      if (owned.has(sid)) return { ahead: Math.max(0, durSec - posSec), toEnd: true };
      sid = light.idOf(sid);
      const m = hub.fetcher.manifest(sid);
      const x = hub.fetcher.index(sid);
      if (m && x) {
        // (exact: the table says which second a byte is)
        const i = Math.floor(bytesAt(x, posSec)[0] / m.block), end = cache.nextMissing(sid, i), left = Math.max(0, durSec - posSec);
        if (end < 0) return { ahead: left, toEnd: true };
        return { ahead: Math.max(0, Math.min(left, secondsTo(x, end * m.block) - posSec)), toEnd: false };
      }
      return m ? heldAhead({ posSec, durSec, size: m.size, block: m.block, has: (i) => cache.has(sid, i) }) : { ahead: 0, toEnd: false };
    },
    onOwn: (h) => void (own = h),
    open: (sid, owner) => hub.fetcher.open(sid, owner),
    light,
    lightFor: (x) => light.start(x),
    mediaUrl: (sid) => mediaUrlFor(swControls() && viewOf(sid) ? VIEW + sid : sid, provider),
    plain(sid) {
      const id = light.idOf(sid);
      // (a copy that could not go on: the song as it is, from the same place)
      if (id !== sid && (!views.get(id) || hub.fetcher.stats(id)?.failed)) return light.refuse(sid), true;
      if (!views.get(id)) return false;
      views.set(id, null);
      log('bytes: the view did not play', { sid: sid.slice(0, 6) });
      return true;
    },
    headFor(sid, sec) {
      const x = hub.fetcher.index(light.idOf(sid));
      return x && bytesAt(x, sec)[1];
    },
    whole: (sid) => provider.whole(sid),
    async rtt(member, n = 10, gapMs = 200) {
      const out: number[] = [];
      for (let i = 0; i < n; i++) {
        const k = ++pingN;
        const got = await new Promise<number | null>((res) => {
          const t = setTimeout(() => (pongs.delete(k), res(null)), 5000);
          pongs.set(k, (ms) => (clearTimeout(t), pongs.delete(k), res(ms)));
          ping.send({ t: 'ping', n: k, at: performance.now() }, member);
        });
        if (got !== null) out.push(Math.round(got * 10) / 10);
        await new Promise((r) => setTimeout(r, gapMs));
      }
      return out;
    },
    stats() {
      const songs: Record<string, unknown> = {};
      for (const sid of [...owned.keys()]) songs[sid] = { owned: true };
      return { cache: cache.stats(), server: hub.server.stats(), light: light.stats(), copies: shelf.stats(), peers: hub.peerList(), dropped: hub.dropped, sw: swControls(), spill: !!spill, songs };
    },
    complete: (sid) => cache.complete(sid),
    kept: (sid) => cache.whole(sid),
    async wipe() {
      if (wiped) return;
      wiped = true;
      await cache.wipe();
      await wipeSpillDir();
      log('bytes: cache wiped');
    },
    async end(o = {}) {
      if (ended) return;
      ended = true;
      if (w.__jukeboxBytes === debug) delete w.__jukeboxBytes;
      clearInterval(scanTimer);
      clearTimeout(holdTimer);
      own = null;
      shelf.end();
      lightStore.playing(0);
      for (const off of offs) off();
      ping.close();
      offSw();
      for (const sid of owned.keys()) hub.server.withdraw(sid);
      owned.clear();
      hub.end();
      log('bytes: ended', { keep: !!o.keep });
      if (!o.keep) await api.wipe();
    },
  };
  // Tests and the e2e drive the transport through this (only while the flag is on).
  const w = window as unknown as Record<string, unknown>;
  const debug = { ...api, fetchStats: (sid: string) => hub.fetcher.stats(sid), setLimits: (l: { perPeerBps?: number | null; totalBps?: number | null }) => hub.server.setLimits(l), setFill: (on: boolean) => (hub.fetcher.fill = on), setMemberLimit: (member: string, bps: number | null | undefined) => hub.setMemberLimit(member, bps), me: () => room.me };
  w.__jukeboxBytes = debug;
  log('bytes: attached', { spill: !!spill, memBudget: cache.memBudget });
  return api;
}
