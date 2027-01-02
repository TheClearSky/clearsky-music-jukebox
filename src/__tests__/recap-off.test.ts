import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { PeerRoom } from '@theclearsky/easy-peer-room';

/** "No recap", chosen in the middle of a session: nothing of it stays, also over a reload (together/recap/recap-note.door.ts). */
const h = vi.hoisted(() => ({ after: 'show' as 'show' | 'keep' | 'off', raw: null as unknown, pos: 0 }));
vi.mock('@/recap/session/open', () => ({ recapPrefs: { get: () => ({ after: h.after }) }, recapDoor: { get: async () => ({}) } }));
vi.mock('@/together/recap/after', () => ({ showAfter: async () => {} }));
vi.mock('@/together/heard', () => ({ roomNow: () => Date.now() }));
vi.mock('@/together/talk', () => ({ talk: { get: () => ({ lines: [] }) } }));
vi.mock('@/together/sessionLib', () => ({ sessionLib: { get: () => ({ alive: () => true, people: () => [{ id: 'me', name: 'Desk', online: true }, { id: 'mia', name: 'Mia', online: true }], nameOf: () => 'Mia', line: () => ({ row: { key: 'k', title: 'Salt Lamp', artist: 'x', ms: 900_000, src: [{ sid: 's', owner: 'mia' }] }, playing: true, position: (h.pos += 1), rate: 1, at: 0 }) }) } }));
vi.mock('@/together/recap/store', async (real) => {
  const m = await real<typeof import('@/together/recap/store')>();
  return { ...m, recapStore: m.createRecapStore({ read: async () => h.raw, update: async (f) => void (h.raw = f(h.raw)) }) };
});
const { keepNotes } = await import('@/together/recap/recap-note.door');
const { parseKept } = await import('@/together/recap/store');

const room = { getSnapshot: () => ({ code: 'ROOM', me: { memberId: 'me' }, room: { members: { me: {}, mia: {} } } }) } as unknown as PeerRoom;
const open = () => parseKept(h.raw).open.ROOM?.songs.map((s) => s.t) ?? null;
const keep = () => keepNotes(room, { role: 'guest' } as never);
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('document', { hidden: false, addEventListener: () => {}, removeEventListener: () => {} });
  vi.stubGlobal('window', { addEventListener: () => {}, removeEventListener: () => {} });
  Object.assign(h, { after: 'show', raw: null, pos: 0 });
});
afterEach(() => (vi.useRealTimers(), vi.unstubAllGlobals()));

it('in the running session it is dropped at once and not written again; chosen otherwise, a new one begins', async () => {
  const b = keep();
  await vi.advanceTimersByTimeAsync(20_000);
  expect(open()).toEqual(['Salt Lamp']);
  h.after = 'off';
  await vi.advanceTimersByTimeAsync(40_000);
  expect([open(), b.songs()]).toEqual([null, 0]);
  h.after = 'keep';
  await vi.advanceTimersByTimeAsync(20_000);
  expect(open()).toEqual(['Salt Lamp']);
  expect(parseKept(h.raw).open.ROOM.from).toBeGreaterThan(Date.now() - 21_000);
  h.after = 'off';
  b.end({ how: 'ended', left: Promise.resolve() } as never);
  await vi.advanceTimersByTimeAsync(10);
  expect(parseKept(h.raw)).toEqual({ v: 1, open: {}, done: [] });
});
it('after a reload the note of before is dropped', async () => {
  const b = keep();
  await vi.advanceTimersByTimeAsync(20_000);
  (b as { end(e: unknown): void }).end({ how: 'silent', left: Promise.resolve() });
  await vi.advanceTimersByTimeAsync(10);
  expect(open()).toEqual(['Salt Lamp']);
  h.after = 'off';
  const c = keep();
  await vi.advanceTimersByTimeAsync(3000);
  expect(open()).toBeNull();
  c.end({ how: 'ended', left: Promise.resolve() } as never);
  await vi.advanceTimersByTimeAsync(10);
  expect(parseKept(h.raw).done).toEqual([]);
});
