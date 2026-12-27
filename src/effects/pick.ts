import { graphActs, type FxGraph } from '@/player/graph/effects';
import { sameEffects } from '@/player/graph/edit';
import { READY } from '@/player/graph/ready';
import { savedEffects } from '@/player/graph/saved';
import type { Sound } from '@/player/sound';
import { toast } from '@/proto/kit';

/** Can these be had again with one tap (saved by name, or a ready-made one, with nothing changed since)? */
export const isKept = (g: FxGraph) => savedEffects.get().some((x) => sameEffects(x, g)) || READY.some((r) => sameEffects(r.graph, g));

/** Another set of effects is chosen: heard at once. What it replaces can come back when it is kept nowhere else. */
export function takeEffects(target: { get(): Sound; set(p: Partial<Sound>): void }, next: FxGraph) {
  const was = target.get().graph;
  target.set({ graph: next, on: true, preset: target.get().preset });
  if (graphActs(was) && !isKept(was)) toast(`${next.name} replaced your effects`, { label: 'Undo', run: () => target.set({ graph: was, preset: target.get().preset }) });
}
