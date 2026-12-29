/**
 * Film songs: titles that name the song FIRST, then the film, the actors, the singers and the label, in any order:
 *
 *   "Paper Moon Full Video Song | CITY OF RAIN | Actor One, Actor Two | Singer Name | Label"
 *   "Full Video: Paper Moon | City Of Rain | ..."      "Paper Moon [Full Song] City Of Rain"
 *
 * titleParse.ts reads "Artist - Title", so it took the song for the artist. Here every piece of such a title is told
 * apart with what is known about it: the credits in the video's description ("Singer: ...", "Movie - ...", "Star Cast"),
 * then well-known playback singers (knownSingers.ts), then the uploader. Without such evidence the answer is null and
 * the title is read as before. Pure and deterministic.
 */
import { normKey } from './identity';
import { ACTORS, COMPOSERS, isMusicLabel, knownName, SINGERS } from './knownSingers';
import { parseVideoTitle } from './titleParse';

export type Credits = {
  song: string | null;
  singers: string[];
  film: string | null;
  album: string | null;
  cast: string[];
  composers: string[];
  /** A film only spoken of in a sentence: it counts when the title names it too. */
  told: string | null;
};
export type FilmSong = { title: string; artist: string | null; featuring: string[]; album: string | null };

const SEP = /\s*(?::|=|--?|–|—)+\s*/;
const URLS = /\(?\bhttps?:\/\/\S+|\bwww\.\S+/gi;
const NOT_A_ROLE = /record|mix|master|produc|arrang|conduct|program|coord|assist|label|manag|superv|lyric(?!s, singers)|credits|sound|choreo|design|engineer|asst|head|team/i;

const ROLES: [Exclude<keyof Credits, 'told'>, RegExp][] = [
  ['singers', /\bsingers?\b|^(?:(?:lead|female|male|playback) )?vocals?$|^sung by$|^vocalists?$/i],
  ['song', /^(?:song|track|title|song name|song title|track name)$/i],
  ['film', /^(?:movie|film|movie name|film name|movie title|from the movie|serial|web series)$/i],
  ['album', /^album(?: name)?$/i],
  ['cast', /^(?:movie )?(?:star ?cast|startcast|cast|starring|film ?stars?|actors?|featuring)$/i],
  ['composers', /^(?:music|music directors?|music composers?|composers?|music composed by|composed by|music by)$/i],
];

const squash = (s: string) => normKey(s).replace(/ /g, '');
const uniq = (names: readonly string[]) => {
  const seen = new Set<string>();
  return names.filter((n) => {
    const k = squash(n);
    return !!k && !seen.has(k) && !!seen.add(k);
  });
};

/** "ARMAAN MALIK" -> "Armaan Malik"; "KK" and mixed case stay. */
export function calm(s: string): string {
  const letters = s.replace(/[^\p{L}]/gu, '');
  if (letters.length < 5 || letters !== letters.toUpperCase() || letters === letters.toLowerCase()) return s;
  return s.toLowerCase().replace(/(^|[\s([{"“/-])(\p{L})/gu, (_m, a: string, b: string) => a + b.toUpperCase());
}

/** "Udit Narayan & Alka Yagnik, X and Y ft. Z" -> names, in one spelling each. */
export function namesIn(list: string): string[] {
  const whole = knownName(list.trim());
  if (whole) return [whole];
  const held: string[] = [];
  // (duos written with "&" or "-" stay one name)
  const s = list
    .replace(/\b(?:vishal\s*(?:&|and|-)\s*shekhar|salim\s*(?:&|and|–|-)\s*sulaiman|sachin\s*(?:&|and|–|-)\s*jigar|ajay\s*(?:&|and|–|-)\s*atul|javed\s*(?:&|and|–|-)\s*mohsin)\b/gi, (m) => `\u0001${held.push(m.replace(/\s*(?:&|and|–|-)\s*/i, '-')) - 1}\u0002`)
    .replace(/[([{][^)\]}]*[)\]}]/g, ' ')
    .replace(URLS, ' ');
  return uniq(
    s
      .split(/\s*(?:[,;&/|·•]|\s(?:and|ft\.?|feat\.?|featuring|with|x)\s|\b(?:ft|feat)\.)\s*/i)
      .map((n) => n.replace(/\u0001(\d+)\u0002/g, (_m, i: string) => held[Number(i)]).replace(/^\s*(?:and|ft\.?|feat\.?|featuring|by)\s+/i, '').replace(/^[^\p{L}\p{N}]+/gu, '').replace(/[\s,;:!*_-]+$|(?<=\p{L}{3})\.+$/gu, '').replace(/\s+/g, ' ').trim())
      .filter((n) => /\p{L}/u.test(n) && !/@|#|\d{2}/.test(n) && n.split(' ').length <= 4 && !/^(others?|many more|more|etc|na|n\/a|unknown|various)$/i.test(n))
      .map((n) => knownName(n) ?? (n.includes(' ') ? calm(n) : n)), // (one word in capitals may be how it is written)
  );
}

/** What the description says about the song. Only the first song's credits count (some name the original as well). */
export function readCredits(desc: string | null): Credits {
  const c: Credits = { song: null, singers: [], film: null, album: null, cast: [], composers: [], told: null };
  if (!desc) return c;
  let artists: string[] = [];
  for (const raw of desc.split('\n')) {
    const line = raw.replace(URLS, ' ').replace(/^[^\p{L}]+/u, '').trim();
    const at = line.match(SEP);
    if (!at?.index || at.index > 40) continue;
    const label = line.slice(0, at.index).replace(/\(s\)/i, 's').replace(/\s+/g, ' ').trim();
    let value = line.slice(at.index + at[0].length).replace(/^[\s:–-]+/, '').trim();
    if (!value || NOT_A_ROLE.test(label)) continue;
    // "Singer / Composer : X", "Vocals - Acoustic Guitar: X"
    const second = value.match(/^[\p{L} /]{3,24}:\s+/u);
    const role = ROLES.find(([, re]) => re.test(label))?.[0];
    if (second && (role === 'singers' || role === 'composers') && !/\d/.test(second[0])) value = value.slice(second[0].length);
    if (/^artists?$/i.test(label)) {
      if (!artists.length) artists = namesIn(value);
      continue;
    }
    if (!role) continue;
    if (role === 'song' || role === 'film' || role === 'album') c[role] = c[role] ?? (value.replace(/^["“'‘]+|["”'’]+$/g, '').replace(/\s+/g, ' ').trim() || null);
    else if (!c[role].length) c[role] = namesIn(value);
  }
  // "Artist": the actors where a singer is named too (or a film's stars are not), else who sings.
  if (artists.length) {
    if (c.singers.length) c.cast = uniq([...c.cast, ...artists]);
    else c.singers = artists;
  }
  const named = desc.match(/['"“‘]([^'"”’\n]{3,60})['"”’]\s+(?:song\s+)?from (?:the )?(?:movie|film)\s+['"“‘]?([\p{Lu}\d][^.,!?\n'"”’]*?)(?=['"”’]|\s+(?:considered|starring|is|was|which|by|sung|composed)\b|[.,\n]|$)/u);
  if (named) (c.song ??= named[1], c.told = named[2]);
  c.song ??= desc.match(/["“]([^"”\n]{3,50})["”]\s+(?:composed|sung|song)\b/)?.[1] ?? null;
  if (!c.singers.length) {
    /** (a music video's list names the composers too) */
    const voices = (l: string) => {
      const all = namesIn(l);
      const v = all.filter((n) => !COMPOSERS.has(n) || SINGERS.has(n));
      return v.length ? v : all;
    };
    const auto = desc.match(/^Provided to YouTube by .+\n+(.+?) · (.+)$/m);
    const prose = desc.match(/\b(?:sung|vocals) by\s+((?:\p{Lu}\.\s*)*[^.,\n!(#]{2,40}?)(?=\s+(?:from|in|for|with|composed|to|and composed|on)\b|\s*[.,\n!(#]|$)/iu);
    const video = desc.match(/^Music video by (.+?) performing (.+?)\s*[.(]/m);
    if (auto) [c.song, c.singers] = [c.song ?? auto[1], voices(auto[2])];
    else if (video) [c.song, c.singers] = [c.song ?? video[2], voices(video[1])];
    else if (prose) c.singers = namesIn(prose[1]).map((n) => knownName(n) ?? n.replace(/(^|\s)(\p{Ll})/gu, (_m, a: string, b: string) => a + b.toUpperCase()));
  }
  return c;
}

/* ---------------- the pieces of a title ---------------- */

const words = (s: string) => normKey(s).split(' ').filter(Boolean);
/** Letters that are written in several ways: "chhalo" / "challo", "pyaar" / "pyar", "nahin" / "nahi", "w" / "v". */
const loose = (w: string) => w.replace(/([aeiou])\1+/g, '$1').replace(/ee|i|y/g, 'i').replace(/oo/g, 'u').replace(/w/g, 'v').replace(/h/g, '').replace(/(.)\1+/g, '$1').replace(/n$/, '').replace(/[aeiou]$/, '');
/** How much of the shorter text's words stand in the other (0 to 1). */
function alike(a: string, b: string): number {
  const x = words(a).map(loose);
  const y = words(b).map(loose);
  if (!x.length || !y.length) return 0;
  const [s, l] = x.length <= y.length ? [x, [...y]] : [y, [...x]];
  let n = 0;
  for (const w of s) {
    const i = l.indexOf(w);
    if (i >= 0) (n++, l.splice(i, 1));
  }
  return n / s.length;
}
/** "Udit N" is "Udit Narayan", "KANK" is "Kabhi Alvida Naa Kehna", "Sonal" is "Sonal Chauhan". */
function samePerson(short: string, full: string): boolean {
  const a = words(short);
  const b = words(full);
  if (!a.length || !b.length) return false;
  if (squash(short) === squash(full)) return true;
  if (a[0] !== b[0]) return false;
  return a.length === 1 ? a[0].length > 2 : a.length <= b.length && a.every((w, i) => b[i].startsWith(w) || loose(b[i]) === loose(w));
}
const DEVANAGARI = /\p{Script=Devanagari}/u;
/** Words of a Hindi sentence: no artist is called "Tum Mere Dil Mein". (None that are words of another language.) */
const HINDI = new Set('hai hain mein mera meri mere tera teri tere tum tumhe tumhari tujhe tujhse mujhe mujhko hum humko humne dil pyar pyaar pyari kya kyun kyon nahi nahin yeh woh aaj aur zindagi ishq kabhi gaya gayi karo karna aap apna apni raaton saajan sajna piya jaana jaane koi mohabbat sabhi duniya aankhon agar mil jao'.split(' '));
const isHindi = (s: string) => {
  const n = words(s).filter((w) => HINDI.has(w)).length;
  return n >= 2 || (n === 1 && /\s(?:ka|ke|ki|ko|se)\s/i.test(s));
};
/** A piece that tells this recording from another: it stays with the title. */
const VERSION = /^(?:lo-?fi\b.*|(?:.+\s)?remix|(?:fe)?male(?: version)?|reprise(?: version)?|unplugged(?: version)?|acoustic(?: version)?|slowed\b.*|title (?:track|song)|movie ver(?:sion|\.)?)$/i;
const SHOW = /^(?:coke studio|mtv unplugged)\b/i;
const initials = (s: string) => words(s).map((w) => w[0]).join('');

const VIDEO = String.raw`(?:(?:official|full|lyrical|lyrics?|video|audio|music|hd|hq|uhd|4k|1080p|720p|mv|remastered|dancing|title|original)\b[\s,]*)`;
const KIND = String.raw`(?:video|audio|song|songs|lyrical|lyrics?|version|track|mv|hd|hq|4k|visualizer)`;
/** "Full Video Song", "Lyrical Video", "FULL HD VIDEO", "- Official Music Video", "with lyrics", at the end. */
const TAIL = new RegExp(String.raw`[\s,:_-]*(?:\b(?:hindi|punjabi|tamil|telugu|marathi)\s+songs?|\bwith\s+lyrics?|\bw\/\s*lyrics.*|\b(?:${VIDEO})*${KIND}(?:\s+(?:hd|hq|4k|video|song|full))*)\s*$`, 'i');
const HEAD = /^\s*(?:official|full|lyrical|audio|video|full\s+(?:hd\s+)?(?:video|audio|song)(?:\s+song)?|video\s+song|lyrical\s+video)\s*:\s*/i;
const BRACKET_NOISE = /\s*[([{]\s*(?:#?\s*(?:official|full|video|audio|lyrics?|lyrical|with|music|song|songs|hd|hq|4k|1080p|720p|remastered|visuali[sz]er|version|original)\b[\s,/&+-]*)+[)\]}]\s*/gi;
const YEAR = /\s*[([]\s*(?:19|20)\d\d\s*[)\]]\s*|\s+(?:19|20)\d\d\s*$/g;
const FILM_WORD = /\s+(?:movie|film|songs?|jukebox)(?:\s+songs?)?\s*$/i;
/** A piece that says nothing about this song: "90s Hits", "Hindi Song 2019", "Latest Punjabi Romantic Songs". */
const GENERAL = /^(?:(?:the|new|latest|old|best|super ?hits?|superhit|blockbuster|gold|rain|sad|love|hit|hits|romantic|dance|party|wedding|hindi|punjabi|marathi|tamil|telugu|bollywood|filmi|pop|item|classic|classics|evergreen|\d0'?s|(?:19|20)\d\d|gaane|songs?|full|video|audio|lyrical|lyrics|official|music|title|track|hd|hq|4k|youtube|debut|ur|filtr|fresh|filmigaane|film|movie)\b[\s'’#-]*)+$/i;

const PICTURES = /[\p{Extended_Pictographic}\u{FE0F}\u{200D}]/gu;
const unquoteAll = (s: string) => s.replace(/^[\s"“”'‘’]+(.*?)["“”'‘’]+\s*$/u, '$1').replace(/^(?:''|["“‘'])(.+?)["”’'](?=\s|$)/u, '$1');

/** A piece without the words about the video. */
export function plain(s: string): string {
  let t = s.replace(PICTURES, ' ').replace(/#[\p{L}\p{M}\p{N}_]+/gu, ' ').replace(BRACKET_NOISE, ' ').replace(HEAD, '').replace(/_lyrical$/i, '').replace(/\s+/g, ' ').trim();
  for (let i = 0; i < 3; i++) {
    const cut = t.replace(TAIL, '').trim();
    if (!cut || cut === t) break;
    t = cut;
  }
  return unquoteAll(t.replace(/^[\s:,.-]+|[\s:,–-]+$/g, '')).trim();
}

type Piece = { raw: string; text: string; seg: number };
/** Words about the video in the middle of a piece stand between the song and the rest: "Paper Moon (Full Song) City Of
 *  Rain", "Paper Moon Full Video Song City Of Rain". */
const MIDDLE = new RegExp(String.raw`(?<=\S.*)(?:${BRACKET_NOISE.source}|\s+(?:full\s+)?(?:hd\s+)?(?:video\s+)?song\s+(?!by\b|version\b|\W)|\s+full\s+(?:hd\s+)?video\s+(?!song\b|hd\b|\W))(?=.*[\p{L}\p{N}])`, 'giu');

function piecesOf(title: string): Piece[] {
  const out: Piece[] = [];
  // (three spaces: a "|" that a file name could not hold)
  const segs = title.split(/\s*\|+\s*|\s{3,}|\s+~\s+/).filter((x) => x.trim());
  segs.forEach((seg, i) => {
    for (const p of seg.replace(/^.*\bsung by\s+/i, '').replace(MIDDLE, ' - ').replace(/(?<=(?:\S+\s+){2}\S*\p{L})-(?=\p{Lu}\p{Ll}+\s)/gu, ' - ').split(/\s+[-–—]+\s*|\s*[-–—]+\s+/)) if (p.trim()) out.push({ raw: p.trim(), text: plain(p), seg: i });
  });
  return out;
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** `s` without `tail` at its end (its words in any case or spacing), unless nothing would be left. */
function without(s: string, tail: string | null): string {
  const w = tail ? words(tail) : [];
  if (!w.length) return s;
  const re = new RegExp(String.raw`[\s"“'‘(\[:,-]*(?:\b(?:film|movie|from)\b[\s:-]*)?["“'‘]?${w.map(escapeRe).join(String.raw`[^\p{L}\p{N}]*`)}["”'’)\]\s.]*$`, 'iu');
  const cut = s.replace(re, '').trim();
  return cut && /[\p{L}\p{N}]/u.test(cut) ? cut : s;
}

/** Known singers named inside a piece, in their order there ("Neha Kakkar & Arijit Singh", "Atif Aslam Hits"). */
function singersIn(text: string): string[] {
  const whole = namesIn(text).map((n) => knownName(n)).filter((n): n is string => !!n && SINGERS.has(n));
  if (whole.length) return uniq(whole);
  const t = ` ${normKey(text)} `;
  return [...SINGERS].filter((n) => n.includes(' ') && t.includes(` ${normKey(n)} `)).sort((a, b) => t.indexOf(` ${normKey(a)} `) - t.indexOf(` ${normKey(b)} `));
}
const composersIn = (text: string) => uniq(namesIn(text).map((n) => knownName(n)).filter((n): n is string => !!n && COMPOSERS.has(n)));

/** The film song a title and its description speak of, or null when nothing shows that it is one. */
export function readFilmSong(rawTitle: string, desc: string | null, uploader: string | null): FilmSong | null {
  const title = rawTitle.normalize('NFKC').replace(/[\u200b-\u200f]/g, '').replace(/\.(?:flv|mp4|avi|mkv|webm)$/i, '');
  const c = readCredits(desc);
  const all = piecesOf(title);
  if (!c.film && c.told) c.film = all.find((p) => alike(p.text, c.told!) >= 0.6 && !(c.song && alike(p.text, c.song) >= 0.8))?.text ?? null;
  const isVersion = (p: Piece) => VERSION.test(p.raw.replace(/^[\s(["']+|[\s)\]"']+$/g, ''));
  const some = all.filter((p) => p.text && !isVersion(p) && !GENERAL.test(p.text) && !isMusicLabel(p.text));
  if (!some.length) return null;

  // Descriptions are free text: what they call the song must be in the title.
  let song: string | null = c.song && some.some((p) => alike(p.text, c.song!) >= 0.6) ? plain(c.song) : null;
  const people = [...c.cast, ...c.singers, ...c.composers];
  const isPeople = (p: Piece) => {
    const names = namesIn(p.text.replace(/\bhits?$/i, ''));
    const is = names.map((n) => !!knownName(n) || people.some((f) => samePerson(n, f)));
    return is.length > 0 && (is[0] || is.filter(Boolean).length / is.length >= 0.6);
  };
  const full = [...people, ...ACTORS].filter((n) => n.includes(' ')).map((n) => ` ${normKey(n)} `);
  const namesSomeone = (p: Piece) => isPeople(p) || full.some((n) => ` ${normKey(p.text)} `.includes(n));
  const isFilm = (p: Piece) => {
    const t = p.text.replace(YEAR, ' ').replace(FILM_WORD, '').replace(/^(?:film|movie)\b[\s:-]*/i, '').trim();
    return /^(?:film|movie)\b|\bmovie\b/i.test(p.text) || (!!c.film && (alike(t, c.film) >= 0.75 || squash(t) === initials(c.film)));
  };
  const label = !!uploader && isMusicLabel(uploader);
  const known = some.some((p) => singersIn(p.text).length > 0);

  // Which piece is the song?
  let at = -1;
  if (song) {
    const s = song;
    const score = some.map((p) => alike(p.text, s) + (isFilm(p) && !isFilm({ ...p, text: s }) ? -0.5 : 0) + (squash(p.text) === squash(s) ? 0.2 : 0));
    const best = Math.max(...score);
    at = score.indexOf(best);
  } else if (some.length > 1 || c.singers.length || known || label || /\b(?:tv )?serial\b/i.test(title)) {
    const may = (p: Piece) => !isPeople(p) && !isFilm(p) && !SHOW.test(p.text);
    at = some.findIndex((p) => may(p) && isHindi(p.text));
    if (at < 0 || at > 1) at = some.findIndex(may);
    // (its own name again: "City Of Rain | City Of Rain")
    if (at < 0) at = some.findIndex((p) => !isPeople(p));
  }
  if (at < 0) return null;

  // The same title in two scripts: the one in Latin letters, so it sorts and is found with the others.
  if (DEVANAGARI.test(some[at].text)) {
    const latin = some.findIndex((p, i) => i > at && i <= at + 1 && !DEVANAGARI.test(p.text) && !isPeople(p) && !isFilm(p));
    if (latin >= 0) at = latin;
    else if (!song && c.song && !DEVANAGARI.test(c.song)) song = plain(c.song);
  }

  // Is it one at all? Everything else ("Artist - Title", of any country) is read by titleParse.ts.
  const others = some.filter((_, i) => i !== at);
  const old = parseVideoTitle(rawTitle);
  const wellKnown = [...c.singers, ...some.flatMap((p) => namesIn(p.text))].some((n) => { const k = knownName(n); return !!k && k.includes(' '); }) || some.some((p) => singersIn(p.text).length > 0);
  const swapped = c.singers.length > 0 && !!old.credit && ((!!song && at === 0 && alike(old.credit, song) >= 0.8) || (at === 0 && others.some((p) => namesIn(p.text).some((n) => c.singers.some((f) => samePerson(n, f))))));
  const film0 = !!c.film && (c.singers.length > 0 || c.cast.length > 0);
  if (!label && !wellKnown && !film0 && !swapped && !isHindi(some[at].text) && !/\b(?:tv )?serial\b/i.test(title)) return null;
  // "Artist - Song", the artist before the song in the same piece: that is who it is by, the credited voices are guests.
  const before = at > 0 && some[at - 1].seg === some[at].seg ? some[at - 1] : null;
  const lead = before && !DEVANAGARI.test(before.text) && !isFilm(before) && !isHindi(before.text) && !ACTORS.has(knownName(before.text) ?? '') ? namesIn(before.text) : [];
  if (lead.length && !label && uploader && squash(uploader).startsWith(squash(lead[0]))) return null;

  // Who sings it: the credits, a known singer in the title, a composer, whoever uploaded it.
  let who = c.singers;
  if (!who.length)
    who = uniq(
      some.flatMap((p) => {
        const names = namesIn(p.text);
        return names.some((n) => SINGERS.has(n)) ? names.filter((n) => SINGERS.has(n) || (!ACTORS.has(n) && !COMPOSERS.has(n) && n.split(' ').length <= 3)) : singersIn(p.text);
      }),
    );
  if (!who.length && uploader && !label) {
    const up = others.find((p) => namesIn(p.text).some((n) => samePerson(n, uploader) || samePerson(uploader, n)));
    if (up) who = namesIn(up.text);
  }
  if (!who.length) who = c.composers.length ? c.composers : uniq(some.flatMap((p) => composersIn(p.text)));

  if (lead.length) who = uniq([...lead, ...who.filter((n) => !lead.some((l) => squash(l) === squash(n)))]);

  // The film, for the album: from the credits, "Film - X", "X Movie", or the unknown piece right after the song.
  let film = c.film;
  const free = (p: Piece | undefined): p is Piece => !!p && !namesSomeone(p) && !DEVANAGARI.test(p.text) && !singersIn(p.text).length && !composersIn(p.text).length && !SHOW.test(p.text);
  // (descriptions are copied from other songs: "Song | Two Words | those actors" says it better)
  const after = some[at + 1];
  if (film && label && !lead.length && !some.some(isFilm) && free(after) && words(after.text).length > 1 && some[at + 2] && namesSomeone(some[at + 2])) film = after.text;
  if (!film) {
    const named = others.find((p) => /^(?:film|movie)\b|\bmovie\b/i.test(p.text) || /\S\s+(?:songs|movie songs)\s*$/i.test(p.raw));
    const first = some[0];
    let pick = named && !namesSomeone(named) ? named : undefined;
    if (!pick && !lead.length) {
      if (label && c.cast.length && free(some[at + 1])) pick = some[at + 1]; // "Song | Film | ..."
      else if (c.cast.length && /\b(?:movie|film) (?:cast|stars?|credits)\b/i.test(desc ?? '')) pick = others.find(free);
      else if (at > 0 && first.seg < some[at].seg && free(first)) pick = first; // "Film | Song | ..."
      else if (isHindi(some[at].text) && others.length === 1) pick = others.find(free);
    }
    film = pick ? pick.text : null;
  }
  film = film ? unquoteAll(film.replace(/^(?:film|movie)\b[\s:-]*/i, '').replace(YEAR, ' ').replace(FILM_WORD, '').replace(/\s*[-–,]\s*$/, '').replace(/\s+/g, ' ').trim()) || null : null;
  if (film && isMusicLabel(film)) film = null;

  // The song's own words: without the film and the people that stand in the same piece.
  let name = song && DEVANAGARI.test(some[at].text) ? song : some[at].text.replace(/\s*[([]\s*(?:ft|feat|featuring)\b[^)\]]*[)\]]/gi, '').trim();
  for (const n of who) name = name.replace(new RegExp(`^${escapeRe(n)}['’]s\\s+`, 'i'), '');
  const names = [...who, ...c.cast, ...c.composers];
  for (let i = 0; i < 4; i++) {
    const before = name;
    name = name.replace(/\s*\b(?:ft|feat|featuring)\b\.?\s+.*$/i, '').trim() || name;
    for (const n of names) {
      const cut = without(name, n);
      // "Paper Moon, City Of Rain, Actor One"
      if (cut !== name && !song && cut.includes(', ')) {
        const [first, second] = cut.split(', ');
        film = film ?? second;
        name = first;
      } else name = cut;
    }
    const cut = without(name, film);
    if (squash(cut) !== squash(film ?? '')) name = cut; // ("Rain Rain" from the film "Rain")
    name = name.replace(/\s*\b(?:sung|song)?\s*by\s*$/i, '').trim() || name;
    name = plain(name) || name;
    if (name === before) break;
  }
  // The credits' own title when the piece still says more than it ("..., City Of Rain, Actor One").
  if (song && /[,:]/.test(name) && words(song).length < words(name).length && alike(name, song) === 1) name = song;
  if (song && /\b(?:movie|film)\b/i.test(name) && squash(name).endsWith(squash(song))) {
    film ??= name.slice(0, name.search(/\b(?:movie|film)\b/i)).trim() || null;
    name = song;
  }
  if ((name.match(/["“”]/g) ?? []).length % 2) name = plain(name.replace(/["“”]/g, ' '));
  const version = all.find((p) => isVersion(p) && p.seg === some[at].seg);
  if (version && !normKey(name).includes(normKey(version.raw))) name += ` (${calm(version.raw.replace(/^[\s([]+|[\s)\]]+$/g, ''))})`;
  name = calm(name.replace(/\s+/g, ' ').replace(/(?<=\p{L})\s+\.{3}$/u, '').trim());
  return { title: name, artist: who[0] ?? (uploader && GENERAL.test(uploader) ? 'Unknown artist' : null), featuring: who.slice(1), album: film ? calm(film) : c.album ? calm(c.album) : null };
}
