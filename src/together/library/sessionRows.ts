import type { UnplayableWhy } from '@/player/sessionTrack';
import { outOfReach, type LibRow, type LibSource } from './protocol';

/**
 * M13 WP-H, the session page's rows (pure, tested in src/__tests__/m13-screens.test.ts): which of a song's owners this
 * device shows and plays it from, whose name stands on the row, and what can be said about it in a word or two.
 */
export type RowState = 'ok' | 'away' | 'cant';
export type RowView = { row: LibRow; src: LibSource; owners: string; /** Who owns it and who added it: "By you", "Maya’s, added by you". */ by: string; /** The same words with whose each part is, for the colours. */ parts: ByPart[]; state: RowState };
/** Whose: this device's, the host's, or another guest's. */
export type Who = 'you' | 'host' | 'guest';
export type ByPart = { text: string; who: Who };

/** "You", "Maya", "Maya and Desk PC", "Maya and 2 others": this device first. */
export function ownerWords(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? 'Someone';
  return names.length === 2 ? `${names[0]} and ${names[1]}` : `${names[0]} and ${names.length - 1} others`;
}

type Names = Pick<RowDeps, 'me' | 'nameOf' | 'host'>;
const whoIs = (id: string, d: Names): Who => (id === d.me ? 'you' : id === d.host ? 'host' : 'guest');
/** Owner and adder in a few words: one part, or two when they differ ("Maya’s", "added by you"). */
export function byParts(owner: string, by: string, d: Names): ByPart[] {
  const name = (id: string) => d.nameOf(id) || 'someone';
  if (owner === by) return [{ text: owner === d.me ? 'By you' : `By ${name(owner)}`, who: whoIs(owner, d) }];
  return [
    { text: owner === d.me ? 'Yours' : `${name(owner)}’s`, who: whoIs(owner, d) },
    { text: `added by ${by === d.me ? 'you' : name(by)}`, who: whoIs(by, d) },
  ];
}
export const wordsOf = (parts: readonly ByPart[]) => parts.map((p) => p.text).join(', ');
export const byWords = (owner: string, by: string, d: Names): string => wordsOf(byParts(owner, by, d));

export type RowDeps = { me: string; /** The host's member id. */ host?: string; nameOf: (id: string) => string; now: string | null; blocked: (s: LibSource) => UnplayableWhy | null };
export function viewOf(row: LibRow, d: RowDeps): RowView {
  const here = row.src.filter((s) => !outOfReach(s, row.ms));
  // The source that plays now (so the row lights up), else this device's own, else one that is here and plays here.
  const src = row.src.find((s) => s.sid === d.now) ?? here.find((s) => s.owner === d.me) ?? here.find((s) => !d.blocked(s)) ?? here[0] ?? row.src[0];
  const names = [...new Set([...row.src].sort((a, b) => Number(b.owner === d.me) - Number(a.owner === d.me)).map((s) => (s.owner === d.me ? 'You' : d.nameOf(s.owner) || s.was || 'Someone')))];
  const parts = names.length > 1 && !src.by ? [{ text: `By ${ownerWords(names).replace(/^You\b/, 'you')}`, who: names[0] === 'You' ? ('you' as const) : whoIs(src.owner, d) }] : byParts(src.owner, src.by ?? src.owner, src.was ? { ...d, nameOf: (id) => d.nameOf(id) || (id === src.owner ? src.was! : '') } : d);
  return { row, src, owners: ownerWords(names), by: wordsOf(parts), parts, state: !here.length && src.sid !== d.now ? 'away' : d.blocked(src) ? 'cant' : 'ok' };
}

/** "Added" search over the rows this device has: every word somewhere in the title, artist, album or an owner's name. */
export function matchRows(rows: readonly RowView[], q: string): RowView[] {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [...rows];
  return rows.filter((r) => {
    const hay = `${r.row.title} ${r.row.artist} ${r.row.album ?? ''} ${r.owners}`.toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}

/** What to play when row `i` is chosen: the list around it, within one message's 200 songs. */
export const PLAY_MAX = 200;
export function playWindow(sids: readonly string[], i: number, max = PLAY_MAX): { sids: string[]; index: number } {
  if (sids.length <= max) return { sids: [...sids], index: i };
  const from = Math.max(0, Math.min(i - 20, sids.length - max));
  return { sids: sids.slice(from, from + max), index: i - from };
}

/** The quiet words after the artist: how much of the playing song is here. Nothing once it is whole. */
export const arrivedWords = (share: number | null): string => (share === null || share >= 1 ? '' : share <= 0 ? ' · getting it' : ` · ${Math.floor(share * 100)} % here`);
