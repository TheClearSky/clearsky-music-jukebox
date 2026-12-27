import type { Track } from '@/library/model';

/** "About this song": the small, always-loaded opener; the dialog loads when it is asked for. */
export function openAbout(t: Track, near?: HTMLElement | null): void {
  void import('./AboutSong').then((m) => m.mountAbout(t, near ?? null));
}
