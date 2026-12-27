import type { Playlist } from './db';
import type { Track } from './model';
import { folderValuesOfFile, type FolderCtx } from './copies';
import { FILLER, PENDING, SMART_KINDS, SMART_KIND_LABEL, SMART_VALUES, smartValues, type SmartKind, type SmartTags } from '@/understand/smart';

/**
 * Song filters (2026-12-11, R3b notes: "i imagine the artists bars as multiselect for the songs list ... I also
 * want a general filter system as chips of duration, artists, playlists, vibe, etc. I also want the search to suggest
 * a filter if i search something if it matches something like genre, artist, playlist, etc.").
 *
 * Pure: the prototypes (src/proto/filters/) only draw this. Rules:
 *  - inside one kind the chosen values are OR (Rinoa or Siv); across kinds AND (by Rinoa AND under 3 min);
 *  - counts are faceted: a kind's counts apply every OTHER kind's choices, so a count is what you get by adding it;
 *  - vibe is GUESSED from words in the title, album and genre until M5's sound analysis can measure it (honest label);
 *  - M9 WP6 smart kinds (tempo, energy, intro, moment, shape: src/understand/smart.ts) exist only when the caller
 *    passes `ctx.smart`; then Chill / Party also take the measured calm / intense songs, and a song not measured yet
 *    has the value PENDING in each smart kind (counted and pickable, never silently dropped);
 *  - M11 WP5 folder (2026-12-13: "a filter on which folder a song was from, a song can be in multiple folders"): a song
 *    matches a folder if ANY of its copies is in it or under it; sub-folders are values too ("f1/Sub"). `ctx.folders`
 *    knows every copy (copies.ts); without it the shown file's own folder path is used.
 */
export type FacetKind = 'artist' | 'duration' | 'vibe' | 'genre' | 'playlist' | 'folder' | SmartKind;
export const FACET_KINDS: FacetKind[] = ['artist', 'duration', 'vibe', 'genre', 'playlist', 'folder', ...SMART_KINDS];
export const FACET_LABEL: Record<FacetKind, string> = { artist: 'Artist', duration: 'Length', vibe: 'Vibe', genre: 'Genre', playlist: 'Playlist', folder: 'Folder', ...SMART_KIND_LABEL };
export const isSmartKind = (k: FacetKind): k is SmartKind => (SMART_KINDS as readonly string[]).includes(k);

export type Filters = Record<FacetKind, string[]>;
export const NO_FILTERS: Filters = { artist: [], duration: [], vibe: [], genre: [], playlist: [], folder: [], tempo: [], energy: [], intro: [], moment: [], shape: [] };
export const activeCount = (f: Filters) => FACET_KINDS.reduce((n, k) => n + f[k].length, 0);
export function toggle(f: Filters, kind: FacetKind, value: string): Filters {
  const has = f[kind].includes(value);
  return { ...f, [kind]: has ? f[kind].filter((v) => v !== value) : [...f[kind], value] };
}

/** `smart`: each song's measured tags by trackKey (M9 WP6); absent = no smart kinds, vibe from titles only. */
export type SmartFilterCtx = { tags: ReadonlyMap<string, SmartTags> };
export type Ctx = { likes: ReadonlySet<string>; playlists: readonly Playlist[]; smart?: SmartFilterCtx | null; folders?: FolderCtx | null };
export const LIKED = 'liked';

export const DURATIONS = [
  { id: 'short', label: 'Under 3 min', words: ['short', 'quick', 'under 3', 'brief'], test: (ms: number) => ms < 180_000 },
  { id: 'mid', label: '3 to 5 min', words: ['medium', '3 to 5', 'normal length'], test: (ms: number) => ms >= 180_000 && ms < 300_000 },
  { id: 'long', label: '5 to 8 min', words: ['long', 'over 5'], test: (ms: number) => ms >= 300_000 && ms < 480_000 },
  { id: 'epic', label: 'Over 8 min', words: ['epic', 'very long', 'extended', 'mix', 'over 8'], test: (ms: number) => ms >= 480_000 },
] as const;

export const VIBES = [
  { id: 'chill', label: 'Chill', words: ['chill', 'calm', 'relax', 'lofi', 'lo-fi', 'sleep', 'study', 'soft', 'slowed'], re: /\b(lo-?fi|chill|slowed|sleep|relax(ing)?|calm|study|ambient|soft|piano|lullaby)\b/i },
  { id: 'party', label: 'Party', words: ['party', 'dance', 'hype', 'club', 'gym', 'workout', 'edm', 'remix'], re: /\b(remix|edm|club|dance|nightcore|sped ?up|party|mashup|phonk|bass ?boost(ed)?|hype)\b/i },
  { id: 'love', label: 'Love', words: ['love', 'romantic', 'romance'], re: /\b(love|lover|lovers|heart|kiss|darling|romance|romantic)\b/i },
  { id: 'sad', label: 'Heartbreak', words: ['sad', 'heartbreak', 'cry', 'breakup'], re: /\b(sad|cry|crying|tears|broken|heartbreak|alone|lonely|goodbye|miss you)\b/i },
  { id: 'anime', label: 'Anime & OST', words: ['anime', 'ost', 'soundtrack', 'opening', 'ending', 'game'], re: /\b(anime|ost|soundtrack|opening|ending|insert song|theme song|op)\b/i },
  { id: 'live', label: 'Live & acoustic', words: ['live', 'concert', 'acoustic', 'unplugged'], re: /\b(live|concert|unplugged|acoustic|session|tiny desk)\b/i },
] as const;

const vibeCache = new WeakMap<Track, string[]>();
export function vibesOf(t: Track): string[] {
  let v = vibeCache.get(t);
  if (!v) {
    const text = `${t.title} ${t.raw.title ?? ''} ${t.album ?? ''} ${t.genres.join(' ')}`;
    vibeCache.set(t, (v = VIBES.filter((x) => x.re.test(text)).map((x) => x.id)));
  }
  return v;
}
/** Vibe with the measurements: Chill also takes measured calm songs, Party measured intense ones with a beat that is not slow. */
export function smartVibesOf(t: Track, tags: SmartTags | undefined): string[] {
  const v = vibesOf(t);
  if (!tags?.profiled) return v;
  const add: string[] = [];
  if (tags.energy === 'calm' && !v.includes('chill')) add.push('chill');
  if (tags.energy === 'intense' && (tags.tempo === 'medium' || tags.tempo === 'fast') && !v.includes('party')) add.push('party');
  return add.length ? [...v, ...add] : v;
}
/** Where a song is: its playlists (Liked too) and folders, as filters. */
export function placesOf(t: Track, ctx: Ctx): { kind: 'playlist' | 'folder'; value: string; label: string }[] {
  const names = new Map(ctx.folders?.options.map((o) => [o.value as string, o.label]));
  return [
    ...playlistsOf(t, ctx).map((value) => ({ kind: 'playlist' as const, value, label: value === LIKED ? 'Liked songs' : (ctx.playlists.find((p) => p.id === value)?.name ?? value) })),
    ...(ctx.folders?.of(t) ?? []).flatMap((value) => (names.has(value) ? [{ kind: 'folder' as const, value, label: names.get(value)! }] : [])),
  ];
}
export const artistKeys = (t: Track) => [t.artist, ...t.featuring].map((a) => a.toLowerCase());
export const durationOf = (t: Track) => DURATIONS.find((d) => d.test(t.durationMs))?.id ?? 'mid';
export function playlistsOf(t: Track, ctx: Ctx): string[] {
  const out = ctx.likes.has(t.trackKey) ? [LIKED] : [];
  for (const p of ctx.playlists) if (p.items.includes(t.trackKey)) out.push(p.id);
  return out;
}

/** The values a track has for each kind. */
function valuesOf(t: Track, kind: FacetKind, ctx: Ctx): string[] {
  switch (kind) {
    case 'artist':
      return artistKeys(t);
    case 'duration':
      return [durationOf(t)];
    case 'vibe':
      return ctx.smart ? smartVibesOf(t, ctx.smart.tags.get(t.trackKey)) : vibesOf(t);
    case 'genre':
      return t.genres.map((g) => g.toLowerCase());
    case 'playlist':
      return playlistsOf(t, ctx);
    case 'folder':
      return ctx.folders ? (ctx.folders.of(t) as string[]) : folderValuesOfFile(t.folderId, t.fileKey);
    default:
      return ctx.smart ? smartValues(ctx.smart.tags.get(t.trackKey), kind) : [];
  }
}

const passes = (t: Track, f: Filters, ctx: Ctx, skip?: FacetKind) =>
  FACET_KINDS.every((k) => k === skip || f[k].length === 0 || valuesOf(t, k, ctx).some((v) => f[k].includes(v)));

export function applyFilters<T extends Track>(tracks: readonly T[], f: Filters, ctx: Ctx): T[] {
  return activeCount(f) === 0 ? [...tracks] : tracks.filter((t) => passes(t, f, ctx));
}

/* ---------------- filters whose artist, playlist, folder ... is gone ---------------- */

/** "kind:value", one chosen value. */
export type StoredValue = `${string}:${string}`;
type Words = { artist: Set<string>; genre: Set<string> };
const wordsCache = new WeakMap<readonly Track[], Words>();
function wordsOf(tracks: readonly Track[]): Words {
  let w = wordsCache.get(tracks);
  if (!w) {
    w = { artist: new Set(tracks.flatMap(artistKeys)), genre: new Set(tracks.flatMap((t) => t.genres.map((g) => g.toLowerCase()))) };
    wordsCache.set(tracks, w);
  }
  return w;
}
/**
 * Is this value something the app still has? Artists, genres, playlists and folders can go away; a length, a vibe or a
 * measured word always exists (no songs for it = no songs shown). `lists`: the library, and the open list when its
 * songs are not from it (a Listen together list).
 */
export function knownValue(kind: FacetKind, value: string, ctx: Ctx, lists: readonly (readonly Track[])[]): boolean {
  switch (kind) {
    case 'artist':
    case 'genre':
      return lists.some((l) => wordsOf(l)[kind].has(value));
    case 'playlist':
      return value === LIKED || ctx.playlists.some((p) => p.id === value);
    case 'folder':
      return !ctx.folders || ctx.folders.options.some((o) => o.value === value) || lists.some((l, i) => i > 0 && l.some((t) => valuesOf(t, 'folder', ctx).includes(value)));
    case 'duration':
      return DURATIONS.some((d) => d.id === value);
    case 'vibe':
      return VIBES.some((v) => v.id === value);
    default:
      return value === PENDING || SMART_VALUES[kind].some((v) => v.id === value);
  }
}
/**
 * The filters that count (`live`) and the ones to show red (`missing`), which are left out (2026-12-20: "red filters are
 * ignored"). Nothing missing: `live` is `f` itself.
 */
export function splitMissing(f: Filters, ctx: Ctx, lists: readonly (readonly Track[])[]): { live: Filters; missing: { kind: FacetKind; value: string }[] } {
  const missing = FACET_KINDS.flatMap((kind) => f[kind].filter((value) => !knownValue(kind, value, ctx, lists)).map((value) => ({ kind, value })));
  if (!missing.length) return { live: f, missing };
  const gone = new Set(missing.map((m) => `${m.kind}:${m.value}`));
  return { live: Object.fromEntries(FACET_KINDS.map((k) => [k, f[k].filter((v) => !gone.has(`${k}:${v}`))])) as Filters, missing };
}

/**
 * M9 WP6: songs a smart filter leaves out only because they are not measured yet (they pass every other filter, and
 * each active smart kind either matches or is still pending). The UI says how many, and offers to show them too.
 */
export function pendingHidden<T extends Track>(tracks: readonly T[], f: Filters, ctx: Ctx): T[] {
  if (!ctx.smart) return [];
  const smart = SMART_KINDS.filter((k) => f[k].length > 0 && !f[k].includes(PENDING));
  if (!smart.length) return [];
  return tracks.filter((t) => {
    if (!FACET_KINDS.every((k) => smart.includes(k as SmartKind) || f[k].length === 0 || valuesOf(t, k, ctx).some((v) => f[k].includes(v)))) return false;
    let pending = false;
    for (const k of smart) {
      const vs = valuesOf(t, k, ctx);
      if (vs.includes(PENDING)) pending = true;
      else if (!vs.some((v) => f[k].includes(v))) return false;
    }
    return pending;
  });
}

/** Faceted counts: for each kind, value -> songs you would see if you added it (other kinds' choices applied). */
export function facetCounts(tracks: readonly Track[], f: Filters, ctx: Ctx): Record<FacetKind, Map<string, number>> {
  const out = Object.fromEntries(FACET_KINDS.map((k) => [k, new Map<string, number>()])) as Record<FacetKind, Map<string, number>>;
  for (const t of tracks) {
    for (const k of FACET_KINDS) {
      if (!passes(t, f, ctx, k)) continue;
      for (const v of new Set(valuesOf(t, k, ctx))) out[k].set(v, (out[k].get(v) ?? 0) + 1);
    }
  }
  return out;
}

/** Every option of every kind (label per value), for menus and suggestions. */
export type Option = { kind: FacetKind; value: string; label: string; total: number };
export function allOptions(tracks: readonly Track[], ctx: Ctx, artistNames: ReadonlyMap<string, string>): Option[] {
  const all = facetCounts(tracks, NO_FILTERS, ctx);
  const opts: Option[] = [];
  for (const d of DURATIONS) opts.push({ kind: 'duration', value: d.id, label: d.label, total: all.duration.get(d.id) ?? 0 });
  for (const v of VIBES) if (all.vibe.get(v.id)) opts.push({ kind: 'vibe', value: v.id, label: v.label, total: all.vibe.get(v.id)! });
  opts.push({ kind: 'playlist', value: LIKED, label: 'Liked songs', total: all.playlist.get(LIKED) ?? 0 });
  for (const p of ctx.playlists) opts.push({ kind: 'playlist', value: p.id, label: p.name, total: all.playlist.get(p.id) ?? 0 });
  const genreNames = new Map<string, string>();
  for (const t of tracks) for (const g of t.genres) if (!genreNames.has(g.toLowerCase())) genreNames.set(g.toLowerCase(), g);
  for (const [k, n] of all.genre) opts.push({ kind: 'genre', value: k, label: genreNames.get(k) ?? k, total: n });
  for (const [k, n] of all.artist) opts.push({ kind: 'artist', value: k, label: artistNames.get(k) ?? k, total: n });
  // Folders in tree order (each linked folder, then its sub-folders); without the folder names, the counted values.
  if (ctx.folders) for (const f of ctx.folders.options) opts.push({ kind: 'folder', value: f.value, label: f.label, total: all.folder.get(f.value) ?? 0 });
  else for (const [k, n] of all.folder) opts.push({ kind: 'folder', value: k, label: k, total: n });
  if (ctx.smart)
    for (const k of SMART_KINDS) {
      for (const v of SMART_VALUES[k]) opts.push({ kind: k, value: v.id, label: v.label, total: all[k].get(v.id) ?? 0 });
      opts.push({ kind: k, value: PENDING, label: 'Not measured yet', total: all[k].get(PENDING) ?? 0 });
    }
  return opts;
}
export const labelOf = (opts: readonly Option[], kind: FacetKind, value: string) => opts.find((o) => o.kind === kind && o.value === value)?.label ?? value;

/* ---------------- suggestions from the search text ---------------- */

const fold = (s: string) => s.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().trim();
const SCOPES: Record<string, FacetKind> = {
  artist: 'artist', by: 'artist', vibe: 'vibe', mood: 'vibe', genre: 'genre', playlist: 'playlist', in: 'playlist', length: 'duration', duration: 'duration',
  folder: 'folder', dir: 'folder', from: 'folder',
  tempo: 'tempo', bpm: 'tempo', speed: 'tempo', energy: 'energy', intro: 'intro', start: 'intro', has: 'moment', shape: 'shape',
};
const WORDS: Partial<Record<FacetKind, Record<string, readonly string[]>>> = {
  vibe: Object.fromEntries(VIBES.map((v) => [v.id, v.words])),
  duration: Object.fromEntries(DURATIONS.map((d) => [d.id, d.words])),
  playlist: { [LIKED]: ['liked', 'likes', 'favourites', 'favorites', 'loved', 'hearts'] },
  ...Object.fromEntries(SMART_KINDS.map((k) => [k, Object.fromEntries(SMART_VALUES[k].map((v) => [v.id, v.words]))])),
};

export type Suggestion = Option & { score: number };
/**
 * Filters the search text could mean, best first. "rinoa" -> Artist: Rinoa; "chill" -> Vibe: Chill;
 * "short" -> Length: Under 3 min; a scope prefix narrows the kind ("vibe:" lists every vibe, "by: ri" only artists).
 * Already-active filters and options with no songs are left out.
 */
export function suggestFilters(query: string, opts: readonly Option[], active: Filters, limit = 6): Suggestion[] {
  let q = fold(query);
  let scope: FacetKind | null = null;
  const m = /^(\w+):\s*(.*)$/.exec(q);
  if (m && SCOPES[m[1]]) (scope = SCOPES[m[1]]), (q = m[2]);
  // "slow songs", "fast wale gaane": the filler words go (unless nothing else is left).
  const bare = q.replace(FILLER, ' ').replace(/\s+/g, ' ').trim();
  if (bare && bare !== q && opts.some((o) => o.kind in SMART_KIND_LABEL)) q = bare;
  if (!scope && q.length < 2) return [];
  const words = q.split(/\s+/).filter(Boolean);
  const out: Suggestion[] = [];
  for (const o of opts) {
    if ((scope && o.kind !== scope) || o.total === 0 || o.value === PENDING || active[o.kind].includes(o.value)) continue;
    const label = fold(o.label);
    let score = 0;
    if (!q) score = 1; // bare scope: list everything of that kind
    else if (label === q) score = 100;
    else if (label.startsWith(q)) score = 80;
    else if (words.every((w) => label.split(/[\s,&/-]+/).some((lw) => lw.startsWith(w)))) score = 60;
    else if (q.length >= 3 && label.includes(q)) score = 40;
    const syn = WORDS[o.kind]?.[o.value];
    if (syn && q) for (const w of syn) score = Math.max(score, w === q ? 90 : q.length >= 3 && w.startsWith(q) ? 50 : 0);
    if (score > 0) out.push({ ...o, score });
  }
  return out.sort((a, b) => b.score - a.score || b.total - a.total).slice(0, limit);
}

/**
 * The name a List started from the Songs screen gets (the queue card's "Playing from ..."): "All songs",
 * "Peach Prism", "Peach Prism + Glass Harbor", "Chill + Under 3 min", "Liked", "Search “raag”". More than three
 * values of one kind: "{first} + {k} more". Fixed when the List starts.
 */
export function filtersLabel(f: Filters, label: (kind: FacetKind, value: string) => string, query = ''): string {
  const parts: string[] = [];
  const q = query.trim();
  if (q) parts.push(`Search “${q}”`);
  for (const k of FACET_KINDS) {
    const names = f[k].map((v) => label(k, v));
    if (names.length) parts.push(names.length > 3 ? `${names[0]} + ${names.length - 1} more` : names.join(' + '));
  }
  return parts.length ? parts.join(' + ') : 'All songs';
}

/** Where such a List came from: search text, a playlist filter alone, other filters, or nothing (all songs). */
export function filtersOrigin(f: Filters, query = ''): 'search' | 'playlist' | 'filters' | 'all' {
  if (query.trim()) return 'search';
  const n = activeCount(f);
  if (!n) return 'all';
  return n === f.playlist.length ? 'playlist' : 'filters';
}
