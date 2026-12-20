/**
 * The downloaded file's name: "Title - Artist (1.25x).webm". The speed note appears only when the file carries a
 * speed other than 1 (DL2: "Include speed and pitch" ticked). Safe on Windows, macOS, Android and Linux.
 */
export type DownloadFormat = 'opus' | 'wav16' | 'wav24';

export const EXTENSION: Record<DownloadFormat, string> = { opus: 'webm', wav16: 'wav', wav24: 'wav' };
export const MIME: Record<DownloadFormat, string> = { opus: 'audio/webm', wav16: 'audio/wav', wav24: 'audio/wav' };

/** "1.25x", "0.85x", "1.1x": at most two decimals, no trailing zeros. */
export function speedNote(speed: number): string {
  return `${+speed.toFixed(2)}x`;
}

/** Characters no common file system accepts, plus control characters. */
const BAD = /[<>:"/\\|?*\u0000-\u001f\u007f]/g;
const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

export function cleanPart(s: string): string {
  return s.replace(BAD, ' ').replace(/\s+/g, ' ').trim();
}

/** The base name (no extension), at most `max` characters, never empty, never a reserved Windows name. */
export function downloadBaseName(meta: { title: string; artist?: string | null }, speed = 1, max = 150): string {
  const title = cleanPart(meta.title) || 'Song';
  const artist = cleanPart(meta.artist ?? '');
  const note = Math.abs(speed - 1) > 1e-3 ? ` (${speedNote(speed)})` : '';
  let base = artist && artist.toLowerCase() !== 'unknown artist' ? `${title} - ${artist}` : title;
  const room = Math.max(8, max - note.length);
  if (base.length > room) base = base.slice(0, room).trimEnd();
  base = (base + note).replace(/[. ]+$/, '');
  if (RESERVED.test(base)) base = `${base} song`;
  return base;
}

export function downloadFileName(meta: { title: string; artist?: string | null }, speed: number, format: DownloadFormat): string {
  return `${downloadBaseName(meta, speed)}.${EXTENSION[format]}`;
}
