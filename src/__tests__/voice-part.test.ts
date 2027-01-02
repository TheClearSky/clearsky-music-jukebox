import { afterEach, beforeEach, expect, it, vi } from 'vitest';

/** What the session itself does about voice (parts/voice.part.ts): the offer after a reload, and nothing of it in the next session. */
const toasts: { text: string; act?: { label: string; run: () => void } }[] = [];
vi.mock('@/proto/kit', () => ({ toast: (text: string, act?: { label: string; run: () => void }) => void toasts.push({ text, act }) }));
vi.mock('@/together/sessionCore', () => ({ safeSend: (f: () => void) => f() }));
vi.mock('@/together/hostRules', () => ({ hostRules: { held: () => new Set(['P12']), subscribe: () => () => {} } }));
const { default: part } = await import('@/together/parts/voice.part');
const { KEYS, voiceHub } = await import('@/together/voice/hub');

let store: Map<string, string>;
const begin = () => {
  const snap = { me: { memberId: 'me' }, room: { members: { me: {} } } };
  void part.start({ getSnapshot: () => snap, routeTo: () => [], subscribe: () => () => {} } as never, { role: 'host', verHeard: new Map() } as never, { 'jb.voice': { on: () => () => {}, send: () => true } } as never);
};
const end = () => void part.end({ how: 'ended', left: Promise.resolve() });
beforeEach(() => {
  vi.useFakeTimers();
  toasts.length = 0;
  store = new Map();
  vi.stubGlobal('sessionStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v), removeItem: (k: string) => store.delete(k) });
});
afterEach(() => (end(), vi.unstubAllGlobals(), vi.useRealTimers()));

it('after a reload it is offered, and nobody pressed: the end of the session forgets it all', () => {
  for (const k of Object.values(KEYS)) store.set(k, k === KEYS.was ? 'talk' : '5');
  begin();
  expect(toasts.map((t) => [t.text, t.act?.label])).toEqual([['You were in voice', 'Join again and talk']]);
  expect(store.size, 'another reload still knows it').toBe(3);
  end();
  expect([...store.keys()]).toEqual([]);
  begin();
  expect([toasts.length, voiceHub.get().was]).toEqual([1, null]);
});
it('a note that is still there from the session before joins nothing', () => {
  store.set(KEYS.was, 'muted');
  begin();
  expect(toasts[0].act!.label).toBe('Join again');
  end();
  begin();
  toasts[0].act!.run();
  expect(voiceHub.get()).toMatchObject({ open: false, join: false });
});
