/**
 * Phone fit (M14 leftovers, 2026-12-19): switches, each a class on <html> that phoneFit.css keys on.
 *
 *  tapTargets  touch screens: every control the phone survey measured under 40 px gets a hit area of 40-44 px, mostly a
 *              transparent ::before (the look does not change); where neighbours sit closer than that, the box grows by
 *              padding instead (menu rows, the tabs, the toast, two fields).
 *  seekBand    phones: the bar's seek line / sections ribbon gets a 40 px hit band. It cannot reach over what sits above
 *              the bar (song rows, or the artist bar's keys when the sentence fills a 320 x 568 screen), so the bar's top
 *              padding grows 10 -> 30 px (a visible 20 px; costs ~0.35 of a song row). false = the old 24 px ribbon.
 *  shortRoom   short phone screens (under 700 px tall, e.g. 320 x 568): the title card's spacing tightens a little so the
 *              song list shows more of a row.
 *
 * The filter area (M14 filter leftovers, same day):
 *  filterTargets  touch: transparent hit boxes on the artist bar's chips, filter tokens, phrases, suggestions, Clear all,
 *                 the Save keys and saved-filter chips; the search field's hit area grows to 40 (its line keeps its
 *                 height). Nothing drawn changes.
 *  filterRows     touch: the spacing those hit areas need where neighbours sit closer (VISIBLE): suggestion rows 6 -> 12
 *                 px apart, saved-filter chip rows 6 -> 10, option rows in the filter menus / All filters 36 -> 44, the
 *                 Find field 35 -> 41.
 *  sentenceRoom   touch phones at least 600 px tall: the open sentence's lines 24.65 -> 40 px apart (VISIBLE) so each
 *                 phrase can answer a 40 px tap. 320 x 568 keeps the old lines (its song list would vanish).
 *  pillsOneLine   phones: a typed suggestion stays on one line, its label ending in an ellipsis (it wrapped to 5 lines
 *                 at 320).
 *  artistBarScrolls  phones under 700 px tall: the artist bar (and the strips under it) scroll away with the song list
 *                 instead of staying put above it (ProtoA3 + ArtistBar `useBarScrollsAway`); about one more row at
 *                 320 x 568. Its look does not change.
 *
 *
 * Small fixes (M14 leftovers item 10, same day):
 *  presetsOneRow  phones under 760 px tall: the sentence's "Your filters" chips sit in ONE row that scrolls sideways
 *                 (under "Your filters" and its keys) instead of one chip per line; with the sentence open and saved
 *                 filters at 320 x 568 the card was taller than the screen (VISIBLE).
 *  cardScrolls    phones: the title card may shrink and scroll inside itself, so the player bar and the tabs are never
 *                 pushed off the bottom, whatever the card holds (nothing changes while it fits).
 *  chipIconFull   a long saved-filter chip keeps its 13 px bookmark icon (it was squeezed to a sliver) and the g / y / p
 *                 of its label (cut by the ellipsis' clip at line-height 1); VISIBLE.
 *
 * Polish (M14 item 13, same day):
 *  seekRoom    touch phones: a 10 px gap (the page's night) between the song list and the bar, so the seek band's top
 *              edge (it reaches 10 px above the bar) and the seek thumb / ribbon playhead (they poked ~4 px up) sit over
 *              the gap, not over the last song row. The 40 px band and the bar's look stay as they are; the list is
 *              10 px shorter (VISIBLE).
 *  toastClear  phone bar: a toast rises clear of the bar's top edge (16 px above it: the seek band + 6) instead of
 *              sitting over the seek line, where its fade in / out let the line show through (VISIBLE; kit.tsx
 *              Toaster). PC widths are unchanged.
 *
 * All on by default ("fix behaviour, keep the liked design"); set any to false to get the old sizes back.
 */
import './phoneFit.css';

export const phoneFit = { tapTargets: true, seekBand: true, shortRoom: true, filterTargets: true, filterRows: true, sentenceRoom: true, pillsOneLine: true, artistBarScrolls: true, presetsOneRow: true, cardScrolls: true, chipIconFull: true, seekRoom: true, toastClear: true };

export function applyPhoneFit(root: HTMLElement | null = typeof document === 'undefined' ? null : document.documentElement) {
  if (!root) return;
  root.classList.toggle('tap-grow', phoneFit.tapTargets);
  root.classList.toggle('seek-band', phoneFit.seekBand);
  root.classList.toggle('room-tight', phoneFit.shortRoom);
  root.classList.toggle('fx-tap', phoneFit.filterTargets);
  root.classList.toggle('fx-rows', phoneFit.filterRows);
  root.classList.toggle('fx-sent-room', phoneFit.sentenceRoom);
  root.classList.toggle('fx-pill-line', phoneFit.pillsOneLine);
  root.classList.toggle('abar-away', phoneFit.artistBarScrolls);
  root.classList.toggle('fs-one-row', phoneFit.presetsOneRow);
  root.classList.toggle('card-scroll', phoneFit.cardScrolls);
  root.classList.toggle('fs-icon-full', phoneFit.chipIconFull);
  root.classList.toggle('seek-room', phoneFit.seekRoom);
  root.classList.toggle('toast-clear', phoneFit.toastClear);
}

applyPhoneFit();
