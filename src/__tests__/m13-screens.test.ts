import 'fake-indexeddb/auto';
import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PeerRoom } from '@theclearsky/easy-peer-room';
import type { Track } from '@/library/model';
import { libraryStore } from '@/library/store';
import { SoundSchema, sound } from '@/player/sound';
import { setBand } from '@/proto/sound/shared';
import { attachSessionLibrary, type SessionLibrary, type ShareOutcome } from '@/together/library/attach';
import { KeepError, keptFileName, originalFile } from '@/together/library/keep';
import { createOwnerTarget, type EditAnswer } from '@/together/library/ownerTarget';
import type { LibRow, LibSource } from '@/together/library/protocol';
import { arrivedWords, arrivingOf, hereWords, matchRows, ownerWords, viewOf } from '@/together/library/sessionRows';
import { runShare, shareLine } from '@/together/library/shareFlow';
import { createGovernor, rowWithSource, type GovernorDeps } from '@/together/library/sync';
import type { Timeline } from '@/together/library/timeline';
import { hostRules } from '@/together/hostRules';
import { addRequest, isAnyPower, P10, P11, POWERS, powerInfo, powerWords } from '@/together/powers';

/**
 * M13 WP-H, the logic behind the session library's screens (made-up songs and devices only):
 *  - the owner's sound in the normal panel: locked never writes; with P11 it edits the owner's, never this device's own
 *  - sharing: groups, refusals with reasons, a missing power stops the run, cancel
 *  - the session page's rows, its two searches, "ask to add"
 *  - keep a copy: the file's name and the byte check
 *  - "Play next" / "Add to queue" in the session's queue; P10 / P11 requests
 */
afterEach(() => void vi.restoreAllMocks());
const H = (c: string) => c.repeat(64);
const src = (sid: string, owner: string, p: Partial<LibSource> = {}): LibSource => ({ sid, owner, hash: H('a'), size: 4, mime: 'audio/mpeg', codec: 'mp3', container: 'mpeg', snd: { ref: `snd-${owner}`, ver: 1 }, ...p });
const row = (title: string, s: LibSource[], p: Partial<LibRow> = {}): LibRow => ({ key: `kestrel vane|${title.toLowerCase()}|45`, title, artist: 'Kestrel Vane', ms: 180_000, src: s, ...p });

/* ───────────── the owner's sound ───────────── */
const mkTarget = (locked: boolean, answer: () => Promise<EditAnswer> = () => Promise.resolve({ ok: true })) => {
  const sent: number[] = [];
  const refused: EditAnswer[] = [];
  const owners = SoundSchema.parse({ reverb: 0.4 });
  const t = createOwnerTarget({ sound: owners, locked, delayMs: 10, settleMs: 60, send: (s) => (sent.push(s.reverb), answer()), refused: (a) => refused.push(a) });
  return { t, sent, refused, owners };
};
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('M13 WP-H the owner’s sound in the normal panel', () => {
  it('locked: shows the owner’s values; no control writes anywhere, this device’s own settings included', async () => {
    const mine = JSON.stringify(sound.get());
    const { t, sent, owners } = mkTarget(true);
    expect(t.get().reverb).toBe(0.4);
    t.set({ reverb: 0.9 });
    t.preset('slowed-reverb' as never);
    setBand(0, 6, t.get(), 12, t);
    await wait(40);
    expect(sent).toEqual([]);
    expect(t.get()).toEqual(owners);
    expect(JSON.stringify(sound.get())).toBe(mine);
    t.fromOwner({ ...owners, reverb: 0.7 }); // the owner moves its own slider: the locked panel follows
    expect(t.get().reverb).toBe(0.7);
  });
  it('with P11: shows at once, sends one settled change to the owner, keeps it until the owner’s version comes back', async () => {
    const mine = JSON.stringify(sound.get());
    const { t, sent, owners } = mkTarget(false);
    t.set({ reverb: 0.5 });
    t.set({ reverb: 0.6 });
    expect(t.get()).toMatchObject({ reverb: 0.6, preset: 'custom' });
    expect(sent).toEqual([]);
    await wait(30);
    expect(sent).toEqual([0.6]);
    t.fromOwner(owners); // an older version still on its way: no jump back
    expect(t.get().reverb).toBe(0.6);
    t.fromOwner({ ...owners, preset: 'custom', reverb: 0.6 });
    await wait(90);
    expect(t.get().reverb).toBe(0.6);
    expect(JSON.stringify(sound.get())).toBe(mine);
  });
  it('refused, or the power taken away mid-change: the owner’s values come back', async () => {
    const a = mkTarget(false, () => Promise.resolve({ ok: false, need: 'P11' }));
    a.t.set({ reverb: 0.9 });
    await wait(30);
    expect(a.refused).toEqual([{ ok: false, need: 'P11' }]);
    expect(a.t.get().reverb).toBe(0.4);
    const c = mkTarget(false);
    c.t.set({ reverb: 0.8 });
    c.t.end(); // (Done right after the last change)
    expect(c.sent).toEqual([0.8]);
    const b = mkTarget(false);
    b.t.set({ reverb: 0.9 });
    b.t.setLocked(true);
    await wait(30);
    expect(b.sent).toEqual([]);
    expect(b.t.get().reverb).toBe(0.4);
  });
});

/* ───────────── sharing ───────────── */
const track = (title: string): Track => ({ folderId: 'f1', fileKey: `${title}.mp3`, trackKey: `kestrel vane|${title.toLowerCase()}|45`, title, artist: 'Kestrel Vane', album: null, durationMs: 180_000, featuring: [], codec: 'mp3', unplayable: null } as unknown as Track);
const out = (p: Partial<ShareOutcome>): ShareOutcome => ({ took: [], refused: [], ...p }) as ShareOutcome;

describe('M13 WP-H share flow', () => {
  it('goes in groups with progress, gathers refusals with a reason, counts songs already there', async () => {
    const seen: number[] = [];
    const calls: number[] = [];
    const lib = {
      shareTracks: async (ts: readonly Track[], ready?: () => void) => {
        calls.push(ts.length);
        ts.forEach(() => ready?.());
        return out({ took: ts.slice(2).map((t) => t.title), refused: [{ sid: 's1', title: ts[0].title, why: 'dup' }, { sid: 's2', title: ts[1].title, why: 'no-file' }] } as never);
      },
    };
    const r = await runShare(lib, ['One', 'Two', 'Three', 'Four', 'Five', 'Six'].map(track), { group: 3, onChange: (x) => seen.push(x.done) });
    expect(calls).toEqual([3, 3]);
    expect(r).toMatchObject({ done: 6, total: 6, took: 2, already: 2, end: 'done' });
    expect(r.refused).toEqual([{ title: 'Two', why: 'no-file' }, { title: 'Five', why: 'no-file' }]);
    expect([...seen].sort((a, b) => a - b)).toEqual(seen);
    expect(shareLine(r)).toBe('Added 2 songs · 2 songs already there · 2 songs not added');
  });
  it('no power: stops after one group; cancel keeps what went', async () => {
    let n = 0;
    const no = await runShare({ shareTracks: async () => (n++, out({ need: 'P10' })) }, Array.from({ length: 20 }, (_, i) => track(`S${i}`)), { group: 4 });
    expect([n, no.end]).toEqual([1, 'no-power']);
    n = 0;
    const cut = await runShare({ shareTracks: async (ts) => (n++, out({ took: ts.map((t) => t.title) })) }, Array.from({ length: 20 }, (_, i) => track(`S${i}`)), { group: 4, cancelled: () => n >= 2 });
    expect(cut).toMatchObject({ end: 'cancelled', took: 8 });
  });
});

/* ───────────── the page's rows ───────────── */
describe('M13 WP-H session page rows', () => {
  const deps = { me: 'me', nameOf: (id: string) => ({ a: 'Maya', b: 'Desk' })[id] ?? '', now: null, blocked: () => null };
  it('whose song: You first, one or several names', () => {
    expect(viewOf(row('Glass Tide', [src('s1', 'a')]), deps).owners).toBe('Maya');
    expect(viewOf(row('Glass Tide', [src('s1', 'a'), src('s2', 'me')]), deps)).toMatchObject({ owners: 'You and Maya', src: { sid: 's2' } });
    expect(ownerWords(['You', 'Maya', 'Desk'])).toBe('You and 2 others');
  });
  it('whose each part is, for the colours: you, the host, another guest', () => {
    const d = { ...deps, host: 'b' };
    const who = (by: ReturnType<typeof src>[]) => viewOf(row('Glass Tide', by), d).parts.map((p) => `${p.who}: ${p.text}`);
    expect(who([src('s1', 'me')])).toEqual(['you: By you']);
    expect(who([src('s1', 'b')])).toEqual(['host: By Desk']);
    expect(who([src('s1', 'a')])).toEqual(['guest: By Maya']);
    expect(who([src('s1', 'a', { by: 'me' })])).toEqual(['guest: Maya’s', 'you: added by you']);
    expect(who([src('s1', 'a'), src('s2', 'me')])).toEqual(['you: By you and Maya']);
  });
  it('away only when every owner is away; a source that cannot play here gives way to one that can; the playing source wins', () => {
    const r = row('Glass Tide', [src('s1', 'a', { away: 'drop' }), src('s2', 'b')]);
    expect(viewOf(r, deps)).toMatchObject({ state: 'ok', src: { sid: 's2' } });
    expect(viewOf(row('Glass Tide', [src('s1', 'a', { away: 'tap' })]), deps).state).toBe('away');
    const two = row('Glass Tide', [src('s1', 'a'), src('s2', 'b')]);
    expect(viewOf(two, { ...deps, blocked: (s) => (s.sid === 's1' ? 'decode' : null) as never })).toMatchObject({ state: 'ok', src: { sid: 's2' } });
    expect(viewOf(row('X', [src('s1', 'a')]), { ...deps, blocked: () => 'decode' as never }).state).toBe('cant');
    expect(viewOf(two, { ...deps, now: 's2' }).src.sid).toBe('s2');
  });
  it('"Added" search: every word, in the title, artist or the owner’s name', () => {
    const vs = [viewOf(row('Glass Tide', [src('s1', 'a')]), deps), viewOf(row('Paper Comets', [src('s2', 'b')]), deps)];
    expect(matchRows(vs, '').length).toBe(2);
    expect(matchRows(vs, ' glass maya ').map((v) => v.row.title)).toEqual(['Glass Tide']);
    expect(matchRows(vs, 'glass desk')).toEqual([]);
    const ft = viewOf({ ...row('Glass Tide', [src('s1', 'a')]), ft: ['Ida Lune'] }, deps);
    expect(matchRows([ft], 'ida')).toHaveLength(1); // (a featured artist too)
  });
  it('received words go when whole', () => {
    expect([null, 0, 0.456, 1].map(arrivedWords)).toEqual(['', ' · getting it', ' · 45 % here', '']);
  });
  it('a lighter copy that is here is not called the song', () => {
    const st = (held: number) => ({ held, blocks: 10, complete: held === 10 });
    expect(arrivingOf(null, [st(10), null])).toEqual({ share: 1, light: true });
    expect(arrivingOf(st(3), [st(1), null])).toEqual({ share: 0.3, light: false });
    expect(arrivingOf(st(10), [st(10)])).toEqual({ share: 1, light: false });
    expect(arrivingOf(null, [undefined])).toBeNull();
    expect([{ share: 1, light: true }, { share: 1, light: false }, { share: 0.5, light: true }, null].map(hereWords)).toEqual([' · lighter copy here', ' · here', ' · 50 % here', '']);
  });
});

/* ───────────── keep a copy ───────────── */
describe('M13 WP-H keep a copy', () => {
  it('names the file from the tags and the real format', () => {
    const r = { title: 'Glass: Tide?', artist: 'Kestrel Vane' };
    expect(keptFileName(r, { mime: 'audio/ogg', codec: 'opus', container: 'ogg' })).toMatch(/Glass.*Tide.*\.opus$/);
    expect(keptFileName(r, { mime: 'audio/mpeg' })).toMatch(/\.mp3$/);
    expect(keptFileName(r, { mime: 'audio/mp4', container: 'mp4' })).toMatch(/\.m4a$/);
    expect(keptFileName(r, { mime: 'audio/mpeg' })).not.toMatch(/[:?]/);
  });
  it('the saved bytes are the shared ones, or nothing is saved', async () => {
    const bytes = new Uint8Array([1, 2, 3, 4]);
    const hash = createHash('sha256').update(bytes).digest('hex');
    const own = new Blob([bytes]);
    const f = await originalFile(row('Glass Tide', []), src('s1', 'a', { hash }), { own, bytes: null });
    expect(new Uint8Array(await f.blob.arrayBuffer())).toEqual(bytes);
    await expect(originalFile(row('Glass Tide', []), src('s1', 'a', { hash: H('b') }), { own, bytes: null })).rejects.toMatchObject({ why: 'mismatch' });
    const stuck = { open: () => new Promise(() => {}), whole: () => new Promise(() => {}), hub: { fetcher: { stats: () => null } } };
    await expect(originalFile(row('Glass Tide', []), src('s1', 'a', { hash }), { own: null, bytes: stuck as never, stallMs: 300 })).rejects.toBeInstanceOf(KeepError);
  });
});

/* ───────────── the session's queue ───────────── */
describe('M13 WP-H Play next / Add to queue', () => {
  const rows = ['q0001', 'q0002', 'q0003', 'q0004'].map((s) => row(`Song ${s}`, [src(s, 'host')]));
  const at = (s: string) => rowWithSource(rows, s)!;
  const mk = () => {
    const sent: Timeline[] = [];
    const g = createGovernor({ now: () => 1000, me: () => 'host', members: () => [], rowOf: at, publish: (t: Timeline) => void sent.push(t), beat: () => {}, media: () => null, inSession: () => true, knobs: {}, log: () => {}, epoch: 'ep01' } as unknown as GovernorDeps);
    return { g, sent };
  };
  const order = (g: ReturnType<typeof createGovernor>) => (g.dump().queue as LibRow[]).map((r) => r.src[0].sid);
  it('idle: Play next plays it, the end of the queue only takes it in; playing: next goes right after, end goes last; a waiting song moves instead of doubling', () => {
    const { g, sent } = mk();
    g.enqueue([at('q0001')], 'end');
    expect(sent).toEqual([]);
    expect(order(g)).toEqual(['q0001']);
    g.request('play');
    expect(sent.at(-1)).toMatchObject({ phase: 'gate', row: { src: [{ sid: 'q0001' }] } });
    const n = sent.length;
    g.enqueue([at('q0002')], 'end');
    g.enqueue([at('q0003')], 'next');
    expect(order(g)).toEqual(['q0001', 'q0003', 'q0002']);
    g.enqueue([at('q0002')], 'next'); // (behind the one that is there)
    expect(order(g)).toEqual(['q0001', 'q0003', 'q0002']);
    g.enqueue([at('q0004')], 'end');
    g.editQueue('next', ['q0002']); // (its own key takes it to the top)
    expect(order(g)).toEqual(['q0001', 'q0002', 'q0003', 'q0004']);
    g.editQueue('next', ['q0004']); // (from the end: behind the ones in Play next)
    expect(order(g)).toEqual(['q0001', 'q0002', 'q0003', 'q0004']);
    expect(g.queueView().next.map((x) => !!x.h)).toEqual([true, true, true]);
    expect(sent.length).toBe(n); // nothing that plays was disturbed
    expect(g.timeline()).toMatchObject({ i: 0, n: 4 });
  });
});

/* ───────────── P10 / P11 requests ───────────── */
describe('M13 WP-H asking for P10 / P11', () => {
  it('they are askable, named in words, and stay out of the nine', () => {
    expect([P10, P11, 'P1', 'P99'].map(isAnyPower)).toEqual([true, true, true, false]);
    expect(POWERS).toHaveLength(9);
    expect(powerInfo(P11).name.length).toBeGreaterThan(3);
    expect(powerWords(P10)).toBe('adding songs from your device');
    const book = addRequest({ open: [], denied: [] }, { member: 'm1', name: 'Pocket', power: P11, what: 'change the sound', at: 1, id: 1 });
    expect(book.open[0]).toMatchObject({ power: P11, minimised: false });
  });
});

/* ───────────── wiring on a fake room ───────────── */
type Handler = (d: unknown, from: { memberId: string; peerId: string; name: string; viaRelay: boolean }) => void;
type Schema = { safeParse(d: unknown): { success: boolean; data?: unknown } };
function net(names: Record<string, string>) {
  const rooms = new Map<string, { hs: Map<string, Set<Handler>>; subs: Set<() => void> }>(Object.keys(names).map((k) => [k, { hs: new Map(), subs: new Set() }]));
  const members = Object.fromEntries(Object.entries(names).map(([id, name]) => [id, { id, name }]));
  const pages: string[] = [];
  const room = (id: string) => ({
    me: id,
    routeTo: () => ['bus:x'],
    getSnapshot: () => ({ me: { memberId: id }, status: { kind: 'in-room' }, room: { owner: 'host', members }, online: new Set(Object.keys(names)) }),
    clock: () => ({ rtt: 20, offset: 0, now: () => Date.now() }),
    subscribe: (l: () => void) => (rooms.get(id)!.subs.add(l), () => void rooms.get(id)!.subs.delete(l)),
    channel(name: string, schema: Schema) {
      const hs = rooms.get(id)!.hs.get(name) ?? new Set<Handler>();
      rooms.get(id)!.hs.set(name, hs);
      return {
        name,
        send(d: unknown, to?: string | readonly string[]) {
          if (!schema.safeParse(d).success) throw new Error('schema');
          const raw = JSON.stringify(d);
          if ((d as { t: string }).t === 'page') pages.push(id);
          for (const t of to === undefined ? [...rooms.keys()].filter((k) => k !== id) : [to].flat())
            setTimeout(() => rooms.get(t as string)?.hs.get(name)?.forEach((h) => h(JSON.parse(raw), { memberId: id, peerId: id, name: names[id], viaRelay: false })), 0);
          return true;
        },
        on: (h: Handler) => (hs.add(h), () => void hs.delete(h)),
        close: () => hs.clear(),
      };
    },
  });
  return Object.assign((id: string) => attachSessionLibrary(room(id) as unknown as PeerRoom, id === 'host' ? 'host' : 'guest', null, () => {}), { pages });
}
const g = globalThis as unknown as { window?: unknown };
g.window ??= globalThis;

describe('M13 WP-H wiring: powers, Whole and "ask to add"', () => {
  it('P10 / P11 for one guest: the panel’s switches reach that guest only', async () => {
    const join = net({ host: 'Desk', ga: 'Pocket', gb: 'Tablet' });
    const [h, a, b] = [await join('host'), await join('ga'), await join('gb')];
    hostRules.setPreset('dj');
    await wait(80);
    expect([a.may('P10'), a.may('P11'), h.may('P11')]).toEqual([true, false, true]);
    h.setGuest('ga', 'P11', true);
    h.setSession('P10', false);
    await wait(80);
    expect([a.may('P10'), a.may('P11'), b.may('P10'), b.may('P11')]).toEqual([false, true, false, false]);
    expect([h.sessionMay('P10'), h.guestRule('ga'), h.guestRule('gb')]).toEqual([false, { P11: true }, {}]);
    h.setGuest('ga', 'P11', 'session');
    await wait(80);
    expect(a.may('P11')).toBe(false);
    for (const x of [h, a, b] as SessionLibrary[]) await x.end();
  });
  it('a guest whose library loads late (after the host’s first word was lost) still learns its powers and "0 songs"', async () => {
    hostRules.setPreset('dj');
    const join = net({ host: 'Desk', ga: 'Pocket' });
    const h = await join('host');
    await wait(60); // the host already sent the head; nobody was listening
    const a = await join('ga');
    await wait(3400); // (it asks on a room change, or every 3 s)
    expect([a.head()?.total, a.may('P10')]).toEqual([0, true]);
    expect(join.pages.length).toBeLessThanOrEqual(2); // and does not keep asking
    for (const x of [h, a]) await x.end();
  });
  it('a song found with Whole can be asked for only after that member allowed the search; its "Not now" changes nothing', async () => {
    vi.spyOn(libraryStore, 'get').mockReturnValue({ ...libraryStore.get(), tracks: [track('Glass Tide')] });
    const join = net({ host: 'Desk', ga: 'Pocket' });
    const [h, a] = [await join('host'), await join('ga')];
    const song = { key: track('Glass Tide').trackKey, title: 'Glass Tide' };
    h.askToAdd('ga', song);
    await wait(40);
    expect(a.addAsks()).toEqual([]);
    expect(await h.wantWhole('ga', true)).toBe('asking');
    await wait(200);
    a.answerWhole('host', false);
    await vi.waitFor(() => expect(h.wholeState('ga')).toBe('denied'), 5000); // (as long as a busy PC needs)
    expect([h.wholeState('ga'), a.wholeAnswers()]).toEqual(['denied', [{ from: 'host', name: 'Desk', ok: false }]]);
    a.answerWhole('host', true);
    await vi.waitFor(() => expect(h.wholeState('ga')).toBe('on'), 5000);
    expect(h.wholeState('ga')).toBe('on');
    h.askToAdd('ga', song);
    h.askToAdd('ga', { key: 'nova reed|not mine|45', title: 'Not Mine' });
    await vi.waitFor(() => expect(a.addAsks()).toHaveLength(1), 5000);
    await wait(40); // (the second one was refused: it never comes)
    expect(a.addAsks()).toEqual([{ from: 'host', name: 'Desk', ...song }]);
    await a.answerAdd(a.addAsks()[0], false);
    expect([a.addAsks().length, a.shared().size, h.list().total]).toEqual([0, 0, 0]);
    for (const x of [h, a]) await x.end();
  });
});
