/**
 * LRC lyrics (M4 WP1). One parser for every synced source: sidecar `.lrc` files, LRC text inside tags, LRCLIB's
 * `syncedLyrics`, and our own cache (word timings are stored as enhanced LRC too, so there is one format).
 *
 *   [ti:Title] [ar:Artist] [offset:+250]           header tags (offset in ms; + shows lyrics sooner)
 *   [00:12.40]first line                           one timestamp
 *   [00:12.40][01:05.00]chorus line                the same line at several times
 *   [00:12.40]<00:12.40>first <00:12.90>line <00:13.60>   enhanced LRC: word starts (and a closing time)
 *   [01:02:03.5]                                   hours are allowed; an empty line is a pause
 * Times are seconds (floats) everywhere in this module.
 */
export type LyricWord = { t: number; end: number | null; text: string };
export type LyricLine = { t: number; end: number | null; text: string; words: LyricWord[] | null };
export type LrcMeta = Partial<Record<'ti' | 'ar' | 'al' | 'by' | 'length' | 're' | 've', string>> & { offsetMs: number };
export type ParsedLrc = { lines: LyricLine[]; meta: LrcMeta; hasWords: boolean };

// [mm:ss], [mm:ss.x], [mm:ss.xx], [mm:ss.xxx], [mm:ss:xx], [h:mm:ss.xx]
const TIME = String.raw`(\d{1,3}):(\d{1,2})(?::(\d{1,2}))?(?:[.:,](\d{1,3}))?`;
const LINE_TAG = new RegExp(String.raw`^\s*\[${TIME}\]`);
const WORD_TAG = new RegExp(String.raw`<${TIME}>`, 'g');
const META_TAG = /^\s*\[([a-z#]+)\s*:([^\]]*)\]\s*$/i;

function toSeconds(a: string, b: string, c: string | undefined, frac: string | undefined): number {
  // [mm:ss:xx] (colon before the hundredths, a common variant) vs [h:mm:ss.xx] (hours, only with a dot fraction).
  if (c !== undefined && frac === undefined) [c, frac] = [undefined, c.padEnd(2, '0')];
  const [h, m, s] = c === undefined ? [0, Number(a), Number(b)] : [Number(a), Number(b), Number(c)];
  const f = frac ? Number(frac) / 10 ** frac.length : 0;
  return h * 3600 + m * 60 + s + f;
}

/** True when the text has at least one line starting with a timestamp (so it is LRC, not plain lyrics). */
export function isLrc(text: string | null | undefined): boolean {
  if (!text) return false;
  return text.split(/\r\n|\r|\n/).some((l) => LINE_TAG.test(l));
}

/** Parse enhanced word tags out of one line's text. Returns plain text and words (null when the line has none). */
function parseWords(body: string, lineT: number): { text: string; words: LyricWord[] | null } {
  WORD_TAG.lastIndex = 0;
  if (!WORD_TAG.test(body)) return { text: body.trim(), words: null };
  WORD_TAG.lastIndex = 0;
  const marks: { t: number; at: number; len: number }[] = [];
  for (let m = WORD_TAG.exec(body); m; m = WORD_TAG.exec(body)) marks.push({ t: toSeconds(m[1], m[2], m[3], m[4]), at: m.index, len: m[0].length });
  const words: LyricWord[] = [];
  // Text before the first tag belongs to the line start.
  const lead = body.slice(0, marks[0].at);
  if (lead.trim()) words.push({ t: lineT, end: marks[0].t, text: lead });
  for (let i = 0; i < marks.length; i++) {
    const from = marks[i].at + marks[i].len;
    const to = i + 1 < marks.length ? marks[i + 1].at : body.length;
    const text = body.slice(from, to);
    if (!text) continue;
    if (!text.trim()) {
      // A space between two tags joins onto the previous word ("<a>Hello<b> <c>world").
      if (words.length) words[words.length - 1].text += text;
      continue;
    }
    words.push({ t: marks[i].t, end: i + 1 < marks.length ? marks[i + 1].t : null, text });
  }
  const text = words.map((w) => w.text).join('').replace(/\s+/g, ' ').trim();
  return { text, words: words.length ? words : null };
}

/** Parse LRC text. Lines are sorted by time (stable); untimed lines in a timed file are dropped. */
export function parseLrc(input: string): ParsedLrc {
  const meta: LrcMeta = { offsetMs: 0 };
  const raw: (LyricLine & { order: number })[] = [];
  let order = 0;
  for (const rawLine of input.replace(/^﻿/, '').split(/\r\n|\r|\n/)) {
    const mt = rawLine.match(META_TAG);
    if (mt && !LINE_TAG.test(rawLine)) {
      const key = mt[1].toLowerCase();
      const value = mt[2].trim();
      if (key === 'offset') meta.offsetMs = Number(value.replace(/^\+/, '')) || 0;
      else if (['ti', 'ar', 'al', 'by', 'length', 're', 've'].includes(key)) meta[key as Exclude<keyof LrcMeta, 'offsetMs'>] = value;
      continue;
    }
    let rest = rawLine;
    const times: number[] = [];
    for (let m = rest.match(LINE_TAG); m; m = rest.match(LINE_TAG)) {
      times.push(toSeconds(m[1], m[2], m[3], m[4]));
      rest = rest.slice(m[0].length);
    }
    if (!times.length) continue;
    for (const t of times) {
      const { text, words } = parseWords(rest, t);
      // Each repeat of a multi-timestamp line gets its own word times shifted with it.
      const shift = t - times[0];
      raw.push({ t, end: null, text, words: words && shift ? words.map((w) => ({ ...w, t: w.t + shift, end: w.end === null ? null : w.end + shift })) : words, order: order++ });
    }
  }
  const off = meta.offsetMs / 1000;
  raw.sort((a, b) => a.t - b.t || a.order - b.order);
  const lines: LyricLine[] = raw.map(({ order: _o, ...l }) => {
    if (!off) return l;
    return { ...l, t: Math.max(0, l.t - off), words: l.words?.map((w) => ({ ...w, t: Math.max(0, w.t - off), end: w.end === null ? null : Math.max(0, w.end - off) })) ?? null };
  });
  // A line ends where the next one starts; the last word of a line ends at its closing tag or the line's end.
  for (let i = 0; i < lines.length; i++) {
    const next = lines[i + 1];
    lines[i].end = next ? next.t : null;
    const w = lines[i].words;
    if (w && w.length && w[w.length - 1].end === null) w[w.length - 1].end = lines[i].end;
  }
  return { lines, meta, hasWords: lines.some((l) => l.words !== null) };
}

const pad = (n: number, w = 2) => String(n).padStart(w, '0');
/** Seconds as an LRC time, [mm:ss.xx]. */
export function lrcTime(sec: number): string {
  const cs = Math.max(0, Math.round(sec * 100));
  return `${pad(Math.floor(cs / 6000))}:${pad(Math.floor(cs / 100) % 60)}.${pad(cs % 100)}`;
}

/** Lines back to (enhanced) LRC text: the cache format. */
export function toLrc(lines: readonly LyricLine[]): string {
  return lines
    .map((l) => {
      if (!l.words?.length) return `[${lrcTime(l.t)}]${l.text}`;
      const body = l.words.map((w) => `<${lrcTime(w.t)}>${w.text}`).join('');
      const last = l.words[l.words.length - 1];
      return `[${lrcTime(l.t)}]${body}${last.end !== null ? `<${lrcTime(last.end)}>` : ''}`;
    })
    .join('\n');
}

/** Index of the line playing at `sec` (the last line that started), or -1 before the first line. Binary search. */
export function lineAt(lines: readonly LyricLine[], sec: number): number {
  let lo = 0;
  let hi = lines.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (lines[mid].t <= sec) {
      ans = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return ans;
}

/** How far through word `w` the song is at `sec`, 0..1 (karaoke fill). */
export function wordProgress(w: LyricWord, sec: number): number {
  if (sec <= w.t) return 0;
  const end = w.end ?? w.t + 0.4;
  if (sec >= end || end <= w.t) return 1;
  return (sec - w.t) / (end - w.t);
}

/** Plain text of LRC (for search / display when timings are not wanted). */
export function lrcToPlain(input: string): string {
  return parseLrc(input)
    .lines.map((l) => l.text)
    .join('\n');
}
