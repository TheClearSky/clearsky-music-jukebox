/**
 * Turn a video-style title (what yt-dlp and many rips store in the `title` tag) into music fields.
 *
 *   "Nova Reyes - LOST (Official Lyric Video)"             -> artist "Nova Reyes", title "LOST"
 *   "Hollow Vale - Pull Me To Shore (Official HD Music Video) ft. Theo Marsh"
 *                                                          -> artist "Hollow Vale", title "Pull Me To Shore", featuring ["Theo Marsh"]
 *   "Ida Lune - Paper Crowns (From Neon Drive VI: The Album)"
 *                                                          -> albumHint "Neon Drive VI: The Album"
 *   "星野ゆめ feat. Kirabell「Afterglow」MV（TVアニメ…）"   -> artist "星野ゆめ", featuring ["Kirabell"], title "Afterglow"
 *   "夜明けのうた feat. みのりん（CV：青木はるか）／MoonWorks" -> title "夜明けのうた", artist "MoonWorks", featuring ["みのりん"]
 *
 * Pure and deterministic; unit-tested against titles shaped like real rips.
 */

export type ParsedTitle = {
  title: string;
  /** Main artist from the title itself, or null when the title names none. */
  artist: string | null;
  /** Everyone else credited: other names in the artist part first, then "feat." guests. Never repeats `artist`. */
  featuring: string[];
  /** The artist part as written, before splitting and before any inline "feat." ("Theo again.. & Baby Lune"). */
  credit: string | null;
  /** "(From <album/film/game>)" style hint, if present. */
  albumHint: string | null;
  /** Noise that was removed, kept for debugging and a "show original" toggle. */
  removed: string[];
};

// Bracketed segments that describe the VIDEO, not the song.
const NOISE_WORDS =
  /\b(official|music|lyric|lyrics|video|audio|visuali[sz]er|mv|m\/v|hd|4k|hq|remaster(ed)?|full|version|clip|live|performance|explicit|clean|color coded|eng|sub|subs|subtitles?|with lyrics|vietsub|romanized|tradu[cç][aã]o|letra|prod\.?)\b/i;
// Segments that are noise only when they make up the whole bracket.
const NOISE_EXACT = /^(official|mv|m\/v|audio|lyrics?|visuali[sz]er|hd|4k|hq|explicit|clean|teaser|trailer|out now|new|premiere)$/i;

const FEAT_RE = /\s*(?:\(|\[)?\s*\b(?:feat\.?|ft\.?|featuring)\s+([^()[\]]+?)\s*(?:\)|\])?\s*$/i;
const FEAT_INLINE_RE = /\s+\b(?:feat\.?|ft\.?|featuring)\s+/i;
// "(feat. X)" / "[ft. X]" / "(with X)" anywhere in a string (Spotify-style "(with X)" only in brackets).
const FEAT_BRACKET_RE = /\s*[([（]\s*(feat\.?|ft\.?|featuring|with)\s+([^()[\]（）]+?)\s*[)\]）]/gi;
const DASHES = /\s+[-–—~|]\s+/;

/* ------------------------------------------------------------------------------------------------
 * Artist credits -> individual names.
 *
 * MusicBrainz models a credit as names joined by "join phrases" (" feat. ", " & ", " x ", ", "), and
 * Picard / beets treat feat./ft./featuring as the one unambiguous "guest" marker. A lone "&"/"and" is
 * NOT reliable: "Simon & Garfunkel", "Hall & Oates" and "Mumford & Sons" are single artists, while
 * "Remy Vance & Neon Kid" is two. So, conservatively:
 *   - always split on feat./ft./featuring, a spaced " x " / " X " / " × ", " vs " / " vs. ", and "、";
 *   - commas split only where they are known to separate people (a video title's artist part, the
 *     list after "feat."), never a known act ("Earth, Wind & Fire") or "Tyler, The Creator";
 *   - "&"/"and" splits only inside such a list ("A, B & C") or after "feat."; a lone "A & B" stays one
 *     act (the uploader channel may still split it, see tagsToTrack), and "& The …" always stays attached.
 * ---------------------------------------------------------------------------------------------- */

/** Acts whose names contain a comma, "&", "and", "+" or " x ". Matched whole, case-insensitively. */
const KNOWN_ACTS = [
  'Earth, Wind & Fire', 'Earth Wind & Fire', 'Tyler, The Creator',
  'Crosby, Stills, Nash & Young', 'Crosby, Stills & Nash', 'Emerson, Lake & Palmer', 'Blood, Sweat & Tears',
  'Peter, Paul and Mary', 'Simon & Garfunkel', 'Mumford & Sons', 'Of Monsters and Men', 'Florence + The Machine',
  'Florence and the Machine', 'Hall & Oates',
  'Daryl Hall & John Oates', 'Kool & The Gang', 'Echo & The Bunnymen', 'Chase & Status',
  'Above & Beyond', 'Years & Years', 'Iron & Wine', 'Angus & Julia Stone', 'Nico & Vinz', 'Sam & Dave',
  'Brooks & Dunn', 'Dan + Shay', 'Macklemore & Ryan Lewis', 'Ike & Tina Turner', 'MYTH & ROID',
  'Belle and Sebastian', 'Coheed and Cambria', 'Matt and Kim', 'She & Him', 'Big & Rich',
  'Captain & Tennille', 'Sonny & Cher',
  // More acts from a local, never-published file (knownActs.local.ts) when it is present; the glob finds nothing in
  // the published copy.
  ...Object.values(import.meta.glob<string[]>('./knownActs.local.ts', { eager: true, import: 'LOCAL_KNOWN_ACTS' })).flat(),
];
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const KNOWN_ACTS_RE = new RegExp(
  `(^|[\\s,(])(${[...KNOWN_ACTS].sort((a, b) => b.length - a.length).map(escapeRe).join('|')})(?=$|[\\s,)])`,
  'gi',
);
/** Hard separators: a spaced x / × / vs(.), and the CJK list comma 、. */
const HARD_SEP = /\s+(?:x|×|vs\.?)\s+|\s*、\s*/i;
const AMP_SEP = /(\s+(?:&|and)\s+)/i;

const nameKey = (s: string) => s.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();

/** Case-insensitive de-duplication, first spelling wins, empties dropped. */
export function uniqueNames(names: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const n of names) {
    const k = nameKey(n);
    if (!k || seen.has(k)) continue;
    seen.add(k);
    out.push(n);
  }
  return out;
}

/** Strip joiners left at the edges of a piece ("& Mirelle", "Kalo,", "and The Word Awake"). */
function cleanPiece(p: string, notFirst: boolean): string {
  let s = p.trim().replace(/(?:\s*[,&、]|\s+and)+$/i, '').replace(/^[,&、\s]+/, '');
  if (notFirst) s = s.replace(/^and\s+/i, '');
  return s.trim();
}

/** Swap known acts for opaque placeholders so no separator inside them can split them. */
function protectActs(s: string): { text: string; restore: (p: string) => string } {
  const held: string[] = [];
  const text = s.replace(KNOWN_ACTS_RE, (_m, lead: string, act: string) => `${lead}\u0001${held.push(act) - 1}\u0002`);
  return { text, restore: (p) => p.replace(/\u0001(\d+)\u0002/g, (_m, i: string) => held[Number(i)]) };
}

/** Split on commas; a piece after a comma that starts with "The" belongs to the one before ("Tyler, The Creator"). */
function splitCommas(s: string): string[] {
  const out: string[] = [];
  for (const piece of s.split(/\s*,\s*/)) {
    if (out.length && /^the\s/i.test(piece)) out[out.length - 1] += `, ${piece}`;
    else out.push(piece);
  }
  return out;
}

/** Split "A & B and C" on &/and, except a name after "&" that starts with "The" ("VXNTA & The Rogues"). */
function splitAmpersands(s: string): string[] {
  const parts = s.split(AMP_SEP);
  const out: string[] = [parts[0]];
  for (let i = 1; i < parts.length; i += 2) {
    const sep = parts[i];
    const name = parts[i + 1] ?? '';
    if (/^the\s/i.test(name) || !out[out.length - 1].trim()) out[out.length - 1] += sep + name;
    else out.push(name);
  }
  return out;
}

type SplitMode = {
  /** Commas separate people (video-title artist part, a featured list). */
  commas: boolean;
  /** "&"/"and" separate people: always (a featured list), or only inside a comma list. */
  amp: 'always' | 'inList';
};

function splitNames(raw: string, mode: SplitMode): string[] {
  const { text: s, restore } = protectActs(raw);
  const out: string[] = [];
  for (const seg of s.split(HARD_SEP)) {
    const pieces = mode.commas ? splitCommas(seg) : [seg];
    const splitAmp = mode.amp === 'always' || pieces.length > 1;
    pieces.forEach((piece, i) => {
      const p = cleanPiece(piece, i > 0);
      if (!p) return;
      const names = splitAmp ? splitAmpersands(p) : [p];
      names.forEach((n, j) => out.push(restore(cleanPiece(n, i > 0 || j > 0))));
    });
  }
  return uniqueNames(out.filter(Boolean));
}

/** The list after "feat.": commas, &, and, x, 、 and a spaced " / " all separate people. */
function splitFeatured(s: string): string[] {
  return uniqueNames(s.split(/\s+\/\s+/).flatMap((part) => splitNames(part, { commas: true, amp: 'always' })));
}

/**
 * Split an artist credit into names, main artist first.
 *   source 'title': the artist part of a video title ("A, B & C - Song" is three people).
 *   source 'tag':   an artist tag or uploader channel; commas and a lone "&" are kept ("Earth, Wind & Fire").
 * Both split on feat./ft./featuring, "(with X)", " x ", " × ", " vs. " and "、".
 */
export function splitArtistCredit(credit: string, source: 'title' | 'tag'): string[] {
  const featured: string[] = [];
  const s = credit.replace(FEAT_BRACKET_RE, (whole, word: string, who: string) => {
    if (notAGuest(word, who)) return whole;
    featured.push(who);
    return ' ';
  });
  const [main, ...rest] = s.replace(/\s+/g, ' ').trim().split(FEAT_INLINE_RE);
  const names = [
    ...splitNames(main, { commas: source === 'title', amp: 'inList' }),
    ...splitFeatured(rest.join(', ')),
    ...featured.flatMap(splitFeatured),
  ];
  return uniqueNames(names);
}

/**
 * "(with Lyrics)", "(With You)", "(With Strings)" are not guests. Only the Spotify-style lowercase "(with <name>)"
 * counts, and not "(with lyrics)" / "(with me)".
 */
function notAGuest(word: string, who: string): boolean {
  if (!/^with$/i.test(word)) return false;
  return word !== 'with' || (NOISE_WORDS.test(who) || NOISE_EXACT.test(who.trim()) || /^(me|you|u|us|him|her|them|it|myself|yourself|love)\b/i.test(who.trim()));
}

/** Featuring list without the main artist and without repeats. */
export function featuringWithout(main: string | null, featuring: readonly string[]): string[] {
  const m = main ? nameKey(main) : null;
  return uniqueNames(featuring).filter((f) => nameKey(f) !== m);
}

/**
 * "A & B" / "A and B" with nothing else: the two sides, or null. Used only with outside evidence (the
 * uploader channel is one side) because "Simon & Garfunkel" is one act. Known acts and "& The …" never split.
 */
export function splitLoneAmpersand(credit: string): [string, string] | null {
  const { text, restore } = protectActs(credit.trim());
  if (/,|、/.test(text) || HARD_SEP.test(text)) return null;
  const names = splitAmpersands(text).map((n) => restore(n).trim()).filter(Boolean);
  return names.length === 2 ? [names[0], names[1]] : null;
}

function stripBracketNoise(s: string, removed: string[]): { text: string; albumHint: string | null } {
  let albumHint: string | null = null;
  // (…) [...] {…} and full-width （…）【…】
  const text = s.replace(/\s*[([{（【]([^()[\]{}（）【】]*)[)\]}）】]\s*/g, (whole, inner: string) => {
    const t = inner.trim();
    const from = t.match(/^from\s+["“']?(.+?)["”']?$/i);
    if (from) {
      albumHint = from[1].trim();
      removed.push(whole.trim());
      return ' ';
    }
    if (NOISE_EXACT.test(t) || NOISE_WORDS.test(t)) {
      removed.push(whole.trim());
      return ' ';
    }
    return whole; // keep meaningful brackets, e.g. "(Remix)", "(Acoustic)", "(CV：青木はるか)" handled later
  });
  return { text: text.replace(/\s{2,}/g, ' ').trim(), albumHint };
}

function takeFeaturing(s: string): { text: string; featuring: string[] } {
  const m = s.match(FEAT_RE);
  if (m) return { text: s.slice(0, m.index).trim(), featuring: splitFeatured(m[1]) };
  // A bracketed "(feat. X)" / "(with X)" that is not at the very end ("turn it up (feat. Rarely Human) Lyrics").
  const featuring: string[] = [];
  const text = s.replace(FEAT_BRACKET_RE, (whole, word: string, who: string) => {
    if (notAGuest(word, who)) return whole;
    featuring.push(...splitFeatured(who));
    return ' ';
  });
  return featuring.length ? { text: text.replace(/\s{2,}/g, ' ').trim(), featuring } : { text: s, featuring: [] };
}

/** Main artist + featuring from a credit, plus the credit itself (its part before any inline "feat."). */
function fromCredit(credit: string, extraFeaturing: readonly string[] = []): { artist: string | null; featuring: string[]; credit: string | null } {
  const names = splitArtistCredit(credit, 'title');
  const artist = names[0] ?? null;
  return { artist, featuring: featuringWithout(artist, [...names.slice(1), ...extraFeaturing]), credit: credit.replace(FEAT_BRACKET_RE, (w, word: string, who: string) => (notAGuest(word, who) ? w : ' ')).split(FEAT_INLINE_RE)[0].replace(/\s+/g, ' ').trim() || null };
}

export function parseVideoTitle(raw: string): ParsedTitle {
  const removed: string[] = [];
  // Decide on the "Title／Artist" form BEFORE normalising: NFKC turns the full-width ／ into a plain
  // "/", and a plain "/" also appears inside names (AC/DC), so only ／ or a spaced " / " counts.
  const slashForm = raw.includes('／') || /\s\/\s/.test(raw);
  // (hashtags after the title, a row of dots)
  let s = raw.normalize('NFKC').replace(/\s+/g, ' ').trim().replace(/(?:\s+#(?=[\p{N}_]*\p{L})[\p{L}\p{M}\p{N}_]+)+$/u, '').replace(/(?<=\S)\.{4,}$/, '');
  // Trailing " MV", "| Official Video" style tails without brackets ("KUMO - Kai MV" -> "KUMO - Kai").
  s = s.replace(/\s+(?:(?:\||-)\s*)?(?:official\s+)?(?:music\s+)?(?:video|audio|mv|m\/v)\s*$/i, (m) => {
    removed.push(m.trim());
    return '';
  });

  // Leading/trailing 【…】 tags are video labels ("【ダンエボ】Pin Pon Pan【外部出力録画】" -> "Pin Pon Pan").
  const untagged = s.replace(/^(\s*【[^】]*】\s*)+|(\s*【[^】]*】\s*)+$/g, (m) => {
    removed.push(m.trim());
    return '';
  }).trim();
  if (untagged) s = untagged;

  // "Show | “Title” by Artist | Music Video": drop noise segments; a '"Title" by Artist' segment wins.
  if (/\s\|\s/.test(s)) {
    const segs = s.split(/\s+\|\s+/).filter((seg) => {
      const noise = NOISE_EXACT.test(seg.trim()) || (NOISE_WORDS.test(seg) && seg.trim().split(/\s+/).length <= 4);
      if (noise) removed.push(seg.trim());
      return !noise;
    });
    const byIdx = segs.findIndex((seg) => BY_RE.test(seg));
    if (byIdx >= 0) {
      if (segs.length > 1) removed.push(...segs.filter((_, i) => i !== byIdx));
      s = segs[byIdx];
    } else s = segs.join(' - ');
  }

  // “Title” by Artist  (quotes required, so "Stay by Me" is never split)
  const by = stripBracketNoise(s, []).text.match(BY_RE);
  if (by) {
    return { title: unquote(by[1]), ...fromCredit(by[2].trim()), albumHint: null, removed };
  }

  // K-pop MV style: Artist 'Title' [MV]  (only when nothing but noise follows the closing quote).
  const quoted = !DASHES.test(s)
    ? stripBracketNoise(s, []).text.match(/^(.+?)\s+['‘“"]([^'’”"]+)['’”"](?:\s+(?:official|music|video|audio|mv|m\/v|lyrics?|performance))*\s*$/i)
    : null;
  if (quoted && !/\b(by|canta|da|de)\s*$/i.test(quoted[1])) {
    return { title: quoted[2].trim(), ...fromCredit(quoted[1].trim()), albumHint: null, removed };
  }

  // Japanese / Korean style: Artist「Title」…  or  Artist『Title』…
  const jp = s.match(/^(.*?)\s*[「『](.+?)[」』](.*)$/);
  if (jp && jp[1].trim()) {
    if (jp[3].trim()) removed.push(jp[3].trim());
    return { title: jp[2].trim(), ...fromCredit(jp[1].trim()), albumHint: null, removed };
  }

  const { text: noBrackets, albumHint } = stripBracketNoise(s, removed);
  s = noBrackets;

  // Title／Artist (full-width or spaced slash), common for Japanese uploads. Only when no "Artist - Title" dash.
  const slash = slashForm && !DASHES.test(s) ? s.match(/^(.+)\s*\/\s*(.+?)$/) : null;
  if (slash) {
    const left = takeFeaturing(slash[1].replace(/\s*[（(][^）)]*[）)]\s*/g, ' ').trim());
    const inline = slash[1].split(FEAT_INLINE_RE);
    const title = (inline.length > 1 ? inline[0] : left.text).trim();
    const featuring = inline.length > 1 ? splitFeatured(inline.slice(1).join(' ').replace(/\s*[（(][^）)]*[）)]\s*/g, ' ')) : left.featuring;
    return { title, ...fromCredit(slash[2].trim(), featuring), albumHint, removed };
  }

  // Artist - Title [feat. X]
  const parts = s.split(DASHES);
  if (parts.length >= 2) {
    const artistPart = parts[0].trim();
    const rest = parts.slice(1).join(' - ').trim();
    // "Title - (Artist x Artist)": a right side that is wholly in brackets names the artists.
    const bracketed = rest.match(/^\(([^()]+)\)$/);
    if (bracketed) {
      return { title: unquote(artistPart), ...fromCredit(bracketed[1]), albumHint, removed };
    }
    const t = takeFeaturing(rest);
    return { title: unquote(t.text || rest), ...fromCredit(artistPart, t.featuring), albumHint, removed };
  }

  const t = takeFeaturing(s);
  return { title: unquote(t.text || s), artist: null, featuring: uniqueNames(t.featuring), credit: null, albumHint, removed };
}

const BY_RE = /^[“"‘'](.+?)[”"’']\s+by\s+(.+)$/i;

/** Remove quotes that wrap the WHOLE title: ‘별(STAR)’ -> 별(STAR), 「Caramel」 -> Caramel, "WHY TF?" -> WHY TF?. */
function unquote(s: string): string {
  const t = s.trim();
  const m = t.match(/^(?:“(.+)”|"(.+)"|‘(.+)’|'(.+)'|「(.+)」|『(.+)』)$/);
  return (m ? m.slice(1).find(Boolean)! : t).trim();
}

/**
 * Clean an UPLOADER channel name into an artist name: "Yume Hoshino Official" -> "Yume Hoshino",
 * "JaneDoeVEVO" -> "JaneDoe", "Ida Lune - Topic" -> "Ida Lune", "MoonWorks OFFICIAL" -> "MoonWorks".
 * A tag holding several channels ("Atlantic Records, Ida Lune") keeps the one that is not a label.
 * The result can still be a credit ("Рассвет feat. Анна Белова"); split it with splitArtistCredit(…, 'tag').
 */
export function cleanChannel(raw: string): string {
  const channels = splitChannels(raw);
  const pick = channels.find((c) => !isLabel(c)) ?? channels[0] ?? raw;
  return cleanOneChannel(pick);
}

/** Every uploader named in the tag, cleaned, labels last ("RetroDrive, Remy Vance" -> both). */
export function uploaderNames(raw: string): string[] {
  const channels = splitChannels(raw);
  return uniqueNames([...channels.filter((c) => !isLabel(c)), ...channels.filter(isLabel)].map(cleanOneChannel));
}

/** Known acts ("Earth, Wind & Fire") and "Tyler, The Creator" are one channel, not two. */
function splitChannels(raw: string): string[] {
  const { text, restore } = protectActs(raw);
  return splitCommas(text).map((c) => restore(c).trim()).filter(Boolean);
}

function isLabel(c: string): boolean {
  return /\b(records|recordings|music group|entertainment|labels?|channel|チャンネル|公式)\b/i.test(c) || /【公式】|\(official\)|^(smtown|1thek|stone music|genie music)$/i.test(c.trim());
}

function cleanOneChannel(c: string): string {
  return c
    .replace(/\s*-\s*topic$/i, '')
    .replace(/vevo$/i, '')
    .replace(/\s+(official( channel)?|music|tv)$/i, '')
    .replace(/【公式】|\s*公式$/g, '')
    .trim();
}
