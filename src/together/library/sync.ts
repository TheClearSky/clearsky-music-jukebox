import { heard, roomNow } from '../heard';
import type { PeerRoom } from '@theclearsky/easy-peer-room';
import { getSessionPlayer, setSessionGovernor, type GovernorOp, type SessionPlayer, type SessionTrack } from '@/player/sessionTrack';
import { readLatencyMs, writeLatencyMs } from '../bytes/flag';
import { hostRules } from '../hostRules';
import { allows, effectivePowers, leastPower, POWER_INFO, type GuestAction } from '../powers';
import { CATCHY, type Catchy, type Modes } from '../protocol';
import { leaveAt, startOf, type SongMap } from '@/player/drop/plan';
import { heldPress } from '../heldPress';
import type { AloneNote } from '../sessionNotes';
import { createOnce, kindOf, pageId } from '../once';
import { answerKey, createAnswers, createResend, keepFor } from '../resend';
import { guestNotices } from '../remote';
import { LOST_SETTLE_MS, runOutAt, SKIP_LEAD_MS, type Held } from './lifecycle';
import type { LibRow, LibSource } from './protocol';
import { mixOf } from '@/player/queue';
import { add, goTo, lineOf, mixer, move, nextLen, nowOf, playNow, promote, ranks, remove, round, shuffle, step, waits, type Line, type LineItem, type Spot } from '@/player/line';
import { createSoon } from './ahead';
import { ALONE_MAX_MS, comingSids, GAP_MS, LEAD_MS, PRESS_MS, QUIET_MS, type ShadowDeps } from './shadow';
import { SEEN_MS } from './ahead';
import { sessionTrackOf } from './remotePlay';
import {
  TimelineSchema, type GovernorDump, QROW_CHARS, QUEUE_OPS, queueMsg, CTL_SIDS, ROUND_MAX, type QRow, type QueueEdit, type QueueMsg, decide, END_MARGIN_S, expectedPos, GATE_MS, latencySec, LEAD_MIN_MS, leadMs, LIST_OPS, ReadyGate, SeekLead, SYNC_CHANNEL, SyncMsgSchema, tuningFor,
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
/** With a link of its own to everybody, every third heartbeat also goes over the relays (each of them hands a guest its own copy: 1.7 KB x 6 a
 *  second, as much as a song). */
const RELAY_BEAT = 3;
/** ... and only while every device was heard this lately (they report every 2 s): a link that just died must not leave them without a word. */
const HEARD_MS = 3000;
export const REPORT_MS = 2000;
/** A member's report older than this: it is not waited for at the gate. */
export const ST_FRESH_MS = 6000;
/** A device that waits reports every 2 s: silent for this long, its page is frozen, and nobody waits for it. */
const STALE_MS = 4500;
/** A late device plays on where it is until the place to jump to is here: at most this far behind (s), this long (ms). */
const CATCH_UP_S = 30, CATCH_UP_MS = 15_000, CATCH_UP_AHEAD_S = 2;
/** After a start or a seek, the controller waits this long before it judges the drift (the pipeline starting). */
const SETTLE_MS = 400;
/** Catchy mode: a song gets quiet over its last seconds before it gives way. */
const FADE_S = 2.5;
/** The host did not go on at the end of the catchy part (it is not heard, or no longer): the sound comes back after this long (s). */
const FADED_MAX_S = 3;
/** The queue message (see sayQueue): characters at once, and then a second. */
const QUEUE_BURST = 60_000, QUEUE_RATE = 4000;
const sidOf = (tl: Timeline | null) => tl?.row?.src[0]?.sid ?? null;
/** A seek that lands further off than this (s) is re-aimed once (knob syncReaimAbove). */
const REAIM_ABOVE_S = 0.2;
/** 2027-01-01 "the session sounds too noisy": a phone's sound ran 15-26 % too fast while its screen was off, and was
 * stretched and jumped back 11 times a minute. When this many jumps in this time did not help, the device is left
 * alone: no stretching, and a jump only when it is this far off. It ends after a quiet minute, when the screen is on again, and
 * with the host's next word (a jump, a song): a fault that is still there shows again soon. */
const CALM_JUMPS = 3;
const CALM_WITHIN_MS = 30_000;
const CALM_MS = 60_000;
const CALM_TUNING = { seekAbove: 3, seekCooldownMs: 10_000 };
/** A sound that is 4-10 % too fast never jumps often: slowing it down hides most of it, and goes on for ever. With the screen off,
 * slowed down by so many seconds within this time and not half of that nearer: left alone as well. */
const SLOWED_S = 0.4;
const SLOWED_WITHIN_MS = 12_000;
/** 2027-01-02 "now sound on phone is just noise": with the screen off a phone says unevenly where its sound is (100 ms off to
 * either side, from look to look), and each look was answered with another speed: 648 changes in 186 s, which is what was
 * heard. With the screen off the middle of the last looks counts (4 s), the speed stays for a while, and small is let be. */
const DARK_LOOKS = 16;
/** A running correction takes another speed only when it differs by this much: each new speed can be heard. */
const NUDGE_STEP = 0.01;
/** 2027-01-03: no song is sped up or slowed down in a session any more (the `syncStretch` knob brings it back): every change
 * of speed could be heard on a phone. A little off is let be; the middle of the last looks this far off: one jump, and
 * none within STEADY_REST_MS of the last. */
const STEADY_OFF_S = 0.15, STEADY_OFF_DARK_S = 0.3;
const STEADY_REST_MS = 10_000;
/** 2027-01-03 "i hear repeated audio", "even with phone screen on": a phone ran ahead and was brought back every ten
 *  seconds, and each time played a piece twice. A phone is left alone unless it is far off; a press or a new song (POCKET_NEW_MS)
 *  brings it in step as ever. */
const POCKET_BEHIND_S = 5, POCKET_AHEAD_S = 30;
const POCKET_NEW_MS = 6000;
/** 2027-01-03 "very horrifying sounds when reconnecting": a phone that woke up ran its song at about four times the speed for
 * 18 s. Over RACE_MS that much faster than it should: silent until it is right again (at most RACE_MAX_MS). */
const RACE_MS = 1000;
const RACE_FROM = 1.7, RACE_OVER = 1.3;
const RACE_MAX_MS = 30_000;
/** 2027-01-03 "phone only plays pieces of it": with the screen off something stopped the song 0.3 s after every start. After
 * CUTS such starts the next try waits CUT_REST_MS, or until the screen is on. */
const CUTS = 3;
const CUT_WITHIN_MS = 1500;
const CUT_REST_MS = 15_000;
const DARK_HOLD_MS = 3000;
const DARK_IN_SYNC_S = 0.1, DARK_SETTLE_S = 0.04;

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
  /** The page is not on the screen. */
  hidden?: () => boolean;
  /** A phone: small differences are left alone (POCKET_BEHIND_S). */
  phone?: () => boolean;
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
  /** A device that has its bytes can be asked for them now. */
  canFetch?: (sid: string) => boolean;
  /** Members: go on alone while the host is not heard (shadow.ts). */
  shadow?: ShadowDeps;
};
export type FollowerStats = { nudges: number; seeks: number; reaims: number; catchUps: number; starts: number; pauses: number; late: number[]; lastDriftMs: number | null; maxAbsDriftMs: number };

/** A song that could not be fetched is asked for again this often, while its owner can be reached. */
const RETRY_MS = 5000;
export function createFollower(d: FollowerDeps) {
  /** What this device plays by: the host's word (`said`), or its own guess while the host is not heard. */
  let cur: Timeline | null = null;
  let said: Timeline | null = null;
  /** How many songs were started without the host; its next word ends that. */
  let guessed = 0;
  /** Paused or played on here while the host was not heard. */
  let pressed: { play: boolean; /** The host is back since. */ back?: { at: number; seq: number; epoch: string } } | null = null;
  const alone = () => guessed > 0 || pressed !== null;
  let follow = !d.local;
  let entering = false;
  let loading: string | null = null;
  let loadN = 0;
  let routed = '';
  const fails = new Map<string, number>();
  const unplayable = new Set<string>();
  let triedAt = -1e9;
  let pendingStart: { seq: number; cancel: () => void } | null = null;
  let pendingPause: { seq: number; cancel: () => void } | null = null;
  let nudging = false;
  let faded = false;
  /** Where the song was at the last looks (see RACE_MS), and since when it is silent for that. */
  let places: { at: number; t: number }[] = [];
  let racing: number | null = null;
  function races(sid: string, t: number, speed: number, now: number, seeking: boolean): boolean {
    const last = places.at(-1);
    if (sid !== raceSid || seeking || (lastSeekAt !== undefined && last && lastSeekAt >= last.at)) places = [];
    raceSid = sid;
    places.push({ at: now, t });
    while (places.length > 2 && now - places[1].at >= RACE_MS) places.shift();
    const first = places[0], took = now - first.at;
    // (racing: a shorter look is enough to stay silent, each jump starts the looks again)
    if (took >= RACE_MS) {
      const times = ((t - first.t) * 1000) / took / speed;
      if (racing === null && times > RACE_FROM) {
        racing = now;
        d.log('sync: the sound runs too fast here, silent until it is right', { times: Math.round(times * 10) / 10 });
      } else if (racing !== null && times < RACE_OVER) racing = null;
    }
    return racing !== null && now - racing < RACE_MAX_MS;
  }
  let raceSid = '';
  let startedAt = -1e9;
  let cuts = 0;
  let restUntil = -Infinity;
  const cutsOver = () => ((cuts = 0), (restUntil = -Infinity), (startedAt = -1e9));
  const fade = (sec: number | null) => {
    if ((sec !== null) === faded) return;
    faded = sec !== null;
    d.player()?.syncFade?.(sec);
  };
  let lastSeekAt: number | undefined;
  let settleUntil = 0;
  let afterSeek: number | null = null;
  /** The seek that is landing now is itself a re-aim. */
  let reaiming = false;
  /** Late, with the bytes to catch up not here yet: since when. */
  let lateSince: number | null = null;
  /** The place the last seek was for (it may have landed on the song's end instead). */
  let aimed: number | null = null;
  /** Jump forward to `to` now? Not to bytes that still have to come: that is silence, and the next jump is late again. */
  function canJump(tl: Timeline, from: number, to: number, dur: number): boolean {
    const sid = sidOf(tl);
    const now = d.localNow();
    const h = sid && d.held && d.knobs.syncJoinHeld !== false && to > from && to - from <= CATCH_UP_S ? d.held(sid, to, dur > 0 ? dur : (tl.row?.ms ?? 0) / 1000) : null;
    if (!h || h.toEnd || h.ahead >= CATCH_UP_AHEAD_S || (lateSince !== null && now - lateSince > CATCH_UP_MS)) return (lateSince = null), true;
    if (lateSince === null) d.log('sync: late, plays on until the place to jump to is here', { byMs: Math.round((to - from) * 1000) });
    lateSince ??= now;
    return false;
  }
  let playFailAt = -1e9;
  /** The browser refused to start the sound (no tap on this page yet): WP-G says so in the UI. */
  let refused = false;
  const played = (ok: boolean) => {
    if (!ok) playFailAt = d.localNow();
    refused = !ok;
  };
  let idleDone = false;
  const lead = new SeekLead();
  let jumps: number[] = [];
  let calmUntil = -Infinity;
  const jumped = (now: number) => {
    jumps = [...jumps.filter((t) => now - t < CALM_WITHIN_MS), now];
    if (now < calmUntil) calmUntil = now + CALM_MS;
    else if (jumps.length >= CALM_JUMPS) {
      calmUntil = now + CALM_MS;
      d.log('sync: jumping does not help here, left alone for a while', { jumps: jumps.length });
    }
  };
  const calmOver = () => ((calmUntil = -Infinity), (jumps = []), (slowed = null));
  let wasHidden = false;
  /** Slowed down since `since`, when it was `from` ahead: by `by` seconds until `at`. */
  let slowed: { since: number; at: number; from: number; by: number } | null = null;
  function slowingHelps(drift: number, factor: number, rate: number, now: number): boolean {
    if (!slowed || now - slowed.at > 3000 || now - slowed.since > SLOWED_WITHIN_MS) return (slowed = { since: now, at: now, from: drift, by: 0 }), true;
    slowed.by += ((1 - factor) * rate * (now - slowed.at)) / 1000;
    slowed.at = now;
    if (slowed.by < SLOWED_S) return true;
    const helps = slowed.from - drift >= slowed.by / 2;
    slowed = null;
    return helps;
  }
  let nudged = 1;
  let looks: number[] = [];
  let held = { until: -Infinity, factor: 1 };
  const looksOver = () => ((looks = []), (held = { until: -Infinity, factor: 1 }));
  /** The answer with the screen off (see DARK_LOOKS): none until there are enough looks. */
  function darkAnswer(drift: number, maxNudge: number, divisor: number, now: number) {
    looks = [...looks.slice(1 - DARK_LOOKS), drift];
    const mid = [...looks].sort((a, b) => a - b)[looks.length >> 1];
    if (now >= held.until && looks.length >= DARK_LOOKS) {
      const off = Math.abs(mid) > (held.factor === 1 ? DARK_IN_SYNC_S : DARK_SETTLE_S);
      held = { until: now + DARK_HOLD_MS, factor: off ? 1 - Math.max(-maxNudge, Math.min(maxNudge, mid / divisor)) : 1 };
    }
    return held.factor === 1 ? { kind: 'none' as const, drift: mid, factor: 1 as const } : { kind: 'nudge' as const, drift: mid, factor: held.factor };
  }
  let lastState: FollowState | null = null;
  let lastReport = -1e9;
  let lastDrift: number | null = null;
  const stats: FollowerStats = { nudges: 0, seeks: 0, reaims: 0, catchUps: 0, starts: 0, pauses: 0, late: [], lastDriftMs: null, maxAbsDriftMs: 0 };

  const offset = (m: { latency: number }) => latencySec(d.knobs.syncAutoLatency === false ? 0 : m.latency, d.latencyMs());
  const cancelPending = () => {
    pendingStart?.cancel();
    pendingPause?.cancel();
    pendingStart = pendingPause = null;
  };
  function report(state: FollowState, force = false) {
    const now = d.localNow();
    if (!cur || alone()) return;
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

  /** From now on this device plays by `tl`, which the host has not said. */
  function guess(tl: Timeline) {
    if (sidOf(cur) !== sidOf(tl)) (settleUntil = 0), maybeRetry(sidOf(tl));
    cancelPending();
    lateSince = null;
    lastDrift = null;
    cur = tl;
    d.shadow?.changed();
  }
  const quiet = () => (d.knobs.syncShadow === false ? null : (d.shadow?.quietMs() ?? null));
  /** The song is over and the host is not heard: the next one, when it is here. */
  function goOn() {
    const q = quiet(), now = d.hostNow();
    if (!cur || !said || cur.phase !== 'play' || q === null || q < QUIET_MS || q > ALONE_MAX_MS || now === null) return;
    const m = d.player()?.media();
    const sid = sidOf(cur);
    const dur = m && m.sid === sid && m.duration > 0 ? m.duration : (cur.row?.ms ?? 0) / 1000;
    // (Catchy mode: the host goes on at the end of the part, to the next song's own start)
    const end = guessed === 0 && cur.out !== undefined ? Math.min(dur, cur.out) : dur;
    if (!(dur > 0) || expectedPos(cur, now) < end + (GAP_MS / 1000) * cur.rate) return;
    const list = d.shadow!.coming(said);
    const again = said.rp === 'one' || (list.length === 1 && list[0] === sidOf(said));
    const next = again ? sid : list[guessed];
    const row = next ? d.shadow!.rowOf(next) : null;
    const speed = row && d.shadow!.speedOf(row);
    const from = guessed === 0 && !again ? (said.ns ?? 0) : 0;
    if (!next || !row || !speed || !d.held?.(next, from, row.ms / 1000).toEnd) return;
    guessed++;
    d.log('sync: the host is not heard, on with the next song', { n: guessed, quietS: Math.round(q / 1000) });
    guess({ ...said, row, via: undefined, wt: undefined, out: undefined, ns: undefined, phase: 'play', pos: from, at: now + LEAD_MS, rate: speed, nx: again ? said.nx : list[guessed] });
  }

  let pocket = { seq: -1, at: 0 };
  function tick() {
    const hidden = d.hidden?.() ?? false;
    if (wasHidden && !hidden) calmOver(), cutsOver();
    if (wasHidden !== hidden) looksOver();
    wasHidden = hidden;
    const p = d.player();
    if (!p || !cur) return;
    if (following() && p.inSession()) goOn();
    if (!following()) {
      fade(null);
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
      fade(null);
      cancelPending();
      if (!idleDone && p.inSession()) p.syncIdle(); // WP-D item 3: the owner's sound ends with the session queue
      idleDone = true;
      return report('idle');
    }
    idleDone = false;
    if (unplayable.has(sid)) {
      // It did not come while nobody could be asked (an outage, a link that took long): once somebody can, it is tried again.
      if (d.localNow() - triedAt > RETRY_MS && (d.canFetch?.(sid) || (heldNow(cur)?.ahead ?? 0) > 3)) (triedAt = d.localNow()), maybeRetry(sid);
      if (unplayable.has(sid)) return report('unplayable');
    }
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
      // (a newer place wins at once: waiting for the seek before it fetched bytes nobody wants any more)
      if (Math.abs(m.t - target) > 0.05 && (!m.seeking || (d.knobs.syncNewestSeek !== false && aimed !== target))) p.syncSeek((aimed = target));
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
    const rest = cur.out === undefined ? Infinity : (cur.out - expectedPos(cur, hostNow)) / rate;
    const tooFast = !m.paused && races(sid, m.t, rate * m.nudge, local, m.seeking);
    fade(tooFast ? 0.05 : rest <= FADE_S && rest > -FADED_MAX_S && hostNow >= cur.at ? Math.max(0.2, rest) : null);
    if (pendingStart) return report('waiting');
    if (m.paused && hostNow < cur.at - 15) {
      // The scheduled start: sit on the position now, start at `at` on the host's clock.
      const target = cur.pos + off * rate;
      if (Math.abs(m.t - target) > 0.03 && (!m.seeking || (d.knobs.syncNewestSeek !== false && aimed !== target))) p.syncSeek((aimed = target));
      startAt(cur, p, target);
      return report('waiting');
    }
    if (local < settleUntil) return report(m.paused ? 'loading' : 'playing');
    const calm = local < calmUntil;
    const stretch = d.knobs.syncStretch === true;
    const tuning = { ...tuningFor(m.keepPitch, d.knobs), ...(calm ? CALM_TUNING : {}) };
    let c = decide({ tl: cur, hostNow, position: m.t, playing: !m.paused, duration: m.duration, nudging, lastSeekAt, localNow: local, offsetSec: off, seekLead: lead.value, tuning });
    if ('drift' in c) {
      lastDrift = c.drift;
      stats.lastDriftMs = Math.round(c.drift * 1000);
      if (m.ready && !m.seeking && !m.paused) stats.maxAbsDriftMs = Math.max(stats.maxAbsDriftMs, Math.abs(stats.lastDriftMs));
    }
    if (cur.seq !== pocket.seq) pocket = { seq: cur.seq, at: local };
    if (!stretch && d.phone?.() && !m.paused && 'drift' in c && local - pocket.at > POCKET_NEW_MS && c.drift > -POCKET_BEHIND_S && c.drift < POCKET_AHEAD_S) {
      if (nudging) (p.setNudge(1), (nudging = false));
      looksOver();
      afterSeek = null;
      reaiming = false;
      return report('playing');
    }
    if (afterSeek !== null && 'drift' in c && !m.paused && m.ready && !m.seeking && local - afterSeek > 600) {
      afterSeek = null;
      const reaimAbove = typeof d.knobs.syncReaimAbove === 'number' && d.knobs.syncReaimAbove >= 0 ? d.knobs.syncReaimAbove : REAIM_ABOVE_S;
      // Landed far off (it waited for bytes, usually): they are here now, so one more seek lands where the room is in a
      // moment instead of a ~10 s nudge. That miss says nothing about this device's seek time: only the re-aim teaches.
      if (!calm && !reaiming && reaimAbove > 0 && Math.abs(c.drift) >= reaimAbove) {
        const end = m.duration > 0 ? m.duration - END_MARGIN_S : Infinity;
        const to = Math.min(end, Math.max(0, expectedPos(cur, hostNow) + off * rate + lead.value * rate));
        if (!canJump(cur, m.t, to, m.duration)) return (afterSeek = local - 601), report('playing');
        p.setNudge(1);
        nudging = false;
        p.syncSeek(to);
        lastSeekAt = afterSeek = local;
        settleUntil = local + SETTLE_MS;
        reaiming = true;
        stats.seeks++;
        stats.reaims++;
        if (c.drift > 0) jumped(local); // (behind = it waited for bytes: no sign of a wrong clock)
        d.log('sync: re-aim', { driftMs: Math.round(c.drift * 1000), leadMs: Math.round(lead.value * 1000) });
        return report('playing');
      }
      lead.observe(c.drift); // a seek's landing teaches the seek lead
      reaiming = false;
      // Landed inside the dead band: close the rest now, or this device would sit up to 50 ms off for the whole song.
      if (stretch && !calm && !hidden && c.kind === 'none' && !nudging && Math.abs(c.drift) > tuning.settle) {
        nudging = true; // the next tick nudges down to the settle point (hysteresis)
        stats.nudges++;
        return report('playing');
      }
    }
    if (!stretch && (c.kind === 'nudge' || c.kind === 'none')) {
      looks = m.ready && !m.seeking ? [...looks.slice(1 - DARK_LOOKS), c.drift] : [];
      const mid = [...looks].sort((a, b) => a - b)[looks.length >> 1] ?? 0;
      const jump = !calm && !d.phone?.() && looks.length >= DARK_LOOKS && Math.abs(mid) > (hidden ? STEADY_OFF_DARK_S : STEADY_OFF_S) && (lastSeekAt === undefined || local - lastSeekAt > STEADY_REST_MS);
      const end = m.duration > 0 ? m.duration - END_MARGIN_S : Infinity;
      if (jump) looksOver();
      c = jump ? { kind: 'seek', drift: mid, to: Math.min(end, Math.max(0, expectedPos(cur, hostNow) + off * rate + lead.value * rate)), factor: 1 } : { kind: 'none', drift: c.drift, factor: 1 };
    } else if (hidden && !calm && (c.kind === 'nudge' || c.kind === 'none') && m.ready && !m.seeking) c = darkAnswer(c.drift, tuning.maxNudge, tuning.nudgeDivisor, local);
    else if (c.kind !== 'nudge' && c.kind !== 'none') looksOver(); // (a jump: what was seen before says nothing now)
    if (c.kind !== 'nudge' || c.drift <= 0 || !hidden) slowed = null;
    switch (c.kind) {
      case 'none':
        if (nudging) (p.setNudge(1), (nudging = false));
        break;
      case 'nudge':
        if (calm) {
          if (nudging) (p.setNudge(1), (nudging = false));
          break;
        }
        if (hidden && c.drift > 0 && !slowingHelps(c.drift, c.factor, rate, local)) {
          calmUntil = local + CALM_MS;
          d.log('sync: slowing down does not help here, left alone for a while', { driftMs: Math.round(c.drift * 1000) });
          p.setNudge(1);
          nudging = false;
          break;
        }
        if (!nudging) stats.nudges++;
        if (!nudging || (nudged > 1) !== (c.factor > 1) || Math.abs(c.factor - nudged) >= NUDGE_STEP) nudged = c.factor;
        p.setNudge(nudged);
        nudging = true;
        break;
      case 'seek':
        // Stalled (waiting for bytes): a new seek would only move the wait; give the last one time to land.
        if (!m.ready && lastSeekAt !== undefined && local - lastSeekAt < 5000) break;
        if (!canJump(cur, m.t, c.to, m.duration)) break;
        p.setNudge(1);
        nudging = false;
        p.syncSeek(c.to);
        lastSeekAt = afterSeek = local;
        reaiming = false;
        settleUntil = local + SETTLE_MS;
        stats.seeks++;
        if (c.drift > 0) jumped(local); // (see above)
        d.log('sync: hard seek', { driftMs: Math.round(c.drift * 1000), leadMs: Math.round(lead.value * 1000) });
        break;
      case 'play':
        if (local - playFailAt < 2000 || local < restUntil) break;
        // (after a rest `startedAt` is empty and one try is left)
        if (startedAt > -1e9) cuts = hidden && local - startedAt < CUT_WITHIN_MS + 2000 ? cuts + 1 : 0;
        if (cuts >= CUTS) {
          cuts = CUTS - 1;
          startedAt = -1e9;
          restUntil = local + CUT_REST_MS;
          d.log('sync: something stops the song here again and again, next try later', { inS: CUT_REST_MS / 1000 });
          break;
        }
        startedAt = local;
        if (canJump(cur, m.t, c.to, m.duration)) p.syncSeek(c.to);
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
      if (said && tl.epoch === said.epoch && tl.seq < said.seq) return;
      if (pressed && !pressed.play && tl.phase === 'play') {
        // Paused here meanwhile: that press is on its way to the host now. Silence until it has decided.
        const b = (pressed.back ??= { at: d.localNow(), seq: tl.seq, epoch: tl.epoch });
        if (b.seq === tl.seq && b.epoch === tl.epoch && d.localNow() - b.at < PRESS_MS) return;
      }
      const fresh = !said || alone() || tl.epoch !== said.epoch || tl.seq !== said.seq;
      if (alone()) d.log('sync: the host is heard again', { guessed, same: sidOf(cur) === sidOf(tl) });
      guessed = 0;
      pressed = null;
      said = tl;
      if (!fresh) {
        const was = cur!.row?.src[0]?.away;
        cur = { ...cur!, row: tl.row, via: tl.via, i: tl.i, n: tl.n, back: tl.back, nx: tl.nx, sh: tl.sh, rp: tl.rp, ca: tl.ca, out: tl.out, ns: tl.ns, wt: tl.wt }; // a heartbeat: the row may carry a newer sound version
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
      lateSince = null;
      calmOver();
      cur = tl;
      applyRoute(tl);
      lastState = null; // tell the host at once what this device does with the new timeline
      tick();
    },
    tick,
    current: () => cur,
    /** This device plays without the host's word. */
    alone,
    /** Pause or play pressed while the host is not heard: at once, for this device. False: the host is there, or there is
     *  nothing to stop or to go on with. */
    press(play: boolean): boolean {
      const q = quiet(), now = d.hostNow(), m = d.player()?.media();
      if (!cur || q === null || q < QUIET_MS || now === null || !following() || !m || m.sid !== sidOf(cur)) return false;
      if (play ? !pressed || pressed.play : cur.phase !== 'play') return false;
      pressed = { play };
      guess({ ...cur, phase: play ? 'play' : 'pause', pos: Math.max(0, m.t - offset(m) * cur.rate), at: play ? now + LEAD_MS : now });
      tick();
      return true;
    },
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
      fade(null);
      cancelPending();
      cur = said = null;
    },
  };
}
export type Follower = ReturnType<typeof createFollower>;

/* ════════════════════ the governor (host only) ════════════════════ */
/** A song of the remote queue: `id` is its source's sid (player/line.ts has the rules of the queue). */
type QItem = LineItem & { row: LibRow };
const itemsOf = (rows: readonly LibRow[]): QItem[] => rows.map((row, at) => ({ id: row.src[0].sid, at, row }));
const mix = mixer(Math.random);
const draw = () => Math.floor(Math.random() * 0xffffffff);
export type ListHow = { keep?: boolean; fresh?: boolean };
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
  /** Catchy mode: where the song's catchy part is. Null: not known yet (it is looked for). */
  catchy?: (row: LibRow) => SongMap | null;
  knobs: Knobs;
  log: Log;
  epoch: string;
  /** What repeat starts as (off when absent). A reload keeps what it was. */
  repeat?: Modes['repeat'];
  /* WP-G (optional: without it every source counts as here) */
  /** Songs somebody took out of the queue: out of the library too. */
  removed?: (sids: string[]) => void;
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
/** A device that did not make the last start in time is waited for only this long, until it is ready in time again. */
const LATE_GATE_MS = 2000;
/** A pause is heard this soon at most; a device that gets it later goes back to the place. */
const PAUSE_LEAD_MS = 500;
/** How long a song waits for an owner that is only gone for a moment. */
export const HOLD_MS = 25_000;
/** Nothing plays any more because nobody has the songs: when one comes back within this time, the music goes on. */
export const STARVED_MS = 5 * 60_000;
export type GateRecord = { seq: number; reason: 'all' | 'timeout' | 'off'; waitedMs: number; waitingFor: number; leadMs: number; members: number };

export function createGovernor(d: GovernorDeps) {
  const gateMs = num(d.knobs.syncGateMs, 0, 60_000, GATE_MS);
  const leadMin = num(d.knobs.syncLeadMinMs, 0, 3000, LEAD_MIN_MS);
  let line: Line<QItem> = { items: [], index: -1 };
  let seq = 0;
  let tl: Timeline = { t: 'tl', v: 1, epoch: d.epoch, seq: 0, phase: 'idle', row: null, pos: 0, at: d.now(), rate: 1, i: 0, n: 0 };
  let gate: ReadyGate | null = null;
  const late = new Set<string>();
  let intent: 'play' | 'pause' = 'play';
  /** Who queued a song (sid -> member): it plays with THEIR effects. Songs played straight from the mix are not here (the
   *  mix entry's adder counts). */
  let queuedBy = new Map<string, string>();
  /** Songs taken out: the song before each in the queue's own order, for when it comes back (Undo shares it again). */
  let wasBehind = new Map<string, { after: string | null; k: number }>();
  const OUT_MAX = 1000;
  function remember(was: readonly QItem[], out: ReadonlySet<string>) {
    let [after, k] = [null as string | null, 0];
    for (const x of [...was].sort((a, b) => a.at - b.at)) {
      if (!out.has(x.id)) [after, k] = [x.id, 0];
      else (wasBehind.delete(x.row.key), wasBehind.set(x.row.key, { after, k: k++ }));
    }
    for (const key of wasBehind.keys()) if (wasBehind.size > OUT_MAX) wasBehind.delete(key);
  }
  let modes: Modes = { shuffle: false, repeat: d.repeat ?? 'off', catchy: 'off' };
  /* Catchy mode (one for the whole session, 2027-01-01): a song starts before its catchy part and gives way when that is
     over. `since`: the place the way out is counted from: a song that was past its part when the mode came on, or when
     its part became known, plays on instead of stopping at once. */
  let partSeen = '', since = 0;
  const catchy = () => modes.catchy ?? 'off';
  const partOf = (row: LibRow | null | undefined) => (row && catchy() !== 'off' ? (d.catchy?.(row) ?? null) : null);
  const partKey = (row: LibRow, m: SongMap | null) => `${row.key}|${catchy()}|${m ? `${m.entry.time}|${m.entry.end}` : ''}`;
  const startAtOf = (row: LibRow) => {
    const c = catchy();
    return c === 'off' ? 0 : startOf(partOf(row), c);
  };
  /** Where the playing song gives way (undefined: it plays to its end). */
  function wayOut(): number | undefined {
    const c = catchy();
    if (c === 'off' || !tl.row || tl.phase === 'idle' || modes.repeat === 'one' || !nextSid()) return undefined;
    const m = partOf(tl.row), k = partKey(tl.row, m);
    if (k !== partSeen) (partSeen = k), (since = expectedPos(tl, d.now()));
    return m ? (leaveAt(m, c, Math.max(tl.pos, since), durationOf()) ?? undefined) : undefined;
  }
  /** Where the next song will start. */
  function nextStart(): number | undefined {
    if (catchy() === 'off' || tl.phase === 'idle') return undefined;
    const it = line.items[line.index + 1] ?? (modes.repeat === 'all' ? wrapped()[0] : undefined);
    return it && startAtOf(it.row);
  }
  /** What every timeline message says besides the song itself. */
  const extras = () => ({ back: undefined, nx: nextSid(), sh: modes.shuffle, rp: modes.repeat, ca: catchy(), out: wayOut(), ns: nextStart(), wt: waitsFor() });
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
    tl = { ...tl, i: Math.max(0, line.index), n: line.items.length, ...extras() };
    d.life?.changed();
    d.queued?.();
  }
  const nextSid = (): string | undefined => (tl.phase === 'idle' ? undefined : (line.items[line.index + 1] ?? (modes.repeat === 'all' ? wrapped()[0] : undefined))?.id);
  /** Repeat all: the list for the next round, decided before its first song is needed (every device fetches it ahead). A
   *  new order when shuffled, not with the song that just ended first. */
  /** A song the queue has already, though from another device: it stays that one. */
  const known = (come: QItem[]): QItem[] => {
    const here = new Map(line.items.map((x) => [x.row.key, x]));
    return come.map((x) => here.get(x.row.key) ?? x);
  };
  /** The queue's own name for a song, given any copy of it. */
  const idOf = (sid: string): string => {
    if (line.items.some((x) => x.id === sid)) return sid;
    const key = d.rowOf(sid)?.key;
    return line.items.find((x) => x.row.key === key)?.id ?? sid;
  };
  let wrap: { of: readonly QItem[]; shuffle: boolean; list: QItem[] } | null = null;
  /** The draw of the next round: the same until that round begins, so what everybody was told is what plays. */
  let seed = draw();
  const nextRound = () => {
    line = { items: wrapped(), index: -1 };
    seed = draw();
  };
  function wrapped(): QItem[] {
    if (wrap?.of !== line.items || wrap.shuffle !== modes.shuffle) wrap = { of: line.items, shuffle: modes.shuffle, list: round(line, modes.shuffle, mixOf(seed)) };
    return wrap.list;
  }
  /** Nothing plays because the queue ran out. */
  const ended = () => tl.phase === 'idle' && line.index >= line.items.length - 1;
  const sts = new Map<string, { st: Omit<StMsg, 't' | 'v'>; at: number }>();
  const gates: GateRecord[] = [];

  const how = d.knobs.ownerGone === 'last' || d.knobs.ownerGone === 'now' ? d.knobs.ownerGone : 'first';
  /** When the playing song's source went missing (ms); null = it is fine. */
  let lostAt: number | null = null;
  /** Everybody waits in the middle of a song: what is here ran out, and its owner is only gone for a moment. */
  let hold: { at: number } | null = null;
  /** A reload came back in the middle of a gate: start that gate again once the room is here. */
  let regate = false;
  /** The song the mix stopped at because nobody had any of its songs (and where in it). */
  let starved: { id: string; pos: number | null; at: number } | null = null;
  let wanted: { id: string; pos: number | null } | null = null;

  const sidNow = () => tl.row?.src[0]?.sid ?? null;
  function publish(patch: Partial<Timeline>) {
    tl = { ...tl, ...patch, seq: ++seq, epoch: d.epoch, i: Math.max(0, line.index), n: line.items.length };
    tl = { ...tl, ...extras() };
    d.publish(tl);
    d.life?.changed();
    d.queued?.();
  }
  /** When the room can no longer play this song from the bytes it holds (ms; Infinity = it can finish; null = nobody). */
  function runsOut(): number | null {
    // (a device seconds behind has the place it plays, not the one the room is at: it must not end the song for the others)
    const all = followers();
    const inTime = all.filter((id) => Math.abs(sts.get(id)!.st.drift ?? 0) <= 1000);
    const reps = (inTime.length ? inTime : all).flatMap((id) => {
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
      if (gate || !a.mh || a.mh !== src.mh) startSong(line.index, expectedPos(tl, now), gate ? intent : tl.phase === 'pause' ? 'pause' : 'play');
      else publish({ via: { sid: a.sid, owner: a.owner } });
      return true;
    }
    const kept = life.kept?.(src);
    if (kept) {
      lostAt = null;
      d.log('sync: the host has the whole song and serves it');
      if (gate) startSong(line.index, expectedPos(tl, now), intent);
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
    if (st === 'here' || life.other(src) || life.kept?.(src)) return startSong(line.index, tl.pos, 'play');
    if ((st === 'linking' || st === 'away') && now - hold.at < HOLD_MS) return;
    d.log('sync: skipped, the owner did not come back');
    life.skipped(tl.row!, 'playing');
    hold = null;
    const was = { id: nowOf(line)?.id ?? src.sid, pos: tl.pos, at: now };
    api.request('next');
    if (tl.phase === 'idle') starved = was;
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
  /** `pos` null: where a song starts (the beginning, or before its catchy part). */
  function startSong(i: number, pos: number | null, want: 'play' | 'pause', skipped = 0): void {
    hold = null;
    const it = line.items[i];
    if (!it) return toIdle();
    line = step(line, i);
    intent = want;
    const p = playable(d.rowOf(it.row.src[0].sid) ?? it.row);
    if (!p) {
      d.log('sync: skipped, its owner is not here', { index: i });
      d.life?.skipped(it.row, 'next');
      if (!skipped) wanted = { id: it.id, pos };
      if (skipped + 1 >= line.items.length) {
        toIdle(); // (nobody has any of them)
        if (want === 'play' && wanted) starved = { ...wanted, at: d.now() };
        return;
      }
      return onward(want, skipped + 1);
    }
    const { row, via } = p;
    lostAt = starved = null;
    pos ??= startAtOf(row);
    partSeen = partKey(row, partOf(row));
    since = 0;
    // The gate exists before its message goes out: the host's own follower may answer while it is being published.
    const g = (gate = new ReadyGate(seq + 1, new Set([d.me(), ...followers()]), d.now(), gateMs));
    d.log('sync: gate', { seq: seq + 1, members: g.waiting().length });
    publish({ phase: 'gate', row: withBy(row, it.row.src[0].sid), via, pos: Math.max(0, pos), at: d.now(), rate: rateFor(row) });
    if (gateMs === 0 && gate === g) finishGate('off');
  }
  /** The song after this one; at the end the next round (Repeat all), or silence. */
  function onward(want: 'play' | 'pause', skipped = 0): void {
    if (line.index + 1 < line.items.length) return startSong(line.index + 1, null, want, skipped);
    if (modes.repeat !== 'all' || !line.items.length) return toIdle();
    nextRound();
    startSong(0, null, want, skipped);
  }
  function finishGate(reason: GateRecord['reason']) {
    const g = gate;
    if (!g || !tl.row) return;
    gate = null;
    const now = d.now();
    if (reason === 'timeout') for (const id of g.waiting()) if (id !== d.me()) late.add(id);
    const rtts = followers().filter((id) => !late.has(id)).map((id) => sts.get(id)?.st.rtt ?? null);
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
  const lead = () => leadMs(followers().filter((id) => !late.has(id)).map((id) => sts.get(id)?.st.rtt ?? null), leadMin);

  const api = {
    /**
     * Play these songs from `i`. Songs that are all in the queue already: nothing leaves it (the whole queue: from that
     * song on; a part of it: that song now, the others in Play next). Other songs: they are the queue from now on.
     * `shuffled`: they come already shuffled (true) or in order (false); absent: shuffle stays as it is, and when it is
     * on the rest plays in a random order after the chosen song. `fresh`: they are the whole queue, also when it has them already.
     * `keep`: the playing song plays on.
     */
    setQueue(rows: readonly LibRow[], i: number, shuffled?: boolean, { keep, fresh }: ListHow = {}) {
      const come = known(itemsOf(rows));
      if (!come.length) return;
      i = Math.max(0, Math.min(i, come.length - 1));
      const first = come[i];
      const now = nowOf(line);
      if (!fresh) {
        const here = new Set(line.items.map((x) => x.id));
        const others = come.filter((x) => !here.has(x.id));
        if (others.length) line = add(line, others, 'end');
        const whole = come.length === line.items.length;
        if (shuffled !== undefined) modes = { ...modes, shuffle: shuffled };
        if (whole && shuffled !== undefined) {
          const at = new Map(line.items.map((x) => [x.id, x.at]));
          line = { items: lineOf(come, i).items.map((x) => ({ ...x, at: at.get(x.id)! })), index: i };
        } else if (whole && !modes.shuffle) line = goTo(line, first.id);
        else {
          line = playNow(line, first);
          // ("Shuffle" of the whole mix names only the song it starts with)
          if (shuffled && come.length === 1) line = shuffle(playNow({ items: line.items, index: -1 }, first), true, mix);
          else if (!whole) line = add(line, come.slice(i + 1), 'next');
        }
        return startSong(line.index, null, 'play');
      }
      if (shuffled !== undefined) modes = { ...modes, shuffle: shuffled };
      if (keep && now && tl.row && tl.phase !== 'idle') {
        const at = come.findIndex((x) => x.id === now.id);
        line = at < 0 ? lineOf([...come.slice(0, i), now, ...come.slice(i)], i) : lineOf(come, at);
        tl = { ...tl, i: line.index, n: line.items.length };
        return saveQueue();
      }
      queuedBy = new Map();
      wasBehind = new Map();
      line = lineOf(come, i);
      if (shuffled === undefined && modes.shuffle) line = shuffle(playNow({ items: line.items, index: -1 }, first), true, mix);
      startSong(line.index, null, 'play');
    },
    /** WP-H: songs into Play next (behind what waits there) or at the very end. A song that is in the queue moves. With
     *  nothing on, Play next starts them; the end of the queue only takes them in. */
    enqueue(rows: readonly LibRow[], where: 'next' | 'end', by?: string) {
      const come = known(itemsOf(rows));
      if (!come.length) return;
      if (by) for (const x of come) queuedBy.set(x.id, by);
      const idle = tl.phase === 'idle' || !tl.row;
      if (idle && where === 'next') {
        line = playNow(line, come[0]);
        line = add(line, come.slice(1), 'next');
        return startSong(line.index, null, 'play');
      }
      line = add(line, come, where);
      // No new seq: nothing that plays changes, and a running ready gate keeps its own; the next heartbeat carries `n`.
      saveQueue();
    },
    /** The whole queue, and the songs that wait with what their rows show. */
    queueView() {
      const r = ({ row, next }: QItem): QRow => {
        const src = row.src[0];
        const by = queuedBy.get(src.sid) ?? src.by;
        return { sid: src.sid, ti: row.title.slice(0, QROW_CHARS), ar: row.artist.slice(0, QROW_CHARS), ms: row.ms, ow: src.owner, ...(by && by !== src.owner ? { by } : {}), ...(next ? { h: true as const } : {}) };
      };
      return { ord: line.items.map((x) => x.id), i: line.index, next: waits(line).map(r), nx: nextLen(line), ...(modes.repeat === 'all' && line.items.length > 1 ? { rd: wrapped().slice(0, ROUND_MAX).map((x) => x.id) } : {}) };
    },
    /** A change to the remote queue. `now`: the song plays at once and the others keep waiting. `go`: the same, but the
     *  order stays and the queue goes on from there. `move`: to its `spot`. False: those songs are not there (any more). */
    editQueue(op: QueueEdit, names: readonly string[] = [], where?: Spot): boolean {
      const sids = names.map(idOf);
      const spot = where && { ...where, after: where.after && idOf(where.after) };
      const it = line.items.find((x) => x.id === sids[0]);
      const was = line;
      if (op === 'move') line = (spot && move(line, sids, spot, !modes.shuffle)) || line;
      else if (op === 'clear') {
        const now = tl.phase === 'idle' ? undefined : nowOf(line);
        line = { items: now ? [now] : [], index: now ? 0 : -1 };
        const out = was.items.filter((x) => x !== now).map((x) => x.id);
        remember(was.items, new Set(out));
        d.removed?.(out);
      } else if (op === 'out') {
        line = tl.phase === 'idle' && line.index >= 0 ? { ...remove({ ...line, index: -1 }, sids), index: -1 } : remove(line, sids);
        const left = new Set(line.items.map((x) => x.id));
        const out = was.items.filter((x) => !left.has(x.id)).map((x) => x.id);
        for (const s of out) queuedBy.delete(s);
        remember(was.items, new Set(out));
        if (out.length) d.removed?.(out);
      } else if (!it) return false;
      else if (op === 'next') line = promote(line, it.id);
      else {
        line = op === 'go' && !modes.shuffle ? goTo(line, it.id) : playNow(line, it);
        startSong(line.index, null, 'play');
        return true;
      }
      if (line === was || (op === 'clear' && was.items.length === line.items.length)) return op === 'next' && !!it;
      saveQueue();
      return true;
    },
    /**
     * The remote mix is the queue: a song that came into the library goes to the end of it (nothing starts), and one that
     * went out leaves it (another copy of the same song takes its place; the playing one goes when it is over).
     */
    reconcile(rows: readonly LibRow[]) {
      const now = tl.phase === 'idle' ? undefined : nowOf(line);
      const byKey = new Map(rows.map((r) => [r.key, r]));
      const sids = new Set(rows.flatMap((r) => r.src.map((s) => s.sid)));
      const one = (r: LibRow): LibRow => ({ ...r, src: [r.src.find((s) => !s.away) ?? r.src[0]] });
      const gone: string[] = [];
      let changed = false;
      const items = line.items.map((x) => {
        if (x === now || sids.has(x.id)) return x;
        const r = byKey.get(x.row.key);
        if (!r) return gone.push(x.id), x;
        changed = true;
        const row = one(r);
        return { ...x, id: row.src[0].sid, row };
      });
      const here = new Set(items.map((x) => x.row.key));
      const come = itemsOf(rows.filter((r) => !here.has(r.key)).map(one));
      if (!changed && !gone.length && !come.length) return;
      line = { items, index: line.index };
      if (gone.length) line = now ? remove(line, gone) : { items: items.filter((x) => !gone.includes(x.id)), index: items.slice(0, line.index + 1).filter((x) => !gone.includes(x.id)).length - 1 };
      if (come.length) {
        line = add(line, come, 'end');
        // (a song that comes back has its old place again in the next rounds)
        const at = new Map(line.items.map((x) => [x.id, x.at]));
        const back = new Map(come.flatMap((x) => {
          const b = wasBehind.get(x.row.key);
          wasBehind.delete(x.row.key);
          const from = b && (b.after === null ? -1 : at.get(b.after));
          return b && from !== undefined ? [[x.id, from + 1 - 1 / (b.k + 2)] as const] : [];
        }));
        if (back.size) line = { items: ranks(line.items.map((x) => (back.has(x.id) ? { ...x, at: back.get(x.id)! } : x))), index: line.index };
      }
      saveQueue();
    },
    /** How many songs of this member wait (the host's limit per guest). */
    waitingOf: (member: string) => waits(line).filter((x) => queuedBy.get(x.id) === member).length,
    /** How many wait in Play next. */
    nextLen: () => nextLen(line),
    modes: () => modes,
    /** Shuffle mixes the songs still to come (not Play next); off puts them back in order. */
    setModes(m: Partial<Modes>) {
      const was = modes.shuffle;
      if (m.catchy !== undefined && m.catchy !== catchy()) partSeen = '';
      modes = { ...modes, ...m };
      if (modes.shuffle !== was) line = shuffle(line, modes.shuffle, mix);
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
          if (!tl.row) return ended() ? (nextRound(), startSong(0, null, 'play')) : startSong(line.index + 1, null, 'play');
          return startSong(line.index, tl.pos, 'play'); // a resume is a gate too (Q5 A)
        case 'pause': {
          starved = null;
          if (gate) return void (intent = 'pause');
          if (hold) return (hold = null), publish({});
          if (tl.phase !== 'play') return;
          const at = now + Math.min(PAUSE_LEAD_MS, lead());
          return publish({ phase: 'pause', pos: expectedPos(tl, at), at });
        }
        case 'seek': {
          if (!tl.row || sec === undefined) return;
          const dur = durationOf();
          const to = Math.max(0, dur > 0 ? Math.min(sec, dur - 0.05) : sec);
          if (playingIntent && !hold) return startSong(line.index, to, 'play');
          gate = null;
          return publish({ phase: 'pause', pos: to, at: now });
        }
        case 'next':
          return onward('play');
        case 'prev':
          if (expectedPos(tl, now) > 3 || line.index <= 0) return api.request('seek', 0);
          return startSong(line.index - 1, null, 'play');
        case 'list':
        case 'nextup':
        case 'add':
        case 'qnow':
        case 'qnext':
        case 'qout':
        case 'qclear':
        case 'qmove':
        case 'qgo':
        case 'shuffle':
        case 'repeat':
        case 'catchy':
          return; // (they carry songs: setQueue / enqueue / editQueue)
      }
    },
    onSt(member: string, st: Omit<StMsg, 't' | 'v'>) {
      if (st.epoch !== d.epoch) return;
      sts.set(member, { st, at: d.now() });
      if (st.state !== 'loading' && st.state !== 'buffering') slowSince.delete(member);
      else if (!slowSince.has(member)) slowSince.set(member, d.now());
      if (st.seq === tl.seq && (st.state === 'ready' || (st.state === 'playing' && Math.abs(st.drift ?? 0) < 300 && (st.toEnd || (st.ahead ?? 0) > 20)))) late.delete(member);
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
        return startSong(line.index, tl.pos, intent);
      }
      if (starved) {
        if (tl.phase !== 'idle' || now - starved.at > STARVED_MS) starved = null;
        else {
          // (that song first, else the next one that can play)
          const at = Math.max(0, line.items.findIndex((x) => x.id === starved!.id));
          const i = [...line.items.keys()].map((k) => (at + k) % line.items.length).find((k) => d.life?.state(line.items[k].row.src[0].sid) === 'here');
          if (i !== undefined) return (d.log('sync: a song is back, on with it'), startSong(i, line.items[i].id === starved.id ? starved.pos : null, 'play'));
        }
      }
      const wt = String(waitsFor() ?? '');
      if (wt !== toldWait) ((toldWait = wt), api.heartbeat());
      if (hold) return watchHold(now);
      if (tl.phase !== 'idle' && watchOwner(now)) return;
      if (gate) {
        const inRoom = new Set([d.me(), ...d.members()]);
        const stale = Number(d.knobs.syncStaleMs ?? STALE_MS);
        const owner = tl.row?.src[0];
        for (const id of gate.waiting()) {
          const at = sts.get(id)?.at;
          const frozen = stale > 0 && id !== d.me() && at !== undefined && now - Math.max(at, gate.startedAt) > stale && !(owner?.owner === id && d.life?.state(owner.sid) === 'linking');
          if (frozen) d.log('sync: no word from a device, nobody waits for it', { member: id.slice(0, 6) });
          if (frozen || !inRoom.has(id)) gate.drop(id);
        }
        const s = gate.status(now) ?? (now - gate.startedAt >= LATE_GATE_MS && gate.waiting().every((id) => late.has(id)) ? 'timeout' : null);
        if (s) finishGate(s);
        return;
      }
      if (tl.phase !== 'play' || !tl.row) return;
      // The song change is the host's event (P13): when the timeline reaches the end, the next song.
      const dur = durationOf();
      if (dur > 0 && expectedPos(tl, now) >= dur - 0.05) {
        d.log('sync: song end', { index: line.index });
        return modes.repeat === 'one' ? startSong(line.index, null, 'play') : api.request('next');
      }
      const out = wayOut();
      if (out !== undefined && expectedPos(tl, now) >= out) {
        d.log('sync: the catchy part is over', { index: line.index });
        return api.request('next');
      }
      if (catchy() !== 'off') for (const x of line.items.slice(line.index + 1, line.index + 4)) partOf(x.row); // (found before they are needed)
      // The owner's speed changed (its own change, or an allowed P11 edit): re-anchor at the same position.
      const rate = rateFor(tl.row);
      if (Math.abs(rate - tl.rate) > 1e-4) publish({ pos: expectedPos(tl, now), at: now, rate });
    },
    heartbeat() {
      const sid = sidNow();
      const fresh = sid ? d.rowOf(sid) : null;
      tl = { ...tl, ...extras() };
      if (fresh) tl = { ...tl, row: withBy(fresh, nowOf(line)?.id ?? '') };
      d.beat(tl);
    },
    timeline: () => tl,
    wants: () => intent,
    /** Who answered the timeline in this session. */
    members: () => [...sts.keys()],
    gates: () => [...gates],
    followers,
    reports: () => Object.fromEntries([...sts].map(([id, x]) => [id, { ...x.st, ageMs: Math.round(d.now() - x.at) }])),
    queueSids: () => line.items.map((x) => x.id),
    /** WP-G: the session queue and the timeline, for a reload. */
    dump: (): GovernorDump => ({ queue: line.items.map((x) => x.row), index: line.index, tl, intent, seed, by: Object.fromEntries(queuedBy), modes, places: line.items.map((x) => x.at), nexts: line.items.flatMap((x, i) => (x.next ? [i] : [])) }),
    /** WP-G: carry on after a reload: the same song, position and clock anchor under a new epoch. The guests are playing
     *  it already; nothing restarts. False = nothing to carry on with. */
    resume(x: GovernorDump): boolean {
      queuedBy = new Map(Object.entries(x?.by ?? {}).filter((e) => typeof e[1] === 'string'));
      const t = TimelineSchema.safeParse(x?.tl);
      if (typeof x?.seed === 'number') seed = x.seed;
      if (!Array.isArray(x?.queue) || !x.queue.length) return false;
      // (an older version: no place = queued by hand; a place between its neighbours will do)
      const items = x.queue.map((row, i): QItem => ({ id: row.src[0].sid, row, at: x.places?.[i] ?? i + 0.5, ...(x.nexts?.includes(i) ? { next: true as const } : {}) }));
      const seen = new Set<string>();
      line = { items: ranks(items.filter((y) => !seen.has(y.id) && seen.add(y.id))), index: -1 };
      if (x.modes && typeof x.modes.shuffle === 'boolean') modes = { shuffle: x.modes.shuffle, repeat: x.modes.repeat === 'all' || x.modes.repeat === 'one' ? x.modes.repeat : 'off', catchy: CATCHY.includes(x.modes.catchy as Catchy) ? x.modes.catchy : 'off' };
      line = { ...line, index: Math.max(-1, Math.min(Number.isInteger(x.index) ? x.index : 0, line.items.length - 1)) };
      if (!t.success || !t.data.row || t.data.phase === 'idle') return false; // (the queue is back, nothing plays)
      intent = x.intent === 'pause' ? 'pause' : 'play';
      regate = t.data.phase === 'gate';
      tl = { ...t.data, epoch: d.epoch, seq: ++seq };
      d.log('sync: resumed after a reload', { phase: tl.phase, index: line.index });
      return true;
    },
  };
  return api;
}
export type Governor = ReturnType<typeof createGovernor>;

/* ════════════════════ wiring to the room ════════════════════ */
export type SessionSync = {
  /** Play these session songs (by sid) from `index`: the host starts them; a guest asks the host (P5). */
  play(sids: readonly string[], index?: number, shuffled?: boolean, how?: ListHow): Promise<boolean>;
  /** Shuffle and repeat of what everyone hears (null: the host's version does not know them); changing them needs P2. */
  modes(): Modes | null;
  setModes(m: Partial<Modes>): void;
  /** WP-H: these session songs after the playing one, or at the end of the session queue (a guest asks: P4 / P3). */
  enqueue(sids: readonly string[], where: 'next' | 'end'): boolean;
  /** The songs that wait in the remote queue (a member: as the host last told it). Same object until it changes. */
  queue(): QueueMsg;
  /** Change it (a guest asks: P5 / P4 / P7 / P9). */
  editQueue(op: QueueEdit, sids?: readonly string[], spot?: Spot): boolean;
  /** The host: the queue and the library are the same songs (see `reconcile`). */
  reconcile(): void;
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
  coming(): { next: string[]; soon: string[]; seen: string[]; /** Catchy mode: the second the very next song starts at. */ from: { sid: string; sec: number } | null };
  /** Songs on this device's screen, at rest: everybody fetches their start, after everything that is more certain. */
  see(sids: readonly string[]): void;
  /** Members (and this device) that still wait for bytes of the playing song. */
  loading(): string[];
  /** A member that does not hear the host: what it can play by itself. */
  alone(): AloneNote | null;
  /** Local (this device's own queue) or Remote (the mix), for this device only; the mix goes on either way. */
  mode(): 'local' | 'remote';
  setMode(m: 'local' | 'remote', resume?: boolean): Promise<void>;
  /** Play / pause / seek / next / previous for everyone (a guest asks). */
  request(op: GovernorOp, sec?: number): void;
  /** What everyone hears now, by the timeline (also when this device is on Local). Null: nothing. */
  line(): { row: LibRow; playing: boolean; position: number; rate: number; /** Catchy mode: where it gives way. */ out?: number; /** Its place in the session's queue. */ at: number } | null;
  /** The host: members that answer the timeline (they have the session library). */
  synced(): ReadonlySet<string>;
  state(): Record<string, unknown>;
  /** WP-G: the session plays, but this browser waits for a tap before it makes sound (after a reload). */
  blocked(): boolean;
  end(): void;
};
const QUEUE_OP: Partial<Record<CtlOp, QueueEdit>> = { qnow: 'now', qnext: 'next', qout: 'out', qclear: 'clear', qmove: 'move', qgo: 'go' };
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
  removed: (sids: string[]) => void;
  save: (make: () => GovernorDump) => void;
  saved: GovernorDump | null;
  held: NonNullable<FollowerDeps['held']>;
  route: NonNullable<FollowerDeps['route']>;
  waitFor: NonNullable<FollowerDeps['waitFor']>;
  retry: NonNullable<FollowerDeps['retry']>;
  canFetch?: FollowerDeps['canFetch'];
};

/** The epochs of one host in order: its page start (base 36, one width until the year 5188), then random. */
export const newEpoch = (now = roomNow()) => `${now.toString(36).padStart(9, '0')}-${randomEpoch()}`;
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
const Q_ACTION: Partial<Record<CtlOp, GuestAction>> = { next: 'next-song', shuffle: 'shuffle', repeat: 'repeat', catchy: 'catchy', list: 'now', nextup: 'next', qnow: 'now', qnext: 'next', qout: 'remove', qclear: 'clear', qmove: 'move', qgo: 'now' };
export const actionOfOp = (op: CtlOp): GuestAction => Q_ACTION[op] ?? (op as GuestAction);

export function attachSessionSync(o: { room: PeerRoom; isHost: boolean; rows: () => readonly LibRow[]; me: () => string; nameOf: (id: string) => string; knobs: Knobs; log: Log; life?: SyncLife; local?: boolean; speedOf?: GovernorDeps['speedOf']; catchy?: GovernorDeps['catchy'] }): SessionSync {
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
  const resend = createResend(undefined, () => {
    const h = hostId();
    return !!h && (heard.silent([h]) ?? 0) > 3500;
  });
  const answers = createAnswers<SyncMsg>();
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
    const t = setTimeout(() => cb(Math.max(0, roomNow() - at)), Math.max(0, at - roomNow()));
    return () => clearTimeout(t);
  };

  let governor: Governor | null = null;
  const dump = (): GovernorDump => ({ ...governor!.dump(), seen: once.dump() });
  let waiting: QueueMsg = { t: 'ql', v: 1, epoch: '', rev: 0, ord: [], i: -1, next: [], more: 0 };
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
  /** Host: the queue as the members were told it last. All of it goes out at each change, up to 24 000 characters, to everybody and over every
   *  relay too: once per song while hundreds come in is megabytes, and a phone's line has no room for anything else. Some changes go at once
   *  (QUEUE_BURST characters), then QUEUE_RATE characters a second; what is left out comes with the next one. */
  let saidQueue: QueueMsg | null = null;
  let queueTimer: ReturnType<typeof setTimeout> | null = null;
  let queueRoom = QUEUE_BURST, queueAt = performance.now();
  const sayQueue = () => {
    if (queueTimer || ended) return;
    const t = performance.now();
    queueRoom = Math.min(QUEUE_BURST, queueRoom + ((t - queueAt) / 1000) * QUEUE_RATE);
    queueAt = t;
    const size = JSON.stringify(waiting).length;
    if (queueRoom < size) return void (queueTimer = setTimeout(() => ((queueTimer = null), sayQueue()), Math.ceil(((size - queueRoom) / QUEUE_RATE) * 1000) + 5));
    queueRoom -= size;
    saidQueue = waiting;
    send(waiting);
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
  /** Host: when each device last reported. */
  const saidAt = new Map<string, number>();
  let saidTl = '';
  let beats = 0;
  const sayTl = (tl: Timeline) => {
    const all = soon.list();
    const m: SyncMsg = { ...tl, qr: (saidQueue ?? waiting).rev, ...(all.length ? { soon: all } : {}) };
    const s = JSON.stringify(m);
    if (s === saidTl && ++beats % RELAY_BEAT) {
      const snap = room.getSnapshot();
      const ids = Object.keys(snap.room?.members ?? {}).filter((id) => id !== o.me() && snap.online.has(id));
      if (ids.length && ids.every((id) => roomNow() - (saidAt.get(id) ?? -Infinity) < HEARD_MS && room.routeTo(id).some((p) => !p.startsWith('bus:')))) return ids.map((id) => send(m, id)).every(Boolean);
    }
    saidTl = s;
    return send(m);
  };
  /** Member: when the last timeline arrived. */
  let tlAt = 0;
  const follower = createFollower({
    player: getSessionPlayer,
    hostNow: () => (isHost ? roomNow() : (clock()?.now() ?? null)),
    localNow: () => performance.now(),
    schedule: (at, cb) => {
      if (isHost) return localSchedule(at, cb);
      try {
        const c = clock();
        if (c) return c.scheduleAt(at, cb);
      } catch {
        // no clock sample yet: start now (the controller corrects)
      }
      return localSchedule(roomNow(), cb);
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
    hidden: () => typeof document !== 'undefined' && document.visibilityState === 'hidden',
    phone: () => typeof navigator !== 'undefined' && /Android|iPhone|iPad|Mobile/i.test(navigator.userAgent ?? ''),
    local: o.local,
    ...(isHost
      ? {}
      : {
          shadow: {
            quietMs: () => (tlAt ? roomNow() - tlAt : null),
            coming: (tl: Timeline) => comingSids(tl, waiting),
            rowOf: (sid: string) => rowWithSource(o.rows(), sid),
            speedOf: (row: LibRow) => (o.speedOf ? o.speedOf(row) : 1),
            changed: () => told(),
          },
        }),
    ...(o.life ? { held: o.life.held, route: o.life.route, waitFor: o.life.waitFor, retry: o.life.retry, canFetch: o.life.canFetch } : {}),
  });

  if (isHost) {
    const epoch = newEpoch();
    governor = createGovernor({
      repeat: 'all', // the remote mix starts over at its end, until somebody turns that off
      now: roomNow,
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
        sayQueue();
      },
      media: () => getSessionPlayer()?.media() ?? null,
      speedOf: o.speedOf,
      catchy: o.catchy,
      removed: o.life?.removed,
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
          heard.from(from.memberId);
          saidAt.set(from.memberId, roomNow());
          if (m.soon?.length && allows(effectivePowers(hostRules.get().rule, hostRules.get().exceptions[from.memberId]), 'now') && soon.add(m.soon.filter((sid) => rowWithSource(o.rows(), sid)))) g.heartbeat();
          return g.onSt(from.memberId, m);
        }
        if (m.t === 'see') return seen.set(from.memberId, { sids: m.sids.filter((sid) => rowWithSource(o.rows(), sid)).slice(0, SEE_MAX), at: Date.now() }), saySeen();
        if (m.t === 'qg') return void send({ ...(saidQueue ?? waiting), epoch }, from.memberId);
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
        // (Play next while nothing is on starts it: that is "play now")
        const idle = g.timeline().phase === 'idle';
        const adds = m.op === 'nextup' || m.op === 'add';
        const action = idle && m.op === 'nextup' ? 'now' : adds && (m.sids?.length ?? 0) > 1 ? 'many' : actionOfOp(m.op);
        const ok = allows(effectivePowers(r.rule, r.exceptions[from.memberId]), action);
        log('sync: guest request', { op: m.op, ok });
        if (!ok) return void ack({ t: 'ack', v: 1, id: m.id, ok: false, why: 'not-allowed', need: leastPower(action) });
        // (each copy travels by itself: a Next can come after the Pause that was pressed later, and must not start the music again; a Pause from
        // before a Next must not stop the new song)
        const starts = m.op === 'next' || m.op === 'qgo' || m.op === 'qnow' || m.op === 'list';
        const phase = g.timeline().phase;
        const stays = starts && once.newest(from.memberId, m.e, 'play') > m.id && (phase === 'pause' || (phase === 'gate' && g.wants() === 'pause'));
        if (starts) once.note(from.memberId, m.e, m.id, 'play');
        if (LIST_OPS.has(m.op)) {
          const rows = (m.sids ?? []).map((sid) => rowWithSource(o.rows(), sid)).filter((x): x is LibRow => !!x);
          if (!rows.length) return void ack({ t: 'ack', v: 1, id: m.id, ok: false, why: 'nothing' });
          if (adds && r.rule.cap !== null && g.waitingOf(from.memberId) + rows.length > r.rule.cap) return void ack({ t: 'ack', v: 1, id: m.id, ok: false, why: 'cap' });
          // The tapped song itself, not its number: a song taken back meanwhile moved the others up.
          const tapped = m.sids?.[m.index ?? 0];
          const at = tapped ? rows.findIndex((x) => x.src[0]?.sid === tapped) : 0;
          if (at < 0) return void ack({ t: 'ack', v: 1, id: m.id, ok: false, why: 'nothing' });
          if (m.op === 'list') g.setQueue(rows, at, m.on, m);
          else g.enqueue(rows, m.op === 'nextup' ? 'next' : 'end', from.memberId);
        } else if (QUEUE_OPS.has(m.op)) {
          if (!g.editQueue(QUEUE_OP[m.op]!, m.sids ?? [], { after: m.after ?? null, next: m.on === true })) return void ack({ t: 'ack', v: 1, id: m.id, ok: false, why: 'nothing' });
        } else if (m.op === 'shuffle' || m.op === 'repeat' || m.op === 'catchy') {
          if (m.op === 'shuffle' ? m.on === undefined : m.op === 'catchy' ? m.leave === undefined : !m.mode) return void ack({ t: 'ack', v: 1, id: m.id, ok: false, why: 'bad-request' });
          api.setModes(m.op === 'shuffle' ? { shuffle: m.on } : m.op === 'catchy' ? { catchy: m.leave } : { repeat: m.mode });
        } else {
          const meant = m.op === 'seek' || m.op === 'next' || m.op === 'prev' ? m.sids?.[0] : undefined;
          if (meant && sidOf(g.timeline()) !== meant) log('sync: a press for the song before, left out', { op: m.op });
          else g.request(m.op, m.sec);
        }
        if (stays) g.request('pause');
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
          heard.from(from.memberId);
          const was = follower.current();
          const alone = follower.alone();
          if (was && oldEpoch(m.epoch, was.epoch, roomNow() - tlAt)) return void log('sync: a timeline from the host’s earlier page, left out');
          // Another queue than the one held (just joined, or a message was lost): ask for it.
          if (m.qr !== undefined && (m.qr !== waiting.rev || (m.qr > 0 && m.epoch !== waiting.epoch)) && Date.now() - askedQueue > 2000) {
            askedQueue = Date.now();
            send({ t: 'qg', v: 1 }, from.memberId);
          }
          tlAt = roomNow();
          hostSoon = m.soon ?? [];
          follower.apply(m);
          if (was?.sh !== m.sh || was?.rp !== m.rp || was?.ca !== m.ca) setWaiting({ ...waiting }); // (the screens draw shuffle and repeat)
          else if (alone || was?.seq !== m.seq || was?.epoch !== m.epoch) told();
          return;
        }
        if (m.t !== 'ack') return;
        if (!resend.answered(m.id)) return; // (a second copy of an answer: said once already)
        const op = pendingCtl.get(m.id);
        pendingCtl.delete(m.id);
        if (m.ok && (op === 'list' || op === 'qgo' || op === 'qnow')) void api.setMode('remote'); // this guest chose it: it hears it too
        if (m.ok && (op === 'nextup' || op === 'add')) guestNotices.push(op === 'add' ? 'Added to the end of the queue' : 'Plays next for everyone');
        if (m.ok && op === 'qclear') guestNotices.push('Cleared the remote queue');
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
    }, { keepMs: keepFor(op), kind: kindOf(op), lost: () => guestNotices.push(`${o.nameOf(h) || 'The host'} could not be reached. Try it again`) });
    return send(msg, h);
  };
  // The player's controls in session mode: the host's go straight to the governor, a guest's are requests.
  const ask = (op: GovernorOp, sec?: number): void => {
      if (governor) return governor.request(op, sec);
      // (what the session does, not this device's own sound: that may still be loading)
      const on = follower.current()?.phase;
      const a = op === 'toggle' ? ((on ? on === 'play' || on === 'gate' : getSessionPlayer()?.media()?.paused === false) ? 'pause' : 'play') : op;
      if (a === 'play' || a === 'pause') {
        // The host is away: kept until it is back. Its library comes up a little later than its page: asked twice.
        // (its library comes up a little after its page: the resend covers that, resend.ts)
        const later = () => void sendCtl(a);
        if (heldPress.hold(a === 'play', later)) return;
      }
      // (`a`, never "toggle": one that comes late would start what was meant to stop. A jump or a skip names the song it was
      // meant for: late, it must not hit the next one.)
      const meant = a === 'play' || a === 'pause' ? null : sidOf(follower.current());
      sendCtl(a, { ...(sec === undefined ? {} : { sec: Math.max(0, Math.min(sec, 24 * 3600)) }), ...(meant ? { sids: [meant] } : {}) });
  };
  setSessionGovernor({ request: ask });
  if (!isHost) heldPress.onHere(follower.press), offs.push(() => heldPress.onHere(null));

  const api: SessionSync = {
    modes() {
      const tl = governor ? null : follower.current();
      return governor ? governor.modes() : tl?.sh === undefined ? null : { shuffle: tl.sh, repeat: tl.rp ?? 'off', ...(tl.ca === undefined ? {} : { catchy: tl.ca }) };
    },
    setModes(m) {
      if (governor) return (governor.setModes(m), setWaiting({ ...waiting }));
      if (m.shuffle !== undefined) sendCtl('shuffle', { on: m.shuffle });
      if (m.repeat) sendCtl('repeat', { mode: m.repeat });
      if (m.catchy !== undefined) sendCtl('catchy', { leave: m.catchy });
    },
    async play(sids, index = 0, shuffled, how = {}) {
      if (ended) return false;
      if (governor) {
        const rows = sids.map((sid) => rowWithSource(o.rows(), sid)).filter((x): x is LibRow => !!x);
        if (!rows.length) return false;
        const at = rows.findIndex((x) => x.src[0]?.sid === sids[index]);
        if (at < 0) return false;
        await api.setMode('remote');
        governor.setQueue(rows, at, shuffled, how);
        return true;
      }
      return sendCtl('list', { sids: [...sids].slice(0, CTL_SIDS), index: Math.max(0, Math.min(index, CTL_SIDS - 1)), ...(shuffled === undefined ? {} : { on: shuffled }), ...how });
    },
    enqueue(sids, where) {
      if (ended || !sids.length) return false;
      if (governor) {
        const rows = sids.map((sid) => rowWithSource(o.rows(), sid)).filter((x): x is LibRow => !!x);
        if (!rows.length) return false;
        governor.enqueue(rows, where, o.me());
        return true;
      }
      return sendCtl(where === 'next' ? 'nextup' : 'add', { sids: [...sids].slice(0, CTL_SIDS) });
    },
    reconcile: () => void (!ended && governor?.reconcile(o.rows())),
    queue: () => waiting,
    onQueue: (cb) => (queueSubs.add(cb), () => void queueSubs.delete(cb)),
    editQueue(op, sids = [], spot) {
      if (ended) return false;
      if (governor) return ((op === 'go' || op === 'now') && void api.setMode('remote'), governor.editQueue(op, sids, spot));
      if (op === 'move') return !!sids.length && !!spot && sendCtl('qmove', { sids: sids.slice(0, CTL_SIDS), on: spot.next, ...(spot.after ? { after: spot.after } : {}) });
      return sendCtl(`q${op}`, sids.length ? { sids: sids.slice(0, CTL_SIDS) } : {});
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
    line() {
      const tl = governor?.timeline() ?? follower.current();
      if (!tl?.row || tl.phase === 'idle') return null;
      const now = isHost ? roomNow() : (clock()?.now() ?? roomNow());
      const end = tl.row.ms > 0 ? tl.row.ms / 1000 : Infinity;
      return { row: tl.row, playing: tl.phase === 'play' || (tl.phase === 'gate' && governor?.wants() === 'play'), position: Math.max(0, Math.min(end, expectedPos(tl, now))), rate: tl.rate, out: tl.out, at: tl.i };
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
      const next = waiting.next.slice(0, 30).map((r) => r.sid); // (planAhead takes the first 10 that can come)
      const nx = api.nowNext().next, tl = governor?.timeline() ?? follower.current();
      return { next: nx ? [nx, ...next] : next, soon: [...new Set([...soon.list(), ...hostSoon])], seen: seenNow(), from: nx && tl?.ns ? { sid: nx, sec: tl.ns } : null };
    },
    see(sids) {
      if (ended) return;
      const mine = sids.slice(0, SEE_MAX);
      seen.set(o.me(), { sids: mine, at: Date.now() });
      if (isHost) return saySeen();
      const h = hostId();
      if (h && mine.length) send({ t: 'see', v: 1, sids: mine }, h);
    },
    alone() {
      const tl = follower.current();
      if (isHost || !tlAt || roomNow() - tlAt < QUIET_MS || !follower.following() || !tl?.row || knobs.syncShadow === false) return null;
      const m = getSessionPlayer()?.media();
      if (tl.phase === 'pause') return follower.alone() ? { state: 'paused', rest: true, song: 0 } : null;
      if (tl.phase !== 'play') return null;
      const h = follower.stats().held;
      // (in tens, so the line does not count down)
      return { state: m && !m.paused && m.ready ? 'plays' : 'waits', rest: !!h?.toEnd, song: h?.toEnd ? 0 : Math.max(5, Math.floor((h?.ahead ?? 0) / 10) * 10) };
    },
    loading: () => (governor?.timeline() ?? follower.current())?.wt ?? [],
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
      if (queueTimer) clearTimeout(queueTimer);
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
