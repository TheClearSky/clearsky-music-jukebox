import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import type { Track } from '@/library/model';
import { buildCopies, folderCtx } from '@/library/copies';
import { FACET_KINDS, NO_FILTERS, toggle, type Ctx, type FacetKind, type Filters } from '@/library/filters';
import type { SmartTags } from '@/understand/smart';
import { createCollections } from '@/collections/collections';
import { openLibraryDb } from '@/library/db';
import {
  compactFilters, createFilterPresets, expandFilters, filtersName, isPresetOn, parsePresets, runPreset, saveSnapshotWith, smartPlaylists, snapshotKeys, uniqueName,
  type FilterPreset,
} from '@/collections/filterPresets';
import { quickParse, uiQuick } from '@/chat/quick';
import { findPresetByName, plan } from '@/chat/tools';
import { validateCall, changesPlayback } from '@/chat/schema';
import type { ChatDeps } from '@/chat/deps';

/*
 * M11 WP2 (save filter results as a playlist), WP3 (filter presets) and M11b (a preset also shows in Playlists as a live
 * playlist, ticked by default). Made-up songs only.
 */
const mk = (folderId: string, fileKey: string, trackKey: string, title: string, artist: string, extra: Partial<Track> = {}): Track =>
  ({ folderId, fileKey, trackKey, title, artist, featuring: [], durationMs: 200_000, album: null, genres: [], raw: { title: null }, coverId: null, unplayable: false, ...extra }) as unknown as Track;

const LIB = [
  mk('fA', '01 Paper Comets.opus', 'k1', 'Paper Comets', 'Marlow Kite'),
  mk('fA', 'Slow/02 Tin Lanterns.opus', 'k2', 'Tin Lanterns (chill)', 'Marlow Kite'),
  mk('fA', '03 Velvet Static.opus', 'k3', 'Velvet Static', 'Ivo Marsh', { durationMs: 150_000 }),
  mk('fB', 'Glass Orchard.mp3', 'k4', 'Glass Orchard', 'Lumen Fox', { genres: ['Synthwave'] }),
  mk('fB', 'Paper Comets.mp3', 'k1', 'Paper Comets', 'Marlow Kite'), // a second copy of k1, in another folder
];
const SHOWN = LIB.filter((_t, i) => i !== 4); // the library shows one copy per song
const copies = buildCopies(LIB);
const tag = (energy: SmartTags['energy'], tempo: SmartTags['tempo']): SmartTags =>
  ({ tempo, felt: null, intro: 'instant', introSec: 1, moments: ['drop'], shape: 'builds', energy, energyScore: 0.5, analysed: true, profiled: true }) as SmartTags;
const TAGS = new Map<string, SmartTags>([['k1', tag('intense', 'fast')], ['k2', tag('calm', 'slow')], ['k3', tag('intense', 'medium')], ['k4', tag('steady', 'fast')]]);
const ctxWith = (likes: string[] = [], playlists: { id: string; name: string; items: string[] }[] = []): Ctx => ({
  likes: new Set(likes),
  playlists: playlists.map((p) => ({ ...p, createdAt: 0, updatedAt: 0 })),
  smart: { tags: TAGS },
  folders: folderCtx(copies, new Map([['fA', 'Harbour Lights'], ['fB', 'Road Mix']])),
});
const LABELS: Record<string, string> = { 'marlow kite': 'Marlow Kite', 'ivo marsh': 'Ivo Marsh', intense: 'Intense', fast: 'Fast', chill: 'Chill', short: 'Under 3 min', fB: 'Road Mix', 'fA/Slow': 'Harbour Lights › Slow', liked: 'Liked songs', synthwave: 'Synthwave', drop: 'With a drop' };
const label = (_k: FacetKind, v: string) => LABELS[v] ?? v;
const f = (...pairs: [FacetKind, string][]): Filters => pairs.reduce((acc, [k, v]) => toggle(acc, k, v), NO_FILTERS);

function memPresets() {
  let stored: unknown = undefined;
  let n = 0;
  const make = () => createFilterPresets({ read: async () => structuredClone(stored), write: async (v) => void (stored = structuredClone(v)), now: () => 1000 + n, uid: () => `p${++n}` });
  return { make, stored: () => stored };
}

describe('WP2 save these songs as a playlist (a frozen snapshot)', () => {
  it('keeps each song once, in shown order', () => {
    expect(snapshotKeys([LIB[1], LIB[0], LIB[4], LIB[1], LIB[3]])).toEqual(['k2', 'k1', 'k4']);
  });

  it('names it from the filters, like the sentence reads, and shortens long names', () => {
    expect(filtersName(f(['energy', 'intense'], ['artist', 'marlow kite']), label)).toBe('Intense songs by Marlow Kite');
    expect(filtersName(f(['vibe', 'chill'], ['tempo', 'fast'], ['duration', 'short'], ['playlist', 'liked']), label)).toBe('Chill, fast songs, under 3 min, from Liked songs');
    expect(filtersName(f(['folder', 'fA/Slow']), label)).toBe('Songs in Harbour Lights › Slow');
    expect(filtersName(f(['duration', 'short'], ['playlist', 'liked']), label)).toBe('Songs under 3 min, from Liked songs');
    expect(filtersName(NO_FILTERS, label, 'rain')).toBe('Songs matching “rain”');
    expect(filtersName(NO_FILTERS, label)).toBe('All songs');
    const long = filtersName(f(['artist', 'marlow kite'], ['artist', 'ivo marsh'], ['genre', 'synthwave'], ['moment', 'drop'], ['folder', 'fB']), label, 'velvet static night');
    expect(long.length).toBeLessThanOrEqual(60);
    expect(long.endsWith('…')).toBe(true);
    expect(long.startsWith('Songs by Marlow Kite or Ivo Marsh')).toBe(true);
  });

  it('adds (2), (3) when the name is taken', () => {
    expect(uniqueName('Chill songs', ['Gym'])).toBe('Chill songs');
    expect(uniqueName('Chill songs', ['chill songs', 'Chill songs (2)'])).toBe('Chill songs (3)');
  });

  it('saves once into the real playlists store, each song once; nothing when no song shows', async () => {
    const db = await openLibraryDb(`m11-wp2-${Math.random()}`);
    const col = createCollections(async () => db);
    await col.load();
    const deps = { playlistNames: () => col.get().playlists.map((p) => p.name), createPlaylist: (n: string, k: string[]) => col.createPlaylist(n, k) };
    const c = { filters: f(['artist', 'marlow kite']), query: '', shown: [LIB[0], LIB[1], LIB[4]], label };
    const a = await saveSnapshotWith(deps, c);
    expect(a).toMatchObject({ name: 'Songs by Marlow Kite', count: 2 });
    expect(col.get().playlists.find((p) => p.id === a!.id)!.items).toEqual(['k1', 'k2']);
    // A second save under the same filters gets its own name; the first is not touched (a frozen snapshot).
    const b = await saveSnapshotWith(deps, { ...c, shown: [LIB[1]] });
    expect(b!.name).toBe('Songs by Marlow Kite (2)');
    expect(col.get().playlists.find((p) => p.id === a!.id)!.items).toEqual(['k1', 'k2']);
    expect(await saveSnapshotWith(deps, { ...c, shown: [] })).toBeNull();
    // Undo = the toast deletes the new playlist again.
    await col.deletePlaylist(b!.id);
    expect(col.get().playlists.map((p) => p.name)).toEqual(['Songs by Marlow Kite']);
  });
});

describe('WP3 filter presets', () => {
  const ALL = f(
    ['artist', 'marlow kite'], ['duration', 'mid'], ['vibe', 'chill'], ['genre', 'synthwave'], ['playlist', 'liked'], ['folder', 'fA/Slow'], ['folder', 'fB'],
    ['tempo', 'fast'], ['energy', 'intense'], ['intro', 'instant'], ['moment', 'drop'], ['shape', 'builds'],
  );

  it('round-trips every facet kind (folder and the measured kinds too) and the search words through storage', async () => {
    const mem = memPresets();
    const a = mem.make();
    await a.load();
    const p = await a.save({ name: '  Gym  ', filters: ALL, query: ' rain ', show: true });
    expect(p).toMatchObject({ name: 'Gym', query: 'rain', show: true });
    await a.flush();
    // Every kind was stored (12 kinds in use + none empty), and nothing but the kinds in use.
    expect(Object.keys(compactFilters(ALL)).sort()).toEqual([...FACET_KINDS].sort());
    const b = mem.make();
    await b.load();
    const back = b.get().presets[0];
    expect(expandFilters(back.filters)).toEqual(ALL);
    expect(isPresetOn(back, ALL, 'Rain')).toBe(true);
    expect(isPresetOn(back, toggle(ALL, 'folder', 'fB'), 'rain')).toBe(false);
    expect(isPresetOn(back, ALL, '')).toBe(false);
  });

  it('stores only the kinds in use; unknown kinds from a newer app are kept but ignored when applied', () => {
    expect(compactFilters(f(['vibe', 'chill']))).toEqual({ vibe: ['chill'] });
    const e = expandFilters({ vibe: ['chill'], mood: ['x'] } as never);
    expect(e.vibe).toEqual(['chill']);
    expect((e as Record<string, unknown>).mood).toBeUndefined();
    expect(parsePresets({ v: 1, presets: [{ id: 'a', name: 'A', filters: { mood: ['x'] }, createdAt: 1, updatedAt: 1 }, { nope: 1 }, null] })).toEqual([
      { id: 'a', name: 'A', query: '', filters: { mood: ['x'] }, show: true, createdAt: 1, updatedAt: 1 },
    ]);
    expect(parsePresets(undefined)).toEqual([]);
  });

  it('renames, hides from Playlists, removes and restores (Undo)', async () => {
    const mem = memPresets();
    const s = mem.make();
    const p = await s.save({ name: 'Focus', filters: f(['vibe', 'chill']), query: '' });
    expect(s.rename(p.id, 'Deep focus')!.name).toBe('Deep focus');
    expect(s.rename(p.id, '   ')).toBeNull();
    s.setShow(p.id, false);
    expect(s.get().presets[0].show).toBe(false);
    const gone = s.remove(p.id)!;
    expect(s.get().presets).toEqual([]);
    s.restore(gone);
    await s.flush();
    const again = mem.make();
    await again.load();
    expect(again.get().presets.map((x) => [x.name, x.show])).toEqual([['Deep focus', false]]);
  });
});

describe('M11b presets as live playlists', () => {
  it('"Also show in Playlists" is ticked by default; unticked = filters only, not in Playlists', async () => {
    const s = memPresets().make();
    const on = await s.save({ name: 'Gym', filters: f(['energy', 'intense']), query: '' });
    const off = await s.save({ name: 'Quiet', filters: f(['energy', 'calm']), query: '', show: false });
    expect(on.show).toBe(true);
    expect(off.show).toBe(false);
    expect(smartPlaylists(s.get().presets).map((p) => p.name)).toEqual(['Gym']);
    s.setShow(off.id, true);
    expect(smartPlaylists(s.get().presets).map((p) => p.name).sort()).toEqual(['Gym', 'Quiet']);
  });

  it('re-runs the filters every time: likes, playlists, folders and measured tags are read now, each song once', () => {
    const p: Pick<FilterPreset, 'query' | 'filters'> = { query: '', filters: compactFilters(f(['playlist', 'liked'], ['energy', 'intense'])) };
    const search = (q: string) => SHOWN.filter((t) => t.title.toLowerCase().includes(q.toLowerCase()));
    const run = (likes: string[]) => runPreset(p, { songs: SHOWN, search, ctx: ctxWith(likes) }).map((t) => t.trackKey);
    expect(run(['k1'])).toEqual(['k1']);
    // A like later: the same preset now finds two songs (nothing was stored).
    expect(run(['k1', 'k3'])).toEqual(['k1', 'k3']);
    // Folder: k1 has a copy in Road Mix, so it matches there, and shows once.
    const byFolder = runPreset({ query: '', filters: { folder: ['fB'] } }, { songs: SHOWN, search, ctx: ctxWith() }).map((t) => t.trackKey);
    expect(byFolder).toEqual(['k1', 'k4']);
    // Search words narrow first, then the filters.
    const withQuery = runPreset({ query: 'paper', filters: { tempo: ['fast'] } }, { songs: SHOWN, search, ctx: ctxWith() }).map((t) => t.trackKey);
    expect(withQuery).toEqual(['k1']);
    // A song added to the library later joins at once.
    const more = [...SHOWN, mk('fB', 'New.mp3', 'k9', 'Neon Wake', 'Marlow Kite')];
    const byArtist = { query: '', filters: { artist: ['marlow kite'] } };
    expect(runPreset(byArtist, { songs: SHOWN, search, ctx: ctxWith() }).length).toBe(2);
    expect(runPreset(byArtist, { songs: more, search, ctx: ctxWith() }).length).toBe(3);
    // A saved playlist filter follows that playlist's songs as they are now.
    const inList = { query: '', filters: { playlist: ['pl'] } };
    expect(runPreset(inList, { songs: SHOWN, search, ctx: ctxWith([], [{ id: 'pl', name: 'Road', items: ['k4'] }]) }).map((t) => t.trackKey)).toEqual(['k4']);
    expect(runPreset(inList, { songs: SHOWN, search, ctx: ctxWith([], [{ id: 'pl', name: 'Road', items: ['k4', 'k2'] }]) }).map((t) => t.trackKey)).toEqual(['k2', 'k4']);
  });
});

describe('chat: "apply my gym filters"', () => {
  const ui = (t: string) => {
    const r = quickParse(t);
    return r?.calls.map((c) => `${c.name} ${JSON.stringify(c.args)}`).join(' | ') ?? null;
  };

  it('quick rules and commands', () => {
    expect(ui('apply my gym filters')).toBe('applyFilters {"preset":"gym"}');
    expect(ui('Use the Late Night filters')).toBe('applyFilters {"preset":"late night"}');
    expect(ui('gym filters lagao')).toBe('applyFilters {"preset":"gym"}');
    expect(ui('show my saved filters')).toBe('applyFilters {}');
    expect(ui('/filters')).toBe('applyFilters {}');
    expect(ui('/filters road trip')).toBe('applyFilters {"preset":"road trip"}');
    // Before the model too (uiQuick), and the singular "filter" stays a sound effect.
    expect(uiQuick('apply my gym filters')?.calls[0].name).toBe('applyFilters');
    expect(quickParse('apply the lo-fi filter')?.calls[0].name).not.toBe('applyFilters');
    expect(changesPlayback({ name: 'applyFilters', args: {} })).toBe(false);
    expect(validateCall({ name: 'applyFilters', arguments: { preset: 'gym' } }).ok).toBe(true);
  });

  it('finds the preset by name and applies it; unknown names list what there is', async () => {
    const applied: string[] = [];
    const logs: string[] = [];
    const deps = {
      player: () => ({ current: null, position: 0, duration: 0, playing: false, upNext: [], listLabel: '', shuffle: false }),
      filterPresets: () => [{ id: 'p1', name: 'Gym evenings' }, { id: 'p2', name: 'Focus' }],
      applyPreset: (id: string) => void applied.push(id),
      log: (t: string, d: string) => void logs.push(`${t}: ${d}`),
    } as unknown as ChatDeps;
    const run = async (args: Record<string, unknown>) => {
      const v = validateCall({ name: 'applyFilters', arguments: args });
      if (!v.ok) throw new Error(v.error);
      return plan(v.call, deps, { temp: null });
    };
    expect(await run({ preset: 'gym' })).toEqual({ kind: 'reply', text: 'Showing your “Gym evenings” filters on Songs.' });
    expect(applied).toEqual(['p1']);
    expect(logs).toEqual(['applyFilters: Gym evenings']);
    expect(await run({ preset: 'my focus filters' })).toMatchObject({ kind: 'reply' });
    expect(applied).toEqual(['p1', 'p2']);
    expect(await run({ preset: 'party' })).toEqual({ kind: 'error', text: 'You have no saved filters called “party”. Yours: Gym evenings, Focus.' });
    expect(await run({})).toEqual({ kind: 'reply', text: 'Your saved filters: Gym evenings, Focus.' });
    expect(findPresetByName([{ name: 'Gym' }, { name: 'Gym evenings' }], 'GYM')?.name).toBe('Gym');
    const none = { ...deps, filterPresets: () => [] } as unknown as ChatDeps;
    expect(await plan({ name: 'applyFilters', args: { preset: 'gym' } }, none, { temp: null })).toMatchObject({ kind: 'reply', text: expect.stringContaining('no saved filters yet') });
  });
});
