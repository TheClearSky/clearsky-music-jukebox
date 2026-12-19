/**
 * Human-readable duration for track lengths and listening totals.
 * Under an hour: "m:ss" (3:07). From an hour: "h:mm:ss" (1:02:05). From a day: "52 h 30 min".
 * Negative, NaN or infinite input reads as 0:00.
 */
export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '0:00';
  const totalSeconds = Math.floor(ms / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (hours >= 24) return minutes ? `${hours} h ${minutes} min` : `${hours} h`;
  const ss = String(seconds).padStart(2, '0');
  if (hours > 0) return `${hours}:${String(minutes).padStart(2, '0')}:${ss}`;
  return `${minutes}:${ss}`;
}

/**
 * A whole library's length for the title card's kicker: "45 min" under an hour, then "1 hour", "12 hours" (rounded to
 * the nearest minute / hour). M14 (2026-12-19): it said "1 hours", and "0 hours" under an hour.
 */
export function formatLibraryLength(ms: number): string {
  const min = Number.isFinite(ms) && ms > 0 ? Math.round(ms / 60_000) : 0;
  if (min < 60) return `${min} min`;
  const h = Math.round(ms / 3_600_000);
  return h === 1 ? '1 hour' : `${h} hours`;
}
