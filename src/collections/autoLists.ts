import { useEffect, useState } from 'react';
import { useLibrary } from '@/library/store';
import { usePrefs } from '@/prefs/prefs';
import type { AutoPlaylistOut } from '@/understand/api';
import { understandIndex } from '@/understand/soundIndex';

let last: readonly AutoPlaylistOut[] = [];
/** Two parts of the page ask at the same time: one answer. */
let asked: Promise<readonly AutoPlaylistOut[]> | null = null;
const find = () => (asked ??= import('@/understand/api').then((m) => m.understanding.autoPlaylists()).finally(() => (asked = null)));
/** The one of this name, among the ones made last. */
export const autoNamed = (name: string | null) => last.find((l) => l.name === name);
/**
 * The playlists the app makes from what it measured (High energy, Calm, tempo): found again when songs come, go or are
 * measured, never saved by themselves. Nothing while measuring is off, or before a list has five songs.
 */
export function useAutoLists(): readonly AutoPlaylistOut[] {
  const { tracks } = useLibrary();
  const { signalMaths } = usePrefs();
  const [lists, setLists] = useState(last);
  useEffect(() => {
    let on = true;
    let t: ReturnType<typeof setTimeout> | undefined;
    const read = () =>
      void find()
        .then((l) => on && setLists((last = l)))
        .catch(() => {});
    if (!signalMaths || !tracks.length) {
      setLists((last = []));
      return;
    }
    read();
    // (many songs are measured one after the other: once they rest)
    const off = understandIndex().subscribe(() => (clearTimeout(t), (t = setTimeout(read, 1500))));
    return () => {
      on = false;
      clearTimeout(t);
      off();
    };
  }, [tracks, signalMaths]);
  return lists;
}
