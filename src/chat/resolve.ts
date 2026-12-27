import type { Track } from '@/library/model';
import type { ListOrigin } from '@/player/queue';
import { uniqKeys } from '@/library/copies';
import type { ChatDeps } from './deps';

/**
 * M8: "what to play" in words -> songs. The model (or a typed command) copies the user's words; this matches them to
 * the library, deterministically: a song by title (and artist), a playlist by name (Liked songs and the chat's
 * temporary playlist included), an artist, a mood (the sound model's text search when it is on, else the measured
 * auto playlists, else the vibe guessed from titles), or songs like a song. A wrong field falls back to the others,
 * so "playlist: gym" still finds the Gym playlist and "mood: Gym" with no such mood still finds it too.
 */
export type Target = { song?: string; artist?: string; playlist?: string; mood?: string; like?: string; query?: string };
export type TempList = { name: string; keys: string[] };
export type Resolved = { songs: Track[]; label: string; origin: ListOrigin; kind: 'song' | 'artist' | 'playlist' | 'mood' | 'like' | 'temp'; shuffle: boolean; playlistId?: string };
export type Resolution = { ok: true; r: Resolved } | { ok: false; error: string };

export const fold = (s: string) => s.normalize('NFKD').replace(/\p{M}+/gu, '').toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim();
const THIS = /^(this|this song|this one|that|that song|current|current song|the current song|playing|the playing song|now playing|is|ye|yeh|is gaane|ye gaana|yeh gaana|isi)$/;
export const meansThis = (s: string | undefined) => s !== undefined && THIS.test(fold(s));

const PL_FILLER = /\b(my|meri|mera|the|playlist|playlists|wali|wala|list|songs?|folder|folders)\b/g;
const plName = (s: string) => fold(s).replace(PL_FILLER, ' ').replace(/\s+/g, ' ').trim();
const LIKED = /^(liked|liked songs|likes|favourites|favorites|favs|hearted|pasand)$/;

/** Words people use for a mood -> the vibe ids of library/filters.ts, plus words for the measured auto playlists. */
export const MOOD_WORDS: { vibe: string | null; auto: RegExp | null; words: RegExp }[] = [
  { vibe: 'chill', auto: /calm|slow/i, words: /\b(chill|chilled|calm|relax|relaxing|lofi|lo fi|sleep|study|soft|slow|sukoon|shant|peaceful|mellow|quiet|focus|coding)\b/ },
  { vibe: 'party', auto: /energy|fast/i, words: /\b(party|dance|dancing|hype|club|gym|workout|energetic|energy|upbeat|masti|dhamaka|edm|pump|running|fast)\b/ },
  { vibe: 'love', auto: null, words: /\b(love|romantic|romance|pyaar|pyar|ishq|date)\b/ },
  { vibe: 'sad', auto: null, words: /\b(sad|heartbreak|udaas|dukh|cry|crying|broken|emotional|lonely)\b/ },
  { vibe: 'anime', auto: null, words: /\b(anime|ost|soundtrack|game)\b/ },
  { vibe: 'live', auto: null, words: /\b(live|acoustic|unplugged)\b/ },
];

function findPlaylist(name: string, deps: ChatDeps, temp: TempList | null): Resolved | null {
  const want = plName(name);
  if (!want) return null;
  if (LIKED.test(want)) {
    const likes = deps.likes();
    const songs = deps.tracks().filter((t) => likes.has(t.trackKey));
    return { songs, label: 'Liked songs', origin: 'playlist', kind: 'playlist', shuffle: deps.player().shuffle, playlistId: 'liked' };
  }
  const byKey = new Map(deps.tracks().map((t) => [t.trackKey, t]));
  // Saved playlists first, then the linked folders' playlists (M11 WP5: "play my road trips folder"); id "folder:<id>".
  const lists = [...deps.playlists(), ...(deps.folders?.() ?? []).map((f) => ({ ...f, id: `folder:${f.id}` }))];
  const scored = lists
    .map((p) => {
      const have = plName(p.name);
      const score = have === want ? 4 : have.startsWith(want) || want.startsWith(have) ? 3 : have.includes(want) || want.includes(have) ? 2 : want.split(' ').some((w) => w.length > 2 && have.split(' ').includes(w)) ? 1 : 0;
      return { p, score };
    })
    .filter((x) => x.score > 0 && plName(x.p.name))
    .sort((a, b) => b.score - a.score);
  if (temp && plName(temp.name) && (plName(temp.name) === want || plName(temp.name).includes(want) || /^(temp|temporary|that|this|it|new)$/.test(want)) && (!scored.length || scored[0].score < 4)) {
    return { songs: temp.keys.map((k) => byKey.get(k)).filter((t): t is Track => !!t), label: temp.name, origin: 'other', kind: 'temp', shuffle: false };
  }
  const best = scored[0]?.p;
  if (!best) return null;
  return { songs: uniqKeys(best.items).map((k) => byKey.get(k)).filter((t): t is Track => !!t), label: best.name, origin: 'playlist', kind: 'playlist', shuffle: deps.player().shuffle, playlistId: best.id };
}

function findArtist(name: string, deps: ChatDeps): Resolved | null {
  const want = fold(name).replace(/^the /, '');
  if (!want) return null;
  const has = (a: string) => {
    const f = fold(a).replace(/^the /, '');
    return f === want || (want.length >= 3 && (` ${f} `.includes(` ${want} `) || f.startsWith(want)));
  };
  const songs = deps.tracks().filter((t) => has(t.artist) || t.featuring.some(has));
  if (!songs.length) return null;
  const main = songs.find((t) => has(t.artist))?.artist ?? songs[0].featuring.find(has) ?? name;
  return { songs, label: main, origin: 'artist', kind: 'artist', shuffle: true };
}

function findSong(title: string, artist: string | undefined, deps: ChatDeps): Track | null {
  if (meansThis(title)) return deps.player().current;
  const exact = deps.tracks().find((t) => t.trackKey === title);
  if (exact) return exact;
  let t = title;
  let a = artist;
  // "Lagoon by Rowsy" in one field.
  const by = /^(.*?)\s+(?:by|-|ka|ki)\s+(.+)$/i.exec(title);
  if (!a && by) (t = by[1]), (a = by[2]);
  const hits = deps.search(`${t} ${a ?? ''}`.trim(), 20);
  if (hits.length) return hits[0];
  const plain = deps.search(t, 20);
  if (a) {
    const fa = fold(a);
    const withArtist = plain.find((x) => fold(x.artist).includes(fa) || x.featuring.some((f) => fold(f).includes(fa)));
    if (withArtist) return withArtist;
  }
  // "Nila ka Paper Moon": the artist came first.
  if (by && !artist) {
    const flipped = deps.search(`${by[2]} ${by[1]}`, 20);
    if (flipped.length) return flipped[0];
  }
  return plain[0] ?? null;
}

async function byMood(mood: string, deps: ChatDeps): Promise<Resolved | null> {
  const label = mood.trim().replace(/^\w/, (c) => c.toUpperCase());
  const described = await deps.describe(mood, 40).catch(() => null);
  if (described && described.length) return { songs: described, label: `${label} (by sound)`, origin: 'other', kind: 'mood', shuffle: true };
  const f = fold(mood);
  const m = MOOD_WORDS.find((x) => x.words.test(f));
  if (m?.auto) {
    const lists = await deps.autoLists().catch(() => []);
    const hit = lists.find((l) => m.auto!.test(l.name) && l.keys.length >= 5);
    if (hit) {
      const byKey = new Map(deps.tracks().map((t) => [t.trackKey, t]));
      const songs = hit.keys.map((k) => byKey.get(k)).filter((t): t is Track => !!t);
      if (songs.length) return { songs, label: hit.name, origin: 'playlist', kind: 'mood', shuffle: true };
    }
  }
  if (m?.vibe) {
    const songs = deps.tracks().filter((t) => deps.vibesOf(t).includes(m.vibe!));
    if (songs.length) return { songs, label, origin: 'other', kind: 'mood', shuffle: true };
  }
  const hits = deps.search(mood, 60);
  return hits.length ? { songs: hits, label, origin: 'other', kind: 'mood', shuffle: true } : null;
}

/** Resolve a target to songs (never empty when ok). */
export async function resolveTarget(t: Target, deps: ChatDeps, temp: TempList | null): Promise<Resolution> {
  const ok = (r: Resolved | null): Resolution | null => (r && r.songs.length ? { ok: true, r } : null);
  if (t.like !== undefined) {
    const seed = meansThis(t.like) ? deps.player().current : findSong(t.like, undefined, deps);
    if (!seed) return { ok: false, error: meansThis(t.like) ? 'Nothing is playing, so I can’t find songs like it.' : `I couldn’t find “${t.like}” in your library.` };
    const songs = await deps.similar(seed.trackKey, 30).catch(() => []);
    return ok({ songs, label: `Like ${seed.title}`, origin: 'other', kind: 'like', shuffle: false }) ?? { ok: false, error: `“${seed.title}” hasn’t been measured yet, so I can’t tell what sounds like it. Try again in a minute.` };
  }
  if (t.song !== undefined) {
    const s = findSong(t.song, t.artist, deps);
    if (s) return { ok: true, r: { songs: [s], label: s.title, origin: 'other', kind: 'song', shuffle: false } };
    // A playlist or artist said as a song.
    const alt = ok(findPlaylist(t.song, deps, null)) ?? ok(findArtist(t.song, deps));
    return alt ?? { ok: false, error: meansThis(t.song) ? 'Nothing is playing right now.' : `I couldn’t find “${t.song}” in your library.` };
  }
  if (t.playlist !== undefined) {
    const r = ok(findPlaylist(t.playlist, deps, temp));
    if (r) return r;
    return ok(findArtist(t.playlist, deps)) ?? ok(await byMood(t.playlist, deps)) ?? { ok: false, error: `You have no playlist called “${t.playlist}”.` };
  }
  if (t.artist !== undefined) {
    return ok(findArtist(t.artist, deps)) ?? (() => {
      const hits = deps.search(t.artist!, 60);
      return ok(hits.length ? { songs: hits, label: t.artist!, origin: 'search', kind: 'artist', shuffle: true } : null);
    })() ?? { ok: false, error: `I couldn’t find songs by “${t.artist}”.` };
  }
  if (t.mood !== undefined) {
    const m = ok(await byMood(t.mood, deps));
    return m ?? ok(findPlaylist(t.mood, deps, temp)) ?? { ok: false, error: `I couldn’t find “${t.mood}” songs. Turn on Search by description in Settings for moods by sound.` };
  }
  if (t.query !== undefined) {
    const q = t.query;
    if (meansThis(q)) return resolveTarget({ song: q }, deps, temp);
    const pl = findPlaylist(q, deps, temp);
    if (pl && pl.songs.length && (pl.kind === 'temp' || plName(pl.label) === plName(q) || /\bplaylist\b/i.test(q) || LIKED.test(plName(q)))) return { ok: true, r: pl };
    const ar = findArtist(q, deps);
    if (ar) return { ok: true, r: ar };
    if (MOOD_WORDS.some((m) => m.words.test(fold(q))) && fold(q).split(' ').length <= 3) {
      const m = ok(await byMood(q, deps));
      if (m) return m;
    }
    const s = findSong(q, undefined, deps);
    if (s) return { ok: true, r: { songs: [s], label: s.title, origin: 'other', kind: 'song', shuffle: false } };
    if (pl && pl.songs.length) return { ok: true, r: pl };
    return { ok: false, error: `I couldn’t find “${q}” in your library.` };
  }
  return { ok: false, error: 'Say what to play: a song, an artist, a playlist or a mood.' };
}
