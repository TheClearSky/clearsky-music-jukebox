import { keepInApp, type KeepSong } from '@/library/keptSongs';
import { collections } from './collections';
import { listOrders } from '@/library/listOrder';
import { queueHistory } from './queueHistory';
import { tempPlaylists } from './tempPlaylists';

/** Keep songs inside the app. A song whose own tags say its name a little differently gets that name in every list too,
 *  so it does not stay "unavailable" beside itself. */
export async function keepAndName(songs: readonly KeepSong[]) {
  const r = await keepInApp(songs);
  const other = new Map([...r.kept].filter(([a, b]) => a !== b));
  if (other.size) await Promise.all([collections().rekey(other), queueHistory().rekey(other), tempPlaylists().rekey(other), listOrders.rekey(other)]);
  return r;
}
