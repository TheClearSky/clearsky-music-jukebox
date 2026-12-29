import type { SourceKind } from '@/player/playLog';

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
export const monthName = (i: number) => MONTHS[i];
export const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
/** "2026-03-02" -> "2 March" */
export const dayName = (day: string) => `${+day.slice(8, 10)} ${MONTHS[+day.slice(5, 7) - 1]}`;
export const weekdayOf = (day: string) => ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][new Date(`${day}T00:00:00Z`).getUTCDay()];
export const count = (n: number) => Math.round(n).toLocaleString('en-US');
export const many = (n: number, one: string, more = `${one}s`) => `${count(n)} ${n === 1 ? one : more}`;
export const minutes = (ms: number) => Math.max(1, Math.round(ms / 60_000));
/** "12 min", "3 h 20 min" */
export const time = (ms: number) => {
  const m = minutes(ms);
  return m < 60 ? `${m} min` : m % 60 ? `${count(Math.floor(m / 60))} h ${m % 60} min` : `${count(m / 60)} h`;
};
export const percent = (x: number) => `${Math.round(x * 100)}%`;
/** A part of a whole: never "0%" of something, never "100%" of not everything. */
export const partOf = (n: number, all: number) => (n && n / all < 0.005 ? 'less than 1%' : percent(n < all ? Math.min(0.99, n / all) : 1));
const hour12 = (h: number) => `${h % 12 || 12} ${h < 12 ? 'am' : 'pm'}`;
export const hourSpan = (h: number) => `${hour12(h)} to ${hour12((h + 1) % 24)}`;
export function partOfDay(hours: readonly number[]): { name: string; line: string } {
  const sum = (from: number, to: number) => { let n = 0; for (let h = from; h !== to; h = (h + 1) % 24) n += hours[h]; return n; };
  return [
    { ms: sum(5, 12), name: 'Morning light', line: 'Your music starts with the day.' },
    { ms: sum(12, 17), name: 'Afternoon company', line: 'Music carries you through the middle of the day.' },
    { ms: sum(17, 22), name: 'Evening regular', line: 'When the day is done, the music starts.' },
    { ms: sum(22, 5), name: 'Night owl', line: 'The best songs wait until it is dark.' },
  ].sort((a, b) => b.ms - a.ms)[0];
}
export const SOURCE: Record<SourceKind, string> = { songs: 'All songs', album: 'Albums', artist: 'Artist pages', folder: 'Folders', search: 'Search', playlist: 'Playlists', liked: 'Liked songs', radio: 'Songs like this', queue: 'The queue', chat: 'The chat', resume: 'Picked up again' };
