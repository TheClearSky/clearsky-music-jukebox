import { toast } from '@/proto/kit';
import { collections } from './collections';
import { uniqueName } from './filterPresets';
import { playlistsView } from './playlistsView';
import type { OldSong } from './queueHistory';

/** Songs as a playlist of this device, also the ones that are not here (they show as unavailable). */
export async function saveSongs(name: string, songs: readonly OldSong[]) {
  try {
    const c = collections();
    const p = await c.createPlaylist(uniqueName(name, c.get().playlists.map((x) => x.name)), songs.map((s) => s.k), Object.fromEntries(songs.map((s) => [s.k, { t: s.t, a: s.a, ms: s.ms }])));
    toast(`Saved “${p.name}” to your playlists`, { label: 'Open', run: () => playlistsView.open({ kind: 'saved', id: p.id }) });
    return p;
  } catch (e) {
    toast(e instanceof Error ? e.message : String(e));
    return null;
  }
}
