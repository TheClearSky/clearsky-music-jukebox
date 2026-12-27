/** "Advanced Effects": the small, always-loaded opener; the page and its node editor load when it is asked for. */
export function openEffects(near?: HTMLElement | null): Promise<void> {
  return import('./AdvancedEffects').then((m) => m.mountEffects(near ?? null));
}
