import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Hooks } from '@/mic/mic';
import { MicShut } from '@/mic/mic';
import type { St } from '@/together/voice/protocol';
import { createVoice, MOST, type Voice, type VoiceDeps, type VoicePrefs } from '@/together/voice/voice';

/** The engine with a made-up microphone, line and speaker. The question of nearly every test: is the microphone closed? */
let mics: { open: boolean; hooks: Hooks; device?: string }[], said: { to: string; st: St }[], sent: { track: unknown; to: string[]; open: boolean; ready?: boolean }[], ducks: number[], facts: number[], notes: string[], played: Map<string, number>;
let others: string[], of: Record<string, St>, refused: Set<string>, may: boolean, loud: Set<string>, prefs: VoicePrefs, prefL: Set<() => void>, store: Map<string, string>, refuse: MicShut | null, slow: Promise<void> | null, boom: boolean;
let v: Voice;
const st = (p: Partial<St> = {}): St => ({ on: 'talk', mu: false, p: 'talk', q: 'full', ...p });
const open = () => mics.filter((m) => m.open).length;
const wait = async (ms: number) => void (await vi.advanceTimersByTimeAsync(ms));
const setPrefs = (p: Partial<VoicePrefs>) => ((prefs = { ...prefs, ...p }), [...prefL].forEach((l) => l()));
function make(me = 'me') {
  const deps: VoiceDeps = {
    me: () => me,
    people: () => others.map((id) => ({ id, name: id, direct: true, relay: false, old: false })),
    others: () => others,
    of: (id) => of[id] ?? null,
    refused: (id) => refused.has(id),
    mayI: () => may,
    host: () => 'Desk',
    say: (s, to) => (said.push({ to, st: s }), true),
    borrow: async (_use, want, hooks = {}, signal) => {
      await slow;
      if (refuse) throw refuse;
      const m = { open: true, hooks, device: want.device };
      mics.push(m);
      const close = () => void (m.open = false);
      signal?.addEventListener('abort', close);
      return { track: { readyState: 'live' } as MediaStreamTrack, label: 'Made up', level: () => (loud.has(me) ? -20 : -90), close };
    },
    link: {
      send: (track, to, isOpen, _quiet, ready) => {
        if (boom) throw new Error('made up');
        sent.push({ track, to: [...to.keys()], open: isOpen, ready });
      },
      count: () => sent.at(-1)?.to.length ?? 0, came() {}, settle() {}, from: (id) => (of[id]?.on === 'talk' ? ({ id } as never) : null), forget() {}, level: (id) => (loud.has(id) ? 0.3 : 0), end() {},
    },
    out: { press() {}, play: (id, _s, vol) => void played.set(id, vol), drop: (id) => void played.delete(id), playing: () => [...played.keys()], sink: async () => true, end: () => played.clear() },
    memberOf: () => undefined,
    duck: (db) => void ducks.push(db),
    musicSink: async () => true,
    prefs: { get: () => prefs, set: setPrefs, subscribe: (l) => (prefL.add(l), () => void prefL.delete(l)) },
    songs: () => null,
    rtt: async () => 30,
    note: (t) => void notes.push(t),
    fact: (s) => void facts.push(s),
    store: { getItem: (k) => store.get(k) ?? null, setItem: (k, x) => void store.set(k, x), removeItem: (k) => void store.delete(k) },
    keys: { was: 'was', vols: 'vols', secs: 'secs' },
    changed() {},
    log() {},
    now: () => Date.now(),
  };
  return createVoice(deps);
}
beforeEach(() => {
  vi.useFakeTimers({ now: 1_800_000_000_000 });
  (mics = []), (said = []), (sent = []), (ducks = []), (facts = []), (notes = []), (played = new Map()), (others = ['ann', 'ben']), (of = {}), (refused = new Set()), (may = true), (loud = new Set()), (prefL = new Set()), (store = new Map()), (refuse = null), (slow = null), (boom = false);
  prefs = { headphones: false, ptt: false, duck: 'little', mic: '', speaker: '', musicToo: false, keep: false };
  v = make();
});
afterEach(() => (v.end(), vi.useRealTimers()));

it('made and looked at: no microphone, nothing said', async () => {
  await wait(2000);
  expect([mics.length, said.length, v.get().on]).toEqual([0, 0, 'off']);
});
it('every way out closes the microphone', async () => {
  const ways: Record<string, () => void | Promise<void>> = {
    leave: () => v.leave(),
    'just listen': () => v.listen(),
    'the host says no': async () => ((may = false), await wait(200)),
    'the session ends': () => v.end(),
    'an error of ours': async () => ((boom = true), await wait(200)),
  };
  for (const [name, go] of Object.entries(ways)) {
    v.end();
    (may = true), (boom = false), (v = make());
    await v.talk();
    await wait(200);
    expect(open(), `${name}: open before`).toBe(1);
    await go();
    boom = false;
    expect(open(), name).toBe(0);
    await wait(1000);
    expect(open(), `${name}: later`).toBe(0);
  }
});
it('the host says no: listening, said in words, and not on the air again by itself', async () => {
  await v.talk();
  may = false;
  await wait(200);
  expect([v.get().on, notes[0]]).toEqual(['listen', 'Desk has switched your microphone off. You are listening.']);
  may = true;
  await wait(2000);
  expect([open(), v.get().on]).toEqual([0, 'listen']);
});
it('left while the browser was still asking: what it gives is closed', async () => {
  let give = () => {};
  slow = new Promise((r) => (give = r));
  const p = v.talk();
  expect(v.get().asking).toBe(true);
  v.leave();
  give();
  await p;
  expect([open(), v.get().on, v.get().asking]).toEqual([0, 'off', false]);
});
it('refused or none there: a listener, with the reason', async () => {
  for (const why of ['refused', 'none', 'busy'] as const) {
    refuse = new MicShut(why);
    await v.talk();
    expect(v.get().on).toBe('listen');
    expect(v.get().why).toMatch(/You are listening/);
  }
});
it('another microphone: the old one is off the line and closed before the new one is asked for; muted stays muted', async () => {
  of = { ann: st() };
  await v.talk();
  v.mute();
  await wait(200);
  setPrefs({ mic: 'two' });
  expect([open(), sent.at(-1)!.track]).toEqual([0, null]);
  await wait(200);
  expect([open(), mics.at(-1)!.device, v.get().muted, sent.at(-1)!.open]).toEqual([1, 'two', true, false]);
});
it('unplugged: muted for the others, and said', async () => {
  await v.talk();
  mics[0].hooks.gone?.();
  await wait(200);
  expect([v.get().lost, said.at(-1)!.st.mu]).toEqual(['gone', true]);
  expect(notes[0]).toMatch(/Your microphone is gone/);
});
it('lent to the singing and back', async () => {
  await v.talk();
  mics[0].open = false;
  mics[0].hooks.taken?.('sing');
  await wait(200);
  expect([v.get().lost, v.get().on]).toEqual(['lent', 'talk']);
  mics[0].hooks.back?.();
  await wait(200);
  expect([v.get().lost, open()]).toEqual([null, 1]);
});
it('sent only to those in voice; told to all, and again every five seconds; that I left is said twice', async () => {
  of = { ann: st({ on: 'listen' }) };
  await v.talk();
  await wait(100);
  expect(sent.at(-1)!.to).toEqual(['ann']);
  expect(said.map((x) => x.to)).toEqual(['ann', 'ben']);
  await wait(5000);
  expect(said).toHaveLength(4);
  said = [];
  v.leave();
  await wait(20_000);
  expect(said.filter((x) => x.to === 'ben').map((x) => x.st.on)).toEqual(['off', 'off']);
});
it('whom the host has silenced is not played, whatever their app sends', async () => {
  of = { ann: st() };
  v.listen();
  await wait(200);
  expect(played.has('ann')).toBe(true);
  refused.add('ann');
  await wait(200);
  expect(played.has('ann')).toBe(false);
  expect(v.get().people[0].is).toBe('refused');
});
it('volume and mute for me: only here, and kept', async () => {
  of = { ann: st(), ben: st() };
  v.listen();
  v.vol('ann', { v: 0.3 });
  v.vol('ben', { off: true });
  expect([played.get('ann'), played.get('ben')]).toEqual([0.3, 0]);
  expect(JSON.parse(store.get('vols')!)).toEqual({ ann: { v: 0.3, off: false }, ben: { v: 1, off: true } });
});
it('a seventh does not get in, and of two that came together one steps back', async () => {
  others = Array.from({ length: MOST }, (_, i) => `a${i}`);
  of = Object.fromEntries(others.map((id) => [id, st()]));
  await v.talk();
  expect([v.get().on, mics.length]).toEqual(['listen', 0]);
  of = Object.fromEntries(others.slice(1).map((id) => [id, st()]));
  await v.talk();
  expect(v.get().on).toBe('talk');
  of[others[0]] = st();
  await wait(200);
  expect([v.get().on, open()]).toEqual(['listen', 0]);
});
it('push to talk: closed until the key is down, and a moment after it is up', async () => {
  prefs.ptt = true;
  of = { ann: st() };
  await v.talk();
  await wait(200);
  expect(sent.at(-1)!.open).toBe(false);
  v.hold(true);
  expect(sent.at(-1)!.open).toBe(true);
  v.hold(false);
  expect(sent.at(-1)!.open).toBe(true);
  await wait(400);
  expect(sent.at(-1)!.open).toBe(false);
});
it('push to talk: when the microphone goes away in the middle of it (a call), it is heard again only with a new press', async () => {
  prefs.ptt = true;
  of = { ann: st() };
  for (const away of [() => mics.at(-1)!.hooks.held?.(true), () => mics.at(-1)!.hooks.gone?.()]) {
    await v.talk();
    v.hold(true);
    await wait(200);
    away();
    expect(v.get()).toMatchObject({ held: false, talking: false });
    v.hold(true); // (pressed while it is away: nothing)
    expect(v.get().held).toBe(false);
    mics.at(-1)!.hooks.held?.(false);
    await wait(500);
    expect([v.get().lost, sent.at(-1)!.open]).toEqual([null, false]);
  }
});
it('push to talk switched off (in another tab too): muted until they press', async () => {
  prefs.ptt = true;
  of = { ann: st() };
  await v.talk();
  for (const held of [false, true]) {
    setPrefs({ ptt: true });
    v.hold(held);
    setPrefs({ ptt: false });
    await wait(400);
    expect([v.get().muted, v.get().held, sent.at(-1)!.open]).toEqual([true, false, false]);
  }
  v.mute();
  expect(sent.at(-1)!.open).toBe(true);
});
it('push to talk keeps the way open for two minutes after the last press', async () => {
  prefs.ptt = true;
  of = { ann: st() };
  await v.talk();
  await wait(100_000);
  expect(sent.at(-1)!.ready).toBe(true);
  v.hold(true);
  v.hold(false);
  await wait(100_000);
  expect(sent.at(-1)!.ready).toBe(true);
  await wait(30_000);
  expect(sent.at(-1)!.ready).toBe(false);
  v.hold(true);
  expect(sent.at(-1)!).toMatchObject({ open: true, ready: true });
});
it('what a reload finds: talking, muted or listening; who was muted comes back muted', async () => {
  of = { ann: st() };
  await v.talk();
  expect(store.get('was')).toBe('talk');
  v.mute();
  expect(store.get('was')).toBe('muted');
  setPrefs({ mic: 'two' });
  await wait(200);
  expect(store.get('was')).toBe('muted');
  v.mute();
  expect(store.get('was')).toBe('talk');
  v.leave();
  expect(store.has('was')).toBe(false);
  await v.talk(false, true);
  await wait(200);
  expect([v.get().on, v.get().muted, sent.at(-1)!.open, said.at(-1)!.st.mu, store.get('was')]).toEqual(['talk', true, false, true, 'muted']);
  v.listen();
  expect(store.get('was')).toBe('listen');
});
it('music lower for a voice, not for a singer, not for one that is muted for me', async () => {
  of = { ann: st() };
  v.listen();
  loud.add('ann');
  await wait(500);
  expect(ducks).toEqual([-6]);
  loud.delete('ann');
  await wait(1500);
  expect(ducks).toEqual([-6, 0]);
  of.ann = st({ p: 'sing' });
  loud.add('ann');
  await wait(1000);
  of.ann = st();
  v.vol('ann', { off: true });
  await wait(1000);
  expect(ducks).toEqual([-6, 0]);
});
it('the recap gets the total so far, also after a reload and at the end', async () => {
  store.set('secs', '100');
  v.end();
  v = make();
  store.set('secs', '100');
  of = { ann: st() };
  v.listen();
  loud.add('ann');
  await wait(6000);
  expect(facts[0]).toBeGreaterThanOrEqual(5);
  const last = facts.at(-1)!;
  await wait(3000);
  v.end();
  expect(facts.at(-1)!).toBeGreaterThan(last);
  expect([...store.keys()]).toEqual([]);
});
