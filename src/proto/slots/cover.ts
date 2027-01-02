import { useEffect, useSyncExternalStore } from 'react';

/** Something lies over the whole 3D stage (a full screen of lyrics or singing, a game, the night screen): the stage rests
 *  until the last of them is gone. */
let over = 0;
const listeners = new Set<() => void>();
const add = (n: number) => ((over += n), [...listeners].forEach((l) => l()));
export function coverStage(): () => void {
  let on = true;
  add(1);
  return () => void (on && ((on = false), add(-1)));
}
export const stageCovered = () => over > 0;
/** In a component that covers the stage while it is shown. */
export const useCoverStage = (on = true) => useEffect(() => (on ? coverStage() : undefined), [on]);
export const useStageCovered = () => useSyncExternalStore((l) => (listeners.add(l), () => void listeners.delete(l)), stageCovered);
