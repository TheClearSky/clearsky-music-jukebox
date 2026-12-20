import { useEffect, useSyncExternalStore } from 'react';
import { labelsOf, rememberLabels, valueKey } from '@/library/filterNames';
import { FACET_KINDS, NO_FILTERS, activeCount, applyFilters, splitMissing, type Ctx, type FacetKind, type Filters, type Option } from '@/library/filters';
import type { Track } from '@/library/model';
import { uniqKeys } from '@/library/copies';
import { onTabs, tellTabs } from '@/lib/tab';

/**
 * M11 WP2 + WP3 + M11b (2026-12-13: "is there a way to save results of current filters as a playlist or save filters as
 * a preset that i can just apply next time directly?"; 2026-12-19 M11b: a saved preset gets "Also show in Playlists",
 * ticked by default).
 *
 *   WP2 snapshot  the songs the filters show NOW, frozen into a normal saved playlist (each song once, by trackKey),
 *                 named from the filters ("Chill songs by Marlow Kite"); rename it on its page like any playlist.
 *   WP3 preset    the filters themselves (search words + every facet kind: artist, length, vibe, genre, playlist,
 *                 folder and the measured tempo / energy / start / drop / shape) under a name. Applying one sets the
 *                 Songs screen's filters to it in one tap.
 *   M11b          a preset with `show` on is ALSO a live "smart" playlist in the Playlists tab: its songs are found again
 *                 from the filters every time it is opened or played (`runPreset`), never stored.
 *
 * Stored as ONE small record in the library database's `meta` store (key `filterPresets`): no new store, no database
 * version change (non-destructive). A record from a newer app with kinds this one does not know keeps them on write
 * (they are carried, only ignored when applied).
 *
 * Pure parts first (unit tested in src/__tests__/m11-wp23-filters.test.ts), then the store, then the app's instance.
 */

export const PRESETS_META_KEY = 'filterPresets';
/** M11b default (one switch): a new preset also shows in Playlists unless the box is unticked. */
export const PRESET_SHOW_DEFAULT = true;

/** Only the kinds that hold something (a preset made before a new kind existed simply lacks it). */
export type StoredFilters = Partial<Record<string, string[]>>;
export type FilterPreset = {
  id: string;
  name: string;
  /** The search words ('' = none). */
  query: string;
  filters: StoredFilters;
  /** The names of its values ("folder:<id>" -> "Road Mix"): an id that is gone must still have a name (2026-12-20). */
  labels?: Record<string, string>;
  /** M11b: also a live playlist in the Playlists tab. */
  show: boolean;
  createdAt: number;
  updatedAt: number;
};
export type PresetsState = { ready: boolean; presets: FilterPreset[] };
type Persisted = { v: 1; presets: FilterPreset[] };

/* ---------------- pure ---------------- */

/** The non-empty kinds, values each once (what a preset stores). */
export function compactFilters(f: Filters): StoredFilters {
  const out: StoredFilters = {};
  for (const k of FACET_KINDS) if (f[k]?.length) out[k] = [...new Set(f[k])];
  return out;
}
/** A preset's filters as the screen's full Filters (unknown kinds are left out, missing kinds empty). */
export function expandFilters(s: StoredFilters): Filters {
  const out: Filters = { ...NO_FILTERS };
  for (const k of FACET_KINDS) {
    const v = s[k];
    if (Array.isArray(v)) out[k] = v.filter((x): x is string => typeof x === 'string');
  }
  return out;
}
const sameSet = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x) => b.includes(x));
/** Are these filters + search words exactly this preset? (the preset key shows as "on") */
export function isPresetOn(p: FilterPreset, f: Filters, query: string): boolean {
  if (p.query.trim().toLowerCase() !== query.trim().toLowerCase()) return false;
  const e = expandFilters(p.filters);
  return FACET_KINDS.every((k) => sameSet(e[k], f[k]));
}
/** The saved filters that are exactly these, if any: the same filters are not saved twice (2026-12-20). */
export const savedAs = (presets: readonly FilterPreset[], f: Filters, query: string): FilterPreset | undefined => presets.find((p) => isPresetOn(p, f, query));
export const isEmptyPreset = (f: Filters, query: string) => activeCount(f) === 0 && !query.trim();

const joinOr = (xs: string[]) => (xs.length <= 2 ? xs.join(' or ') : `${xs.slice(0, 2).join(', ')} or ${xs.length - 2} more`);
const low = (s: string) => (/^[A-Z][a-z]/.test(s) && !/\s[A-Z]/.test(s) ? s.toLowerCase() : s);
const cap = (s: string) => s.replace(/^\p{Ll}/u, (c) => c.toUpperCase());

/**
 * A name read off the filters, like the sentence says it: "Chill songs by Marlow Kite", "Fast, intense songs, under 3 min,
 * from Liked songs", "Songs matching “rain”", "All songs". Kept to `max` characters (cut at a word, then "…").
 */
export function filtersName(f: Filters, label: (k: FacetKind, v: string) => string, query = '', max = 60): string {
  const names = (k: FacetKind) => f[k].map((v) => label(k, v));
  const adj = [names('vibe'), names('tempo'), names('energy')].filter((x) => x.length).map((x, i) => (i ? joinOr(x.map(low)) : joinOr(x)));
  const parts: string[] = [adj.length ? `${adj.join(', ')} songs` : 'Songs'];
  if (f.artist.length) parts[0] += ` by ${joinOr(names('artist'))}`;
  if (query.trim()) parts[0] += ` matching “${query.trim()}”`;
  const tail: string[] = [];
  if (f.duration.length) tail.push(joinOr(names('duration').map((x) => x.toLowerCase())));
  for (const k of ['intro', 'moment', 'shape'] as const) if (f[k].length) tail.push(joinOr(names(k).map(low)));
  if (f.genre.length) tail.push(`in ${joinOr(names('genre'))}`);
  if (f.playlist.length) tail.push(`from ${joinOr(names('playlist'))}`);
  if (f.folder.length) tail.push(`in ${joinOr(names('folder'))}`);
  // A bare "Songs" reads straight into its first part: "Songs in Road Mix", "Songs under 3 min, from Liked songs".
  let name = parts[0] === 'Songs' && tail.length ? [`Songs ${tail[0]}`, ...tail.slice(1)].join(', ') : [parts[0], ...tail].join(', ');
  if (name === 'Songs') name = 'All songs';
  name = cap(name);
  if (name.length <= max) return name;
  const cut = name.slice(0, max - 1);
  const sp = cut.lastIndexOf(' ');
  return `${(sp > max / 2 ? cut.slice(0, sp) : cut).replace(/[\s,;:·]+$/, '')}…`;
}

/** `base`, or "base (2)", "base (3)" when taken (case ignored). */
export function uniqueName(base: string, taken: Iterable<string>): string {
  const t = new Set([...taken].map((x) => x.trim().toLowerCase()));
  if (!t.has(base.trim().toLowerCase())) return base;
  for (let n = 2; ; n++) if (!t.has(`${base} (${n})`.toLowerCase())) return `${base} (${n})`;
}

/** WP2: the trackKeys a snapshot holds: the shown songs in shown order, each song once (M11 WP5). */
export const snapshotKeys = (shown: readonly Pick<Track, 'trackKey'>[]): string[] => uniqKeys(shown.map((t) => t.trackKey));

/**
 * WP2: save the shown songs as a normal playlist under a name read off the filters ("(2)" when taken). Null when the
 * filters show no songs. `d` = the collections store (tests pass their own).
 */
export async function saveSnapshotWith(
  d: { playlistNames(): readonly string[]; createPlaylist(name: string, keys: string[]): Promise<{ id: string; name: string }> },
  c: { filters: Filters; query: string; shown: readonly Pick<Track, 'trackKey'>[]; label: (k: FacetKind, v: string) => string },
): Promise<{ id: string; name: string; count: number } | null> {
  const keys = snapshotKeys(c.shown);
  if (!keys.length) return null;
  const p = await d.createPlaylist(uniqueName(filtersName(c.filters, c.label, c.query), d.playlistNames()), keys);
  return { id: p.id, name: p.name, count: keys.length };
}

/** M11b: the presets that are also live playlists in the Playlists tab ("Also show in Playlists" ticked). */
export const smartPlaylists = (ps: readonly FilterPreset[]) => ps.filter((p) => p.show);

/**
 * M11b: a preset's songs NOW, as the Songs screen would show them with it applied: the search words narrow the library
 * first (`search`), then the filters (`ctx` = likes, playlists, folders, measured tags). Each song once.
 */
export function runPreset<T extends Track>(p: Pick<FilterPreset, 'query' | 'filters'>, o: { songs: readonly T[]; search: (q: string) => readonly T[]; ctx: Ctx; /** The loaded library: a filter it does not have (any more) is skipped. Absent = nothing is skipped. */ library?: readonly Track[] }): T[] {
  const base = p.query.trim() ? o.search(p.query.trim()) : o.songs;
  const seen = new Set<string>();
  return applyFilters(base, o.library ? splitMissing(expandFilters(p.filters), o.ctx, [o.library]).live : expandFilters(p.filters), o.ctx).filter((t) => !seen.has(t.trackKey) && (seen.add(t.trackKey), true));
}

/**
 * What the library knows about a preset's values, written into it: the current names (a renamed playlist), and a folder
 * that was linked again (it gets a new id) is found by its name when exactly one folder has that name. The same object
 * when nothing changed.
 */
export function learnPreset(p: FilterPreset, opts: readonly Pick<Option, 'kind' | 'value' | 'label'>[], byKey = optionMap(opts)): FilterPreset {
  let filters = p.filters;
  const labels = { ...p.labels };
  let changed = false;
  for (const [kind, values] of Object.entries(p.filters)) {
    for (const v of values ?? []) {
      const key = valueKey(kind, v);
      const now = byKey.get(key);
      if (now !== undefined) {
        if (now !== v && labels[key] !== now) (labels[key] = now), (changed = true);
      } else if (kind === 'folder' && labels[key]) {
        const same = opts.filter((o) => o.kind === 'folder' && o.label === labels[key]);
        if (same.length !== 1) continue;
        filters = { ...filters, folder: [...new Set((filters.folder ?? []).map((x) => (x === v ? same[0].value : x)))] };
        labels[valueKey('folder', same[0].value)] = same[0].label;
        delete labels[key];
        changed = true;
      }
    }
  }
  return changed ? { ...p, filters, labels } : p;
}
const optionMap = (opts: readonly Pick<Option, 'kind' | 'value' | 'label'>[]) => new Map<string, string>(opts.map((o) => [valueKey(o.kind, o.value), o.label]));

/** Read whatever is stored; bad entries are skipped (never thrown). */
export function parsePresets(raw: unknown): FilterPreset[] {
  const list = raw && typeof raw === 'object' && Array.isArray((raw as Persisted).presets) ? (raw as Persisted).presets : [];
  const out: FilterPreset[] = [];
  for (const p of list) {
    if (!p || typeof p !== 'object' || typeof p.id !== 'string' || typeof p.name !== 'string') continue;
    out.push({
      ...p,
      query: typeof p.query === 'string' ? p.query : '',
      filters: p.filters && typeof p.filters === 'object' ? p.filters : {},
      show: p.show !== false,
      createdAt: Number(p.createdAt) || 0,
      updatedAt: Number(p.updatedAt) || 0,
    });
  }
  return out;
}

/** Newest change first. */
const order = (ps: FilterPreset[]) => [...ps].sort((a, b) => b.updatedAt - a.updatedAt || a.name.localeCompare(b.name));

/* ---------------- store ---------------- */

/** `update` (the app's store): the change is made on what is STORED, in one step, so another tab's filters are kept. */
export type PresetDeps = { update?: (change: (stored: FilterPreset[]) => Persisted) => Promise<void>; read: () => Promise<unknown>; write: (v: Persisted) => Promise<void>; now?: () => number; uid?: () => string };

export function createFilterPresets(deps: PresetDeps) {
  const now = deps.now ?? Date.now;
  const uid = deps.uid ?? (() => crypto.randomUUID());
  let state: PresetsState = { ready: false, presets: [] };
  let loading: Promise<void> | null = null;
  let saving: Promise<void> = Promise.resolve();
  /** Picker boards (m11r3): sample presets shown without touching the stored ones; nothing is written until a reload. */
  let demo = false;
  const listeners = new Set<() => void>();
  const set = (change: (ps: FilterPreset[]) => FilterPreset[], persist = true) => {
    state = { ready: true, presets: order(change(state.presets)) };
    if (persist && !demo) {
      const snap: Persisted = { v: 1, presets: state.presets };
      saving = saving.then(() => (deps.update ? deps.update((stored) => ({ v: 1, presets: order(change(stored)) })) : deps.write(snap))).catch(() => {});
    }
    for (const l of listeners) l();
  };
  const patch = (id: string, fn: (p: FilterPreset) => FilterPreset) => {
    const p = state.presets.find((x) => x.id === id);
    if (!p) return null;
    const next = { ...fn(p), updatedAt: now() };
    set((ps) => ps.map((x) => (x.id === id ? next : x)));
    return next;
  };
  const api = {
    get: () => state,
    subscribe(l: () => void) {
      listeners.add(l);
      return () => void listeners.delete(l);
    },
    load(): Promise<void> {
      loading ??= (async () => {
        let stored: FilterPreset[] = [];
        try {
          stored = parsePresets(await deps.read());
        } catch {
          /* unreadable: start empty (nothing is written until a change) */
        }
        // A preset saved before loading finished is kept.
        const early = state.presets.filter((p) => !stored.some((s) => s.id === p.id));
        state = { ready: true, presets: order([...stored, ...early]) };
        if (early.length) set((ps) => [...ps, ...early.filter((p) => !ps.some((s) => s.id === p.id))]);
        else for (const l of listeners) l();
      })();
      return loading;
    },
    /** Another tab changed them: read again. */
    async reread(): Promise<void> {
      if (demo || !state.ready) return;
      let was: PresetsState, stored: FilterPreset[];
      do {
        was = state;
        await saving;
        stored = parsePresets(await deps.read());
      } while (was !== state);
      state = { ready: true, presets: order(stored) };
      for (const l of listeners) l();
    },
    /** Save the filters + search words under `name` (blank = "Saved filters"); `show` = also in Playlists (M11b). */
    async save(o: { name: string; filters: Filters; query: string; show?: boolean; label?: (k: FacetKind, v: string) => string }): Promise<FilterPreset> {
      await api.load();
      const t = now();
      const p: FilterPreset = { id: uid(), name: o.name.trim() || 'Saved filters', query: o.query.trim(), filters: compactFilters(o.filters), ...(o.label ? { labels: labelsOf(o.filters, o.label) } : {}), show: o.show ?? PRESET_SHOW_DEFAULT, createdAt: t, updatedAt: t };
      set((ps) => [...ps, p]);
      return p;
    },
    /** The library's values and names changed: presets keep up (see `learnPreset`). */
    learn(opts: readonly Pick<Option, 'kind' | 'value' | 'label'>[]): void {
      if (!state.ready || demo) return;
      const byKey = optionMap(opts);
      if (state.presets.some((p) => learnPreset(p, opts, byKey) !== p)) set((ps) => ps.map((p) => learnPreset(p, opts, byKey)));
    },
    /** Take one value out of a preset (a red filter's "Remove"); returns the preset before, for `putBack`. */
    removeValue(id: string, kind: FacetKind, value: string): FilterPreset | null {
      const before = state.presets.find((p) => p.id === id) ?? null;
      if (before) patch(id, (p) => ({ ...p, filters: Object.fromEntries(Object.entries(p.filters).map(([k, vs]) => [k, k === kind ? (vs ?? []).filter((v) => v !== value) : vs]).filter(([, vs]) => vs?.length)) }));
      return before;
    },
    putBack: (p: FilterPreset) => void patch(p.id, (now) => ({ ...now, filters: p.filters, labels: p.labels })),
    rename: (id: string, name: string) => (name.trim() ? patch(id, (p) => ({ ...p, name: name.trim() })) : null),
    setShow: (id: string, show: boolean) => patch(id, (p) => ({ ...p, show })),
    /** The user's own explicit removal (Undo puts it back with `restore`). */
    remove(id: string): FilterPreset | null {
      const p = state.presets.find((x) => x.id === id) ?? null;
      if (p) set((ps) => ps.filter((x) => x.id !== id));
      return p;
    },
    restore(p: FilterPreset) {
      if (!state.presets.some((x) => x.id === p.id)) set((all) => (all.some((x) => x.id === p.id) ? all : [...all, p]));
    },
    /** Picker boards: show these (plus any already there) without writing anything; a reload brings the stored ones back. */
    seedDemo(ps: FilterPreset[]) {
      demo = true;
      set((all) => [...all.filter((x) => !ps.some((p) => p.id === x.id)), ...ps], false);
    },
    /** Resolves once every write so far has landed (tests). */
    flush: () => saving,
  };
  return api;
}
export type FilterPresets = ReturnType<typeof createFilterPresets>;

let shared: FilterPresets | null = null;
/** The app's presets, in the shared library database's `meta` store. */
export function filterPresets(): FilterPresets {
  if (!shared) {
    const db = () => import('@/library/store').then((m) => m.libraryDb());
    shared = createFilterPresets({
      read: async () => (await db()).get('meta', PRESETS_META_KEY),
      update: async (change) => {
        const tx = (await db()).transaction('meta', 'readwrite');
        await tx.store.put(change(parsePresets(await tx.store.get(PRESETS_META_KEY))), PRESETS_META_KEY);
        await tx.done;
        tellTabs('filters');
      },
      write: async (v) => void (await (await db()).put('meta', v, PRESETS_META_KEY)),
    });
    onTabs('filters', () => void shared!.reread().catch(() => {}));
  }
  return shared;
}
export function useFilterPresets(): PresetsState {
  const s = filterPresets();
  useEffect(() => void s.load(), [s]);
  return useSyncExternalStore(s.subscribe, s.get);
}

/* ---------------- applying (the Songs screen owns the filters) ---------------- */

/** The shell (ProtoA3) listens: the Songs tab with these filters and search words. */
export const APPLY_FILTERS_EVENT = 'jukebox:apply-filters';
export type ApplyFiltersDetail = { filters: Filters; query: string; name: string };
export function applyPreset(p: FilterPreset): void {
  rememberLabels(p.labels);
  window.dispatchEvent(new CustomEvent<ApplyFiltersDetail>(APPLY_FILTERS_EVENT, { detail: { filters: expandFilters(p.filters), query: p.query, name: p.name } }));
}
