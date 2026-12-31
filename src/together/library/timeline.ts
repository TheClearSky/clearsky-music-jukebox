import { z } from 'zod';
import type { OnceDump } from '../once';
import { CATCHY, REPEATS, type Modes } from '../protocol';
import { LibRowSchema, sidStr, type LibRow } from './protocol';

/**
 * M13 WP-E, the sync engine's pure core (session-library flag only; loaded with the library). No DOM, no clock, no
 * network: the tests drive every function with made-up numbers.
 *
 *   host (the timeline's author)                         every device (the host's own player too)
 *   ───────────────────────────                          ───────────────────────────────────────
 *   phase gate {row, pos}      ── jb.lib.t ──────────>   load the song, seek to pos, paused; report `st ready`
 *   ReadyGate: all ready, or 8 s (Q5 A)                  (a device still buffering after 8 s catches up later)
 *   phase play {pos, at = hostNow + lead, rate}  ────>   start at `at` on the host's clock (clock().scheduleAt)
 *   heartbeat: the same message every 1 s        ────>   drift controller every 250 ms: nudge / hard seek
 *   phase pause {pos, at}                        ────>   pause at `at`, then sit exactly on pos
 *   phase idle (queue ended / host left session) ────>   pause; the owner's sound ends (WP-D open item 3)
 *   <──── st {seq, state, rtt, drift} every 2 s + on change; ctl {op} = a guest's request (its powers decide)
 *
 * The timeline is VIRTUAL: `expected(hostNow) = pos + (hostNow - at) / 1000 * rate` while playing. Every device, the
 * host included, keeps its element on it (plus its own output latency), so the host's own element is corrected like
 * any other. `rate` = the song OWNER's speed (Q1/Q3: every device plays the owner's sound, so the same speed).
 */
export const SYNC_CHANNEL = 'jb.lib.t';
export const SYNC_MAX_CHARS = 24_000;
const fits = <T,>(m: T) => JSON.stringify(m).length <= SYNC_MAX_CHARS;

/** A title or an artist in a remote queue row (longer ones are cut). */
export const QROW_CHARS = 90;
export const PHASES = ['idle', 'gate', 'play', 'pause'] as const;
export type Phase = (typeof PHASES)[number];
export const FOLLOW_STATES = ['off', 'idle', 'loading', 'ready', 'waiting', 'playing', 'buffering', 'paused', 'unplayable'] as const;
export type FollowState = (typeof FOLLOW_STATES)[number];
export const CTL_OPS = ['play', 'pause', 'toggle', 'seek', 'next', 'prev', 'list', 'nextup', 'add', 'qnow', 'qnext', 'qout', 'qclear', 'qmove', 'qgo', 'shuffle', 'repeat', 'catchy'] as const;
export type CtlOp = (typeof CTL_OPS)[number];
/** The ops that carry songs (`sids`): play this list now / play these next / put these at the end. */
export const LIST_OPS: ReadonlySet<CtlOp> = new Set(['list', 'nextup', 'add']);
/** Changes to the remote queue (`sids` = which songs): play it now / next / take them out; empty it; move them to behind
 *  `after` (absent: to the very front), `on` = into "Play next"; the pointer goes to it and the order stays (`qgo`). */
export const QUEUE_OPS: ReadonlySet<CtlOp> = new Set(['qnow', 'qnext', 'qout', 'qclear', 'qmove', 'qgo']);
export type QueueEdit = 'now' | 'next' | 'out' | 'clear' | 'move' | 'go';


const seqN = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const reqId = z.number().int().min(0).max(0x7fffffff);
const epochStr = z.string().regex(/^[A-Za-z0-9_-]{4,40}$/);
const sec = z.number().min(0).max(24 * 3600);

/** host -> everyone: the authoritative timeline (on every change, and repeated every 1 s with the same seq). */
const Tl = z.object({
  t: z.literal('tl'),
  v: z.literal(1),
  /** The host's attach (a host reload starts a new one: followers then take any seq). */
  epoch: epochStr,
  /** Increases with every change; a heartbeat repeats the current one (a lost message heals within 1 s, P9). */
  seq: seqN,
  phase: z.enum(PHASES),
  /** The song (its session-library row with the ONE source every device plays), null when idle. */
  row: LibRowSchema.nullable(),
  /** WP-G: the source in `row` is gone, its bytes come from this other owner's copy (same hash, same block list): every
   *  device keeps what it holds and fetches the rest there. */
  via: z.object({ sid: sidStr, owner: z.string().min(1).max(64) }).optional(),
  /** Song seconds at host time `at`. */
  pos: sec,
  /** The host's clock (ms): when `pos` is (or was) heard. In phase play/pause, a scheduled time. */
  at: z.number(),
  /** Song seconds per second: the song owner's speed. */
  rate: z.number().min(0.25).max(4),
  /** Where in the host's session queue (for the UI later). */
  i: z.number().int().min(0).max(100_000),
  n: z.number().int().min(0).max(100_000),
  /** The host's own list goes on after these songs (they were queued behind it). */
  back: z.boolean().optional(),
  /** The session song that comes next, when one waits. */
  nx: sidStr.optional(),
  /** Shuffle and repeat of the list that plays (the remote mix's; the host's own when that goes on afterwards). */
  sh: z.boolean().optional(),
  rp: z.enum(REPEATS).optional(),
  /** Catchy mode of the remote mix. While it is on: `out` = the second of this song at which it gives way, `ns` = the
   *  second at which the next one will start (every device fetches it up to there). */
  ca: z.literal(CATCHY).optional(),
  out: sec.optional(),
  ns: sec.optional(),
  /** The remote queue's revision: a member that holds another one asks for it (`qg`). */
  qr: z.number().int().min(0).optional(),
  /** Songs somebody in the room is about to play: every device fetches their start (ahead.ts). */
  soon: z.array(sidStr).max(3).optional(),
  /** Devices that still wait for bytes of this song (the screens say who). */
  wt: z.array(z.string().min(1).max(64)).max(8).optional(),
});
/** Songs on a member's screen, at rest (member -> host), and everybody's (host -> all): their start is fetched (ahead.ts). */
export const SEE_MAX = 8;
export const SEE_ALL = 12;
const See = z.object({ t: z.literal('see'), v: z.literal(1), sids: z.array(sidStr).max(SEE_ALL) });
/** One song that waits in the remote queue: enough to draw its row without the library page it is on. */
const QRow = z.object({ sid: sidStr, ti: z.string().max(QROW_CHARS), ar: z.string().max(QROW_CHARS), ms: z.number().min(0), ow: z.string().min(1).max(64), /** Who queued it (its effects play). */ by: z.string().min(1).max(64).optional(), /** Queued by hand (absent: a song of the list that plays). */ h: z.literal(true).optional() });
export type QRow = z.infer<typeof QRow>;
/** Songs one request can name (about 10 000 characters: it fits one message). */
export const CTL_SIDS = 500;
/** Songs of the next round that are told ahead. */
export const ROUND_MAX = 20;
/** Songs of the remote queue one message can name. */
export const ORD_MAX = 1000;
/** host -> everyone: the whole remote queue, and the rows of the songs that wait (2026-12-20, the Queue card's Remote side): after the playing one / behind the
 *  host's own song / behind its whole list. `more` = songs that did not fit. */
const Ql = z.object({ t: z.literal('ql'), v: z.literal(1), epoch: epochStr, rev: z.number().int().min(0), /** Every song of the queue in order, and which one is the current one (-1: none yet). */ ord: z.array(sidStr).max(ORD_MAX), i: z.number().int().min(-1).max(100_000), next: z.array(QRow).max(200), more: z.number().int().min(0), /** Repeat all: the first songs of the round after this one. */ rd: z.array(sidStr).max(ROUND_MAX).optional(), /** How many wait in Play next (also the ones without a row). */ nx: z.number().int().min(0).max(ORD_MAX).optional() });
export type QueueMsg = z.infer<typeof Ql>;
const Qg = z.object({ t: z.literal('qg'), v: z.literal(1) });
/** The queue cut to what one message holds. */
export function queueMsg(epoch: string, rev: number, v: { ord: string[]; i: number; next: QRow[]; rd?: string[]; nx?: number }): QueueMsg {
  const out: QueueMsg = { t: 'ql', v: 1, epoch, rev, ord: v.ord.slice(0, ORD_MAX), i: v.i, next: [], more: 0, ...(v.nx ? { nx: Math.min(v.nx, ORD_MAX) } : {}), ...(v.rd?.length ? { rd: v.rd.slice(0, ROUND_MAX) } : {}) };
  let used = JSON.stringify(out).length + 10;
  for (const r of v.next) {
    used += JSON.stringify(r).length + 1;
    if (used > SYNC_MAX_CHARS || out.next.length >= 200) out.more++;
    else out.next.push(r);
  }
  return out;
}
/** member -> host: how this device follows (the ready gate reads `ready`; the rest is for the log and WP-H). */
const St = z.object({
  t: z.literal('st'),
  v: z.literal(1),
  epoch: epochStr,
  seq: seqN,
  state: z.enum(FOLLOW_STATES),
  /** This device's clock round trip to the host (ms), for the host's lead. */
  rtt: z.number().min(0).max(60_000).nullable(),
  /** Its element minus the timeline (ms), while playing. */
  drift: z.number().min(-3_600_000).max(3_600_000).nullable(),
  /** WP-G: song seconds this device can still play with the bytes it holds, and whether that reaches the song's end (the
   *  host needs them when the owner is gone). */
  ahead: z.number().min(0).max(24 * 3600).optional(),
  toEnd: z.boolean().optional(),
  /** Songs this device's user is about to play. */
  soon: z.array(sidStr).max(3).optional(),
});
/** member -> host: a playback request (the host's powers decide: P1 play/pause/seek, P2 next/prev, P5 play now). */
const Ctl = z.object({
  t: z.literal('ctl'),
  v: z.literal(1),
  id: reqId,
  /** This guest page's id: the host counts each (page, id) once (../once.ts; an older app sends none). */
  e: z.string().regex(/^[a-z0-9]{4,16}$/).optional(),
  op: z.enum(CTL_OPS),
  sec: sec.optional(),
  sids: z.array(sidStr).max(CTL_SIDS).optional(),
  index: z.number().int().min(0).max(CTL_SIDS).optional(),
  /** shuffle: on or off. list: these come already shuffled (true) or are to play in this order (false). qmove: into
   *  "Play next" (true) or into the list (false). */
  on: z.boolean().optional(),
  /** qmove: the waiting song they go behind. */
  after: sidStr.optional(),
  /** list: when the playing song is one of these it plays on. */
  keep: z.boolean().optional(),
  /** list: these are the whole queue, also when it has them already. */
  fresh: z.boolean().optional(),
  /** repeat: which. */
  mode: z.enum(REPEATS).optional(),
  /** catchy: when a song gives way, or off. */
  leave: z.literal(CATCHY).optional(),
});
/** host -> member: the answer to a ctl. */
const Ack = z.object({ t: z.literal('ack'), v: z.literal(1), id: reqId, ok: z.boolean(), need: z.string().regex(/^P\d{1,2}$/).optional(), why: z.enum(['not-allowed', 'nothing', 'bad-request', 'cap']).optional() });
export const SyncMsgSchema = z.discriminatedUnion('t', [Tl, St, Ctl, Ack, Ql, Qg, See]).refine(fits, 'sync message too large');
export const TimelineSchema = Tl;
export type SyncMsg = z.infer<typeof SyncMsgSchema>;
export type Timeline = z.infer<typeof Tl>;
/** WP-G: what a host reload brings back: the session queue and the timeline. */
export type GovernorDump = { /** The guest requests applied lately (../once.ts). */ seen?: OnceDump; queue: LibRow[]; index: number; /** The draw of the next round. */ seed?: number; tl: Timeline; intent: 'play' | 'pause'; /** Songs that wait behind the host's own list. */ wait?: { next: LibRow[]; end: LibRow[] }; /** Who queued which song (sid -> member). */ by?: Record<string, string>; /** Shuffle, repeat, and each queue song's place in the list (null: queued by hand). */ modes?: Modes; places?: (number | null)[]; /** Which of those wait in Play next. */ nexts?: number[] };
export type StMsg = z.infer<typeof St>;
export type CtlMsg = z.infer<typeof Ctl>;

/* ---------------- maths ---------------- */

/** WT R12: schedule a start / seek / resume / pause this far ahead: max(300 ms, 2 x the worst round trip). */
export const LEAD_MIN_MS = 300;
export const LEAD_MAX_MS = 3000;
export function leadMs(rtts: readonly (number | null | undefined)[], min = LEAD_MIN_MS): number {
  const worst = Math.max(0, ...rtts.filter((r): r is number => typeof r === 'number' && Number.isFinite(r) && r >= 0));
  return Math.round(Math.min(LEAD_MAX_MS, Math.max(min, worst + 100)));
}

/** Where the timeline is at host time `hostNow` (ms), in song seconds. */
export function expectedPos(tl: Pick<Timeline, 'phase' | 'pos' | 'at' | 'rate'>, hostNow: number): number {
  if (tl.phase !== 'play') return tl.pos;
  return Math.max(0, tl.pos + ((hostNow - tl.at) / 1000) * tl.rate);
}

/** This device's output delay (s): what the context reports (outputLatency + baseLatency, 0 headless) + a manual
 *  correction in ms (WP-H draws the slider; Bluetooth often under-reports, EDGE-CASES P7). Clamped to 0-1 s. */
export function latencySec(reported: number | null | undefined, manualMs: number | null | undefined): number {
  const r = typeof reported === 'number' && Number.isFinite(reported) && reported > 0 ? reported : 0;
  const m = typeof manualMs === 'number' && Number.isFinite(manualMs) ? manualMs / 1000 : 0;
  return Math.min(1, Math.max(0, r + m));
}

/* ---------------- the drift controller (watch-together's driftController.ts, ported) ---------------- */
/**
 * WT R12's shape: ignore small drift (<= 0.05 s; once nudging, keep going until <= 0.02 s: hysteresis), nudge
 * proportionally (drift / 4) up to the cap below the seek threshold, hard seek above it (plus the measured seek lead), then no second
 * seek for 2 s. Differences from WT:
 *  - the dead band is half of WT's 0.10 / 0.04 s: reacting only at 0.10 s let a guest be HEARD 134 ms off in the e2e
 *    (detection delay + output offsets come on top); knob `syncInSync: 0.1` is WT's value;
 *  - the answer is a FACTOR for rate.ts (`setNudge`), never a playbackRate: rate.ts composes owner speed x nudge in
 *    one place (the only writer of playbackRate);
 *  - the cap depends on the pitch mode (measured, MEASUREMENTS §3.4): with pitch kept Chrome time-stretches, and
 *    ignores rates within +-0.1 %, so the WT nudges (>= 1 %) are right; with pitch following speed (Slowed, Nightcore)
 *    a nudge is a pitch bend (1 % = 17 cents), so it is capped lower (default 1 %, knob `syncNudgeMaxPitchFree`);
 *  - the target includes this device's output latency (`offsetSec`: play that much earlier).
 */
export type DriftTuning = {
  inSync: number;
  settle: number;
  seekAbove: number;
  nudgeDivisor: number;
  maxNudge: number;
  seekCooldownMs: number;
};
export const TUNING_KEEP_PITCH: DriftTuning = { inSync: 0.05, settle: 0.02, seekAbove: 1.0, nudgeDivisor: 4, maxNudge: 0.05, seekCooldownMs: 2000 };
export const TUNING_PITCH_FREE: DriftTuning = { ...TUNING_KEEP_PITCH, maxNudge: 0.01 };
export function tuningFor(keepPitch: boolean, k: { syncNudgeMaxPitchFree?: unknown; syncSeekAbove?: unknown; syncInSync?: unknown } = {}): DriftTuning {
  const num = (x: unknown, lo: number, hi: number) => (typeof x === 'number' && Number.isFinite(x) && x >= lo && x <= hi ? x : null);
  const base = keepPitch ? TUNING_KEEP_PITCH : { ...TUNING_PITCH_FREE, maxNudge: num(k.syncNudgeMaxPitchFree, 0.001, 0.05) ?? TUNING_PITCH_FREE.maxNudge };
  const inSync = num(k.syncInSync, 0.02, 1) ?? base.inSync;
  return { ...base, inSync, settle: (inSync * 2) / 5, seekAbove: num(k.syncSeekAbove, 0.2, 10) ?? base.seekAbove };
}

/** Within this of the end counts as "at the end" (s): an element that ended early waits silently (P13). */
export const END_MARGIN_S = 0.25;

export type Correction =
  | { kind: 'none'; drift: number; factor: 1 }
  | { kind: 'nudge'; drift: number; factor: number }
  | { kind: 'seek'; drift: number; to: number; factor: 1 }
  | { kind: 'pause'; to: number }
  | { kind: 'play'; to: number };

export function decide(input: {
  tl: Pick<Timeline, 'phase' | 'pos' | 'at' | 'rate'>;
  hostNow: number;
  /** The element: position (s) and whether it plays. */
  position: number;
  playing: boolean;
  duration?: number;
  /** Currently nudging (hysteresis). */
  nudging?: boolean;
  /** Local ms of the last seek this controller made, and now. */
  lastSeekAt?: number;
  localNow?: number;
  /** Output latency of this device (s of wall time). */
  offsetSec?: number;
  /** Added to a seek target: how long a seek takes to land here (s, measured). */
  seekLead?: number;
  tuning?: DriftTuning;
}): Correction {
  const tune = input.tuning ?? TUNING_KEEP_PITCH;
  const duration = input.duration && input.duration > 0 ? input.duration : Infinity;
  const clamp = (t: number) => Math.min(Math.max(t, 0), duration);
  const rate = input.tl.rate;
  const expected = clamp(expectedPos(input.tl, input.hostNow) + (input.offsetSec ?? 0) * rate);
  const lead = (input.seekLead ?? 0) * rate;
  if (input.tl.phase !== 'play') {
    if (input.playing || Math.abs(input.position - expected) > 0.05) return { kind: 'pause', to: expected };
    return { kind: 'none', drift: input.position - expected, factor: 1 };
  }
  if (!input.playing) {
    const to = clamp(expected + lead);
    // An element that already reached its end (decoders disagree on the length by a few tenths): stay there (WT SYNC-8).
    if (to >= duration - END_MARGIN_S) {
      if (input.position >= duration - END_MARGIN_S) return { kind: 'none', drift: input.position - expected, factor: 1 };
      return { kind: 'pause', to: duration };
    }
    return { kind: 'play', to };
  }
  const drift = input.position - expected; // negative = behind
  const mag = Math.abs(drift);
  const cooling = input.lastSeekAt !== undefined && input.localNow !== undefined && input.localNow - input.lastSeekAt < tune.seekCooldownMs;
  if (mag > tune.seekAbove && !cooling) return { kind: 'seek', drift, to: clamp(expected + lead), factor: 1 };
  if (mag > (input.nudging ? tune.settle : tune.inSync)) {
    const n = Math.max(-tune.maxNudge, Math.min(tune.maxNudge, drift / tune.nudgeDivisor));
    return { kind: 'nudge', drift, factor: 1 - n };
  }
  return { kind: 'none', drift, factor: 1 };
}

/**
 * How long a seek takes to land on this device (s): starts at `initial` (MEASUREMENTS §3.5: a scheduled seek landed
 * ~20-30 ms late on loopback), then learns from the drift measured once the element plays again after a seek (a
 * device on a slow link waits for a block, so its seeks land later; the next catch-up aims further ahead).
 */
export class SeekLead {
  value: number;
  constructor(
    initial = 0.03,
    private readonly gain = 0.6,
    private readonly max = 3,
  ) {
    this.value = initial;
  }
  /** `driftAfter` (s): element minus target, measured when the seek has settled (negative = landed behind). */
  observe(driftAfter: number) {
    if (!Number.isFinite(driftAfter)) return;
    this.value = Math.min(this.max, Math.max(0, this.value - driftAfter * this.gain));
  }
}

/* ---------------- the ready gate (Q5 A, WT R13) ---------------- */
/**
 * At play / seek / resume the host waits for every following device to say "ready" (the song loaded at the position
 * with data to play), at most `timeoutMs` (8 s); then it schedules the start anyway and a device still buffering
 * catches up. Never used mid-song: a device that stalls while the song plays never pauses the room.
 */
export const GATE_MS = 8000;
export class ReadyGate {
  private readonly wait: Set<string>;
  readonly startedAt: number;
  constructor(
    readonly seq: number,
    members: Iterable<string>,
    now: number,
    readonly timeoutMs = GATE_MS,
  ) {
    this.wait = new Set(members);
    this.startedAt = now;
  }
  /** A device is ready for `seq` (an answer for an older gate is ignored). Returns whether everyone is now ready. */
  ready(member: string, seq: number): boolean {
    if (seq === this.seq) this.wait.delete(member);
    return this.wait.size === 0;
  }
  /** A device left, stopped following or cannot play the song: nobody waits for it. */
  drop(member: string): boolean {
    this.wait.delete(member);
    return this.wait.size === 0;
  }
  waiting(): string[] {
    return [...this.wait];
  }
  /** 'all' = everyone ready, 'timeout' = the wait is over, null = keep waiting. */
  status(now: number): 'all' | 'timeout' | null {
    if (this.wait.size === 0) return 'all';
    return now - this.startedAt >= this.timeoutMs ? 'timeout' : null;
  }
}
