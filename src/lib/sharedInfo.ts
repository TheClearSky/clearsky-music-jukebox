import type { SongAnalysis } from '@/analysis/model';
import type { ResolvedLyrics } from '@/lyrics/sources';

/**
 * What another device of the listening session knows about a song of the remote mix that this library does not have: its
 * sections and its lyrics (2026-12-21: "why does the guest not see sections from host?"). Filled by
 * src/together/library/songInfo.ts; the Lyrics view and the bar's sections read it when this device has nothing of its own.
 * Kept in memory only, by trackKey, and gone when the session ends.
 */
export type SharedInfo = { a: SongAnalysis | null; lyrics: ResolvedLyrics | null };
const MAX = 60;
let m = new Map<string, SharedInfo>();
const listeners = new Set<() => void>();
const tell = () => [...listeners].forEach((l) => l());
export const sharedInfo = {
  get: (key: string | null | undefined): SharedInfo | null => (key && m.get(key)) || null,
  subscribe: (l: () => void) => (listeners.add(l), () => void listeners.delete(l)),
  put(key: string, patch: Partial<SharedInfo>) {
    const was = m.get(key) ?? { a: null, lyrics: null };
    m.delete(key);
    m.set(key, { ...was, ...patch });
    if (m.size > MAX) m.delete(m.keys().next().value!);
    tell();
  },
  clear: () => m.size > 0 && ((m = new Map()), tell()),
};
