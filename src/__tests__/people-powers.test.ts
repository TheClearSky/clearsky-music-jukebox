import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** Talk, react, sing (P12 to P14): one table, and a row only while its feature is there (powers.ts, 2027-01-02). */
const mem = vi.hoisted(() => {
  const box = () => {
    const m = new Map<string, string>();
    return { m, getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k), clear: () => m.clear() };
  };
  const g = globalThis as unknown as Record<string, unknown>;
  const local = box(), session = box();
  g.localStorage = local;
  g.sessionStorage = session;
  g.window ??= { addEventListener() {} };
  return { local, session };
});
// (rendered to text: a store is read as it is now)
vi.mock('react', async (orig) => ({ ...((await orig()) as object), useSyncExternalStore: (_: unknown, get: () => unknown) => get() }));
vi.mock('@/proto/kit', () => ({ toast() {} }));
vi.mock('@/ui/Fold', () => ({ Fold: (p: { children: unknown }) => p.children })); // (every guest's rows are open)
vi.mock('@/together/ui/parts', () => ({ Avatar: () => null }));
vi.mock('@/together/session', () => ({ allowPowerRequest() {}, denyPowerRequest() {} }));
vi.mock('@/player/player', () => ({ usePlayerSel: (f: (s: { sessionMode: boolean }) => unknown) => f({ sessionMode: false }), heardSound: () => ({ on: false }), playerStore: { get: () => ({}) }, setOthersListen() {} }));
const room = vi.hoisted(() => ({ live: null as unknown }));
vi.mock('@/together/sessionCore', async (orig) => ({ ...((await orig()) as object), get live() { return room.live; } }));

const W = await import('@/together/powers');
const { hostRules } = await import('@/together/hostRules');
const { mayPeople, remote } = await import('@/together/remote');
const { useRefusal } = await import('@/together/may');
const { PowerRequests, PowersPanel } = await import('@/together/ui/PowersPanel');
const { syncRules } = await import('@/together/sessionHost');
const { RulesSchema } = await import('@/together/protocol');

const panel = () => renderToStaticMarkup(createElement(PowersPanel, { s: { guests: [{ id: 'ga', name: 'Ravi', online: true, link: 'direct' }] } as never }));
beforeEach(() => {
  hostRules.endSession();
  hostRules.setPreset('dj');
  W.setPeoplePowers(['P12', 'P13', 'P14']);
});
afterEach(() => {
  for (const p of ['P12', 'P13', 'P14'] as const) hostRules.setPeople(p, W.presetHasPeople(p, hostRules.get().rule.preset));
  W.setPeoplePowers([]);
  remote.end();
  room.live = null;
});
const held = (m = 'ga') => [...hostRules.held(m)].filter(W.isPeoplePower);

describe('people powers: the rule', () => {
  it('stand beside P1 to P9: no preset names them, no playback key needs them', () => {
    expect(W.POWERS).toHaveLength(9);
    expect(Object.values(W.PRESET_POWERS).flat().some(W.isPeoplePower)).toBe(false);
    expect(Object.values(W.ENABLES).flat().some(W.isPeoplePower)).toBe(false);
    expect(['P12', 'P13', 'P14', 'P15', 'toString'].map(W.isAnyPower)).toEqual([true, true, true, false, false]);
    expect([W.powerInfo('P13').name, W.powerWords('P12'), W.powerWords('P14')]).toEqual(['Send reactions', 'talking in voice', 'singing']);
  });
  it('the preset first: all three, but nobody sings in Listen only', () => {
    expect(held()).toEqual(['P12', 'P13', 'P14']);
    hostRules.setPreset('listen');
    expect(held()).toEqual(['P12', 'P13']);
  });
  it('the host’s switch wins over the preset, a guest’s exception over both', () => {
    hostRules.setPeople('P12', false);
    hostRules.setGuestPower('ga', 'P12', true);
    hostRules.setGuestPower('gb', 'P13', false);
    expect([held('ga'), held('gb'), held('gc')]).toEqual([['P12', 'P13', 'P14'], ['P14'], ['P13', 'P14']]);
    hostRules.clearGuest('ga');
    expect(held('ga')).toEqual(['P13', 'P14']);
  });
  it('a switch is kept for the next session, an exception is not; what the preset says anyway is not written down', () => {
    const KEY = 'clearsky-music-jukebox-together-people-v1';
    hostRules.setPeople('P13', false);
    hostRules.setGuestPower('ga', 'P12', false);
    expect(JSON.parse(mem.local.getItem(KEY)!)).toEqual({ P13: false });
    hostRules.endSession();
    mem.local.setItem(KEY, '{"P13":false,"P12":"no","P99":true}');
    hostRules.reread();
    expect(hostRules.get().people).toEqual({ P13: false });
    expect(held()).toEqual(['P12', 'P14']);
    hostRules.setPeople('P13', true);
    expect(JSON.parse(mem.local.getItem(KEY)!)).toEqual({});
    mem.local.setItem(KEY, 'not json');
    hostRules.reread();
    expect(hostRules.get().people).toEqual({});
  });
  it('"Allow for this guest" gives it to that guest', () => {
    hostRules.setPeople('P12', false);
    hostRules.request({ member: 'ga', name: 'Ravi', power: 'P12', what: 'talk', at: 1, id: 1 });
    expect(hostRules.allow('ga|P12')?.power).toBe('P12');
    expect([held('ga'), held('gb')]).toEqual([['P12', 'P13', 'P14'], ['P13', 'P14']]);
  });
});

describe('people powers: what goes to a guest (jb.rules)', () => {
  const rules = () => {
    const sent: Record<string, unknown>[] = [];
    room.live = { role: 'host', rulesSent: new Map(), nextN: () => 1, room: { getSnapshot: () => ({ me: { memberId: 'host' }, status: { kind: 'in-room' }, online: new Set(['host', 'ga']), room: { members: { host: {}, ga: {} } } }) }, ch: { rules: { send: (m: never) => (sent.push(m), true) } } };
    syncRules(room.live as never);
    return sent[0];
  };
  it('the same message with more strings in it: PROTO stays, an older app drops them', () => {
    hostRules.setPeople('P13', false);
    const m = rules();
    expect(m.powers).toEqual(['P1', 'P2', 'P3', 'P4', 'P7', 'P12', 'P14']);
    expect(RulesSchema.safeParse(m).success).toBe(true);
    expect((m.powers as string[]).filter(W.isPower)).toEqual(['P1', 'P2', 'P3', 'P4', 'P7']); // (all an older guest keeps)
  });
  it('without the features it is the message of before, also with an old exception lying about', () => {
    W.setPeoplePowers([]);
    hostRules.setPeople('P14', false);
    expect(rules().powers).toEqual(['P1', 'P2', 'P3', 'P4', 'P7']);
  });
});

describe('people powers: the guest', () => {
  const msg = (powers: string[]) => ({ v: 1 as const, powers, preset: 'dj' as const, exception: false, cap: null, waiting: 0, asked: [], denied: [] });
  it('may what the host said; the key is dim with a reason otherwise, on Local too', () => {
    remote.start('Desk', 'Ravi');
    remote.setHostProto(99);
    remote.rules(msg(['P1', 'P13', 'P77']));
    expect([...remote.get().rules!.powers]).toEqual(['P1', 'P13']);
    expect([mayPeople('P12'), mayPeople('P13')]).toEqual([false, true]);
    const why = useRefusal();
    expect(why('P12')).toBe('Desk hasn’t allowed this: press to ask');
    expect(why('P13')).toBeUndefined();
    expect(why('next-song')).toBeUndefined(); // (this device is on Local: its own music is its own)
    expect(useRefusal(true)('next-song')).toMatch(/^Desk/);
  });
  it('an older host says nothing about them: talking and reacting go on between the others, singing needs the host', () => {
    remote.start('Desk', 'Ravi');
    remote.rules(msg(['P1']));
    expect(mayPeople('P13')).toBe(false); // (its version is not known yet)
    remote.setHostProto(15);
    expect([mayPeople('P12'), mayPeople('P13'), mayPeople('P14')]).toEqual([true, true, false]);
    remote.setHostProto(W.PEOPLE_INFO.P13.since);
    expect(mayPeople('P13')).toBe(false); // (this one decides about it, and did not allow it)
  });
  it('the host itself, and a page without a session, are never asked', () => {
    expect(mayPeople('P14')).toBe(true);
    expect(useRefusal()('P14')).toBeUndefined();
  });
});

describe('people powers: the host’s panel', () => {
  it('a row for everybody and one per guest, only for the features that are there', () => {
    W.setPeoplePowers(['P13']);
    const a = panel();
    expect(a.match(/Send reactions/g)!.length).toBe(3); // (everybody; the guest: its line and the name of its three keys)
    expect(a).not.toContain('Talk in voice');
    expect(a).toContain('6 of 10 powers');
    W.setPeoplePowers([]);
    const b = panel();
    expect(b).not.toContain('Send reactions');
    expect(b).toContain('5 of 9 powers');
  });
  it('a request for one says what it gives, and does not promise to do it now', () => {
    hostRules.request({ member: 'ga', name: 'Ravi', power: 'P12', what: 'talk', at: 1, id: 1 });
    hostRules.request({ member: 'ga', name: 'Ravi', power: 'P5', what: 'play it', at: 1, id: 2 });
    const t = renderToStaticMarkup(createElement(PowerRequests));
    expect(t).toContain('Talk in voice');
    expect(t.match(/and does it now/g)).toHaveLength(1);
  });
});
