import { trackId } from '@/library/search';
import { libraryStore } from '@/library/store';
import { player, playerStore } from '@/player/player';
import { nextLen, waits } from '@/player/line';
import type { QueueState } from '@/player/queue';
import { prefs } from '@/prefs/prefs';
import { calmer, ENOUGH, type Waiting } from './calmer';

/** The queue as it was, and what was made of it. */
let did: { before: QueueState; order: string[] } | null = null;
const waiting = (q: QueueState) => waits(q).map((x) => x.id);

async function songs(): Promise<{ list: Waiting[]; now: number | null }> {
  const [{ currentPool }, { energyScores }] = await Promise.all([import('@/understand/pool'), import('@/understand/similar')]);
  const pool = await currentPool(), q = player.ownQueue();
  const energy = energyScores(pool.items.flatMap((i) => (i.profile ? [i.profile] : [])));
  const by = new Map(libraryStore.get().tracks.map((t) => [trackId(t), t]));
  // (in Catchy mode a song gives way long before its end: about this long, near enough to tell how many will be heard)
  const most = prefs.get().dropMode ? 75 : Infinity, speed = player.clockPoint()?.rate || 1;
  const list = waits(q).slice(nextLen(q)).flatMap((x): Waiting[] => {
    const t = by.get(x.id);
    return t ? [{ id: x.id, artist: t.artist, sec: Math.min(most, (t.durationMs || 210_000) / 1000 / speed), energy: energy.get(t.trackKey) ?? null }] : [];
  });
  return { list, now: energy.get(by.get(q.current ?? '')?.trackKey ?? '') ?? null };
}

/** Why it cannot be done now, in words; null: it can. */
export async function calmWhyNot(): Promise<string | null> {
  if (playerStore.get().sessionMode) return 'Only for your own queue: the remote mix is everybody’s.';
  if (player.ownQueue().origin === 'set') return 'Auto DJ has planned this queue.';
  return (await songs()).list.filter((s) => s.energy !== null).length < ENOUGH ? `Needs ${ENOUGH} songs that wait and were listened to by the app.` : null;
}

/** `sec`: how long the music still plays. True: the queue has another order. */
export async function calmDown(sec: number): Promise<boolean> {
  calmBack();
  if (await calmWhyNot()) return false;
  const { list, now } = await songs(), st = playerStore.get();
  const order = calmer(list, now, Math.max(0, sec - Math.max(0, st.duration - st.position)));
  const before = order && player.reorderUpcoming(order);
  if (!before) return false;
  did = { before, order: waiting(player.ownQueue()) };
  return true;
}

/** The order from before, unless the queue was changed by hand since. */
export function calmBack() {
  const was = did, q = player.ownQueue(), now = waiting(q);
  did = null;
  // (songs that have played since are gone from the front)
  if (was && q.source === was.before.source && now.length && now.every((id, i) => id === was.order[was.order.length - now.length + i])) player.undoEdit(was.before);
}
