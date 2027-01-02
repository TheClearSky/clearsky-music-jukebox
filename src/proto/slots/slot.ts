import type { ComponentType } from 'react';

/**
 * Places for a feature's own pieces in the app's screens, so that kit.tsx is not edited for each of them. One file
 * `<feature>.slot.tsx` anywhere in src/ is found by itself (list.ts). Without one, nothing is drawn.
 *
 *   export default defineSlot({ name: 'karaoke', SingKey, Singing, settings: [{ at: 'sound', View: KaraokeSettings }] });
 *
 * This file is loaded with the PAGE, for everybody: keep it to the keys and load the rest with
 * `import('./karaoke.door')` when it is pressed (scripts/pwaShell.ts, the door rule). At the top of it, use nothing of
 * kit.tsx (kit.tsx is still starting then); inside components it is fine. A piece may draw nothing. One that crashes is
 * left out, and the screen around it stays.
 */
export type Slot = {
  name: string;
  /** Before or after the others in the same place (0 when absent; then by name). */
  order?: number;
  /** Now Playing, top bar between Lyrics and Queue: one `<button className="px-pill bg-black/50"><Icon /> Sing</button>`
   *  that sets the mode (mode.ts). Under 400 px only its icon shows, and its words stay its name. */
  SingKey?: ComponentType;
  /** Now Playing while the mode is `singing`: over the 3D stage, under the top bar and the transport. */
  Singing?: ComponentType;
  /** Now Playing, over the lyrics or the singing and under the keys. What passes by never takes a press; only the tray that the person opened does. */
  Reactions?: ComponentType;
  /** Settings: a part at the end of a section that is there, or whole sections of its own (`own`, each a <section>). */
  settings?: readonly { at: SettingsPlace; View: ComponentType }[];
  /** The Queue card, under the Catchy mode row. */
  QueueRow?: ComponentType;
};
export type SettingsPlace = 'stage' | 'sections' | 'lyrics' | 'sound' | 'chat' | 'year' | 'relay' | 'folders' | 'own';

export const defineSlot = (s: Slot): Slot => s;
export const inOrder = (slots: readonly Slot[]): Slot[] => [...slots].sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || (a.name < b.name ? -1 : 1));
