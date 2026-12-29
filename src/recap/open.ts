/** "Your year": the small, always-loaded opener; the cards load when they are asked for. */
export function openRecap(near?: HTMLElement | null): Promise<void> {
  return import('./RecapShow').then((m) => m.mountRecap(near ?? null));
}
