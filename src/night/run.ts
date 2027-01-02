import { toast } from '@/proto/kit';
import { player, playerStore } from '@/player/player';
import { waitsInRound } from '@/player/queue';
import { sessionLib } from '@/together/sessionLib';
import { voiceHub } from '@/together/voice/hub';
import { calmBack, calmDown, calmWhyNot } from './calm';
import { dark } from './dark';
import { tabId } from '@/lib/tab';
import { hub, KEPT } from './hub';
import { sleepPrefs } from './prefs';
import { createSleep, words, type Kept, type Look, type SleepEnd, type View } from './sleep';

/** The sleep timer on the real player and session. */
const mix = () => {
  const lib = sessionLib.get();
  return lib?.alive() && lib.mode() === 'remote' ? lib : null;
};
function look(): Look {
  // (Repeat one, switched on after "The queue" was pressed, by anybody in a session: its song is the last one. Else the music would
  // play all night.)
  const lib = mix(), s = playerStore.get();
  if (lib) {
    const l = lib.line(), q = lib.queue(), end = l && (l.out ?? (l.row.ms > 0 ? l.row.ms / 1000 : null));
    return {
      remote: true, playing: s.playing, left: l && end !== null ? Math.max(0, end! - l.position) / (l.rate || 1) : null,
      last: lib.modes()?.repeat === 'one' || (!!q && !q.next.length && !q.more), sid: l?.row.src[0]?.sid ?? null, armed: false,
    };
  }
  const p = player.clockPoint(), q = player.ownQueue();
  return {
    remote: false, playing: s.playing, left: s.track && s.duration > 0 ? Math.max(0, s.duration - (p?.songTime ?? s.position)) / (p?.rate || 1) : null,
    last: q.repeat === 'one' || !waitsInRound(q), sid: null, armed: player.stopsAfter() !== null,
  };
}

let view: View | null = null;
const listeners = new Set<() => void>();
export const sleepView = { get: () => view, subscribe: (l: () => void) => (listeners.add(l), () => void listeners.delete(l)) };
function show(v: View | null) {
  const says = v && words(v), same = says === hub.get().says && v?.end === view?.end;
  view = same && v && view ? Object.assign(view, v) : v;
  if (same) return;
  hub.set({ says });
  listeners.forEach((l) => l());
}

let byHand = false;
const timer = createSleep({
  now: () => Date.now(),
  look,
  fadeSec: () => sleepPrefs.get().fade,
  level: (to, sec) => player.night(to, sec),
  stopAfter: (what) => player.stopAfter(what),
  async stop() {
    // (never the session's own pause: that would stop the music for everybody)
    // (whoever sleeps is not heard and hears nobody: out of voice, the microphone is closed. "Stop now" is pressed by
    // somebody who is awake: it is only about the music)
    if (!byHand) voiceHub.get().s?.run?.leave();
    await mix()?.setMode('local', false);
    const s = playerStore.get();
    if (s.playing && !s.sessionMode) player.pause();
  },
  keep(k) {
    try {
      if (k) sessionStorage.setItem(KEPT, JSON.stringify({ ...k, tab: tabId() }));
      else sessionStorage.removeItem(KEPT);
    } catch {
      // (no storage: a reload ends the timer)
    }
  },
  show,
  soon() {
    if (sessionLib.get()?.isHost) toast('The music stops here in 10 minutes. Your session runs on, but it ends for the others about 10 minutes after this device goes to sleep.');
  },
  slept(remote) {
    if (!remote) return;
    const say = () => {
      if (document.hidden) return;
      document.removeEventListener('visibilitychange', say);
      const lib = sessionLib.get();
      if (lib?.alive() && lib.mode() === 'local') toast('The sleep timer made it quiet here. The others kept listening.', { label: 'Back to Remote', run: () => void lib.setMode('remote') });
    };
    document.addEventListener('visibilitychange', say);
    say();
  },
});

/* ---- the clock: once a second, faster near the end, and with what the player says (that comes also while timers sleep) ---- */
let clock: ReturnType<typeof setTimeout> | undefined, last = 0, seen = '', on = false;
function tick() {
  last = Date.now();
  timer.tick();
  clearTimeout(clock);
  if (!timer.busy()) return listen(false);
  clock = setTimeout(tick, !view || (view.left !== null && view.left < 12) ? 200 : 1000);
}
const heard = () => {
  const s = playerStore.get(), now = `${s.playing} ${s.track?.trackKey} ${player.stopsAfter()}`;
  if (now === seen && Date.now() - last < 900) return;
  seen = now;
  tick();
};
/** In the last minute, and while it fades, whoever touches something is still awake. */
let offered = 0;
const awake = (e: Event) => {
  if (!view || !(view.fading || (view.left !== null && view.left <= 60)) || Date.now() - offered < 6000) return;
  if (e.target instanceof Element && e.target.closest('.sl-row, .px-toast, .sl-dark')) return;
  offered = Date.now();
  toast(`Sleep timer: the music stops ${words({ ...view, fading: false })}`, { label: 'Keep playing', run: cancelSleep });
};
let offPlayer: (() => void) | null = null;
function listen(want: boolean) {
  if (want === on) return;
  on = want;
  const f = want ? 'addEventListener' : 'removeEventListener';
  document[f]('visibilitychange', tick);
  document[f]('resume', tick);
  window[f]('pageshow', tick);
  window[f]('pointerdown', awake, true);
  window[f]('keydown', awake, true);
  offPlayer?.();
  offPlayer = want ? playerStore.subscribe(heard) : null;
  if (want) tick();
  else clearTimeout(clock);
}

/* ---- what the panel asks ---- */
/** The waiting songs in a calmer order, as far as the timer reaches. Says it, with a way back. */
export async function calm() {
  const end = timer.get();
  if (!end || end.by === 'song' || !sleepPrefs.get().calmer) return;
  if (await calmDown(end.by === 'time' ? (end.at - Date.now()) / 1000 : Infinity)) toast('The next songs get calmer and calmer', { label: 'Undo', run: () => (sleepPrefs.set({ calmer: false }), calmBack()) });
}
export function sleepAfter(e: { min: number } | 'song' | 'queue') {
  const end: SleepEnd = typeof e === 'string' ? { by: e } : { by: 'time', at: Date.now() + e.min * 60_000 };
  calmBack();
  timer.start(end);
  listen(true);
  void calm().catch(() => {});
  if (sleepPrefs.get().dark) dark.open();
}
export function cancelSleep() {
  timer.cancel();
  calmBack();
}
export const addMinutes = (min: number) => timer.add(min);
export async function stopNow() {
  byHand = true;
  await timer.now();
  byHand = false;
}
export { calmBack, calmWhyNot };

/** After a reload of the page. */
export function goOn() {
  type Mine = Kept & { tab?: string };
  let k: Mine | null = null;
  try {
    k = JSON.parse(sessionStorage.getItem(KEPT) ?? 'null') as Mine | null;
  } catch {
    // (damaged: none)
  }
  // (a tab that was opened from a sleeping one brings a copy of its timer, which nobody has set there)
  if (k && k.tab !== tabId()) return sessionStorage.removeItem(KEPT);
  if (!k || !['time', 'song', 'queue'].includes(k.end?.by) || (k.end.by === 'time' && !Number.isFinite(k.end.at))) return;
  timer.goOn(k);
  listen(timer.busy());
}
