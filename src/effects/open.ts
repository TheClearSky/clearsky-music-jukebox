/** "Advanced Effects": the small, always-loaded opener; the page and its node editor load when it is asked for. */
export function openEffects(near?: HTMLElement | null, theirs = false): Promise<void> {
  // (`theirs`: the effects of whoever added the playing session song, where the host allows it)
  return import('./AdvancedEffects').then((m) => m.mountEffects(near ?? null, theirs));
}
