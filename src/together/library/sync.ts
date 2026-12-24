import type { PeerRoom } from '@theclearsky/easy-peer-room';
import { getSessionPlayer, setSessionGovernor, type GovernorOp, type SessionPlayer, type SessionTrack } from '@/player/sessionTrack';
import { readLatencyMs, writeLatencyMs } from '../bytes/flag';
import { hostRules } from '../hostRules';
import { allows, effectivePowers, leastPower, POWER_INFO, type GuestAction } from '../powers';
import type { Modes } from '../protocol';
import { heldPress } from '../heldPress';
import { createOnce, kindOf, pageId } from '../once';
import { answerKey, createAnswers, createResend } from '../resend';
import { guestNotices } from '../remote';
import { LOST_SETTLE_MS, runOutAt, SKIP_LEAD_MS, type Held } from './lifecycle';
import type { LibRow, LibSource } from './protocol';
import { createSoon } from './ahead';
import { SEEN_MS } from './ahead';
import { sessionTrackOf } from './remotePlay';
import {
  TimelineSchema, type GovernorDump, QROW_CHARS, QUEUE_OPS, queueMsg, type QRow, type QueueEdit, type QueueMsg, type QueueSpot, decide, END_MARGIN_S, expectedPos, GATE_MS, latencySec, LEAD_MIN_MS, leadMs, LIST_OPS, ReadyGate, SeekLead, SYNC_CHANNEL, SyncMsgSchema, tuningFor,
  type CtlMsg, type CtlOp, type FollowState, type StMsg, type SyncMsg, type Timeline,
  SEE_ALL,
  SEE_MAX,
} from './timeline';

/**
 * M13 WP-E wired (session-library flag only; attached with the library unless the knob `sync` is false).
 *
 *   HOST: the Governor owns the session queue and THE timeline (timeline.ts). Its own player's controls, the media
 *         keys and the guests' `ctl` requests (their powers decide: P1 play/pause/seek, P2 next/prev, P5 play now)
 *         all become timeline changes: a gate (everyone loads and seeks, reports ready; at most 8 s), then a start
 *         scheduled `lead` ahead; pauses are scheduled too; the next song when the timeline reaches the song's end.
 *   EVERY DEVICE (the host too): a Follower keeps its player on the timeline: loads the song paused at the position,
 *         starts at the scheduled host time (`clock(host).scheduleAt`), then every 250 ms the drift controller nudges
 *         the speed (through rate.ts, the one writer) or hard-seeks; a device that was not ready catches up.
 *
 * WP-G (the owner of the playing song is gone): the governor hands the song to another owner of the same bytes (`via`), else
 * lets every device play what it holds and skips before the first one runs dry (lifecycle.ts). A host reload brings the
 * governor's queue and timeline back (`dump` / `resume`): same anchor, new epoch, so the guests never notice.
 *
 * Nothing here touches playbackRate or the element: everything goes through the player's session seam
 * (sessionTrack.ts `SessionPlayer.sync*`). Debug / e2e API (flag only): `window.__jukeboxSync`.
 */
type Log = (event: string, data?: Record<string, unknown>) => void;
type Knobs = Record<string, unknown>;
const num = (x: unknown, lo: number, hi: number, d: number) => (typeof x === 'number' && Number.isFinite(x) && x >= lo && x <= hi ? x : d);

export const TICK_MS = 250;
/** ... and while a song is loading for everyone. */
export const GATE_TICK_MS = 50;
export const HEARTBEAT_MS = 1000;
export const REPORT_MS = 2000;
/** A member's report older than this: it is not waited for at the gate. */
export const ST_FRESH_MS = 6000;
/** After a start or a seek, the controller waits this long before it judges the drift (the pipeline starting). */
const SETTLE_MS = 400;
/** A seek that lands further off than this (s) is re-aimed once (knob syncReaimAbove). */
const REAIM_ABOVE_S = 0.2;

/* ════════════════════ the follower (every device) ════════════════════ */
export type FollowerDeps = {
  player: () => SessionPlayer | null;
  /** The host's clock now (ms), null before the first clock sample. */
  hostNow: () => number | null;
  /** Local monotonic ms (cooldowns). */
  localNow: () => number;
  /** Run `cb(lateMs)` when the host's clock reads `hostAt`. */
  schedule: (hostAt: number, cb: (lateMs: number) => void) => () => void;
  trackOf: (row: LibRow) => SessionTrack;
  report: (st: Omit<StMsg, 't' | 'v'>) => void;
  rtt: () => number | null;
  latencyMs: () => number;
  knobs: Knobs;
  log: Log;
  canFollow: () => boolean;
  /** This device starts on Local (a reload). */
  local?: boolean;
  /* WP-G (all optional) */
  /** What this device can play of the song from `posSec` with the bytes it holds. */
  held?: (sid: string, posSec: number, durSec: number) => Held;
  /** Fetch `sid` from another owner's copy from now on. */
  route?: (sid: string, owner: string, wire: string) => void;
  /** This device's own file is not readable yet (a reload, a permission that waits for a tap): do not load it now. */
  waitFor?: (sid: string, hash?: string) => boolean;
  /** A song that failed because its owner was away may be tried again (true = yes, forget the failure). */
  retry?: (sid: string) => boolean;
};
export type FollowerStats = { nudges: number; seeks: number; reaims: number; catchUps: number; starts: number; pauses: number; late: number[]; lastDriftMs: number | null; maxAbsDriftMs: number };

export function createFollower(d: FollowerDeps) {
  let cur: Timeline | null = null;
  let follow = !d.local;
  let entering = false;
  let loading: string | null = null;
  let loadN = 0;
  let routed = '';
  const fails = new Map<string, number>();
  const unplayable = new Set<string>();
  let pendingStart: { seq: number; cancel: () => void } | null = null;
  let pendingPause: { seq: number; cancel: () => void } | null = null;
  let nudging = false;
  let lastSeekAt: number | undefined;
  let settleUntil = 0;
  let afterSeek: number | null = null;
  /** The seek that is landing now is itself a re-aim. */
  let reaiming = false;
  let playFailAt = -1e9;
  /** The browser refused to start the sound (no tap on this page yet): WP-G says so in the UI. */
  let refused = false;
  const played = (ok: boolean) => {
    if (!ok) playFailAt = d.localNow();
    refused = !ok;
  };
  let idleDone = false;
  const lead = new SeekLead();
  let lastState: FollowState | null = null;
  let lastReport = -1e9;
  let lastDrift: number | null = null;
  const stats: FollowerStats = { nudges: 0, seeks: 0, reaims: 0, catchUps: 0, starts: 0, pauses: 0, late: [], lastDriftMs: null, maxAbsDriftMs: 0 };

  const offset = (m: { latency: number }) => latencySec(d.knobs.syncAutoLatency === false ? 0 : m.latency, d.latencyMs());
  const sidOf = (tl: Timeline | null) => tl?.row?.src[0]?.sid ?? null;
  const cancelPending = () => {
    pendingStart?.cancel();
    pendingPause?.cancel();
    pendingStart = pendingPause = null;
  };
  function report(state: FollowState, force = false) {
    const now = d.localNow();
    if (!cur) return;
    if (!force && state === lastState && now - lastReport < REPORT_MS) return;
    lastState = state;
    lastReport = now;
    const h = heldNow(cur);
    d.report({ epoch: cur.epoch, seq: cur.seq, state, rtt: d.rtt(), drift: lastDrift === null ? null : Math.round(lastDrift * 1000), ...(h ? { ahead: Math.min(86_400, Math.round(h.ahead * 10) / 10), toEnd: h.toEnd } : {}) });
  }
  function heldNow(tl: Timeline): Held | null {
    const sid = sidOf(tl);
    if (!sid || !d.held || !tl.row) return null;
    const m = d.player()?.media();
    const here = m?.sid === sid;
    const hostNow = d.hostNow();
    return d.held(sid, here ? m.t : hostNow === null ? tl.pos : expectedPos(tl, hostNow), here && m.duration > 0 ? m.duration : tl.row.ms / 1000);
  }
  /** Where the song's bytes come from now (its own owner, or another one with the same bytes). */
  function applyRoute(tl: Timeline) {
    const src = tl.row?.src[0];
    if (!src || !d.route) return;
    const to = tl.via ?? { sid: src.sid, owner: src.owner };
    const key = `${src.sid}|${to.sid}|${to.owner}`;
    if (key === routed || (!tl.via && !routed.startsWith(`${src.sid}|`))) return;
    routed = key;
    d.route(src.sid, to.owner, to.sid);
    maybeRetry(src.sid); // (it could not be had from the source before)
  }
  function maybeRetry(sid: string | null) {
    if (!sid || !unplayable.has(sid) || !d.retry?.(sid)) return;
    unplayable.delete(sid);
    fails.delete(sid);
  }
  /** Remote (this device follows the timeline) or Local (its own queue). The host chooses too: the timeline is a clock,
   *  not its player. */
  const following = () => follow && d.canFollow();

  async function load(tl: Timeline, sid: string, startSec: number) {
    const p = d.player();
    if (!p || !tl.row) return;
    loading = sid;
    const my = ++loadN;
    report('loading', true);
    let ok = false;
    try {
      ok = await p.syncLoad(d.trackOf(tl.row), startSec);
    } catch (e) {
      d.log('sync: load failed', { error: e instanceof Error ? e.message.slice(0, 80) : String(e) });
    }
    if (my !== loadN) return; // a newer song took over while this one was still loading
    loading = null;
    if (!ok && sidOf(cur) === sid) {
      const n = (fails.get(sid) ?? 0) + 1;
      fails.set(sid, n);
      if (n >= 2 || p.media().sid !== sid) {
        unplayable.add(sid);
        d.log('sync: song unplayable here, the session goes on without this device');
        report('unplayable', true);
      }
    }
    settleUntil = d.localNow() + SETTLE_MS;
    tick();
  }

  function startAt(tl: Timeline, p: SessionPlayer, target: number) {
    pendingStart?.cancel();
    const seq = tl.seq;
    pendingStart = {
      seq,
      cancel: d.schedule(tl.at, (lateMs) => {
        if (!pendingStart || pendingStart.seq !== seq || cur?.seq !== seq) return;
        pendingStart = null;
        // Late (a timer fires late, a message arrived late): start further in, so the sound is where it should be.
        if (lateMs > 20) p.syncSeek(target + (lateMs / 1000) * tl.rate);
        stats.starts++;
        stats.late.push(Math.round(lateMs));
        if (stats.late.length > 50) stats.late.shift();
        settleUntil = d.localNow() + SETTLE_MS;
        void p.syncPlay().then(played);
      }),
    };
  }

  function tick() {
    const p = d.player();
    if (!p || !cur) return;
    if (!following()) {
      cancelPending();
      return report('off');
    }
    // On Remote this device's own queue is set aside, also while nothing plays for everyone.
    if (!p.inSession()) {
      if (!entering) (entering = true), void p.enterSession().finally(() => ((entering = false), tick()));
      return report(cur.phase === 'idle' ? 'idle' : 'loading');
    }
    const m = p.media();
    const sid = sidOf(cur);
    if (cur.phase === 'idle' || !sid) {
      cancelPending();
      if (!idleDone && p.inSession()) p.syncIdle(); // WP-D item 3: the owner's sound ends with the session queue
      idleDone = true;
      return report('idle');
    }
    idleDone = false;
    if (unplayable.has(sid)) return report('unplayable');
    const hostNow = d.hostNow();
    if (loading === sid) return report('loading');
    if (m.sid !== sid && d.waitFor?.(sid, cur.row?.src[0]?.hash)) return report('loading');
    const off = offset(m);
    const rate = cur.rate;
    if (m.sid !== sid) {
      if (hostNow === null) return report('loading');
      cancelPending();
      // A song change, a late joiner, or this device came back to the session: load at the right place.
      const start = cur.phase === 'play' ? expectedPos(cur, hostNow) + off * rate + (hostNow < cur.at ? 0 : lead.value * rate) : cur.pos + off * rate;
      void load(cur, sid, cur.phase === 'play' && hostNow < cur.at ? cur.pos + off * rate : start);
      return report('loading');
    }
    if (hostNow === null) return report('loading');
    const local = d.localNow();
    if (cur.phase === 'gate') {
      cancelPending();
      if (!m.paused) p.syncPause();
      const target = cur.pos + off * rate;
      if (!m.seeking && Math.abs(m.t - target) > 0.05) p.syncSeek(target);
      const ready = m.ready && !m.seeking && Math.abs(m.t - target) < 0.25;
      return report(ready ? 'ready' : 'loading');
    }
    if (cur.phase === 'pause') {
      pendingStart?.cancel();
      pendingStart = null;
      if (pendingPause) return report('paused');
      if (!m.paused && hostNow < cur.at - 5) {
        const seq = cur.seq;
        const target = cur.pos + off * rate;
        pendingPause = {
          seq,
          cancel: d.schedule(cur.at, () => {
            if (!pendingPause || pendingPause.seq !== seq) return;
            pendingPause = null;
            p.syncPause();
            p.syncSeek(target);
            stats.pauses++;
          }),
        };
        return report('paused');
      }
      const c = decide({ tl: cur, hostNow, position: m.t, playing: !m.paused, duration: m.duration, offsetSec: off });
      if (c.kind === 'pause') {
        if (!m.paused) stats.pauses++;
        p.syncPause();
        if (Math.abs(m.t - c.to) > 0.02) p.syncSeek(c.to);
      }
      if (nudging) (p.setNudge(1), (nudging = false));
      return report('paused');
    }
    // ── phase play ──
    if (pendingStart) return report('waiting');
    if (m.paused && hostNow < cur.at - 15) {
      // The scheduled start: sit on the position now, start at `at` on the host's clock.
      const target = cur.pos + off * rate;
      if (!m.seeking && Math.abs(m.t - target) > 0.03) p.syncSeek(target);
      startAt(cur, p, target);
      return report('waiting');
    }
    if (local < settleUntil) return report(m.paused ? 'loading' : 'playing');
    const tuning = tuningFor(m.keepPitch, d.knobs);
    const c = decide({ tl: cur, hostNow, position: m.t, playing: !m.paused, duration: m.duration, nudging, lastSeekAt, localNow: local, offsetSec: off, seekLead: lead.value, tuning });
    if ('drift' in c) {
      lastDrift = c.drift;
      stats.lastDriftMs = Math.round(c.drift * 1000);
      if (m.ready && !m.seeking && !m.paused) stats.maxAbsDriftMs = Math.max(stats.maxAbsDriftMs, Math.abs(stats.lastDriftMs));
    }
    if (afterSeek !== null && 'drift' in c && !m.paused && m.ready && !m.seeking && local - afterSeek > 600) {
      afterSeek = null;
      const reaimAbove = typeof d.knobs.syncReaimAbove === 'number' && d.knobs.syncReaimAbove >= 0 ? d.knobs.syncReaimAbove : REAIM_ABOVE_S;
      // Landed far off (it waited for bytes, usually): they are here now, so one more seek lands where the room is in a
      // moment instead of a ~10 s nudge. That miss says nothing about this device's seek time: only the re-aim teaches.
      if (!reaiming && reaimAbove > 0 && Math.abs(c.drift) >= reaimAbove) {
        const end = m.duration > 0 ? m.duration - END_MARGIN_S : Infinity;
        const to = Math.min(end, Math.max(0, expectedPos(cur, hostNow) + off * rate + lead.value * rate));
        p.setNudge(1);
        nudging = false;
        p.syncSeek(to);
        lastSeekAt = afterSeek = local;
        settleUntil = local + SETTLE_MS;
        reaiming = true;
        stats.seeks++;
        stats.reaims++;
        d.log('sync: re-aim', { driftMs: Math.round(c.drift * 1000), leadMs: Math.round(lead.value * 1000) });
        return report('playing');
      }
      lead.observe(c.drift); // a seek's landing teaches the seek lead
      reaiming = false;
      // Landed inside the dead band: close the rest now, or this device would sit up to 50 ms off for the whole song.
      if (c.kind === 'none' && !nudging && Math.abs(c.drift) > tuning.settle) {
        nudging = true; // the next tick nudges down to the settle point (hysteresis)
        stats.nudges++;
        return report('playing');
      }
    }
    switch (c.kind) {
      case 'none':
        if (nudging) (p.setNudge(1), (nudging = false));
        break;
      case 'nudge':
        if (!nudging) stats.nudges++;
        p.setNudge(c.factor);
        nudging = true;
        break;
      case 'seek':
        // Stalled (waiting for bytes): a new seek would only move the wait; give the last one time to land.
        if (!m.ready && lastSeekAt !== undefined && local - lastSeekAt < 5000) break;
        p.setNudge(1);
        nudging = false;
        p.syncSeek(c.to);
        lastSeekAt = afterSeek = local;
        reaiming = false;
        settleUntil = local + SETTLE_MS;
        stats.seeks++;
        d.log('sync: hard seek', { driftMs: Math.round(c.drift * 1000), leadMs: Math.round(lead.value * 1000) });
        break;
      case 'play':
        if (local - playFailAt < 2000) break;
        p.syncSeek(c.to);
        lastSeekAt = afterSeek = local;
        reaiming = false;
        settleUntil = local + SETTLE_MS;
        stats.catchUps++;
        d.log('sync: catch up', { to: Math.round(c.to * 10) / 10 });
        void p.syncPlay().then(played);
        break;
      case 'pause':
        // This element reached its end before the timeline did (P13): it waits silently.
        p.syncPause();
        break;
    }
    return report(m.paused ? 'loading' : m.ready ? 'playing' : 'buffering');
  }

  return {
    apply(tl: Timeline) {
      if (cur && tl.epoch === cur.epoch && tl.seq < cur.seq) return;
      const fresh = !cur || tl.epoch !== cur.epoch || tl.seq !== cur.seq;
      if (!fresh) {
        const was = cur!.row?.src[0]?.away;
        cur = { ...cur!, row: tl.row, via: tl.via, i: tl.i, n: tl.n, back: tl.back, nx: tl.nx, sh: tl.sh, rp: tl.rp, wt: tl.wt }; // a heartbeat: the row may carry a newer sound version
        applyRoute(tl);
        if (was && !tl.row?.src[0]?.away) {
          // Its owner is back: a song that failed meanwhile is tried again, and its bytes are asked for now.
          maybeRetry(sidOf(tl));
          if (!tl.via) d.route?.(tl.row!.src[0].sid, tl.row!.src[0].owner, tl.row!.src[0].sid);
        }
        return;
      }
      if (!cur || sidOf(cur) !== sidOf(tl) || cur.epoch !== tl.epoch) {
        if (cur && sidOf(cur) !== sidOf(tl)) settleUntil = 0;
        maybeRetry(sidOf(tl));
      }
      cancelPending();
      cur = tl;
      applyRoute(tl);
      lastState = null; // tell the host at once what this device does with the new timeline
      tick();
    },
    tick,
    current: () => cur,
    leave() {
      follow = false;
      lastState = null;
      cancelPending();
      tick();
    },
    rejoin() {
      follow = true;
      lastState = null;
      tick();
    },
    following: () => follow,
    stats: () => ({ ...stats, seekLeadMs: Math.round(lead.value * 1000), nudging, state: lastState, unplayable: [...unplayable], held: cur ? heldNow(cur) : null, blocked: refused && cur?.phase === 'play' && sidOf(cur) !== null && d.player()?.media().paused === true }),
    end() {
      cancelPending();
      cur = null;
    },
  };
}
export type Follower = ReturnType<typeof createFollower>;

/* ════════════════════ the governor (host only) ════════════════════ */
/** `n`: its place in the list that was played; null: queued by hand (shuffle leaves those where they are). */
type QItem = { row: LibRow; n: number | null };
const listItems = (rows: readonly LibRow[]): QItem[] => rows.map((row, n) => ({ row, n }));
const handItems = (rows: readonly LibRow[]): QItem[] => rows.map((row) => ({ row, n: null }));
/** The list songs among `items` in a new order (shuffled, or back in list order); songs queued by hand keep their places. */
export function reorder(items: readonly QItem[], shuffle: boolean, random: () => number = Math.random): QItem[] {
  const list = items.filter((x) => x.n !== null);
  if (shuffle)
    for (let i = list.length - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1));
      [list[i], list[j]] = [list[j], list[i]];
    }
  else list.sort((a, b) => a.n! - b.n!);
  let k = 0;
  return items.map((x) => (x.n === null ? x : list[k++]));
}
export type GovernorDeps = {
  now: () => number;
  me: () => string;
  /** Members in the room and online now (not me). */
  members: () => string[];
  /** The session library row holding this source, narrowed to that ONE source; null when unknown. */
  rowOf: (sid: string) => LibRow | null;
  /** Broadcast + apply locally (the host's own follower). */
  publish: (tl: Timeline) => void;
  /** Broadcast only (a heartbeat). */
  beat: (tl: Timeline) => void;
  /** The host's own player (rate, duration), when it has the session's song. */
  media: () => ReturnType<SessionPlayer['media']> | null;
  /** The remote queue may have changed (tell the members). */
  queued?: () => void;
  /** The speed of a song's effects (its adder's), also when the host's own player does not have it. Null: not known yet. */
  speedOf?: (row: LibRow) => number | null;
  knobs: Knobs;
  log: Log;
  epoch: string;
  /** What repeat starts as (off when absent). A reload keeps what it was. */
  repeat?: Modes['repeat'];
  /* WP-G (optional: without it every source counts as here) */
  life?: {
    /** Can this source serve bytes now? linking = its owner is in the room, its direct link is not up yet (after a reload:
     *  some seconds); away = its owner may come back; left = it went, its songs stay listed;
     *  gone = it is not in the index any more. */
    state: (sid: string) => SourceState;
    /** A library row narrowed to ANOTHER source with exactly the same bytes that is here now. */
    other: (src: LibSource) => LibRow | null;
    /** The host holds the whole song although its owner lost it: where every device gets it. */
    kept?: (src: LibSource) => { sid: string; owner: string } | null;
    /** The host holds enough of it from its start on (not all of it): the same. */
    part?: (src: LibSource) => { sid: string; owner: string } | null;
    /** The song stands still until its owner is back. */
    waiting?: (row: LibRow) => void;
    skipped: (row: LibRow, why: 'next' | 'playing') => void;
    /** The host is back in its room after a reload (a gate it was in starts again then). */
    ready: () => boolean;
    changed: () => void;
  };
};
/** A device that loads for longer than this is said to wait. */
const SLOW_MS = 700;
/** How long a song waits for an owner that is only gone for a moment. */
export const HOLD_MS = 25_000;
export type GateRecord = { seq: number; reason: 'all' | 'timeout' | 'off'; waitedMs: number; waitingFor: number; leadMs: number; members: number };

export function createGovernor(d: GovernorDeps) {
  const gateMs = num(d.knobs.syncGateMs, 0, 60_000, GATE_MS);
  const leadMin = num(d.knobs.syncLeadMinMs, 0, 3000, LEAD_MIN_MS);
  let queue: QItem[] = [];
  let index = 0;
  let seq = 0;
  let tl: Timeline = { t: 'tl', v: 1, epoch: d.epoch, seq: 0, phase: 'idle', row: null, pos: 0, at: d.now(), rate: 1, i: 0, n: 0 };
  let gate: ReadyGate | null = null;
  let intent: 'play' | 'pause' = 'play';
  /** Who queued a song (sid -> member): it plays with THEIR effects. Songs played straight from the mix are not here (the
   *  mix entry's adder counts). */
  let queuedBy = new Map<string, string>();
  let modes: Modes = { shuffle: false, repeat: d.repeat ?? 'off' };
  /** What every timeline message says besides the song itself. */
  const extras = () => ({ back: undefined, nx: nextSid(), sh: modes.shuffle, rp: modes.repeat, wt: waitsFor() });
  /** Since when a device says it is still loading (ms). */
  const slowSince = new Map<string, number>();
  let toldWait = '';
  function waitsFor(): string[] | undefined {
    if (tl.phase === 'idle' || (tl.phase === 'pause' && !hold)) return undefined;
    const ids = followers().filter((id) => d.now() - (slowSince.get(id) ?? Infinity) > SLOW_MS).slice(0, 8);
    return ids.length ? ids : undefined;
  }
  const withBy = (row: LibRow, sid: string): LibRow => {
    const by = queuedBy.get(sid);
    const src = row.src[0];
    return by && (src.by ?? src.owner) !== by ? { ...row, src: [{ ...src, by: by === src.owner ? undefined : by }] } : row;
  };
  function saveQueue() {
    tl = { ...tl, ...extras() };
    d.life?.changed();
    d.queued?.();
  }
  const nextSid = (): string | undefined => (tl.phase === 'idle' ? undefined : (queue[index + 1] ?? (modes.repeat === 'all' ? wrapped()[0] : undefined))?.row.src[0].sid);
  /** Repeat all: the list for the next round, decided before its first song is needed (every device fetches it ahead). A
   *  new order when shuffled, not with the song that just ended first. */
  let wrap: { of: QItem[]; index: number; shuffle: boolean; list: QItem[] } | null = null;
  function wrapped(): QItem[] {
    if (wrap?.of === queue && wrap.index === index && wrap.shuffle === modes.shuffle) return wrap.list;
    let list = queue;
    if (modes.shuffle && queue.length > 2) {
      const last = queue[index];
      list = reorder(queue, true);
      if (list[0] === last) list = [...list.slice(1), last];
    }
    wrap = { of: queue, index, shuffle: modes.shuffle, list };
    return list;
  }
  const sts = new Map<string, { st: Omit<StMsg, 't' | 'v'>; at: number }>();
  const gates: GateRecord[] = [];

  const how = d.knobs.ownerGone === 'last' || d.knobs.ownerGone === 'now' ? d.knobs.ownerGone : 'first';
  /** When the playing song's source went missing (ms); null = it is fine. */
  let lostAt: number | null = null;
  /** Everybody waits in the middle of a song: what is here ran out, and its owner is only gone for a moment. */
  let hold: { at: number } | null = null;
  /** A reload came back in the middle of a gate: start that gate again once the room is here. */
  let regate = false;

  const sidNow = () => tl.row?.src[0]?.sid ?? null;
  function publish(patch: Partial<Timeline>) {
    tl = { ...tl, ...patch, seq: ++seq, epoch: d.epoch, i: index, n: queue.length };
    tl = { ...tl, ...extras() };
    d.publish(tl);
    d.life?.changed();
    d.queued?.();
  }
  /** When the room can no longer play this song from the bytes it holds (ms; Infinity = it can finish; null = nobody). */
  function runsOut(): number | null {
    const reps = followers().flatMap((id) => {
      const x = sts.get(id)!;
      return x.st.ahead === undefined ? [] : [{ at: x.at, ahead: x.st.ahead, toEnd: !!x.st.toEnd }];
    });
    return runOutAt(reps, tl.rate, how === 'last' ? 'last' : 'first');
  }
  /** The row to play for a queue entry now, and where its bytes come from; null = nobody can serve it (skip it). */
  function playable(row: LibRow): { row: LibRow; via?: Timeline['via'] } | null {
    const src = row.src[0];
    const life = d.life;
    if (!life || life.state(src.sid) === 'here') return { row };
    const current = sidNow() === src.sid;
    if (current && tl.via && life.state(tl.via.sid) === 'here') return { row, via: tl.via };
    const alt = life.other(src);
    if (alt) {
      const a = alt.src[0];
      return current && a.mh && a.mh === src.mh ? { row, via: { sid: a.sid, owner: a.owner } } : { row: alt };
    }
    const kept = life.kept?.(src);
    if (kept) return { row, via: kept };
    const part = life.part?.(src);
    if (part && !current) return { row, via: part };
    if (life.state(src.sid) === 'linking') return { row }; // the gate gives the link its 8 s
    const out = current ? runsOut() : null;
    return out !== null && out > d.now() + 3000 ? { row } : null; // what the devices hold is enough to go on
  }
  /** The playing song's owner is gone: another owner, the bytes already here, or a clean skip. */
  function watchOwner(now: number): boolean {
    const life = d.life;
    const src = tl.row?.src[0];
    if (!life || !src) return false;
    if (life.state((tl.via ?? src).sid) === 'here') return (lostAt = null), false;
    if (tl.via && life.state(src.sid) === 'here') {
      d.log('sync: the first owner is back');
      publish({ via: undefined });
      return true;
    }
    if (lostAt === null) {
      lostAt = now;
      d.log('sync: the song has no owner here now', { state: life.state(src.sid) });
    }
    if (now - lostAt < LOST_SETTLE_MS) return false;
    const alt = life.other(src);
    if (alt) {
      const a = alt.src[0];
      lostAt = null;
      d.log('sync: another owner takes over', { sameBlocks: a.mh === src.mh });
      if (gate || !a.mh || a.mh !== src.mh) startSong(index, expectedPos(tl, now), gate ? intent : tl.phase === 'pause' ? 'pause' : 'play');
      else publish({ via: { sid: a.sid, owner: a.owner } });
      return true;
    }
    const kept = life.kept?.(src);
    if (kept) {
      lostAt = null;
      d.log('sync: the host has the whole song and serves it');
      if (gate) startSong(index, expectedPos(tl, now), intent);
      else publish({ via: kept });
      return true;
    }
    // (what the host holds of it goes to the devices that have less)
    const part = !gate && !tl.via ? life.part?.(src) : null;
    if (part) {
      publish({ via: part });
      return true;
    }
    const skip = (): true => {
      d.log('sync: skipped, nobody has the rest');
      life.skipped(tl.row!, 'playing');
      lostAt = null;
      api.request('next');
      return true;
    };
    if (gate) {
      const linking = life.state((tl.via ?? src).sid) === 'linking';
      if (now - Math.max(linking ? gate.startedAt : lostAt, gate.startedAt) < (linking ? gateMs - 500 : 2 * LOST_SETTLE_MS)) return false;
      const waiting = new Set(gate.waiting());
      const some = followers().some((id) => !waiting.has(id));
      return some ? (finishGate('timeout'), true) : skip();
    }
    if (tl.phase !== 'play') return false; // paused: nothing runs out; "play" decides again
    if (how === 'now') return skip();
    if (!followers().some((id) => sts.get(id)?.st.ahead !== undefined) && now - lostAt < 2 * ST_FRESH_MS) return false; // no reports yet (a reload)
    const out = runsOut();
    if (out !== null && now < out - SKIP_LEAD_MS) return false;
    // A connection that blinks, or a page that reloads: the song waits where it is, it is not over.
    const st = life.state(src.sid);
    if (st !== 'linking' && st !== 'away') return skip();
    d.log('sync: out of bytes, waiting for the owner', { state: st });
    publish({ phase: 'pause', pos: expectedPos(tl, now), at: now });
    hold = { at: now };
    life.waiting?.(tl.row!);
    d.beat((tl = { ...tl, ...extras() }));
    return true;
  }
  /** The song waits (hold): on with it when somebody can serve it again, past it when nobody comes back. */
  function watchHold(now: number) {
    const life = d.life;
    const src = tl.row?.src[0];
    if (!hold || !life || !src) return void (hold = null);
    const st = life.state(src.sid);
    if (st === 'here' || life.other(src) || life.kept?.(src)) return startSong(index, tl.pos, 'play');
    if ((st === 'linking' || st === 'away') && now - hold.at < HOLD_MS) return;
    d.log('sync: skipped, the owner did not come back');
    life.skipped(tl.row!, 'playing');
    hold = null;
    api.request('next');
  }
  /** Who the gate waits for: me + members whose fresh report says they follow. */
  function followers(): string[] {
    const now = d.now();
    const inRoom = new Set([d.me(), ...d.members()]);
    return [...sts].filter(([id, x]) => inRoom.has(id) && now - x.at < ST_FRESH_MS && x.st.state !== 'off' && x.st.state !== 'unplayable').map(([id]) => id);
  }
  function rateFor(row: LibRow): number {
    const m = d.media();
    const sid = row.src[0]?.sid;
    if (m && m.sid === sid && m.rate > 0) return m.rate;
    return d.speedOf?.(row) ?? (sidNow() === sid ? tl.rate : 1);
  }
  function startSong(i: number, pos: number, want: 'play' | 'pause') {
    hold = null;
    const it = queue[i];
    if (!it) return toIdle();
    index = i;
    intent = want;
    const p = playable(d.rowOf(it.row.src[0].sid) ?? it.row);
    if (!p) {
      d.log('sync: skipped, its owner is not here', { index: i });
      d.life?.skipped(it.row, 'next');
      return startSong(i + 1, 0, want);
    }
    const { row, via } = p;
    lostAt = null;
    // The gate exists before its message goes out: the host's own follower may answer while it is being published.
    const g = (gate = new ReadyGate(seq + 1, new Set([d.me(), ...followers()]), d.now(), gateMs));
    d.log('sync: gate', { seq: seq + 1, members: g.waiting().length });
    publish({ phase: 'gate', row: withBy(row, it.row.src[0].sid), via, pos: Math.max(0, pos), at: d.now(), rate: rateFor(row) });
    if (gateMs === 0 && gate === g) finishGate('off');
  }
  function finishGate(reason: GateRecord['reason']) {
    const g = gate;
    if (!g || !tl.row) return;
    gate = null;
    const now = d.now();
    const rtts = followers().map((id) => sts.get(id)?.st.rtt ?? null);
    const lead = leadMs(rtts, leadMin);
    const rec: GateRecord = { seq: g.seq, reason, waitedMs: Math.round(now - g.startedAt), waitingFor: g.waiting().length, leadMs: lead, members: rtts.length };
    gates.push(rec);
    if (gates.length > 50) gates.shift();
    d.log('sync: gate done', rec);
    if (intent === 'play') publish({ phase: 'play', at: now + lead, rate: rateFor(tl.row) });
    else publish({ phase: 'pause', at: now, rate: rateFor(tl.row) });
  }
  function toIdle() {
    gate = hold = null;
    if (tl.phase !== 'idle' || tl.row) {
      publish({ phase: 'idle', row: null, via: undefined, pos: 0, at: d.now(), rate: 1 });
      d.log('sync: idle');
    }
  }
  const durationOf = () => {
    const m = d.media();
    const said = tl.row && tl.row.ms > 0 ? tl.row.ms / 1000 : 0;
    // (a player guesses the length of a file it has only a part of: a shorter one counts once the whole song is here)
    if (m && m.sid === sidNow() && m.duration > 0 && (m.duration > said - 1.5 || sts.get(d.me())?.st.toEnd)) return m.duration;
    return said;
  };
  const lead = () => leadMs(followers().map((id) => sts.get(id)?.st.rtt ?? null), leadMin);

  const api = {
    /** The host starts a session queue (rows narrowed to the source to play) at `i`. */
    /** `shuffled`: the list comes already shuffled (true) or in order (false); absent: shuffle stays as it is, and when it
     *  is on the rest plays in a random order after the chosen song. */
    setQueue(rows: readonly LibRow[], i: number, shuffled?: boolean) {
      queue = listItems(rows);
      i = Math.max(0, Math.min(i, queue.length - 1));
      if (shuffled !== undefined) modes = { ...modes, shuffle: shuffled };
      else if (modes.shuffle && queue.length > 2) {
        queue = [queue[i], ...reorder(queue.filter((_, k) => k !== i), true)];
        i = 0;
      }
      queuedBy = new Map();
      if (!queue.length) return toIdle();
      startSong(i, 0, 'play');
    },
    /** More songs of the list that plays (a long one goes in piece by piece). */
    append(rows: readonly LibRow[]) {
      if (!rows.length || !queue.length) return;
      const there = new Set(queue.map((q) => q.row.src[0].sid));
      let n = Math.max(-1, ...queue.map((q) => q.n ?? -1));
      queue = [...queue, ...rows.filter((r) => !there.has(r.src[0].sid)).map((row) => ({ row, n: ++n }))];
      tl = { ...tl, n: queue.length };
      saveQueue();
    },
    /** WP-H: songs after the playing one (`next`) or at the very end. A song already waiting moves there. With nothing on
     *  they start. */
    enqueue(rows: readonly LibRow[], where: 'next' | 'end', by?: string) {
      if (!rows.length) return;
      const ids = new Set(rows.map((r) => r.src[0].sid));
      const mark = () => by && ids.forEach((sid) => queuedBy.set(sid, by));
      if (tl.phase === 'idle' || !tl.row || !queue.length) {
        // (nothing is on: it starts; who queued it has to be known before its first message goes out)
        queue = handItems(rows);
        queuedBy = new Map();
        mark();
        return startSong(0, 0, 'play');
      }
      mark();
      const upto = queue.slice(0, index + 1);
      const rest = queue.slice(index + 1).filter((q) => !ids.has(q.row.src[0].sid));
      const add = handItems(rows);
      queue = where === 'next' ? [...upto, ...add, ...rest] : [...upto, ...rest, ...add];
      // No new seq: nothing that plays changes, and a running ready gate keeps its own; the next heartbeat carries `n`.
      tl = { ...tl, i: index, n: queue.length };
      saveQueue();
    },
    /** The songs that wait, in the order they play. */
    queueView() {
      const r = ({ row, n }: QItem): QRow => {
        const src = row.src[0];
        const by = queuedBy.get(src.sid) ?? src.by;
        return { sid: src.sid, ti: row.title.slice(0, QROW_CHARS), ar: row.artist.slice(0, QROW_CHARS), ms: row.ms, ow: src.owner, ...(by && by !== src.owner ? { by } : {}), ...(n === null ? { h: true as const } : {}) };
      };
      return { next: tl.phase === 'idle' ? [] : queue.slice(index + 1).map(r), song: [], end: [] };
    },
    /** A change to the remote queue. `now`: the song plays at once and the others keep waiting. `move`: to its `spot`.
     *  False: that song does not wait (any more). */
    editQueue(op: QueueEdit, sid?: string, spot?: QueueSpot): boolean {
      if (tl.phase === 'idle') return false;
      if (op === 'move') {
        const waits = queue.slice(index + 1);
        const it = waits.find((q) => q.row.src[0].sid === sid);
        const rest = waits.filter((q) => q !== it);
        const at = spot?.after ? rest.findIndex((q) => q.row.src[0].sid === spot.after) + 1 : 0;
        if (!it || !spot || (spot.after && !at)) return false; // (played or taken out meanwhile)
        // Into the list by hand: it is a list song from now on, with a place between its new neighbours.
        const before = rest.slice(0, at).filter((q) => q.n !== null).at(-1)?.n;
        const n = spot.hand ? null : (it.n ?? (before ?? (rest.slice(at).find((q) => q.n !== null)?.n ?? 0) - 1) + 0.5);
        queue = [...queue.slice(0, index + 1), ...rest.slice(0, at), { row: it.row, n }, ...rest.slice(at)];
      } else if (op === 'clear') queue = queue.slice(0, index + 1);
      else {
        const row = queue.slice(index + 1).find((q) => q.row.src[0].sid === sid)?.row;
        if (!row || !sid) return false;
        queue = queue.filter((q, i) => i <= index || q.row.src[0].sid !== sid);
        if (op === 'out') queuedBy.delete(sid);
        else queue = [...queue.slice(0, index + 1), ...handItems([row]), ...queue.slice(index + 1)];
      }
      tl = { ...tl, n: queue.length };
      saveQueue();
      if (op === 'now') api.request('next');
      return true;
    },
    modes: () => modes,
    /** How many songs of this member wait (the host's limit per guest). */
    waitingOf: (member: string) => queue.slice(index + 1).filter((x) => x.n === null).filter((x) => queuedBy.get(x.row.src[0]?.sid ?? '') === member).length,
    /** Shuffle reorders the list songs still to come; repeat counts when the list (one: the song) is over. */
    setModes(m: Partial<Modes>) {
      const was = modes.shuffle;
      modes = { ...modes, ...m };
      if (modes.shuffle !== was) queue = [...queue.slice(0, index + 1), ...reorder(queue.slice(index + 1), modes.shuffle)];
      saveQueue();
      d.beat(tl);
    },
    request(op: CtlOp | GovernorOp, sec?: number): void {
      const now = d.now();
      const playingIntent = tl.phase === 'play' || (gate !== null && intent === 'play') || hold !== null;
      d.log('sync: request', { op, phase: tl.phase });
      switch (op) {
        case 'toggle':
          return api.request(playingIntent ? 'pause' : 'play');
        case 'play':
          if (gate) return void (intent = 'play');
          if (tl.phase === 'play' || hold) return;
          if (!tl.row) return queue.length ? startSong(tl.phase === 'idle' && index >= queue.length - 1 ? 0 : index, 0, 'play') : undefined;
          return startSong(index, tl.pos, 'play'); // a resume is a gate too (Q5 A)
        case 'pause': {
          if (gate) return void (intent = 'pause');
          if (hold) return (hold = null), publish({});
          if (tl.phase !== 'play') return;
          const at = now + lead();
          return publish({ phase: 'pause', pos: expectedPos(tl, at), at });
        }
        case 'seek': {
          if (!tl.row || sec === undefined) return;
          const dur = durationOf();
          const to = Math.max(0, dur > 0 ? Math.min(sec, dur - 0.05) : sec);
          if (playingIntent && !hold) return startSong(index, to, 'play');
          gate = null;
          return publish({ phase: 'pause', pos: to, at: now });
        }
        case 'next': {
          if (index + 1 < queue.length) return startSong(index + 1, 0, 'play');
          if (modes.repeat !== 'all' || !queue.length) return toIdle();
          queue = wrapped(); // (Repeat all: the whole list again)
          return startSong(0, 0, 'play');
        }
        case 'prev':
          if (expectedPos(tl, now) > 3 || index === 0) return api.request('seek', 0);
          return startSong(index - 1, 0, 'play');
        case 'list':
        case 'nextup':
        case 'add':
        case 'qnow':
        case 'qnext':
        case 'qout':
        case 'qclear':
        case 'qmove':
        case 'shuffle':
        case 'repeat':
          return; // (they carry songs: setQueue / enqueue / editQueue)
      }
    },
    onSt(member: string, st: Omit<StMsg, 't' | 'v'>) {
      if (st.epoch !== d.epoch) return;
      sts.set(member, { st, at: d.now() });
      if (st.state !== 'loading' && st.state !== 'buffering') slowSince.delete(member);
      else if (!slowSince.has(member)) slowSince.set(member, d.now());
      const g = gate;
      if (!g) return;
      if (st.state === 'ready') g.ready(member, st.seq);
      else if (st.state === 'off' || st.state === 'unplayable') g.drop(member);
      // Not inside the report (it may come from the host's own follower while a timeline is being applied).
      if (g.status(d.now()) === 'all') queueMicrotask(() => gate === g && finishGate('all'));
    },
    tick() {
      const now = d.now();
      if (regate) {
        if (!d.life?.ready()) return;
        regate = false;
        return startSong(index, tl.pos, intent);
      }
      const wt = String(waitsFor() ?? '');
      if (wt !== toldWait) ((toldWait = wt), api.heartbeat());
      if (hold) return watchHold(now);
      if (tl.phase !== 'idle' && watchOwner(now)) return;
      if (gate) {
        const inRoom = new Set([d.me(), ...d.members()]);
        for (const id of gate.waiting()) if (!inRoom.has(id)) gate.drop(id);
        const s = gate.status(now);
        if (s) finishGate(s);
        return;
      }
      if (tl.phase !== 'play' || !tl.row) return;
      // The song change is the host's event (P13): when the timeline reaches the end, the next song.
      const dur = durationOf();
      if (dur > 0 && expectedPos(tl, now) >= dur - 0.05) {
        d.log('sync: song end', { index });
        return modes.repeat === 'one' ? startSong(index, 0, 'play') : api.request('next');
      }
      // The owner's speed changed (its own change, or an allowed P11 edit): re-anchor at the same position.
      const rate = rateFor(tl.row);
      if (Math.abs(rate - tl.rate) > 1e-4) publish({ pos: expectedPos(tl, now), at: now, rate });
    },
    heartbeat() {
      const sid = sidNow();
      const fresh = sid ? d.rowOf(sid) : null;
      tl = { ...tl, ...extras() };
      if (fresh) tl = { ...tl, row: withBy(fresh, queue[index]?.row.src[0].sid ?? '') };
      d.beat(tl);
    },
    timeline: () => tl,
    wants: () => intent,
    /** Who answered the timeline in this session. */
    members: () => [...sts.keys()],
    gates: () => [...gates],
    followers,
    reports: () => Object.fromEntries([...sts].map(([id, x]) => [id, { ...x.st, ageMs: Math.round(d.now() - x.at) }])),
    queueSids: () => queue.map((q) => q.row.src[0].sid),
    /** WP-G: the session queue and the timeline, for a reload. */
    dump: (): GovernorDump => ({ queue: queue.map((q) => q.row), index, tl, intent, by: Object.fromEntries(queuedBy), modes, places: queue.map((q) => q.n) }),
    /** WP-G: carry on after a reload: the same song, position and clock anchor under a new epoch. The guests are playing
     *  it already; nothing restarts. False = nothing to carry on with. */
    resume(x: GovernorDump): boolean {
      queuedBy = new Map(Object.entries(x?.by ?? {}).filter((e) => typeof e[1] === 'string'));
      const t = TimelineSchema.safeParse(x?.tl);
      if (!t.success || !t.data.row || t.data.phase === 'idle' || !Array.isArray(x.queue) || !x.queue.length) return false;
      queue = x.queue.map((row, i) => ({ row, n: x.places ? (x.places[i] ?? null) : i }));
      if (x.modes && typeof x.modes.shuffle === 'boolean') modes = { shuffle: x.modes.shuffle, repeat: x.modes.repeat === 'all' || x.modes.repeat === 'one' ? x.modes.repeat : 'off' };
      index = Math.max(0, Math.min(Number(x.index) || 0, queue.length - 1));
      intent = x.intent === 'pause' ? 'pause' : 'play';
      regate = t.data.phase === 'gate';
      tl = { ...t.data, epoch: d.epoch, seq: ++seq };
      d.log('sync: resumed after a reload', { phase: tl.phase, index });
      return true;
    },
  };
  return api;
}
export type Governor = ReturnType<typeof createGovernor>;

/* ════════════════════ wiring to the room ════════════════════ */
export type SessionSync = {
  /** Play these session songs (by sid) from `index`: the host starts them; a guest asks the host (P5). */
  play(sids: readonly string[], index?: number, shuffled?: boolean): Promise<boolean>;
  /** Shuffle and repeat of what everyone hears (null: the host's version does not know them); changing them needs P2. */
  modes(): Modes | null;
  setModes(m: Partial<Modes>): void;
  /** WP-H: these session songs after the playing one, or at the end of the session queue (a guest asks: P4 / P3). */
  enqueue(sids: readonly string[], where: 'next' | 'end'): boolean;
  /** The songs that wait in the remote queue (a member: as the host last told it). Same object until it changes. */
  queue(): QueueMsg;
  /** Change it (a guest asks: P5 / P4 / P7 / P9). */
  editQueue(op: QueueEdit, sid?: string, spot?: QueueSpot): boolean;
  /** The remote queue changed. */
  onQueue(cb: () => void): () => void;
  /** Stop following (this device's own queue and sound come back); `rejoin` follows again. */
  leave(): Promise<void>;
  rejoin(): void;
  setLatencyMs(ms: number): void;
  /** WP-H: the session song on the timeline now; the next one (the host knows its queue, a guest does not). */
  nowNext(): { now: string | null; next: string | null };
  /** The user is about to play these: every device fetches their start (ahead.ts). */
  soon(sids: readonly string[]): void;
  /** What to fetch ahead: the songs that wait, and what anybody is about to play. */
  coming(): { next: string[]; soon: string[]; seen: string[] };
  /** Songs on this device's screen, at rest: everybody fetches their start, after everything that is more certain. */
  see(sids: readonly string[]): void;
  /** Members (and this device) that still wait for bytes of the playing song. */
  loading(): string[];
  /** Would playing `sids` now take the rest of the remote queue away? */
  replaces(sids: readonly string[]): boolean;
  /** Local (this device's own queue) or Remote (the mix), for this device only; the mix goes on either way. */
  mode(): 'local' | 'remote';
  setMode(m: 'local' | 'remote', resume?: boolean): Promise<void>;
  /** Play / pause / seek / next / previous for everyone (a guest asks). */
  request(op: GovernorOp, sec?: number): void;
  /** More songs of the list that plays (the host; a guest asks to add them at the end). */
  append(sids: readonly string[]): void;
  /** What everyone hears now, by the timeline (also when this device is on Local). Null: nothing. */
  line(): { row: LibRow; playing: boolean; position: number; rate: number } | null;
  /** The host: members that answer the timeline (they have the session library). */
  synced(): ReadonlySet<string>;
  state(): Record<string, unknown>;
  /** WP-G: the session plays, but this browser waits for a tap before it makes sound (after a reload). */
  blocked(): boolean;
  end(): void;
};
const QUEUE_OP: Partial<Record<CtlOp, QueueEdit>> = { qnow: 'now', qnext: 'next', qout: 'out', qclear: 'clear', qmove: 'move' };
export type SourceState = 'here' | 'linking' | 'away' | 'left' | 'gone';
/** WP-G: what the library tells the sync engine about sources and bytes. */
export type SyncLife = {
  /** Host: see GovernorDeps.life. */
  state: (sid: string) => SourceState;
  other: (src: LibSource) => LibRow | null;
  kept: (src: LibSource) => { sid: string; owner: string } | null;
  part: (src: LibSource) => { sid: string; owner: string } | null;
  waiting: (row: LibRow) => void;
  skipped: (row: LibRow, why: 'next' | 'playing') => void;
  /** Host: the timeline changed (write it down for a reload); what a reload left. */
  save: (make: () => GovernorDump) => void;
  saved: GovernorDump | null;
  held: NonNullable<FollowerDeps['held']>;
  route: NonNullable<FollowerDeps['route']>;
  waitFor: NonNullable<FollowerDeps['waitFor']>;
  retry: NonNullable<FollowerDeps['retry']>;
};

/** The epochs of one host in order: its page start (base 36, one width until the year 5188), then random. */
export const newEpoch = (now = Date.now()) => `${now.toString(36).padStart(9, '0')}-${randomEpoch()}`;
/** A timeline of an earlier page of this host (a late copy, ANALYSIS.md X21) while the current page is heard from. After
 *  EPOCH_QUIET_MS without the current one any epoch counts (a host whose clock went back). */
export const EPOCH_QUIET_MS = 3000;
export const oldEpoch = (epoch: string, current: string, currentHeardMs: number) => epoch < current && currentHeardMs < EPOCH_QUIET_MS;
const randomEpoch = () => {
  const a = new Uint8Array(9);
  crypto.getRandomValues(a);
  return [...a].map((x) => 'abcdefghijklmnopqrstuvwxyz0123456789'[x % 36]).join('');
};
/** The library row holding `sid`, narrowed to that source. */
export function rowWithSource(rows: readonly LibRow[], sid: string): LibRow | null {
  for (const row of rows) {
    const src = row.src.find((s) => s.sid === sid);
    if (src) return { ...row, src: [src] };
  }
  return null;
}
/** The guest power a request needs (M12 powers: P1 play/pause/seek, P2 next/previous, P5 play now). */
const Q_ACTION: Partial<Record<CtlOp, GuestAction>> = { next: 'next-song', shuffle: 'shuffle', repeat: 'repeat', list: 'now', nextup: 'next', qnow: 'now', qnext: 'next', qout: 'remove', qclear: 'clear', qmove: 'move' };
export const actionOfOp = (op: CtlOp): GuestAction => Q_ACTION[op] ?? (op as GuestAction);

export function attachSessionSync(o: { room: PeerRoom; isHost: boolean; rows: () => readonly LibRow[]; me: () => string; nameOf: (id: string) => string; knobs: Knobs; log: Log; life?: SyncLife; local?: boolean; speedOf?: GovernorDeps['speedOf'] }): SessionSync {
  const { room, isHost, knobs, log } = o;
  const ch = room.channel(SYNC_CHANNEL, SyncMsgSchema);
  const hostId = () => (isHost ? o.me() : (room.getSnapshot().room?.owner ?? null));
  const clock = () => {
    const h = hostId();
    return !isHost && h ? room.clock(h) : null;
  };
  const timers: ReturnType<typeof setInterval>[] = [];
  const offs: (() => void)[] = [];
  let ended = false;
  let ctlN = 0;
  const page = pageId(); // (a guest's requests carry it: the host counts each once)
  const once = createOnce(isHost ? o.life?.saved?.seen : null);
  const pendingCtl = new Map<number, CtlOp>();
  /** Guest: requests sent again until answered; host: the answers it sent (resend.ts, ANALYSIS.md X1 drop). */
  const resend = createResend();
  const answers = createAnswers<SyncMsg>();
  /** Parts of a list that goes in piece by piece: no word for each. */
  const quiet = new Set<number>();
  const sent = { tl: 0, st: 0, ctl: 0, ql: 0, see: 0, maxChars: 0 };
  const send = (m: SyncMsg, to?: string) => {
    try {
      const ok = ch.send(m, to);
      if (ok) {
        sent[m.t === 'ack' ? 'ctl' : m.t === 'qg' ? 'ql' : m.t]++;
        sent.maxChars = Math.max(sent.maxChars, JSON.stringify(m).length);
      }
      return ok;
    } catch (e) {
      log('sync: send refused', { t: m.t, error: e instanceof Error ? e.message.slice(0, 120) : String(e) });
      return false;
    }
  };
  const localSchedule = (at: number, cb: (late: number) => void) => {
    const t = setTimeout(() => cb(Math.max(0, Date.now() - at)), Math.max(0, at - Date.now()));
    return () => clearTimeout(t);
  };

  let governor: Governor | null = null;
  const dump = (): GovernorDump => ({ ...governor!.dump(), seen: once.dump() });
  let waiting: QueueMsg = { t: 'ql', v: 1, epoch: '', rev: 0, next: [], song: [], end: [], more: 0 };
  const queueSubs = new Set<() => void>();
  const setWaiting = (m: QueueMsg) => {
    waiting = m;
    for (const cb of [...queueSubs]) cb();
  };
  /** Another song, play or pause, Local or Remote: the screens look again (after what is going on now is done). */
  let telling = false;
  const told = () => {
    if (telling) return;
    telling = true;
    queueMicrotask(() => {
      telling = false;
      if (!ended) for (const cb of [...queueSubs]) cb();
    });
  };
  let askedQueue = 0;
  /** Songs somebody is about to play: the host collects them and says them to all; a member keeps its own too. */
  const soon = createSoon();
  let hostSoon: readonly string[] = [];
  /** What is on the screens (the host: by member). */
  const seen = new Map<string, { sids: readonly string[]; at: number }>();
  const seenNow = (): string[] => {
    for (const [id, x] of seen) if (Date.now() - x.at > SEEN_MS) seen.delete(id);
    const lists = [...seen.values()].map((x) => x.sids);
    // (in turn: one long list does not push out the others)
    return [...new Set(Array.from({ length: SEE_ALL }, (_, i) => lists.flatMap((l) => l.slice(i, i + 1))).flat())].slice(0, SEE_ALL);
  };
  let saidSeen = '';
  const saySeen = () => {
    const sids = seenNow();
    if (String(sids) === saidSeen) return;
    saidSeen = String(sids);
    if (sids.length) send({ t: 'see', v: 1, sids });
  };
  let lastSt: Omit<StMsg, 't' | 'v'> | null = null;
  const sendSt = () => {
    const h = hostId();
    const mine = soon.list();
    if (h && lastSt) send({ t: 'st', v: 1, ...lastSt, ...(mine.length ? { soon: mine } : {}) }, h);
  };
  const sayTl = (tl: Timeline) => {
    const all = soon.list();
    return send({ ...tl, qr: waiting.rev, ...(all.length ? { soon: all } : {}) });
  };
  /** Member: when the last timeline arrived. */
  let tlAt = 0;
  const follower = createFollower({
    player: getSessionPlayer,
    hostNow: () => (isHost ? Date.now() : (clock()?.now() ?? null)),
    localNow: () => performance.now(),
    schedule: (at, cb) => {
      if (isHost) return localSchedule(at, cb);
      try {
        const c = clock();
        if (c) return c.scheduleAt(at, cb);
      } catch {
        // no clock sample yet: start now (the controller corrects)
      }
      return localSchedule(Date.now(), cb);
    },
    trackOf: (row) => sessionTrackOf(row, row.src[0], o.nameOf(row.src[0].owner) || 'Someone'),
    report(st) {
      if (isHost) return governor?.onSt(o.me(), st);
      lastSt = st;
      sendSt();
    },
    rtt: () => (isHost ? 0 : (clock()?.rtt ?? null)),
    latencyMs: readLatencyMs,
    knobs,
    log,
    canFollow: () => isHost || knobs.syncFollow !== false,
    local: o.local,
    ...(o.life ? { held: o.life.held, route: o.life.route, waitFor: o.life.waitFor, retry: o.life.retry } : {}),
  });

  if (isHost) {
    const epoch = newEpoch();
    governor = createGovernor({
      repeat: 'all', // the remote mix starts over at its end, until somebody turns that off
      now: () => Date.now(),
      me: o.me,
      members: () => {
        const s = room.getSnapshot();
        return Object.keys(s.room?.members ?? {}).filter((id) => id !== o.me() && s.online.has(id));
      },
      rowOf: (sid) => rowWithSource(o.rows(), sid),
      publish(tl) {
        sayTl(tl);
        follower.apply(tl);
        told();
      },
      beat: (tl) => void sayTl(tl),
      queued() {
        if (!governor) return;
        const m = queueMsg(epoch, waiting.rev + 1, governor.queueView());
        if (JSON.stringify({ ...m, rev: 0, epoch: '' }) === JSON.stringify({ ...waiting, rev: 0, epoch: '' })) return;
        setWaiting(m);
        send(m);
      },
      media: () => getSessionPlayer()?.media() ?? null,
      speedOf: o.speedOf,
      knobs,
      log,
      epoch,
      ...(o.life
        ? {
            life: {
              state: o.life.state,
              other: o.life.other,
              kept: o.life.kept,
              part: o.life.part,
              waiting: o.life.waiting,
              skipped: o.life.skipped,
              ready: () => room.getSnapshot().status.kind === 'in-room',
              changed: () => governor && o.life!.save(dump),
            },
          }
        : {}),
    });
    const g = governor;
    if (o.life?.saved) {
      g.resume(o.life.saved); // before the first heartbeat: an idle timeline would stop the guests
      waiting = queueMsg(epoch, 1, g.queueView());
    }
    offs.push(
      ch.on((m, from) => {
        if (ended || from.memberId === o.me() || !room.getSnapshot().room?.members[from.memberId]) return;
        if (m.t === 'st') {
          if (m.soon?.length && allows(effectivePowers(hostRules.get().rule, hostRules.get().exceptions[from.memberId]), 'now') && soon.add(m.soon.filter((sid) => rowWithSource(o.rows(), sid)))) g.heartbeat();
          return g.onSt(from.memberId, m);
        }
        if (m.t === 'see') return seen.set(from.memberId, { sids: m.sids.filter((sid) => rowWithSource(o.rows(), sid)).slice(0, SEE_MAX), at: Date.now() }), saySeen();
        if (m.t === 'qg') return void send({ ...waiting, epoch }, from.memberId);
        if (m.t !== 'ctl') return;
        // (a copy the relay handed over again, also into this page after a reload, or a press a newer one already beat)
        const key = answerKey(from.memberId, m.e, m.id);
        if (!once.take(from.memberId, m.e, m.id, kindOf(m.op))) {
          // (its answer may be what was lost: the same answer again; an overtaken press gets none)
          const again = answers.get(key);
          if (again) send(again, from.memberId);
          return log('sync: a repeat or an older request, left out', { op: m.op, id: m.id, answered: !!again });
        }
        const ack = (a: SyncMsg) => (answers.keep(key, a), send(a, from.memberId));
        if (m.e) o.life?.save(dump);
        // A guest's request: its powers decide (M12 tiers: the session rule, its exception wins).
        const r = hostRules.get();
        // (a song added while nothing is on starts playing: that is "play now")
        const idle = g.timeline().phase === 'idle';
        const adds = m.op === 'nextup' || m.op === 'add';
        const action = idle && adds ? 'now' : adds && (m.sids?.length ?? 0) > 1 ? 'many' : actionOfOp(m.op);
        const ok = allows(effectivePowers(r.rule, r.exceptions[from.memberId]), action);
        log('sync: guest request', { op: m.op, ok });
        if (!ok) return void ack({ t: 'ack', v: 1, id: m.id, ok: false, why: 'not-allowed', need: leastPower(action) });
        if (LIST_OPS.has(m.op)) {
          const rows = (m.sids ?? []).map((sid) => rowWithSource(o.rows(), sid)).filter((x): x is LibRow => !!x);
          if (!rows.length) return void ack({ t: 'ack', v: 1, id: m.id, ok: false, why: 'nothing' });
          if (adds && r.rule.cap !== null && g.waitingOf(from.memberId) + rows.length > r.rule.cap) return void ack({ t: 'ack', v: 1, id: m.id, ok: false, why: 'cap' });
          // The tapped song itself, not its number: a song taken back meanwhile moved the others up.
          const tapped = m.sids?.[m.index ?? 0];
          const at = tapped ? rows.findIndex((x) => x.src[0]?.sid === tapped) : 0;
          if (at < 0) return void ack({ t: 'ack', v: 1, id: m.id, ok: false, why: 'nothing' });
          if (m.op === 'list') g.setQueue(rows, at, m.on);
          else g.enqueue(rows, m.op === 'nextup' ? 'next' : 'end', from.memberId);
        } else if (QUEUE_OPS.has(m.op)) {
          if (!g.editQueue(QUEUE_OP[m.op]!, m.sids?.[0], m.op === 'qmove' ? { after: m.sids?.[1] ?? null, hand: m.on === true } : undefined)) return void ack({ t: 'ack', v: 1, id: m.id, ok: false, why: 'nothing' });
        } else if (m.op === 'shuffle' || m.op === 'repeat') {
          if (m.op === 'shuffle' ? m.on === undefined : !m.mode) return void ack({ t: 'ack', v: 1, id: m.id, ok: false, why: 'bad-request' });
          api.setModes(m.op === 'shuffle' ? { shuffle: m.on } : { repeat: m.mode });
        } else g.request(m.op, m.sec);
        ack({ t: 'ack', v: 1, id: m.id, ok: true });
      }),
    );
    follower.apply(g.timeline()); // the host follows its own timeline (and reports, so the gate knows it)
    timers.push(setInterval(() => !ended && g.tick(), TICK_MS));
    timers.push(setInterval(() => !ended && g.heartbeat(), HEARTBEAT_MS));
  } else {
    offs.push(
      ch.on((m, from) => {
        if (ended || from.memberId !== hostId()) return;
        if (m.t === 'see') return void seen.set(from.memberId, { sids: m.sids, at: Date.now() });
        if (m.t === 'ql') return void (m.epoch === waiting.epoch && m.rev < waiting.rev ? 0 : setWaiting(m)); // (an older one, late)
        if (m.t === 'tl') {
          const was = follower.current();
          if (was && oldEpoch(m.epoch, was.epoch, Date.now() - tlAt)) return void log('sync: a timeline from the host’s earlier page, left out');
          // Another queue than the one held (just joined, or a message was lost): ask for it.
          if (m.qr !== undefined && (m.qr !== waiting.rev || (m.qr > 0 && m.epoch !== waiting.epoch)) && Date.now() - askedQueue > 2000) {
            askedQueue = Date.now();
            send({ t: 'qg', v: 1 }, from.memberId);
          }
          tlAt = Date.now();
          hostSoon = m.soon ?? [];
          follower.apply(m);
          if (was?.sh !== m.sh || was?.rp !== m.rp) setWaiting({ ...waiting }); // (the screens draw shuffle and repeat)
          else if (was?.seq !== m.seq || was?.epoch !== m.epoch) told();
          return;
        }
        if (m.t !== 'ack') return;
        if (!resend.answered(m.id)) return; // (a second copy of an answer: said once already)
        const op = pendingCtl.get(m.id);
        pendingCtl.delete(m.id);
        if (m.ok && op === 'list') void api.setMode('remote'); // this guest chose it: it hears it too
        if (m.ok && !quiet.delete(m.id) && (op === 'nextup' || op === 'add')) guestNotices.push(op === 'add' ? 'Added to the end of the queue' : 'Plays next for everyone');
        if (m.ok && (op === 'qout' || op === 'qclear')) guestNotices.push(op === 'qout' ? 'Out of the remote queue' : 'Cleared the remote queue');
        if (!m.ok && m.why === 'cap') guestNotices.push('You have as many songs waiting as the host allows');
        if (!m.ok && m.why === 'not-allowed' && m.need && op) {
          const need = m.need as keyof typeof POWER_INFO;
          const name = POWER_INFO[need]?.name.toLowerCase() ?? m.need;
          guestNotices.push(`${o.nameOf(hostId() ?? '') || 'The host'} hasn’t allowed ${name}`, POWER_INFO[need] ? { power: need, what: name } : undefined);
        }
      }),
    );
  }
  // (while everybody waits for a song to be ready, often: each look late is silence)
  let looks = 0;
  timers.push(setInterval(() => !ended && (++looks % (TICK_MS / GATE_TICK_MS) === 0 || follower.current()?.phase === 'gate') && follower.tick(), GATE_TICK_MS));

  const sendCtl = (op: CtlOp, extra: Partial<CtlMsg> = {}): boolean => {
    const h = hostId();
    if (!h) return false;
    const id = (ctlN = (ctlN + 1) % 0x7fffffff);
    pendingCtl.set(id, op);
    if (pendingCtl.size > 100) pendingCtl.delete(pendingCtl.keys().next().value as number);
    const msg: SyncMsg = { t: 'ctl', v: 1, id, e: page, op, ...extra };
    // (the same copy again until the host answers: resend.ts; the host's once.ts drops a copy it applied)
    resend.sent(id, () => {
      const to = hostId();
      if (!ended && to) send(msg, to);
    });
    return send(msg, h);
  };
  // The player's controls in session mode: the host's go straight to the governor, a guest's are requests.
  const ask = (op: GovernorOp, sec?: number): void => {
      if (governor) return governor.request(op, sec);
      const a = op === 'toggle' ? (getSessionPlayer()?.media()?.paused === false ? 'pause' : 'play') : op;
      if (a === 'play' || a === 'pause') {
        // The host is away: kept until it is back. Its library comes up a little later than its page: asked twice.
        // (its library comes up a little after its page: the resend covers that, resend.ts)
        const later = () => void sendCtl(a);
        if (heldPress.hold(a === 'play', later)) return;
      }
      sendCtl(op, sec === undefined ? {} : { sec: Math.max(0, Math.min(sec, 24 * 3600)) });
  };
  setSessionGovernor({ request: ask });

  const api: SessionSync = {
    modes() {
      const tl = governor ? null : follower.current();
      return governor ? governor.modes() : tl?.sh === undefined ? null : { shuffle: tl.sh, repeat: tl.rp ?? 'off' };
    },
    setModes(m) {
      if (governor) return (governor.setModes(m), setWaiting({ ...waiting }));
      if (m.shuffle !== undefined) sendCtl('shuffle', { on: m.shuffle });
      if (m.repeat) sendCtl('repeat', { mode: m.repeat });
    },
    async play(sids, index = 0, shuffled) {
      if (ended) return false;
      if (governor) {
        const rows = sids.map((sid) => rowWithSource(o.rows(), sid)).filter((x): x is LibRow => !!x);
        if (!rows.length) return false;
        const at = rows.findIndex((x) => x.src[0]?.sid === sids[index]);
        if (at < 0) return false;
        await api.setMode('remote');
        governor.setQueue(rows, at, shuffled);
        return true;
      }
      return sendCtl('list', { sids: [...sids].slice(0, 200), index: Math.max(0, Math.min(index, 199)), ...(shuffled === undefined ? {} : { on: shuffled }) });
    },
    enqueue(sids, where) {
      if (ended || !sids.length) return false;
      if (governor) {
        const rows = sids.map((sid) => rowWithSource(o.rows(), sid)).filter((x): x is LibRow => !!x);
        if (!rows.length) return false;
        governor.enqueue(rows, where, o.me());
        return true;
      }
      return sendCtl(where === 'next' ? 'nextup' : 'add', { sids: [...sids].slice(0, 200) });
    },
    queue: () => waiting,
    onQueue: (cb) => (queueSubs.add(cb), () => void queueSubs.delete(cb)),
    editQueue(op, sid, spot) {
      if (ended) return false;
      if (governor) return governor.editQueue(op, sid, spot);
      if (op === 'move') return !!sid && !!spot && sendCtl('qmove', { sids: [sid, ...(spot.after ? [spot.after] : [])], on: spot.hand });
      return sendCtl(op === 'now' ? 'qnow' : op === 'next' ? 'qnext' : op === 'out' ? 'qout' : 'qclear', sid ? { sids: [sid] } : {});
    },
    mode: () => (follower.following() ? 'remote' : 'local'),
    request: ask,
    async setMode(m, resume = true) {
      if (ended || api.mode() === m) return;
      log('sync: this device', { mode: m });
      if (m === 'remote') follower.rejoin();
      else {
        follower.leave();
        told();
        await getSessionPlayer()?.leaveSession(resume);
      }
      told();
    },
    leave: () => api.setMode('local'),
    rejoin: () => void api.setMode('remote'),
    append(sids) {
      const rows = sids.map((sid) => rowWithSource(o.rows(), sid)).filter((x): x is LibRow => !!x);
      if (governor) governor.append(rows);
      else if (rows.length && sendCtl('add', { sids: sids.slice(0, 200) })) quiet.add(ctlN);
    },
    line() {
      const tl = governor?.timeline() ?? follower.current();
      if (!tl?.row || tl.phase === 'idle') return null;
      const now = isHost ? Date.now() : (clock()?.now() ?? Date.now());
      const end = tl.row.ms > 0 ? tl.row.ms / 1000 : Infinity;
      return { row: tl.row, playing: tl.phase === 'play' || (tl.phase === 'gate' && governor?.wants() === 'play'), position: Math.max(0, Math.min(end, expectedPos(tl, now))), rate: tl.rate };
    },
    synced: () => new Set(governor ? governor.members() : []),
    blocked: () => follower.stats().blocked,
    setLatencyMs: (ms) => writeLatencyMs(ms),
    nowNext() {
      const tl = governor?.timeline() ?? follower.current();
      const now = tl && tl.phase !== 'idle' ? (tl.row?.src[0]?.sid ?? null) : null;
      return { now, next: tl?.nx ?? null };
    },
    soon(sids) {
      if (ended || !soon.add(sids)) return;
      if (governor) governor.heartbeat();
      else sendSt();
    },
    coming() {
      const next = [...waiting.next, ...waiting.song, ...waiting.end].slice(0, 30).map((r) => r.sid); // (planAhead takes the first 10 that can come)
      const nx = api.nowNext().next;
      return { next: nx ? [nx, ...next] : next, soon: [...new Set([...soon.list(), ...hostSoon])], seen: seenNow() };
    },
    see(sids) {
      if (ended) return;
      const mine = sids.slice(0, SEE_MAX);
      seen.set(o.me(), { sids: mine, at: Date.now() });
      if (isHost) return saySeen();
      const h = hostId();
      if (h && mine.length) send({ t: 'see', v: 1, sids: mine }, h);
    },
    loading: () => (governor?.timeline() ?? follower.current())?.wt ?? [],
    replaces(sids) {
      const tl = governor?.timeline() ?? follower.current();
      if (!tl || tl.phase === 'idle' || !tl.row || tl.n < 2) return false;
      // The same list from another song loses nothing. (A guest knows only the song playing and how many there are.)
      const to = new Set(sids);
      const kept = governor ? governor.queueSids().every((s) => to.has(s)) : to.has(tl.row.src[0].sid) && to.size >= tl.n;
      return !kept;
    },
    state() {
      const p = getSessionPlayer();
      const m = p?.media();
      const c = clock();
      return {
        role: isHost ? 'host' : 'guest',
        following: follower.following(),
        timeline: follower.current(),
        follower: follower.stats(),
        media: m ?? null,
        clock: isHost ? { offset: 0, rtt: 0 } : { offset: c?.offset ?? null, rtt: c?.rtt ?? null },
        latencyMs: readLatencyMs(),
        sent,
        ...(governor ? { gates: governor.gates(), reports: governor.reports(), followers: governor.followers(), queue: governor.queueSids() } : {}),
      };
    },
    end() {
      if (ended) return;
      ended = true;
      resend.end();
      for (const t of timers) clearInterval(t);
      for (const off of offs) off();
      follower.end();
      ch.close();
      setSessionGovernor(null);
      getSessionPlayer()?.setNudge(1);
      if (w.__jukeboxSync === api) delete w.__jukeboxSync;
    },
  };
  const w = (typeof window !== 'undefined' ? window : globalThis) as unknown as Record<string, unknown>;
  w.__jukeboxSync = api;
  log('sync: attached', { role: isHost ? 'host' : 'guest' });
  return api;
}
