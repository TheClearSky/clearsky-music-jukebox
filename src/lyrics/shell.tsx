import type { BarAddon } from '@/proto/bar';
import { lyricsBoard, type LyricsLook, type SheetSkin } from './LyricsViews';

// M14 item 13 (2026-12-19): the App's lyrics shell props live here, not in boards.tsx, so the app's main chunk does not
// carry the picker boards and their demo song (boards.tsx re-exports this for the boards).

/** The shell props a lyrics look adds, merged onto a bar addon the caller already passes (App: the sections). */
export function lyricsShellProps(look: LyricsLook, base: BarAddon, skin: SheetSkin = 'classic', pop = false) {
  const b = lyricsBoard(look, skin, pop);
  return {
    barAddon: { ...base, aside: <>{base.aside}{b.barAside}</>, top: <>{base.top}{b.barTop}</> } satisfies BarAddon,
    npLayer: b.npLayer,
    npTop: b.npTop,
    rootAddon: b.rootAddon,
  };
}
