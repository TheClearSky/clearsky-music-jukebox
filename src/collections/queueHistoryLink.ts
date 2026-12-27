import { infoOf } from '@/library/missing';
import type { Track } from '@/library/model';
import { trackId } from '@/library/search';
import { libraryStore } from '@/library/store';
import { player, playerStore } from '@/player/player';
import type { QueueState } from '@/player/queue';
import { nameQueue, queueNameText } from '@/player/queueName';
import { collections } from './collections';
import { queueHistory, type OldQueue } from './queueHistory';

/** Did another queue take this one's place? (Songs that join it, a new order or a new round do not: it is still the same.) */
export function isReplaced(was: QueueState, now: QueueState): boolean {
  if (was.items.length < 2 || was.items === now.items) return false;
  if (now.items.length < 2 && was.items.length > now.items.length + 1) return true; // (cleared; the playing song may stay)
  if (was.source === now.source) return false; // (edited by hand: songs in or out of the same queue)
  const have = new Set(now.items.map((x) => x.id));
  return was.items.some((x) => !have.has(x.id));
}

export function describeQueue(q: QueueState, tracks: readonly Track[], playlists: readonly { name: string; items: readonly string[] }[], at: number): OldQueue | null {
  const byId = new Map(tracks.map((t) => [trackId(t), t]));
  const here = q.items.flatMap((x) => byId.get(x.id) ?? []);
  if (here.length < 2) return null;
  const keys = (ids: readonly string[]) => ids.flatMap((id) => byId.get(id)?.trackKey ?? []);
  const name = queueNameText(nameQueue(here.map((t) => t.trackKey), [{ name: q.label, keys: keys(q.source) }, ...playlists.map((p) => ({ name: p.name, keys: p.items }))]));
  const cur = q.current ? byId.get(q.current) : undefined;
  return { id: `local-${at}`, name, kind: 'local', at, i: Math.max(0, cur ? here.indexOf(cur) : 0), songs: here.map((t) => ({ k: t.trackKey, ...infoOf(t) })) };
}

let linked = false;
/** Once at boot: a queue of this device that is replaced or cleared goes into the history. */
export function linkQueueHistory() {
  if (linked) return;
  linked = true;
  let was = player.ownQueue();
  playerStore.subscribe(() => {
    const now = player.ownQueue();
    if (now === was) return;
    const old = was;
    was = now;
    if (!isReplaced(old, now)) return;
    const q = describeQueue(old, libraryStore.get().tracks, collections().get().playlists, Date.now());
    if (q) void queueHistory().push(q);
  });
}
