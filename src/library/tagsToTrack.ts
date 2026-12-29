import { readFilmSong } from './credits';
import { normKey, trackKeyOf } from './identity';
import { cleanChannel, featuringWithout, parseVideoTitle, splitArtistCredit, splitLoneAmpersand, uploaderNames } from './titleParse';

/** What the scanner extracted from a file's tags (a subset of music-metadata's output, plain data). */
export type RawTags = {
  title: string | null;
  artist: string | null;
  artists: string[];
  album: string | null;
  albumArtist: string | null;
  trackNo: number | null;
  discNo: number | null;
  /** Year tag as a number (ID3 TYER/TDRC year), if any. */
  year: number | null;
  /** Free-form date tag, e.g. "20261110" (yt-dlp upload date) or "2019-05-03". */
  date: string | null;
  genres: string[];
  lyrics: string | null;
  comment: string | null;
  purl: string | null;
  durationMs: number;
};

// Video-site categories that land in the genre tag but are not music genres.
const VIDEO_CATEGORIES = new Set(
  ['music', 'film & animation', 'people & blogs', 'entertainment', 'gaming', 'education', 'comedy', 'howto & style',
    'news & politics', 'science & technology', 'sports', 'travel & events', 'autos & vehicles', 'pets & animals',
    'nonprofits & activism', 'shows', 'trailers', 'other'].map((s) => s.toLowerCase()),
);

/** Is this a file from a video site (yt-dlp writes `purl`, an 8-digit upload date and channel artists)? */
function looksLikeVideoRip(t: RawTags): boolean {
  return Boolean(t.purl && /youtu\.?be|youtube\.com|soundcloud|bandcamp|vimeo/i.test(t.purl)) || Boolean(t.date && /^\d{8}$/.test(t.date));
}

/** Pull a "Lyrics:" block out of a video description; null when there is none. */
export function lyricsFromDescription(desc: string | null): string | null {
  if (!desc) return null;
  // yt-dlp joins description;url — drop the trailing url part.
  const text = desc.replace(/;https?:\/\/\S+\s*$/, '');
  const m = text.match(/(?:^|\n)\s*(?:lyrics|letra|歌詞)\s*[:：]?\s*\n([\s\S]+)/i);
  if (!m) return null;
  // Stop at the first block that is clearly not lyrics (links, credits, hashtags) or a repeated description.
  const lines: string[] = [];
  for (const line of m[1].split('\n')) {
    if (/https?:\/\/|^\s*#\w|^(follow|shot by|directed by|produced by|stream|download|subscribe)\b/i.test(line)) break;
    lines.push(line.trimEnd());
  }
  const out = lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  return out.split('\n').filter((l) => l.trim()).length >= 4 ? out : null;
}

export type TrackFields = {
  trackKey: string;
  title: string;
  artist: string;
  featuring: string[];
  album: string | null;
  albumArtist: string | null;
  trackNo: number | null;
  discNo: number | null;
  year: number | null;
  uploadDate: string | null;
  genres: string[];
  plainLyrics: string | null;
  sourceUrl: string | null;
};

/** Map raw tags (+ the filename as a last resort) to the library's track fields. Pure. */
export function tagsToTrack(t: RawTags, fileName: string, opts: { /** Without the film-song reading (METADATA_VERSION 6): the names, and so the key, of before. */ before6?: boolean } = {}): TrackFields {
  const video = looksLikeVideoRip(t);
  const fileStem = fileName.replace(/\.[^.]+$/, '').replace(/^\d{1,4}\s*-\s*/, '').replace(/\s*\[[\w-]{11}\]$/, '');
  const rawTitle = t.title?.trim() || fileStem;
  const tagArtists = t.artists.map((a) => a.trim()).filter(Boolean);
  const tagArtist = tagArtists.length ? tagArtists.join(', ') : t.artist?.trim() || null;

  let title = rawTitle;
  let artist = tagArtist ?? 'Unknown artist';
  let featuring: string[] = [];
  let album = t.album?.trim() || null;

  const film = (video || !tagArtist) && !opts.before6 ? readFilmSong(rawTitle, t.comment, tagArtist) : null;
  if (film) {
    title = film.title;
    artist = film.artist ?? (tagArtist ? cleanChannel(tagArtist) : 'Unknown artist');
    featuring = film.featuring;
    album = album ?? film.album;
  } else if (video || !tagArtist) {
    // On a video rip the artist tag is the uploader channel(s), so a comma list there is channels, not people.
    const p = parseVideoTitle(rawTitle);
    const channel = tagArtist ? cleanChannel(tagArtist) : null;
    title = p.title || rawTitle;
    featuring = p.featuring;
    artist = p.artist ?? channel ?? 'Unknown artist';
    album = album ?? p.albumHint;

    if (p.artist && p.credit && channel) {
      const ch = normKey(channel);
      if (ch === normKey(title) && ch !== normKey(p.credit)) {
        // "Title - Artist" uploads: the uploader is the RIGHT side of the dash ("VELVET - ZARA QUINN",
        // channel "Zara Quinn"; "KUMO - Kai MV", channel "Kai"). Swap; the left side is the title, whole.
        const creditNames = new Set(splitArtistCredit(p.credit, 'title').map(normKey));
        [artist, title] = [channel, p.credit];
        featuring = featuring.filter((f) => !creditNames.has(normKey(f)));
      } else {
        // "Jenna Lopes, Bulldog - On The Roof", channel "Jenna Lopes": the uploader is the main artist.
        // A lone "A & B" is split only on this evidence ("Theo again.. & Baby Lune" by channel "Theo again..",
        // "Remy Vance & Neon Kid" by "RetroDrive, Remy Vance"); "Nico & Vinz" by "Nico & Vinz" stays one act.
        const uploaders = uploaderNames(tagArtist ?? channel).map(normKey);
        const pair = splitLoneAmpersand(p.credit);
        const people = pair ?? splitArtistCredit(p.credit, 'title');
        const main = uploaders.map((u) => people.find((x) => normKey(x) === u)).find(Boolean);
        if (main && !uploaders.includes(normKey(p.credit))) {
          artist = main;
          featuring = [...people.filter((x) => x !== main), ...featuring];
        }
      }
    }
  } else if (tagArtists.length > 1) {
    // A real multi-value ARTISTS tag (Picard, foobar2000, Mp3tag): first is the main artist, the rest featuring.
    const names = tagArtists.flatMap((a) => splitArtistCredit(a, 'tag'));
    artist = names[0];
    featuring = names.slice(1);
  }

  // Whatever the source, a credit like "Рассвет feat. Анна Белова" or "Arlo Wexler x ZIVE" becomes main + featuring.
  // ('tag' rules: commas and a lone "&" are kept, so "Earth, Wind & Fire" and "Simon & Garfunkel" stay whole.)
  const split = splitArtistCredit(artist, 'tag');
  if (split.length > 1) {
    artist = split[0];
    featuring = [...split.slice(1), ...featuring];
  }
  featuring = featuringWithout(artist, featuring);

  const uploadDate = t.date && /^\d{8}$/.test(t.date) ? `${t.date.slice(0, 4)}-${t.date.slice(4, 6)}-${t.date.slice(6, 8)}` : null;
  const year = video ? null : t.year ?? (t.date && /^\d{4}/.test(t.date) ? Number(t.date.slice(0, 4)) : null);
  const genres = t.genres.map((g) => g.trim()).filter((g) => g && !VIDEO_CATEGORIES.has(g.toLowerCase()));

  return {
    trackKey: trackKeyOf(artist, title, t.durationMs),
    title,
    artist,
    featuring,
    album,
    albumArtist: t.albumArtist?.trim() || null,
    trackNo: t.trackNo,
    discNo: t.discNo,
    year,
    uploadDate,
    genres,
    plainLyrics: t.lyrics?.trim() || lyricsFromDescription(t.comment),
    sourceUrl: t.purl,
  };
}
