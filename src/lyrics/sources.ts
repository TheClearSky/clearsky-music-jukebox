import { isLrc, parseLrc, type LyricLine } from './lrc';

/**
 * Where lyrics come from and which one wins (M4 WP1). Pure; unit-tested.
 *
 *   source     rank   asked when
 *   sidecar     0     always (a "Song.lrc" next to "Song.mp3"; the user put it there on purpose)
 *   embedded    1     always (tags inside the file: SYLT, LRC in LYRICS, USLT, ©lyr; or the scanner's plainLyrics)
 *   lrclib      2     only with Settings "Look up lyrics online" on, and only when nothing local is synced
 *   whisper     3     only with Settings "Make lyrics with an AI model" on, and only when the user asks
 * Synced beats plain at any rank (a synced LRCLIB record beats a plain lyrics tag); at the same kind, lower rank wins.
 */
export type LyricsSource = 'sidecar' | 'embedded' | 'lrclib' | 'whisper';
export const SOURCE_RANK: Record<LyricsSource, number> = { sidecar: 0, embedded: 1, lrclib: 2, whisper: 3 };

/** One source's answer, as cached. `synced` is (enhanced) LRC text. */
export type Candidate = { source: LyricsSource; synced: string | null; plain: string | null; instrumental?: boolean };

export type ResolvedLyrics =
  | { kind: 'synced'; source: LyricsSource; lines: LyricLine[]; hasWords: boolean; auto: boolean }
  | { kind: 'plain'; source: LyricsSource; text: string }
  | { kind: 'instrumental'; source: LyricsSource }
  | { kind: 'none' };

/** Text that is LRC goes to `synced`; anything else is plain. */
export function candidateFromText(source: LyricsSource, text: string | null | undefined): Candidate | null {
  const s = text?.trim();
  if (!s) return null;
  return isLrc(s) ? { source, synced: s, plain: null } : { source, synced: null, plain: s };
}

function usableSynced(c: Candidate): LyricLine[] | null {
  if (!c.synced) return null;
  const { lines } = parseLrc(c.synced);
  return lines.some((l) => l.text) ? lines : null;
}

export function chooseLyrics(cands: readonly (Candidate | null | undefined)[]): ResolvedLyrics {
  const list = cands.filter((c): c is Candidate => Boolean(c)).sort((a, b) => SOURCE_RANK[a.source] - SOURCE_RANK[b.source]);
  for (const c of list) {
    const lines = usableSynced(c);
    if (lines) return { kind: 'synced', source: c.source, lines, hasWords: lines.some((l) => l.words?.length), auto: c.source === 'whisper' };
  }
  for (const c of list) if (c.plain?.trim()) return { kind: 'plain', source: c.source, text: c.plain.trim() };
  for (const c of list) if (c.instrumental) return { kind: 'instrumental', source: c.source };
  return { kind: 'none' };
}

/** True when an online lookup could still improve on what the local sources gave. */
export const needsOnline = (local: readonly (Candidate | null | undefined)[]): boolean => chooseLyrics(local).kind !== 'synced';

/** "Music/Song.opus" -> ["Music/Song.lrc", "Music/Song.LRC"]: the sidecar file names to try (same base name). */
export function sidecarKeys(fileKey: string): string[] {
  const base = fileKey.replace(/\.[^./]+$/, '');
  return [`${base}.lrc`, `${base}.LRC`, `${base}.Lrc`];
}

/** Human words for the source line under the lyrics. */
export function sourceLabel(r: ResolvedLyrics): string {
  if (r.kind === 'none') return '';
  const from = { sidecar: 'from the .lrc file next to the song', embedded: 'from the song file', lrclib: 'from LRCLIB', whisper: 'auto-transcribed on this device, may be wrong' }[r.source];
  return r.kind === 'plain' ? `Lyrics ${from} · not timed` : r.kind === 'instrumental' ? `Instrumental (${from})` : r.source === 'whisper' ? `Auto-transcribed on this device, may be wrong` : `Lyrics ${from}`;
}
