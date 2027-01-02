import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Line, ReactFact } from '@/together/react/facts';
import { ReactMsgSchema, type Kind, type ReactMsg } from '@/together/react/protocol';
import { createReactions, NO_EVERY_MS } from '@/together/react/store';

/** Reactions between made-up devices: every message goes over a made-up line that can hold, copy or change it. */
type Dev = ReturnType<typeof createReactions>;
let net: { from: string; to: string; m: ReactMsg }[];
let devs: Map<string, { d: Dev; shown: string[]; facts: ReactFact[] }>;
let refused: string[], blockedSelf: Set<string>, gone: Set<string>, line: Line | null, clockOff: number;
function device(id: string) {
  const shown: string[] = [], facts: ReactFact[] = [];
  let n = 0;
  const d = createReactions({
    me: () => id,
    host: () => 'host',
    others: () => [...devs.keys()].filter((x) => x !== id && !gone.has(x)),
    isIn: (x) => devs.has(x) && !gone.has(x),
    mayI: () => !blockedSelf.has(id),
    refused: () => refused,
    nextN: () => ++n,
    send: (m, to) => void net.push({ from: id, to, m: ReactMsgSchema.parse(m) }),
    clock: () => Date.now() + clockOff,
    line: () => line,
    show: (s) => void shown.push(`${s.me ? 'me' : s.name} ${s.k} ${s.c}`),
    fact: (f) => void facts.push(f),
  });
  devs.set(id, { d, shown, facts });
  return devs.get(id)!;
}
const deliver = () => net.splice(0).forEach((x) => devs.get(x.to)?.d.heard(x.m, x.from, x.from));
const wait = (ms: number) => (vi.advanceTimersByTime(ms), deliver());
const press = (k: Kind, by: string) => devs.get(by)!.d.tap(k);
beforeEach(() => {
  vi.useFakeTimers({ now: 1_800_000_000_000 });
  net = [], devs = new Map(), refused = [], blockedSelf = new Set(), gone = new Set(), line = { sid: 'song-a', pos: 60, rate: 1, playing: true }, clockOff = 0;
  for (const id of ['host', 'ann', 'ben']) device(id);
});
afterEach(() => vi.useRealTimers());

it('reaches everybody: at once here, a moment later there, many presses in one message', () => {
  for (let i = 0; i < 3; i++) press('heart', 'ann');
  press('flame', 'ann');
  expect(devs.get('ann')!.shown).toEqual(['me heart 1', 'me heart 1', 'me heart 1', 'me flame 1']);
  expect(net).toEqual([]);
  vi.advanceTimersByTime(250);
  expect(net.map((x) => x.to)).toEqual(['host', 'ben']);
  deliver();
  expect(devs.get('ben')!.shown).toEqual(['ann heart 3', 'ann flame 1']);
  wait(5000);
  expect(devs.get('ben')!.shown).toHaveLength(2);
});
it('too quick: said to the hand, not sent', () => {
  expect(Array.from({ length: 8 }, () => press('star', 'ann'))).toEqual([...Array(6).fill('ok'), 'slow', 'slow']);
  wait(1000);
  expect(devs.get('host')!.shown).toEqual(['ann star 6']);
});
it('a copy counts once; one that took over 5 s is not shown but counts for the recap, over 30 s it is left out; so is one from somebody who is not in the room', () => {
  press('note', 'ann');
  vi.advanceTimersByTime(250);
  net.push(...net);
  deliver();
  expect(devs.get('host')!.shown).toEqual(['ann note 1']);
  vi.advanceTimersByTime(3000);
  press('note', 'ann');
  vi.advanceTimersByTime(250);
  const late = net.splice(0);
  vi.advanceTimersByTime(5001);
  net.push(...late);
  deliver();
  expect(devs.get('host')!.shown).toHaveLength(1);
  // (the recap has it: the moment in the song is the one it was made for)
  line = { ...line!, pos: 68.5 };
  expect(devs.get('host')!.facts.map((f) => [f.from, f.n])).toEqual([['ann', 1], ['ann', 1]]);
  press('note', 'ann');
  vi.advanceTimersByTime(250);
  const lost = net.splice(0);
  vi.advanceTimersByTime(30_001);
  net.push(...lost);
  deliver();
  expect(devs.get('host')!.facts).toHaveLength(2);
  press('note', 'ben');
  vi.advanceTimersByTime(250);
  gone.add('ben');
  deliver();
  expect(devs.get('host')!.shown).toHaveLength(1);
});
it('pages of one person do not hide each other (a reload begins at 0 again)', () => {
  press('heart', 'ann');
  wait(250);
  device('ann');
  press('heart', 'ann');
  wait(250);
  expect(devs.get('ben')!.shown).toHaveLength(2);
});

describe('the host’s No', () => {
  const tick = () => (devs.forEach((x) => x.d.tick()), deliver());
  it('everybody leaves that person out, the person’s own app too, and it is taken back', () => {
    refused = ['ann'];
    tick();
    expect(press('heart', 'ann')).toBe('no');
    // (a changed app that sends all the same)
    const bad: ReactMsg = { t: 'r', e: 'abcd1234', i: 0, l: [{ k: 'heart', c: 1 }], at: Date.now() };
    for (const to of ['host', 'ben']) devs.get(to)!.d.heard(bad, 'ann', 'ann');
    expect([devs.get('host')!.shown, devs.get('ben')!.shown]).toEqual([[], []]);
    refused = [];
    tick();
    expect(press('heart', 'ann')).toBe('ok');
    wait(250);
    expect(devs.get('ben')!.shown).toEqual(['ann heart 1']);
  });
  it('counts from the host only, the newest one, and is said again every 10 s for who missed it', () => {
    devs.get('ben')!.d.heard({ t: 'no', n: 99, r: ['ann'] }, 'ann', 'ann');
    devs.get('ben')!.d.heard({ t: 'no', n: 5, r: [] }, 'host', 'host');
    devs.get('ben')!.d.heard({ t: 'no', n: 4, r: ['ann'] }, 'host', 'host'); // (an old one, late)
    press('heart', 'ann');
    wait(250);
    expect(devs.get('ben')!.shown).toHaveLength(1);
    devs.get('host')!.d.tick();
    expect(net.splice(0)).toHaveLength(2); // (lost)
    devs.get('host')!.d.tick();
    expect(net).toEqual([]);
    vi.advanceTimersByTime(NO_EVERY_MS);
    devs.get('host')!.d.tick();
    expect(net).toHaveLength(2);
    devs.get('ann')!.d.tick();
    expect(net).toHaveLength(2); // (a guest says none)
  });
});

describe('facts for the recap', () => {
  it('one for each stamp that counted, own ones too: song, second of the press, who, what, how often', () => {
    press('heart', 'ann'), press('heart', 'ann');
    vi.advanceTimersByTime(250);
    line = { ...line!, pos: 60.25 };
    deliver();
    for (const id of ['ann', 'host', 'ben']) expect(devs.get(id)!.facts.map((f) => ({ ...f, sec: Math.round(f.sec) }))).toEqual([{ kind: 'react', sid: 'song-a', sec: 60, from: 'ann', what: 'heart', n: 2 }]);
  });
  it('what was pressed in the last song stays with the last song', () => {
    line = { sid: 'song-a', pos: 199, rate: 1, playing: true };
    devs.get('ben')!.d.tick();
    vi.advanceTimersByTime(500);
    press('clap', 'ann');
    vi.advanceTimersByTime(1000);
    line = { sid: 'song-b', pos: 0.9, rate: 1, playing: true };
    deliver();
    const f = devs.get('ben')!.facts[0];
    expect([f.sid, Math.round(f.sec * 10) / 10]).toEqual(['song-a', 199.5]);
  });
  it('none without a song, and none for what was left out', () => {
    line = null;
    press('heart', 'ann');
    wait(250);
    refused = ['ben'];
    line = { sid: 'song-a', pos: 1, rate: 1, playing: true };
    press('heart', 'ben');
    wait(250);
    expect(devs.get('host')!.facts).toEqual([]);
  });
});

it('after the end nothing goes out and nothing comes in', () => {
  press('heart', 'ann');
  devs.get('ann')!.d.end();
  wait(1000);
  expect(net).toEqual([]);
  expect(press('heart', 'ann')).toBe('no');
});
it('the schema takes no text, no unknown stamp, no count above 20', () => {
  const ok = { t: 'r', e: 'abcd', i: 0, l: [{ k: 'heart', c: 1 }], at: 1 };
  const bad = [{ ...ok, l: [{ k: '<b>', c: 1 }] }, { ...ok, l: [{ k: 'heart', c: 21 }] }, { ...ok, l: [] }, { ...ok, e: 'A b' }, { ...ok, at: -1 }];
  expect([ok, ...bad].map((m) => ReactMsgSchema.safeParse(m).success)).toEqual([true, false, false, false, false, false]);
});
