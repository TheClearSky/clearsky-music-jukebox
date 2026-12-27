import { useSyncExternalStore } from 'react';
import { graphActs, type FxGraph } from '@/player/graph/effects';
import { sound } from '@/player/sound';

/** The effects that were on before a preset, Reset or "None" took them away: one key brings them back (this visit). */
let before = sound.get().graph;
let gone: FxGraph | null = null;
sound.subscribe(() => {
  const now = sound.get().graph;
  if (now === before) return;
  gone = !graphActs(now) && graphActs(before) ? before : graphActs(now) ? null : gone;
  before = now;
});
export const useGoneEffects = () => useSyncExternalStore(sound.subscribe, () => gone);
