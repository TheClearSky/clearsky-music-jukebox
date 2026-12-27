import { player, playerStore } from '@/player/player';
import type { ListOrigin } from '@/player/queue';

/**
 * A list asked for while this device is on Remote: the session asks first what to do with it. It becomes a temporary
 * playlist only if it then plays here ("Play on Local"), whenever that is answered.
 */
let waiting: { label: string; origin: ListOrigin; make: () => void } | null = null;
let watching = false;
/** The session opens its question: what waited for this list is taken out, and put back only by "Play on Local". */
export function takeWaiting(label: string | undefined) {
  const w = waiting;
  waiting = null;
  return w && w.label === label ? w : null;
}
export function tempWhenHere(w: NonNullable<typeof waiting> | null) {
  waiting = w;
  if (watching || !w) return;
  watching = true;
  playerStore.subscribe(() => {
    if (!waiting || playerStore.get().sessionMode) return;
    const q = player.ownQueue();
    if (q.label !== waiting.label || q.origin !== waiting.origin) return;
    const { make } = waiting;
    waiting = null;
    make();
  });
}
