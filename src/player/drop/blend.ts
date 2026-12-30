import type { Track } from '@/library/model';
import type { RateOwner } from '../rate';
import { crossingInto, fadeIn, fadeOut, laterBar, leaveAt, match, ROLL, startOf, trimFor, type Leave, type SongMap } from './plan';

/**
 * Drop mode, the crossing itself. The player's own element stays the truth until the middle of a crossing; a second
 * one ("the next deck") is only ever this file's:
 *
 *   ~12 s before   open   the next song's file goes into the second element
 *   ~4 s before    roll   it plays unheard; its place is measured against ours and its speed nudged until the bars agree
 *   the bar line   cross  4 bars (8 s at most): the old song loses its bass, then all but its top, and fades; the new one is
 *                         whole from its first sound and as loud as the old one. The player changes hands in the middle
 *   after          glide  the new song eases back to its own tempo over 4 bars; the old element is emptied and waits
 *
 * A pause, a seek, another song, a changed queue or the switch: before the middle everything goes back to how it was,
 * after it the old song is simply cut. Nothing here ever leaves two songs playing.
 */
/** `dry`, `mid`, `thin`: the song as it is, without its bass, only its top (they add up; else only `dry` is open). `power`: how
 *  loud the song is now, before all of these. */
export type Deck = { vol: GainNode; trim: GainNode; dry: GainNode; mid: GainNode; thin: GainNode; power(): number };
export type Source = { url: string; revoke: () => void };
export type BlendHost = {
  audio(): HTMLAudioElement | null;
  /** The sound graph's context while it runs (a crossing needs its clock), else null. */
  ctx(): AudioContext | null;
  /** The same in any state: levels are put back also while it sleeps. */
  anyCtx(): AudioContext | null;
  deck(el: HTMLAudioElement): Deck | null;
  /** A second element with the player's own listeners (they only listen while it is the player's). */
  element(): HTMLAudioElement;
  on(): boolean;
  bars(): Leave;
  current(): Track | null;
  duration(): number;
  /** The song that comes by itself after this one, or null (the end, Repeat one). */
  upcoming(): Track | null;
  /** null = not yet, false = none is coming. */
  map(t: Track): Promise<SongMap | null | false>;
  open(t: Track): Promise<Source>;
  /** The second element is the player's now, playing `t`; returns the old one's source. */
  swap(el: HTMLAudioElement, t: Track, src: Source): Source | null;
  /** The second element in use (its speed has one owner too), or null. */
  using(el: HTMLAudioElement | null): void;
  main: RateOwner;
  spare: RateOwner;
  log(event: string, data?: unknown): void;
  now(): number;
};
export type BlendInfo = { phase: 'finding' | 'waiting' | 'crossing'; /** Seconds of the song at which it gives way. */ out: number | null; next: string | null; beat: boolean };

type Job = {
  el: HTMLAudioElement; from: Track; to: Track; src: Source | null; ready: boolean; rolling: boolean; swapped: boolean;
  out: number; start: number; ratio: number | null; len: number;
  /** AudioContext times: the crossing's start, middle and end (0 = not scheduled). */
  t0: number; mid: number; end: number; seeks: number;
  /** Power measured while the next song runs unheard: [sum, count] of ours and of the next. */
  a: [number, number]; b: [number, number];
};

const OPEN_AHEAD = 12;
/** The top alone is quiet: a little more of it. */
const THIN = 1.3;
/** After the crossing the new song goes to its own loudness, seconds. */
const TRIM_BACK = 8;

export function createBlend(h: BlendHost) {
  const maps = new Map<string, SongMap | null | false>();
  const asked = new Map<string, number>();
  let job: Job | null = null;
  /** After a crossing: the song that still runs at the other's tempo. */
  let glide: { t: Track; ratio: number; from: number; to: number } | null = null;
  let idle: HTMLAudioElement | null = null;
  /** A next song whose file would not open: not tried again (the player's own way says why when its turn comes). */
  let refused = '', last: Track | null = null;
  let info: BlendInfo | null = null;
  const listeners = new Set<() => void>();
  const tell = (next: BlendInfo | null) => {
    if (JSON.stringify(next) === JSON.stringify(info)) return;
    info = next;
    for (const l of listeners) l();
  };

  /** What is known of the song now; a missing answer is asked for again every 3 s (every 10 s when none is coming: a closed folder may open). */
  function mapNow(t: Track): SongMap | null | false {
    const have = maps.get(t.trackKey) ?? null;
    if ((!have || have.rough) && h.now() - (asked.get(t.trackKey) ?? -Infinity) > (have === false ? 10_000 : 3000)) void ask(t);
    return have;
  }
  const known = (t: Track) => maps.get(t.trackKey) || null;
  async function ask(t: Track): Promise<SongMap | null> {
    asked.set(t.trackKey, h.now());
    const m = await h.map(t).catch(() => null);
    maps.set(t.trackKey, m);
    if (maps.size > 60) maps.delete(maps.keys().next().value!);
    return m || null;
  }

  /** Whole and at its own loudness; `vol` = heard or not. */
  const gains = (el: HTMLAudioElement | null, vol: number, tau = 0.015) => {
    const d = el && h.deck(el), c = h.anyCtx();
    if (!d || !c) return;
    for (const [p, v, t] of [[d.vol.gain, vol, tau], [d.trim.gain, 1, vol ? 0.5 : tau], [d.dry.gain, 1, tau], [d.mid.gain, 0, tau], [d.thin.gain, 0, tau]] as const) {
      p.cancelScheduledValues(0);
      p.setTargetAtTime(v, c.currentTime, t);
    }
  };
  /** An element that plays no more: silent, empty, ready for the next time. */
  function empty(el: HTMLAudioElement, src: Source | null) {
    gains(el, 0, 0.005);
    el.pause();
    el.removeAttribute('src');
    el.load();
    src?.revoke();
    idle = el;
    h.using(null);
  }

  /** Stop what is going on. Before the middle our song goes on alone as if nothing had been planned. */
  function cancel(why: string) {
    const j = job;
    job = null;
    if (glide) {
      glide = null;
      h.main.setMatch(1, why);
    }
    if (!j) return;
    h.log('drop: crossing called off', { why, swapped: j.swapped });
    empty(j.el, j.src); // (after the swap `el` is the old song's)
    gains(h.audio(), 1);
  }

  /** The next song's tempo: its match, on top of what is left of ours easing back. */
  const follow = (j: Job) => h.spare.setMatch(j.ratio ? j.ratio * h.main.match : 1, 'drop: next deck', true);

  function begin(from: Track, to: Track, a: SongMap | null, b: SongMap | null, out: number) {
    const start = startOf(b, h.bars()), ratio = start > 0.5 ? match(a, out, b, start) : null, el = idle ?? h.element();
    idle = null;
    h.using(el);
    h.spare.setNudge(1, 'drop: next deck');
    const j: Job = (job = { el, from, to, src: null, ready: false, rolling: false, swapped: false, out, start, ratio, len: crossingInto(a, out, b, start, ratio), t0: 0, mid: 0, end: 0, seeks: 0, a: [0, 0], b: [0, 0] });
    gains(el, 0, 0.001);
    h.log('drop: next song opens', { out, start, ratio });
    h.open(to).then(
      (src) => {
        if (job !== j) return src.revoke();
        j.src = src;
        el.src = src.url;
        follow(j);
        h.spare.apply('drop: next deck'); // (also when nothing changed: the element does not know the listener's speed yet)
        const ready = () => {
          el.removeEventListener('loadedmetadata', ready);
          if (job !== j || j.ready) return;
          el.currentTime = Math.max(0, start - ROLL * speed(el));
          j.ready = true;
        };
        if (el.readyState >= 1) ready();
        else el.addEventListener('loadedmetadata', ready);
      },
      () => {
        if (job !== j) return;
        refused = to.trackKey;
        cancel('the next song did not open');
      },
    );
  }
  const speed = (el: HTMLAudioElement) => el.playbackRate || 1;

  /** Where the next song should be now, in its own seconds. */
  const target = (j: Job, a: HTMLAudioElement) => j.start + (a.currentTime - j.out) * (j.ratio ?? speed(j.el) / speed(a));
  /** Keep its bars on ours. Unheard it may jump; heard it is only ever eased. Two songs that keep their own tempo have one bar line in common, the first: only the unheard run is steered. */
  function hold(j: Job, a: HTMLAudioElement, heard: boolean) {
    if ((!j.ratio && heard) || j.el.seeking || a.seeking || j.el.readyState < 3) return;
    const off = j.el.currentTime - target(j, a);
    if (!heard && Math.abs(off) > 0.18 && j.seeks < 4) {
      j.seeks++;
      // (a jump takes a moment; what it took last time is added)
      j.el.currentTime = Math.max(0, target(j, a) + 0.06 * speed(j.el));
      return;
    }
    const most = heard ? 0.015 : 0.05;
    h.spare.setNudge(Math.abs(off) < 0.006 ? 1 : 1 - Math.max(-most, Math.min(most, off * 0.8)), 'drop: beat');
  }

  function listen(j: Job, a: HTMLAudioElement) {
    const A = h.deck(a), B = h.deck(j.el);
    if (!A || !B || a.seeking || j.el.seeking || j.el.readyState < 3) return;
    for (const [sum, d] of [[j.a, A], [j.b, B]] as const) (sum[0] += d.power()), sum[1]++;
  }

  /** The whole crossing, on the audio clock. */
  function schedule(j: Job, a: HTMLAudioElement, c: AudioContext) {
    const A = h.deck(a), B = h.deck(j.el);
    if (!A || !B) return cancel('no sound graph');
    const t0 = Math.max(c.currentTime + 0.01, c.currentTime + (j.out - a.currentTime) / speed(a)), len = j.len / speed(a);
    Object.assign(j, { t0, mid: t0 + len / 2, end: t0 + len });
    const trim = trimFor(j.a[1] ? j.a[0] / j.a[1] : null, j.b[1] ? j.b[0] / j.b[1] : null, known(j.to), j.start);
    if (!j.ratio) h.spare.setNudge(1, 'drop: next deck');
    const line = (p: AudioParam, ...points: [number, number][]) => {
      p.cancelScheduledValues(0);
      p.setValueAtTime(points[0][1], points[0][0]);
      for (const [t, v] of points.slice(1)) p.linearRampToValueAtTime(v, t);
    };
    for (const p of [A.vol.gain, B.vol.gain]) p.cancelScheduledValues(0);
    A.vol.gain.setValueCurveAtTime(fadeOut(), t0, len);
    B.vol.gain.setValueCurveAtTime(fadeIn(), t0, len);
    line(A.dry.gain, [t0, 1], [t0 + len / 4, 0]);
    line(A.mid.gain, [t0, 0], [t0 + len / 4, 1], [j.mid, 0]);
    line(A.thin.gain, [t0 + len / 4, 0], [j.mid, THIN]);
    line(B.trim.gain, [t0, trim], [j.end, trim], [j.end + TRIM_BACK, 1]);
    h.log('drop: crossing', { len, ratio: j.ratio, trim, offMs: Math.round((j.el.currentTime - target(j, a)) * 1000) });
  }

  function tick() {
    const a = h.audio(), c = h.ctx(), cur = h.current();
    if (!h.on() || !a || !c || !cur || a.paused || a.ended) {
      if (job || glide) cancel('not now');
      return tell(null);
    }
    if (glide) {
      const p = (a.currentTime - glide.from) / (glide.to - glide.from);
      if (glide.t !== cur || p >= 1) {
        glide = null;
        h.main.setMatch(1, 'drop: own tempo');
      } else if (p > 0) h.main.setMatch(1 + (glide.ratio - 1) * (1 - Math.floor(p * 24) / 24), 'drop: easing back', true);
    }
    const j = job;
    if (j?.swapped) {
      if (c.currentTime < j.end + 0.05) return tell({ phase: 'crossing', out: null, next: null, beat: !!j.ratio });
      job = null;
      empty(j.el, j.src);
    }
    if (cur !== last) (last = cur, refused = '');
    const m = mapNow(cur), to = h.upcoming();
    if (job && (job.from !== cur || job.to.trackKey !== to?.trackKey)) cancel('the queue changed');
    if (!to || to.trackKey === refused) return tell(null);
    const n = mapNow(to) || null, at = a.currentTime;
    if (!job) {
      const out = leaveAt(m || null, h.bars(), at + 1, h.duration());
      tell(out === null ? null : { phase: m === null ? 'finding' : 'waiting', out, next: to.title, beat: !!match(m || null, out, n, startOf(n, h.bars())) });
      if (out !== null && (out - at) / speed(a) < OPEN_AHEAD) begin(cur, to, m || null, n, out);
      return;
    }
    const k = job, left = (k.out - at) / speed(a);
    tell({ phase: k.t0 && left <= 0.05 ? 'crossing' : 'waiting', out: k.out, next: to.title, beat: !!k.ratio });
    if (k.src) follow(k);
    if (!k.t0) {
      if (k.ready && !k.rolling && left <= Math.max(0.25, Math.min(ROLL, k.start / speed(k.el)))) {
        k.rolling = true;
        k.el.currentTime = Math.max(0, target(k, a));
        k.el.play().catch(() => job === k && ((refused = to.trackKey), cancel('the next song did not start')));
      }
      if (k.rolling) (hold(k, a, false), listen(k, a));
      if (left > 0.25) return;
      if (k.rolling && k.el.readyState >= 3 && !k.el.seeking) return schedule(k, a, c);
      if (left > 0.02) return;
      // Not there yet: one bar later (the pair stays as it is), or our song simply ends.
      const later = laterBar(m || null, k.out, h.duration());
      if (later === null) return ((refused = to.trackKey), cancel('the next song was not ready'));
      k.out = later;
      return;
    }
    hold(k, a, true);
    if (c.currentTime < k.mid) return;
    // The middle: the new song is the player's.
    k.swapped = true;
    const el = k.el;
    k.el = a;
    k.src = h.swap(el, k.to, k.src!);
    if (Math.abs(h.main.match - 1) > 0.002) {
      const from = el.currentTime + (k.end - c.currentTime) * speed(el); // (until the old song is gone the tempo is held)
      glide = { t: k.to, ratio: h.main.match, from, to: from + 4 * (240 / (known(k.to)?.bpm || 120)) };
    }
  }
  return {
    tick,
    cancel,
    /** Our element was moved by hand: a crossing that was near is off. */
    moved: () => void ((job || glide) && cancel('moved')),
    /** The start of a song in drop mode, from what is stored about it. */
    start: async (t: Track) => startOf((known(t)?.rough ? null : known(t)) ?? (await ask(t)), h.bars()),
    startNow: (t: Track) => startOf(known(t), h.bars()),
    busy: () => job !== null,
    /** The catchy part is found another way now: ask again. */
    forget: () => (maps.clear(), asked.clear()),
    info: () => info,
    subscribe: (l: () => void) => (listeners.add(l), () => void listeners.delete(l)),
  };
}
export type Blend = ReturnType<typeof createBlend>;
