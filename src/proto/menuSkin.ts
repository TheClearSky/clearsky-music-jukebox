/**
 * M4-R3 "Paper menus" (feedback on m4r2-a, 2026-12-12: "can we do the same design for queue effects etc other menus
 * too?"): the title card's paper language on every popover and menu of the app shell, four ways. One class on the
 * shell root (`mk mk-<skin>`); every rule lives in menu-skins.css under it, so without a skin nothing changes.
 *   paper  Title-card paper   - every popover is the lyrics popover: paper, an ink frame, double-ruled header
 *   band   Paper band         - a paper title-card band heads each popover; the body stays the night panel
 *   card   Playing card       - cream card stock with a gilt edge, corner index numerals, ink-stamped picks + wax dot
 *   strap  Ink strap          - paper with a black spine down the left carrying the name in tracked caps; ruled rows
 */
export type MenuSkin = 'paper' | 'band' | 'card' | 'strap';

/**
 * M4-R4 "Paper menus, mixed" (feedback on m4r3, 2026-12-13: a "best queue"; b "best sound effects menu but i want more
 * white inside the menu too not just a wrapper"; d "best for lyrics menu, just put title header of paper band and not
 * have left bar"): one treatment PER SURFACE. Each key adds one root class (`ms-<surface>-<skin>`) and every rule lives
 * in menu-mix.css under it; a key left out leaves that surface as the app has it.
 *   queue   'a'       m4r3-a's Title-card paper, exactly
 *   sound   'b-paper' m4r3-b's paper band, with a paper body too: the sky EQ (and the level meter, the pitch moon, the
 *                     speed comet, the preset pictures) set into the page as framed night windows
 *   lyrics  'd-band'  m4r3-d's ledger paper, sung line with the red swash, under b's paper-band title header, no spine
 *   menus   'a'|'b'   song ⋯ menu (+ phone "Play these"), filter phrase menus, filter sheet, Add to playlist
 */
export type MenuMix = { queue?: 'a'; sound?: 'b-paper'; lyrics?: 'd-band'; menus?: 'a' | 'b' };

/** The shell root's class for a skin (leading space), or '' without one. A single skin is m4r3's (unchanged); a map is
 * m4r4's per-surface mix (`mk` keeps the shared palette and focus ring, `mk-mix` marks it). */
export const menuSkinClass = (s?: MenuSkin | MenuMix) => {
  if (!s) return '';
  if (typeof s === 'string') return ` mk mk-${s}`;
  const k = (v: string) => v.replace(/-/g, '');
  return ` mk mk-mix${s.queue ? ` ms-queue-${k(s.queue)}` : ''}${s.sound ? ` ms-sound-${k(s.sound)}` : ''}${s.lyrics ? ` ms-lyrics-${k(s.lyrics)}` : ''}${s.menus ? ` ms-menus-${k(s.menus)}` : ''}`;
};

/** The popovers that exclude each other (Queue, Sound, a lyrics popover) say so with this event when they open. */
export const POPOVER_EVENT = 'jukebox:popover';
/** m4r3 boards: ask the shell to open one of its popovers (`detail.id`: queue | sound | sheet | filter | none). */
export const MENU_EVENT = 'jukebox:open-popover';
/** M8 chat: ask the shell for a tab (`detail.tab`: songs | artists | playlists | settings); it closes its popovers first. */
export const TAB_EVENT = 'jukebox:open-tab';
/** "About this song": show the Songs with one filter on (`detail`: { kind, value, label }). */
export const FILTER_EVENT = 'jukebox:filter-by';
