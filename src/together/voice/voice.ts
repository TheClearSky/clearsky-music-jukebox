import type { borrow as borrowMic, Mic, MicWhy } from '@/mic/mic';
import { createDuck, DUCK_DB } from './duck';
import type { VoiceLink } from './link';
import type { VoiceOut } from './out';
import type { Q, St } from './protocol';
import { createTake, type Line } from './take';

/** So many may talk at once: everybody sends to everybody, there is no server. */
export const MOST = 6;
/** A voice counts as talking from here (-34 dB), and for so long after. */
export const TALK_AT = 0.02;
const TALK_DB = -42; // (my own, from the microphone itself)
const RING_MS = 350;
export const SAY_MS = 5000;
/** Push to talk keeps the way open (it sends silence, so that the first word is whole) for so long after the last press. */
export const READY_MS = 120_000;
const TICK_MS = 100;

export type Person = {
  id: string;
  name: string;
  is: 'talking' | 'open' | 'muted' | 'listens' | 'out' | 'nolink' | 'old' | 'refused';
  /** 0 to 1 */
  vol: number;
  off: boolean;
  relay: boolean;
};
export type VoiceState = {
  on: St['on'];
  /** The browser is asking for the microphone. */
  asking: boolean;
  /** By hand. */
  muted: boolean;
  /** Push to talk: the key is down. */
  held: boolean;
  /** I am heard now (the ring around me). */
  talking: boolean;
  /** What went wrong with the microphone, in words. */
  why: string | null;
  /** In voice as somebody who talks, and the microphone is not there: gone, or lent to the singing. */
  lost: 'gone' | 'lent' | 'phone' | null;
  /** The name of the microphone in use. */
  mic: string;
  /** The browser wants a press before it plays the voices. */
  blocked: boolean;
  /** How much voice this device can take now (take.ts). */
  q: Q;
  people: readonly Person[];
};
export const WHY: Record<MicWhy, string> = {
  refused: 'Your browser did not give the microphone. You are listening. You can allow it in the browser’s settings for this page.',
  none: 'No microphone was found. You are listening.',
  busy: 'The microphone did not start: another app may be using it. You are listening.',
  unsupported: 'This browser cannot use a microphone here. You are listening.',
  failed: 'The microphone did not start. You are listening.',
  late: '',
};

export type VoicePrefs = { headphones: boolean; ptt: boolean; duck: keyof typeof DUCK_DB; mic: string; speaker: string; musicToo: boolean; keep: boolean };
export type VoiceDeps = {
  me: () => string;
  /** Everybody else in the session. */
  people: () => { id: string; name: string; direct: boolean; relay: boolean; old: boolean }[];
  /** Those who can be reached and whose app knows voice. */
  others: () => string[];
  of: (id: string) => St | null;
  refused: (id: string) => boolean;
  mayI: () => boolean;
  host: () => string;
  say: (st: St, to: string) => boolean;
  borrow: typeof borrowMic;
  link: VoiceLink;
  out: VoiceOut;
  /** Streams that came without a name. */
  memberOf: (peer: string) => string | undefined;
  duck: (db: number, ms: number) => void;
  musicSink: (id: string) => Promise<unknown>;
  prefs: { get(): VoicePrefs; set(p: Partial<VoicePrefs>): void; subscribe(l: () => void): () => void };
  /** What the songs of this device are like now. */
  songs: () => Line | null;
  /** There and back to the slowest of them, ms. */
  rtt: () => Promise<number | null>;
  note: (text: string) => void;
  /** For the recap: seconds in which somebody talked, until now. */
  fact: (secs: number) => void;
  store: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null;
  keys: { was: string; vols: string; secs: string };
  changed: () => void;
  log: (event: string, data?: Record<string, unknown>) => void;
  now?: () => number;
};

/** Voice of one session on this device: in or out, the microphone, who is heard and how loud. */
export function createVoice(d: VoiceDeps) {
  const now = d.now ?? (() => performance.now());
  const first: VoiceState = { on: 'off', asking: false, muted: false, held: false, talking: false, why: null, lost: null, mic: '', blocked: false, q: 'full', people: [] };
  let s = first, sig = JSON.stringify(first), over = false;
  let mic: Mic | null = null, ask: AbortController | null = null;
  let take = createTake(), rtt: number | null = null, rttAt = -Infinity, lookAt = -Infinity;
  /** When I was last heard, by my own microphone; until when I am let be heard (the end of a word after the key is let go). */
  let myAt = -Infinity, tail = -Infinity, heldAt = -Infinity;
  const at = new Map<string, number>(), told = new Map<string, { json: string; at: number; n: number }>();
  const read = (k: string) => {
    try {
      return d.store?.getItem(k) ?? null;
    } catch {
      return null;
    }
  };
  const keep = (k: string, v: string | null) => {
    try {
      if (v === null) d.store?.removeItem(k);
      else d.store?.setItem(k, v);
    } catch {
      // no storage: a reload forgets it
    }
  };
  const vols: Record<string, { v: number; off: boolean }> = (() => {
    try {
      return (JSON.parse(read(d.keys.vols) ?? '{}') as Record<string, { v: number; off: boolean }>) ?? {};
    } catch {
      return {};
    }
  })();
  let secs = Number(read(d.keys.secs)) || 0, secsSaid = secs, stepAt = now();
  const duck = createDuck(d.duck);

  const set = (p: Partial<VoiceState>) => {
    s = { ...s, ...p };
    const now = JSON.stringify(s);
    if (now !== sig) ((sig = now), d.changed());
  };
  /** The microphone is away. Push to talk is over with it: what is held then is not heard again before the next press. */
  const lose = (lost: VoiceState['lost']) => ((tail = -Infinity), set({ lost, held: false, talking: false }));
  const shutMic = () => {
    ask?.abort();
    ask = null;
    mic?.close();
    mic = null;
    myAt = tail = -Infinity;
  };
  /** Everything that is not a microphone any more. */
  const become = (on: St['on'], p: Partial<VoiceState> = {}) => {
    if (on !== 'talk') (shutMic(), d.link.send(null, new Map(), false, 0));
    if (on !== s.on) d.log('voice', { now: on });
    if (on === 'off') {
      for (const id of d.out.playing()) d.out.drop(id);
      duck.off();
      take = createTake();
      if (d.prefs.get().musicToo) void d.musicSink('');
    } else if (s.on === 'off') void speakers();
    set({ on, asking: false, held: false, talking: false, lost: null, mic: mic?.label ?? '', ...(on === 'off' ? { q: 'full', muted: false } : {}), ...p });
    remember();
    step();
  };
  /** For a reload: in voice as what. Who was muted comes back muted. */
  const remember = () => keep(d.keys.was, s.on === 'off' ? null : s.on === 'talk' && s.muted && !d.prefs.get().ptt ? 'muted' : s.on);
  /** The chosen speaker for the voices, and for the music if that is wanted. */
  const speakers = async (): Promise<boolean> => {
    const p = d.prefs.get(), ok = await d.out.sink(p.speaker);
    if (over || s.on === 'off') return ok;
    await d.musicSink(ok && p.musicToo ? p.speaker : '');
    return ok;
  };
  const talkers = () => d.others().filter((id) => d.of(id)?.on === 'talk' && !d.refused(id));

  /** Opens the microphone. Only inside a press. `same`: I am in already, it is another microphone or another way to hear.
   *  `quiet`: in, but muted. */
  async function talk(same = false, quiet = false): Promise<void> {
    if (over) return;
    d.out.press();
    const listenTo = (why: string) => become('listen', { why });
    if (!d.mayI()) return listenTo(`${d.host()} hasn’t allowed talking. You are listening.`);
    if (!same && talkers().length >= MOST) return listenTo('Six people talk already. You are listening.');
    // (the old one is closed, and its sends are stopped, before the next one opens: link.ts)
    shutMic();
    d.link.send(null, new Map(), false, 0);
    const a = (ask = new AbortController());
    set({ asking: true, why: null, ...(same ? {} : { muted: false }) });
    const p = d.prefs.get();
    let got: Mic;
    try {
      got = await d.borrow(
        'talk',
        { headphones: p.headphones, device: p.mic },
        {
          taken: () => mic && ((mic = null), lose('lent')),
          back: () => void (s.on === 'talk' && talk(true)),
          gone: () => ((mic = null), lose('gone'), d.log('voice: the microphone is gone'), d.note('Your microphone is gone. Choose another one in Voice.')),
          held: (yes) => (yes ? lose('phone') : set({ lost: null })),
        },
        a.signal,
      );
    } catch (e) {
      if (a.signal.aborted || over) return; // (somebody has decided otherwise meanwhile)
      const why = (e as { why?: MicWhy }).why ?? 'failed';
      const from = (e as Error).cause as { name?: string; message?: string } | undefined;
      d.log('voice: no microphone', { why, ...(from ? { error: `${from.name}: ${from.message}` } : {}) });
      return listenTo(WHY[why]);
    }
    if (a.signal.aborted || over) return got.close();
    mic = got;
    try {
      if ('contentHint' in got.track) got.track.contentHint = 'speech';
      heldAt = now(); // (push to talk: the first word is whole)
      become('talk', { muted: same ? s.muted : quiet });
    } catch (e) {
      // (nothing may leave a microphone open behind it)
      fail(e);
    }
  }
  /** Something of our own went wrong: nobody stays on the air with it. */
  function fail(e: unknown) {
    shutMic();
    d.log('voice failed', { error: e instanceof Error ? e.message : String(e) });
    try {
      become('off', { why: 'Voice stopped: something went wrong here.' });
    } catch {
      set({ on: 'off', asking: false, why: 'Voice stopped: something went wrong here.' });
    }
  }

  const isOpen = () => !!mic && !s.lost && (d.prefs.get().ptt ? s.held || now() < tail : !s.muted);
  const mine = (): St => ({ on: s.on, mu: s.on === 'talk' && (!mic || !!s.lost || (s.muted && !d.prefs.get().ptt)), p: 'talk', q: s.q });
  function tell(t: number) {
    const st = mine(), json = JSON.stringify(st), here = d.others();
    for (const id of told.keys()) if (!here.includes(id)) told.delete(id);
    for (const id of here) {
      const was = told.get(id);
      if (!was && st.on === 'off') continue;
      // (that I left is said twice: a copy can be lost)
      if (was?.json === json && (t - was.at < SAY_MS || (st.on === 'off' && was.n > 1))) continue;
      if (d.say(st, id)) told.set(id, { json, at: t, n: was?.json === json ? was.n + 1 : 1 });
    }
  }

  /** Ten times a second. */
  function step() {
    const t = now(), p = d.prefs.get(), dt = Math.min(2000, t - stepAt);
    stepAt = t;
    if (s.on === 'off') return void (tell(t), set({ people: rows(t) }));
    // ---- may I still?
    if (s.on === 'talk' && !d.mayI()) {
      d.note(`${d.host()} has switched your microphone off. You are listening.`);
      return become('listen', { why: `${d.host()} hasn’t allowed talking. You are listening.` });
    }
    // (two that came at the same moment: every device says the same one is too many)
    if (s.on === 'talk') {
      const all = [...talkers(), d.me()].sort();
      if (all.length > MOST && all.indexOf(d.me()) >= MOST) return become('listen', { why: 'Six people talk already. You are listening.' });
    }
    // ---- what I can take
    if (t - lookAt >= 500) {
      lookAt = t;
      if (t - rttAt >= 2000) (rttAt = t), void d.rtt().then((x) => (rtt = x), () => (rtt = null));
      const q = take.step(d.songs(), rtt, p.keep, t);
      if (q !== s.q) (d.log('voice: takes', { q }), set({ q }));
    }
    // ---- my voice
    const open = isOpen();
    if (mic && open && mic.level() > TALK_DB) myAt = t;
    const to = new Map<string, Q>();
    for (const id of d.others()) {
      const x = d.of(id);
      if (x && x.on !== 'off') to.set(id, x.q);
    }
    d.link.send(s.on === 'talk' && mic ? mic.track : null, to, open, p.ptt && open ? 0 : t - myAt, p.ptt && !s.lost && t - heldAt < READY_MS);
    // ---- theirs
    d.link.settle(d.memberOf);
    let loud = false, sings = false;
    const here = new Set<string>();
    for (const id of d.others()) {
      const x = d.of(id), stream = d.link.from(id), v = vols[id];
      if (!stream || x?.on !== 'talk' || d.refused(id)) continue;
      here.add(id);
      const vol = v?.off || s.q === 'none' ? 0 : (v?.v ?? 1);
      d.out.play(id, stream, vol);
      if (x.mu || s.q === 'none' || d.link.level(id) < TALK_AT) continue;
      at.set(id, t);
      sings ||= x.p === 'sing';
      loud ||= vol > 0;
    }
    for (const id of d.out.playing()) if (!here.has(id)) d.out.drop(id);
    // (my own voice only when the music comes out of a speaker: it is then also less for the microphone)
    const me = open && t - myAt < RING_MS;
    duck.step(!sings && (loud || (me && !p.headphones)), DUCK_DB[p.duck], t);
    if (me || [...at].some(([id, x]) => here.has(id) && t - x < RING_MS)) secs += dt / 1000;
    if (secs - secsSaid >= 5) say();
    set({ talking: me, people: rows(t) });
    tell(t);
  }
  const say = () => ((secsSaid = secs), keep(d.keys.secs, String(Math.round(secs))), d.fact(Math.round(secs)));
  const rows = (t: number): Person[] =>
    d.people().map(({ id, name, direct, relay, old }) => {
      const x = d.of(id), v = vols[id];
      const is = old ? 'old' : !x || x.on === 'off' ? 'out' : d.refused(id) ? 'refused' : !direct ? 'nolink' : x.on === 'listen' ? 'listens' : x.mu ? 'muted' : t - (at.get(id) ?? -Infinity) < RING_MS ? 'talking' : 'open';
      return { id, name, is, vol: v?.v ?? 1, off: !!v?.off, relay };
    });

  let broken = false;
  const safely = () => {
    if (over) return;
    try {
      step();
    } catch (e) {
      // (said once, and out: a fault that comes back ten times a second helps nobody)
      if (!broken || s.on !== 'off') fail(e);
      broken = true;
    }
  };
  function mute(yes = !s.muted) {
    if (s.on !== 'talk') return;
    tail = -Infinity;
    set({ muted: yes, held: false });
    remember();
    safely();
  }
  const timer = setInterval(safely, TICK_MS);
  let p0 = d.prefs.get();
  const offPrefs = d.prefs.subscribe(() => {
    const p = d.prefs.get(), was = p0;
    p0 = p;
    if (over || s.on === 'off') return;
    // (push to talk was switched off, perhaps in another tab: the key was not pressed, so nobody is on the air by it)
    if (was.ptt && !p.ptt) mute(true);
    if (p.ptt && !was.ptt) heldAt = now();
    // (the microphone is opened anew: how it is cleaned depends on both)
    if (s.on === 'talk' && (p.headphones !== was.headphones || p.mic !== was.mic)) void talk(true);
    if (p.speaker !== was.speaker || p.musicToo !== was.musicToo) void speakers().then((ok) => ok || (d.note('That speaker could not be used.'), d.prefs.set({ speaker: '' })));
  });

  return {
    get: () => s,
    /** dB of my microphone, or null while it is not open to be heard. */
    level: () => (isOpen() ? mic!.level() : null),
    talk,
    /** In voice without a microphone: it is closed, and the phone gives the music its full sound back. */
    listen: () => (d.out.press(), become('listen', { why: null })),
    leave: () => become('off', { why: null }),
    mute,
    hold(yes: boolean) {
      if (s.on !== 'talk' || s.held === yes || (yes && s.lost)) return;
      heldAt = now();
      if (!yes) tail = now() + 250; // (the end of the word)
      set({ held: yes });
      safely();
    },
    vol(id: string, p: { v?: number; off?: boolean }) {
      vols[id] = { ...(vols[id] ?? { v: 1, off: false }), ...p };
      keep(d.keys.vols, JSON.stringify(vols));
      safely();
    },
    /** The press that the browser wanted. */
    hear: () => d.out.press(),
    blocked: (blocked: boolean) => set({ blocked }),
    /** The page is seen again: a phone may have ended the microphone without a word. */
    look: () => void (mic && mic.track.readyState === 'ended' && (shutMic(), lose('gone'))),
    head: () => `${s.on}${s.on === 'talk' ? (s.lost ? `, microphone ${s.lost}` : s.muted ? ', muted' : ', open') : ''}, takes ${s.q}, sends to ${d.link.count()}, plays ${d.out.playing().length}`,
    end() {
      if (over) return;
      shutMic(); // (first of all)
      over = true;
      clearInterval(timer);
      offPrefs();
      d.link.end();
      d.out.end();
      duck.off();
      if (s.on !== 'off' && d.prefs.get().musicToo) void d.musicSink('');
      if (secs > secsSaid) say();
      for (const k of Object.values(d.keys)) keep(k, null);
      set(first);
    },
  };
}
export type Voice = ReturnType<typeof createVoice>;
