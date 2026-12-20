import type { ReactNode } from 'react';
import type { BarAddon } from '@/proto/bar';
import { lyricsShellProps } from '@/lyrics/shell';
import type { LyricsLook, SheetSkin } from '@/lyrics/LyricsViews';
import { chatShellPieces, type ChatLook } from './ChatViews';

// M14 item 13 (2026-12-19): App.tsx's shell props live here, not in boards.tsx, so the app's main chunk does not carry
// the picker boards, the scripted chat demo and the demo songs (boards.tsx re-exports this for the boards).

/** The App's ProtoA3 props with a chat look merged in (App.tsx uses this too). `sheet` (M4-R3): the lyrics sheet's skin
 * and whether it opens as a popover; absent = the m4r1 side sheet, as before. */
export function chatShellProps(chat: ChatLook | null, lyrics: LyricsLook, base: BarAddon, sheet?: { skin?: SheetSkin; pop?: boolean }) {
  const l = lyricsShellProps(lyrics, base, sheet?.skin, sheet?.pop);
  if (!chat) return l;
  const c = chatShellPieces(chat);
  return {
    ...l,
    barAddon: { ...l.barAddon, aside: <>{l.barAddon.aside}{c.barAside}</> } satisfies BarAddon,
    rootAddon: <>{l.rootAddon}{c.rootAddon}</>,
    cardAddon: c.cardAddon as ReactNode,
  };
}
