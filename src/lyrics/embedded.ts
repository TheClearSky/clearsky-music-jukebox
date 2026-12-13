import { isLrc, lrcTime } from './lrc';

/**
 * Lyrics inside a song file (M4 WP1), from music-metadata's NATIVE tags (the raw text keeps enhanced word tags that
 * the common `lyrics` field drops). Pure: the worker hands in `meta.native`.
 *   ID3 SYLT  -> { syncText: [{ text, timestamp(ms) }], timeStampFormat 2 = ms }   synced
 *   ID3 USLT  -> { text }  (may itself be LRC)
 *   Vorbis LYRICS / UNSYNCEDLYRICS, MP4 ©lyr, APE Lyrics -> string (may be LRC)
 */
export type NativeTags = Record<string, { id: string; value: unknown }[]>;
export type EmbeddedLyrics = { synced: string | null; plain: string | null };

const LYRIC_IDS = new Set(['SYLT', 'USLT', 'ULT', 'SLT', 'LYRICS', 'UNSYNCEDLYRICS', 'UNSYNCED LYRICS', '©LYR', 'LYR', 'WM/LYRICS', 'LYRICS3']);
const MS = 2; // ID3 timestamp format: absolute milliseconds

export function lyricsFromNative(native: NativeTags): EmbeddedLyrics {
  let synced: string | null = null;
  let plain: string | null = null;
  for (const tags of Object.values(native)) {
    for (const tag of tags) {
      if (!LYRIC_IDS.has(tag.id.toUpperCase())) continue;
      const v = tag.value;
      if (typeof v === 'string') {
        if (isLrc(v)) synced ??= v;
        else if (v.trim() && (plain?.length ?? 0) < v.trim().length) plain = v.trim();
        continue;
      }
      if (!v || typeof v !== 'object') continue;
      const o = v as { text?: unknown; syncText?: { text: string; timestamp?: number }[]; timeStampFormat?: number };
      if (Array.isArray(o.syncText) && o.syncText.length && (o.timeStampFormat === undefined || o.timeStampFormat === MS)) {
        const rows = o.syncText.filter((s) => typeof s.timestamp === 'number');
        // SYLT is often per syllable: rows without a line break join into one line (words with times).
        if (rows.length) synced ??= syltToLrc(rows as { text: string; timestamp: number }[]);
      }
      if (typeof o.text === 'string' && o.text.trim()) {
        if (isLrc(o.text)) synced ??= o.text;
        else if ((plain?.length ?? 0) < o.text.trim().length) plain = o.text.trim();
      }
    }
  }
  return { synced, plain };
}

/** SYLT rows to LRC. Rows that start with a line break (or are whole lines) start a new line; others are words. */
export function syltToLrc(rows: { text: string; timestamp: number }[]): string {
  // Syllable-style SYLT marks each new line with a leading line break; without any, every row is a whole line.
  if (!rows.some((r) => /^[\r\n]/.test(r.text))) return rows.map((r) => `[${lrcTime(r.timestamp / 1000)}]${r.text.trim()}`).join('\n');
  const out: string[] = [];
  let cur: string | null = null;
  for (const r of rows) {
    const t = lrcTime(r.timestamp / 1000);
    const newLine = cur === null || /^[\r\n]/.test(r.text);
    const text = r.text.replace(/^[\r\n]+/, '');
    if (newLine) {
      if (cur !== null) out.push(cur);
      cur = `[${t}]<${t}>${text}`;
    } else cur += `<${t}>${text}`;
  }
  if (cur !== null) out.push(cur);
  return out.join('\n');
}
