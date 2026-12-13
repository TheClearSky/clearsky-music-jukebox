import type { LyricLine, LyricWord } from './lrc';

/**
 * LRCLIB's `lyricsfile` (a small YAML document, measured 2026-12-12) to word-timed lines. Only the shape LRCLIB writes
 * is read, so no YAML library is needed:
 *
 *   lines:
 *   - text: "I been tryna call "      <- a line (2-space list under `lines:`)
 *     start_ms: 27395
 *     end_ms: 28960
 *     words:
 *     - text: "I "                     <- a word (one level deeper)
 *       start_ms: 27395
 *       end_ms: 27549
 * Scalars are double-quoted (JSON escapes), single-quoted ('' = '), or plain. Anything unexpected returns null, and
 * the caller falls back to `syncedLyrics`.
 */
function scalar(v: string): string {
  const s = v.trim();
  if (s.startsWith('"')) {
    try {
      return JSON.parse(s) as string;
    } catch {
      return s.slice(1, -1);
    }
  }
  if (s.startsWith("'")) return s.slice(1, -1).replace(/''/g, "'");
  return s;
}

export function parseLyricsfile(yaml: string | null | undefined): LyricLine[] | null {
  if (!yaml || !/^lines:\s*$/m.test(yaml)) return null;
  const lines: LyricLine[] = [];
  let inLines = false;
  let line: LyricLine | null = null;
  let word: LyricWord | null = null;
  let lineIndent = -1;
  let wordIndent = -1;
  for (const raw of yaml.split(/\r\n|\r|\n/)) {
    if (!raw.trim() || raw.trim().startsWith('#')) continue;
    const indent = raw.length - raw.trimStart().length;
    const dashed = /^-\s/.test(raw.trimStart());
    if (indent === 0 && !dashed) {
      inLines = /^lines:\s*$/.test(raw);
      continue;
    }
    if (!inLines) continue;
    const m = raw.trim().match(/^(-\s+)?([a-z_]+):\s?(.*)$/);
    if (!m) continue;
    const [, dash, key, value] = m;
    let target: { t: number; end: number | null; text: string } | null;
    if (dash) {
      // A new list item: a line at the first list depth seen, a word deeper.
      if (lineIndent < 0) lineIndent = indent;
      if (indent <= lineIndent) {
        line = { t: 0, end: null, text: '', words: null };
        word = null;
        lines.push(line);
        target = line;
      } else {
        if (!line) continue;
        word = { t: 0, end: null, text: '' };
        wordIndent = indent;
        (line.words ??= []).push(word);
        target = word;
      }
    } else target = word && indent > wordIndent ? word : line;
    if (!target) continue;
    if (key === 'text') target.text = scalar(value);
    else if (key === 'start_ms') target.t = Number(value) / 1000;
    else if (key === 'end_ms') target.end = Number(value) / 1000;
    else if (key === 'words') word = null;
  }
  if (!lines.length || lines.some((l) => !Number.isFinite(l.t))) return null;
  for (const l of lines) {
    l.text = l.text.replace(/\s+/g, ' ').trim();
    if (l.words && !l.words.length) l.words = null;
  }
  return lines;
}
