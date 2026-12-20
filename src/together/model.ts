import type { ResolvedLyrics } from '@/lyrics/sources';
import { LYRIC_TEXT_MAX, LYRICS_MAX_CHARS, type ControlMessage, type LyricsMessage, type NowMessage } from './protocol';
import { actionOfControl, allows, leastPower, type Power } from './powers';

/**
 * M10 Listen together, the pure parts (unit-tested in src/__tests__/together.test.ts): what the session UI shows
 * (`deriveView`), whether a guest's request may run (`controlDecision`), where the guest's progress line stands
 * (`heardPosition`), the measured stream delay (`statsDelay` from the connection's stats; `estimateDelay` from the
 * loudness envelope, the fallback), and the room code to start with (`startCode`). Reading what people paste is the
 * library's `parseRoomInput` (it covers our `#/listen/<code>` links). Nothing here touches the network, the clock or
 * the DOM.
 */

export type Role = 'none' | 'host' | 'guest';

/** A slice of the peer-room snapshot, plus what the session layer remembers. */
export type ViewInput = {
  role: Role;
  status: { kind: string; heard?: number; unreachable?: number; reason?: string; message?: string };
  me: string;
  /** The room's owner right now (the host, until the host leaves on purpose and ownership moves). */
  owner: string | null;
  members: readonly { id: string; name: string }[];
  online: ReadonlySet<string>;
  requests: readonly { memberId: string; name: string }[];
  /** Members with a live DIRECT path (media can only travel over one). */
  direct: ReadonlySet<string>;
  /** Guest: the host it joined (the owner when it got in). */
  hostId: string | null;
  /** Guest: the host has been online at least once in this session. */
  seenHost: boolean;
  /** Guest: the host ended the room on purpose (`leave({ end: true })`: a 'gone' event or `departed` said 'ended'). */
  hostLeft: boolean;
  /** Host: guests that have been online at least once in this session. */
  guestsSeen: ReadonlySet<string>;
};

export type Peer = { id: string; name: string };
export type ViewKind = 'idle' | 'starting' | 'waiting' | 'joining' | 'asking' | 'live' | 'reconnecting' | 'host-left' | 'ended';
export type TogetherView = {
  kind: ViewKind;
  /** live / reconnecting: the other device. */
  peer: Peer | null;
  /** live: a direct path exists (audio can flow). */
  direct: boolean;
  /** Host: people knocking right now. */
  requests: readonly Peer[];
  /** asking: how many people in the room answered the knock so far; unreachable: found but no direct path. */
  heard: number;
  unreachable: number;
  /** ended: why. */
  reason: 'rejected' | 'banned' | 'timeout' | 'kicked' | 'error' | null;
  message: string | null;
};

const base = (kind: ViewKind, extra: Partial<TogetherView> = {}): TogetherView => ({ kind, peer: null, direct: false, requests: [], heard: 0, unreachable: 0, reason: null, message: null, ...extra });
const hostPeer = (s: ViewInput): Peer | null => {
  const id = s.hostId ?? s.owner;
  if (!id) return null;
  return { id, name: s.members.find((m) => m.id === id)?.name ?? 'The host' };
};

/** Host: how one guest is connected. 'off': in the room's list, but not here since this page opened. */
export type GuestLink = 'direct' | 'trying' | 'none' | 'away' | 'off';
export type GuestState = Peer & { online: boolean; link: GuestLink };
export const guestLink = (o: { online: boolean; direct: boolean; seen: boolean; trying: boolean }): GuestLink => (!o.online ? (o.seen ? 'away' : 'off') : o.direct ? 'direct' : o.trying ? 'trying' : 'none');

/**
 * Host with two or more guests (2026-12-20: "for 2 or more guests make it a hover popover, and have the summary in the
 * connection status"): the summary over all of them. null with one guest or none (the line is about that guest then).
 */
export type GuestsSummary = { guests: readonly GuestState[]; direct: number; glyph: 'live' | 'half' | 'drop'; /** "1 without audio, 1 offline"; '' = all well. */ trouble: string };
export function guestsSummary(all: readonly GuestState[]): GuestsSummary | null {
  const guests = all.filter((g) => g.link !== 'off');
  if (guests.length < 2) return null;
  const n = (...ls: GuestLink[]) => guests.filter((g) => ls.includes(g.link)).length;
  const direct = n('direct'), none = n('none', 'trying'), away = n('away');
  const trouble = [none && `${none} without audio`, away && `${away} offline`].filter(Boolean).join(', ');
  return { guests, direct, glyph: !trouble ? 'live' : none || direct ? 'half' : 'drop', trouble };
}

export function deriveView(s: ViewInput): TogetherView {
  const requests = s.requests.map((r) => ({ id: r.memberId, name: r.name }));
  const k = s.status.kind;
  if (s.role === 'none' || k === 'idle') return base('idle');
  if (k === 'error') return base('ended', { reason: 'error', message: s.status.message ?? null });
  if (k === 'kicked') return base('ended', { reason: 'kicked' });
  // The owner ended the room (`leave({ end: true })`): for the guest that is the host ending the session.
  if (k === 'ended') return s.role === 'guest' ? base('host-left', { peer: hostPeer(s) }) : base('idle');
  if (k === 'rejected') {
    const r = s.status.reason;
    return base('ended', { reason: r === 'banned' || r === 'timeout' ? r : 'rejected' });
  }
  if (s.role === 'host') {
    if (k === 'connecting' || k === 'waiting') return base('starting', { requests });
    const guests = s.members.filter((m) => m.id !== s.me);
    // With several guests the one in trouble is the one to name and to reconnect to; `guestsSummary` speaks for them all.
    const here = guests.filter((g) => s.online.has(g.id));
    const on = here.find((g) => !s.direct.has(g.id)) ?? here[0];
    if (on) return base('live', { peer: { id: on.id, name: on.name }, direct: s.direct.has(on.id), requests });
    const dropped = guests.find((g) => s.guestsSeen.has(g.id));
    if (dropped) return base('reconnecting', { peer: { id: dropped.id, name: dropped.name }, requests });
    return base('waiting', { requests });
  }
  // guest
  if (k === 'connecting') return base('joining');
  if (k === 'waiting') return (s.status.heard ?? 0) > 0 ? base('asking', { heard: s.status.heard ?? 0, unreachable: s.status.unreachable ?? 0 }) : base('joining', { unreachable: s.status.unreachable ?? 0 });
  const hostId = s.hostId ?? s.owner;
  const host = s.members.find((m) => m.id === hostId) ?? null;
  const hostName = host?.name ?? 'The host';
  // The host leaving on purpose hands the room to the next in line: me. Either sign means the host is gone.
  if (s.hostLeft || (hostId !== null && s.owner === s.me && hostId !== s.me)) return base('host-left', { peer: hostId ? { id: hostId, name: hostName } : null });
  if (hostId && s.online.has(hostId)) return base('live', { peer: { id: hostId, name: hostName }, direct: s.direct.has(hostId) });
  return s.seenHost ? base('reconnecting', { peer: hostId ? { id: hostId, name: hostName } : null }) : base('joining');
}

/* ---------------- control permission ---------------- */

/** `powers` (M12 WP5): this guest's powers (session rule + its exception); when given it decides instead of the old
 *  all-or-nothing `allowControl` switch: play / pause / toggle / seek need P1, next / previous P2. */
export type ControlContext = { allowControl: boolean; from: string; host: string; members: readonly string[]; hasTrack: boolean; powers?: ReadonlySet<Power> };
export type ControlDecision = { ok: true } | { ok: false; reason: 'not-allowed' | 'nothing-loaded' | 'bad-request'; need?: Power };

/** May this request from a guest run on the host's player? Only admitted guests, only with the power (or, without
 *  `powers`, only while the host allows control). A refusal names the least power that would allow it (D3). */
export function controlDecision(msg: ControlMessage, ctx: ControlContext): ControlDecision {
  if (ctx.from === ctx.host || !ctx.members.includes(ctx.from)) return { ok: false, reason: 'not-allowed' };
  if (ctx.powers) {
    const a = actionOfControl(msg.action);
    if (!allows(ctx.powers, a)) return { ok: false, reason: 'not-allowed', need: leastPower(a) };
  } else if (!ctx.allowControl) return { ok: false, reason: 'not-allowed' };
  if (msg.action === 'seek' && (msg.sec === undefined || !Number.isFinite(msg.sec))) return { ok: false, reason: 'bad-request' };
  if ((msg.action === 'shuffle' && msg.on === undefined) || (msg.action === 'repeat' && msg.mode === undefined)) return { ok: false, reason: 'bad-request' };
  if (!ctx.hasTrack && msg.action !== 'next') return { ok: false, reason: 'nothing-loaded' };
  return { ok: true };
}

/* ---------------- progress on the guest ---------------- */

/**
 * Where the guest's progress line should stand: the host's position, moved on by host time, minus the stream delay
 * (the guest HEARS the host's audio that much later). `hostNow` is the host's clock now (the synced clock).
 */
export function heardPosition(n: Pick<NowMessage, 'playing' | 'position' | 'at' | 'rate' | 'track'>, hostNow: number, delayMs: number): number {
  const dur = n.track?.durationSec ?? 0;
  const p = n.playing ? n.position + ((hostNow - delayMs - n.at) / 1000) * n.rate : n.position;
  return Math.max(0, dur > 0 ? Math.min(p, dur) : p);
}

/* ---------------- measured stream delay ---------------- */

export type EnvFrame = { t0: number; step: number; v: readonly number[] };
export type LevelSample = { t: number; v: number };
export type DelayEstimate = { delayMs: number; corr: number; points: number };

/** Linear resample of uneven samples onto a fixed step (the host sends its envelope this way). */
export function resample(samples: readonly LevelSample[], step: number): EnvFrame | null {
  if (samples.length < 2) return null;
  const t0 = Math.ceil(samples[0].t / step) * step;
  const end = samples[samples.length - 1].t;
  const v: number[] = [];
  let j = 0;
  for (let t = t0; t <= end; t += step) {
    while (j < samples.length - 2 && samples[j + 1].t < t) j++;
    const a = samples[j], b = samples[j + 1];
    const w = b.t === a.t ? 0 : Math.min(1, Math.max(0, (t - a.t) / (b.t - a.t)));
    v.push(a.v + (b.v - a.v) * w);
  }
  return { t0, step, v };
}

/**
 * The real stream delay, measured: the loudness envelope the host SENT (in host time) against the envelope the guest
 * RECEIVED (in guest time), joined through the synced clock (`toLocal`: host time -> guest time). The lag with the best
 * correlation is how long the audio took from the host's sound chain to the guest's ears' input. null when the music
 * is too quiet or flat to tell, or nothing matches well (`minCorr`).
 */
export function estimateDelay(host: readonly EnvFrame[], guest: readonly LevelSample[], toLocal: (hostTime: number) => number, opts: { maxLag?: number; lagStep?: number; minCorr?: number } = {}): DelayEstimate | null {
  const { maxLag = 1500, lagStep = 5, minCorr = 0.5 } = opts;
  if (guest.length < 8) return null;
  const pts: { t: number; v: number }[] = [];
  for (const f of host) f.v.forEach((v, i) => pts.push({ t: toLocal(f.t0 + i * f.step), v }));
  pts.sort((a, b) => a.t - b.t);
  const g0 = guest[0].t, g1 = guest[guest.length - 1].t;
  const usable = pts.filter((p) => p.t >= g0 && p.t + maxLag <= g1);
  if (usable.length < 40) return null;
  const hv = usable.map((p) => p.v);
  const hMean = hv.reduce((s, x) => s + x, 0) / hv.length;
  const hDev = hv.map((x) => x - hMean);
  const hNorm = Math.sqrt(hDev.reduce((s, x) => s + x * x, 0));
  if (hNorm / Math.sqrt(hv.length) < 1.5) return null; // flat (silence or a held drone): nothing to line up
  let best: DelayEstimate | null = null;
  const gv = new Array<number>(usable.length);
  for (let lag = 0; lag <= maxLag; lag += lagStep) {
    let j = 0;
    for (let i = 0; i < usable.length; i++) {
      const t = usable[i].t + lag;
      while (j < guest.length - 2 && guest[j + 1].t < t) j++;
      const a = guest[j], b = guest[j + 1];
      const w = b.t === a.t ? 0 : Math.min(1, Math.max(0, (t - a.t) / (b.t - a.t)));
      gv[i] = a.v + (b.v - a.v) * w;
    }
    const gMean = gv.reduce((s, x) => s + x, 0) / gv.length;
    let num = 0, gss = 0;
    for (let i = 0; i < gv.length; i++) {
      const d = gv[i] - gMean;
      num += hDev[i] * d;
      gss += d * d;
    }
    const corr = gss > 0 ? num / (hNorm * Math.sqrt(gss)) : 0;
    if (!best || corr > best.corr) best = { delayMs: lag, corr, points: usable.length };
  }
  return best && best.corr >= minCorr ? best : null;
}

/** The connection's audio stats (the library's `streamStats`, receive side), the fields used here. */
export type AudioStats = { jitterBufferDelay: number | null; jitterBufferEmittedCount: number | null; jitterBufferMs: number | null; roundTripTime: number | null; jitterBufferMsRecent?: number | null };
export type StatsDelay = { delayMs: number; jitterMs: number; netMs: number };

/**
 * The stream delay from the connection's own stats, no test signal needed (quiet songs too): one way through the
 * network (half the round trip) plus the time audio waits in the jitter buffer. The jitter buffer figure is the RUNNING
 * one, from the counters' change since `prev` (the browser's own average is over the whole call, so it lags a change);
 * the whole-call average when there is no previous sample or nothing new left the buffer. null when a field is missing.
 * Leaves out the audio device's own output latency.
 */
export function statsDelay(cur: AudioStats, prev: AudioStats | null): StatsDelay | null {
  if (cur.roundTripTime === null) return null;
  let jitter = cur.jitterBufferMs;
  // easy-peer-room #8: the library's own windowed figure when asked with `since`; the app's differencing is the fallback.
  if (cur.jitterBufferMsRecent != null) jitter = cur.jitterBufferMsRecent;
  else if (prev && cur.jitterBufferDelay !== null && cur.jitterBufferEmittedCount !== null && prev.jitterBufferDelay !== null && prev.jitterBufferEmittedCount !== null) {
    const n = cur.jitterBufferEmittedCount - prev.jitterBufferEmittedCount;
    if (n > 0) jitter = ((cur.jitterBufferDelay - prev.jitterBufferDelay) / n) * 1000;
  }
  if (jitter === null || !Number.isFinite(jitter) || jitter < 0) return null;
  const netMs = (cur.roundTripTime * 1000) / 2;
  return { delayMs: jitter + netMs, jitterMs: jitter, netMs };
}

export const median = (xs: readonly number[]): number | null => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

/* ---------------- lyrics ---------------- */

/**
 * The host's lyrics for one song as a `jb.lyrics` message, sent ONCE per song: timed lines (centisecond times, the text
 * cut at 160 characters, no word timings) or the plain words. Kept under `LYRICS_MAX_CHARS` as JSON: a song too long
 * for that is cut at the end (a message that big would not pass the relays). Repeated pauses collapse into one.
 */
export function shareLyrics(id: string, r: ResolvedLyrics, maxChars = LYRICS_MAX_CHARS): LyricsMessage {
  const base = { id: id.slice(0, 200), lines: [] as LyricsMessage['lines'] };
  // The envelope ({"id":…,"kind":…,"lines":[],"auto":true}) plus a margin; the rest is the budget for the words.
  let budget = maxChars - JSON.stringify(base).length - 60;
  if (r.kind === 'none' || r.kind === 'instrumental') return { ...base, kind: r.kind };
  if (r.kind === 'plain') {
    let plain = r.text.slice(0, Math.max(0, budget));
    while (plain && JSON.stringify(plain).length > budget) plain = plain.slice(0, Math.floor(plain.length * 0.95)); // escapes grow it
    return { ...base, kind: 'plain', plain };
  }
  const lines: LyricsMessage['lines'] = [];
  for (const l of r.lines) {
    const line = { t: Math.round(Math.max(0, l.t) * 100) / 100, text: l.text.slice(0, LYRIC_TEXT_MAX) };
    if (!line.text && lines.length && !lines[lines.length - 1].text) continue;
    const cost = JSON.stringify(line).length + 1;
    if (cost > budget) break;
    budget -= cost;
    lines.push(line);
  }
  return { ...base, kind: 'synced', lines, ...(r.auto ? { auto: true } : {}) };
}

/** The sung line at `sec` (the last line that started; -1 before the first) and the next line with words. */
export function lyricAt(lines: readonly { t: number; text: string }[], sec: number): { i: number; next: number } {
  let lo = 0;
  let hi = lines.length - 1;
  let i = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (lines[mid].t <= sec) (i = mid), (lo = mid + 1);
    else hi = mid - 1;
  }
  let next = i + 1;
  while (next < lines.length && !lines[next].text) next++;
  return { i, next: next < lines.length ? next : -1 };
}

/* ---------------- codes and links ---------------- */

/** The library's readable kind, `adjective-noun-NNNN` (anything else it accepts is a long code). */
const SHORT = /^[a-z]+-[a-z]+-\d{4}$/;
export const codeKind = (code: string): 'short' | 'long' => (SHORT.test(code) ? 'short' : 'long');

/**
 * The code to start a room with (feedback on m10r1-c, 2026-12-13: "keep readable name rooms default"): nothing, so the
 * library makes its short readable code; a long random one only when asked for (more private on public relays).
 */
export const startCode = (long: boolean, makeLong: () => string = () => crypto.randomUUID()): string | undefined => (long ? makeLong() : undefined);

/** The invite link: this app's page + `#/listen/<code>` (a hash route, so GitHub Pages serves it). */
export const inviteLinkFor = (code: string, page: string) => `${page}#/listen/${encodeURIComponent(code)}`;

/** Host names of the relays, for the privacy line. */
export const relayHosts = (urls: readonly string[]) =>
  urls.map((u) => {
    try {
      return new URL(u).host;
    } catch {
      return u;
    }
  });

/* ---------------- people ---------------- */

/** Avatar discs: no green; every pair measured >= 7:1 (test). Picked by the member id, so both devices agree. */
export const AVATAR_INKS: readonly { bg: string; fg: string }[] = [
  { bg: '#e9c46a', fg: '#0b0a08' },
  { bg: '#f4f1e8', fg: '#0b0a08' },
  { bg: '#2a1d63', fg: '#f4f1e8' },
  { bg: '#5a1020', fg: '#f4f1e8' },
  { bg: '#1a1450', fg: '#f4e2a6' },
  { bg: '#c9b6e4', fg: '#0b0a08' },
];
export function avatarInk(id: string): { bg: string; fg: string } {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 16777619);
  return AVATAR_INKS[(h >>> 0) % AVATAR_INKS.length];
}
export const initialOf = (name: string) => (name.trim().match(/[\p{L}\p{N}]/u)?.[0] ?? '?').toUpperCase();

/** WCAG contrast of two #rrggbb colours. */
export function contrastRatio(a: string, b: string): number {
  const L = (h: string) => {
    const c = [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  };
  const x = L(a), y = L(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

/** "0:42" */
export const clockText = (sec: number) => {
  const s = Math.max(0, Math.floor(sec));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};
