import { normKey } from '@/library/identity';
import { isLrc, toLrc } from './lrc';
import { parseLyricsfile } from './lyricsfile';

/**
 * LRCLIB client (M4 WP1; research/browser-ml.md §1a; API docs lrclib.net/docs.md, read 2026-12-12).
 * Used ONLY when Settings "Look up lyrics online" is on (Q3). What it sends: artist, title, album, duration. Nothing
 * else (no user id, no file names). Etiquette from the docs: identify the client (browsers cannot set User-Agent, so
 * `Lrclib-Client`), one request at a time with a pause between, and honour `Retry-After` on 429 / 503.
 */
export const LRCLIB_BASE = 'https://lrclib.net';
export const LRCLIB_CLIENT = 'clearsky-music-jukebox (https://github.com/TheClearSky/clearsky-music-jukebox)';

export type LrclibRecord = {
  id: number;
  trackName: string;
  artistName: string;
  albumName: string | null;
  duration: number;
  instrumental: boolean;
  hasWordSync?: boolean;
  plainLyrics: string | null;
  syncedLyrics: string | null;
  lyricsfile?: string | null;
};

export type LrclibQuery = { artist: string; title: string; album: string | null; durationSec: number };

/** What a lookup found. `synced` is (enhanced) LRC: word timings from the lyricsfile when LRCLIB has them. */
export type LrclibResult =
  | { found: true; id: number; synced: string | null; plain: string | null; instrumental: boolean; words: boolean }
  | { found: false };

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;
export type LrclibDeps = { fetch?: Fetch; sleep?: (ms: number) => Promise<void>; signal?: AbortSignal };

const GAP_MS = 300;
let chain: Promise<unknown> = Promise.resolve();
let lastAt = 0;

/** One request at a time, GAP_MS apart, app-wide; 429/503 wait `Retry-After` (+ up to 30% jitter) and try once more. */
async function request(url: string, deps: LrclibDeps): Promise<Response> {
  const f = deps.fetch ?? ((u, i) => fetch(u, i));
  const sleep = deps.sleep ?? ((ms) => new Promise<void>((r) => setTimeout(r, ms)));
  const run = async () => {
    for (let attempt = 0; ; attempt++) {
      const wait = lastAt + GAP_MS - Date.now();
      if (wait > 0) await sleep(wait);
      deps.signal?.throwIfAborted();
      lastAt = Date.now();
      const res = await f(url, { headers: { 'Lrclib-Client': LRCLIB_CLIENT }, signal: deps.signal });
      if ((res.status === 429 || res.status === 503) && attempt === 0) {
        const after = Number(res.headers.get('Retry-After'));
        await sleep(Math.min(60, Number.isFinite(after) && after > 0 ? after : 2) * 1000 * (1 + Math.random() * 0.3));
        continue;
      }
      return res;
    }
  };
  const p = chain.then(run, run);
  chain = p.catch(() => {});
  return p;
}

/** Strip what video titles add, so search finds the song: "(Official Video)", "[Lyrics]", "feat. X". */
export function cleanForSearch(s: string): string {
  return s
    .replace(/[([【][^)\]】]*(official|video|audio|lyric|visuali[sz]er|mv|hd|4k|remaster)[^)\]】]*[)\]】]/gi, ' ')
    .replace(/\s+(feat\.?|ft\.?|featuring)\s+.*$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Score a search record against the song: title and artist must match (loosely); duration within 3 s is best. */
export function scoreRecord(r: LrclibRecord, q: LrclibQuery): number {
  const t = normKey(cleanForSearch(q.title));
  const a = normKey(q.artist);
  const rt = normKey(cleanForSearch(r.trackName));
  const ra = normKey(r.artistName);
  if (!t || !rt) return -1;
  const titleOk = rt === t || rt.startsWith(`${t} `) || t.startsWith(`${rt} `);
  const artistOk = !a || a === 'unknown artist' || ra.includes(a) || a.includes(ra);
  if (!titleOk || !artistOk) return -1;
  const dd = q.durationSec > 0 ? Math.abs(r.duration - q.durationSec) : 0;
  if (dd > 8) return -1;
  let s = 10 - dd;
  if (rt === t) s += 3;
  if (r.syncedLyrics) s += 5;
  if (r.hasWordSync) s += 1;
  if (q.album && r.albumName && normKey(r.albumName) === normKey(q.album)) s += 2;
  if (r.instrumental) s -= 4;
  return s;
}

function toResult(r: LrclibRecord): LrclibResult {
  const wordLines = r.hasWordSync ? parseLyricsfile(r.lyricsfile) : null;
  const words = Boolean(wordLines?.some((l) => l.words?.length));
  const synced = words && wordLines ? toLrc(wordLines) : isLrc(r.syncedLyrics) ? r.syncedLyrics : null;
  return { found: true, id: r.id, synced, plain: r.plainLyrics?.trim() || null, instrumental: r.instrumental, words };
}

/** Look a song up: `/api/get` (exact signature), then `/api/search` (best scoring record). */
export async function lookupLrclib(q: LrclibQuery, deps: LrclibDeps = {}): Promise<LrclibResult> {
  const title = cleanForSearch(q.title);
  const artist = q.artist === 'Unknown artist' ? '' : q.artist;
  if (artist) {
    const p = new URLSearchParams({ artist_name: artist, track_name: title });
    if (q.album) p.set('album_name', q.album);
    if (q.durationSec >= 1 && q.durationSec <= 3600) p.set('duration', String(Math.round(q.durationSec)));
    const res = await request(`${LRCLIB_BASE}/api/get?${p}`, deps);
    if (res.ok) {
      const r = (await res.json()) as LrclibRecord;
      if (r && (r.syncedLyrics || r.plainLyrics || r.instrumental)) return toResult(r);
    } else if (res.status !== 404) throw new Error(`LRCLIB answered ${res.status}`);
  }
  const s = new URLSearchParams({ track_name: title });
  if (artist) s.set('artist_name', artist);
  const res = await request(`${LRCLIB_BASE}/api/search?${s}`, deps);
  if (!res.ok) throw new Error(`LRCLIB answered ${res.status}`);
  const list = (await res.json()) as LrclibRecord[];
  let best: LrclibRecord | null = null;
  let bestScore = -1;
  for (const r of Array.isArray(list) ? list : []) {
    const sc = scoreRecord(r, q);
    if (sc > bestScore) [best, bestScore] = [r, sc];
  }
  return best ? toResult(best) : { found: false };
}
