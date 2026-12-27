import { useLeaveGuard } from '@/lib/back';
import { toast } from '@/proto/kit';
import { usePlayerSel } from '@/player/player';
import { ProtoA3 } from '@/proto/ProtoA3';
import { sectionsAddon } from '@/sections/loading';
import { BarSectionsButton, SectionsKey } from '@/sections/toggles';
import type { BarAddon } from '@/proto/bar';
import { chatShellProps } from '@/chat/ui/shell';
import type { ChatLook } from '@/chat/ui/ChatViews';
import type { LyricsLook, SheetSkin } from '@/lyrics/LyricsViews';
import { QueueEndPrompt, TitleChip } from '@/understand/ui/entries';
import type { SoundLook } from '@/understand/ui/view';
import type { PlaylistsLook } from '@/collections/PlaylistsTab';
import type { MenuMix } from '@/proto/menuSkin';
import type { SmartLook } from '@/understand/ui/SmartFilters';
import type { AllFiltersAt } from '@/proto/filters/FilterModes';
import '@/proto/menu-skins.css';
import '@/proto/menu-mix.css';
import { TogetherInCard, TogetherInCorner, TogetherInRoot } from '@/together/ui/inApp';
import { menuSlots } from '@/proto/phone/PhoneMenu';
import type { PhoneSlots } from '@/proto/phone/slots';
import type { FolderLook } from '@/collections/folderPlaylists';
import { APP_QUEUE_SAVE, type QueueSaveLook } from '@/collections/QueueSave';
import { APP_FILTER_SAVE, type FilterSaveLook } from '@/collections/FilterSave';

/**
 * The app as picked in M3 (R4, 2026-12-12):
 *   shell   R3b A x E hybrid with the `glow` bar (cover-coloured)
 *   filters R3d a: tokens in the search + "+ Filter" sentence with paper menus
 *   sound   R3x a + caption ("SoundFinal")
 *   stage   R3u2 b Balanced (profile j: R3t B's Pressed Vinyl, smoke all round, layered drive)
 *   cards   square-ish (R3w note "too rounded")
 *   sections M9-R1 a Painted ribbon + a ghost while scrubbing; Settings toggle, off = the plain progress line;
 *            M9-R3 a: a Sections button in the bar (PC) + the S key
 *   lyrics   M4-R1 picked b, styled as M4-R2 a (Title-card page), opening as a popover like the Queue card (APP_LYRICS below)
 *   chat     M8-R1 picked b (Ask line in the title card) (APP_CHAT below); shown only while Settings > Chat is on
 *   menus    M4-R4 picked a (Paper menus, mixed: menus like the queue) (APP_MENU_SKIN below)
 *   smart    M9-R4 picked a (measured kinds as phrases in the + Filter sentence) (APP_SMART below)
 *   all filters M3-R5 picked b (an "All filters" key next to "+ Filter") (APP_ALL_FILTERS below)
 *   phone   M14-R1 picked a (⋯ overflow menu) + Previous / Next in the bar (APP_PHONE below)
 * The prototypes stay at #/proto/<id> and #/picker; the old M1 library screen is at #/classic.
 */
/** Loading look while sections are found: M9-R2 e Paint-in ("paint in looks perfect"). Always passed: the
 * pieces obey the Settings switch themselves, so it can be turned back on. The switch: M9-R3 picked a · Bar button
 * (2026-12-12): "Sections" beside Sound in the bar on PC widths, plus the S key; Settings keeps its toggle. */
const SECTIONS_BASE = sectionsAddon('e');
const APP_SECTIONS: BarAddon = { ...SECTIONS_BASE, aside: <BarSectionsButton />, seek: <>{SECTIONS_BASE.seek}<SectionsKey /></> };
/** Lyrics (M4): M4-R1 picked b · Side sheet (2026-12-12, "best idea but i hate the design on the panel, too generic
 * looking"), then M4-R2 picked a · Title-card page (2026-12-12, "best, add outline and make it open like normal
 * popover"): the paper skin with an ink frame, opening above the bar like the Queue and Sound cards (and closing them).
 * One switch each: the look letter, the skin, and `pop` (false = the old side sheet). */
const APP_LYRICS: LyricsLook = 'b';
const APP_LYRICS_SHEET: { skin: SheetSkin; pop: boolean } = { skin: 'paper', pop: true };
/** "Ask the jukebox" (M8): M8-R1 picked b · Ask line in the title card (2026-12-12), with his notes applied: no focus
 * highlight, clicking the line opens the answers, whole conversation shown by default. One switch: change the look. */
const APP_CHAT: ChatLook = 'line';
/** "More like this" (M5): M5-R2 picked a · Chip on the title line + d · When the queue runs out (2026-12-12); the results
 * open as M5-R3's `deck` page ("make it look like the main screen, keep layout same, change style"; opening fixed per
 * "the header opens behind existing header"). The song menu's More like this / Start radio stay. */
const APP_SOUND_LOOK: SoundLook = 'deck';
/** Playlists tab + temporary playlists (M5, 2026-12-12: "make a playlists tab ... add a temporary playlist ...
 * history ... last 20"): picker round m5r4 compares three looks; until he picks, the recommended a · Title-card deck
 * (the library's own card deck). One switch: change the look. */
const APP_PLAYLISTS: PlaylistsLook = 'deck';
/** Paper menus (M4): M4-R4 picked m4r4-a · Mixed, menus like the queue (2026-12-13): "Add to playlist modal's new
 * playlist name has highlight, can we scan all inputs and remove the highlights at a component level, also i didnt even
 * know a filter sheet even exists, how does it even open? and why is it go glitchy, z index issues on every animation
 * and every selection/deselection". One treatment per surface: Queue = m4r3-a's title-card paper, Sound = b's paper band
 * with a paper body, Lyrics = d's ledger under b's band, and the song menu / "Play these" / filter menus / filter sheet /
 * Add to playlist = a's title-card paper like the Queue. The focus highlight on text fields is gone everywhere (index.css)
 * and overlays no longer flash under the title card and bar (go() in kit.tsx). One switch: change the map. */
const APP_MENU_SKIN: MenuMix = { queue: 'a', sound: 'b-paper', lyrics: 'd-band', menus: 'a' };
/** Smart filters (M9): M9-R4 picked a · Phrases in the sentence (2026-12-13): "shape menu's options arent fully showing,
 * make it wider, it ellipses, check all menus" (menus size to their options, filters.css). The measured kinds (tempo,
 * energy, shape, intro, moment) join "+ Filter"'s sentence as phrases. One switch: change the look. */
const APP_SMART: SmartLook = 'a';
/** All filters (M3): M3-R5 picked b · Next to + Filter (2026-12-13): "make the filter button same style as all filters,
 * also the drawer animates in but doesnt animate out". An "All filters" key sits right of "+ Filter" in the search line
 * and opens the filter sheet; "+ Filter" now wears the same ink-edged key (filters.css, .fxa-search) and the sheet slides
 * back out when it closes (FilterSheet). One switch: change the placement, or drop the prop for no button. */
const APP_ALL_FILTERS: AllFiltersAt = 'search';
/** Listen together (M10): M10-R1 picked c · Seal on the title card (2026-12-13): "open it normally not the title way,
 * also keep readable name rooms default, add the public network connection as a tooltip with an i, remove highlights
 * around inputs, some text is a bit too small, make it a bit bigger". The seal (and the ink strip in a session) sits in
 * the title card; it opens a paper popover like Lyrics and Queue; rooms get a readable code unless a long one is asked
 * for; the relay notice is behind an i. Both pieces load lazily (src/together/ui/inApp.tsx); #/listen/<code> opens here
 * with Join ready. One switch: APP_TOGETHER (false = the app without it). */
const APP_TOGETHER = true;
/** Phone layout (M14 item 3): M14-R1 picked m14r1-a · ⋯ overflow menu (2026-12-19): "have a next and previous button
 * besides too, rest is good". Under 768 px the bar keeps the cover, the title, Previous, Play and Next, and one ⋯ paper
 * menu holds Queue, Sound, Lyrics, More like this and Listen together; the search line's "+ Filter" and "All filters"
 * fold into one "Filters ▾" key (the sentence or the filter sheet). PC widths are unchanged. The board m14r1-a stays as
 * shown (without Previous / Next). One switch: APP_PHONE (undefined = the phone layout from before the round). */
const APP_PHONE: PhoneSlots | undefined = menuSlots({ transport: true });

/** Folder playlists + the Folder filter (M11 WP5, 2026-12-13): the default is APP_FOLDER_LOOK in folderPlaylists.ts (a
 * "Folders" heading after Saved; "… from all my music, in any folder."). Picker round m11r1 shows it beside two other
 * placements. `App`'s optional props exist only for those boards (the app itself passes none). */
/** Save queue as playlist / Clear queue / Start new session (M11 WP1 + M11a, 2026-12-13 + 2026-12-19): the default is
 * APP_QUEUE_SAVE in collections/QueueSave.tsx (a · Save + ⋯ in the Queue card's header); round m11r2 boards pass
 * `queueSave` (+ `startQueue`, the card open) to show the other places. */
/** Save filter results as a playlist / filter presets / presets as live playlists (M11 WP2 + WP3 + M11b, 2026-12-13 +
 * 2026-12-19): the default is APP_FILTER_SAVE in collections/FilterSave.tsx (a · a "Your filters" line under the "+ Filter"
 * sentence + a Save key in the All filters sheet); round m11r3 boards pass `filterSave` to show the other places. */
export function App({ folderLook, startTab, queueSave = APP_QUEUE_SAVE, startQueue, filterSave = APP_FILTER_SAVE }: { folderLook?: FolderLook; startTab?: 'songs' | 'playlists'; queueSave?: QueueSaveLook; startQueue?: boolean; filterSave?: FilterSaveLook } = {}) {
  useLeaveGuard(usePlayerSel((s) => s.playing), () => toast('Press Back again to leave'));
  const shell = chatShellProps(APP_CHAT, APP_LYRICS, APP_SECTIONS, APP_LYRICS_SHEET);
  return (
    <div className="h-full">
      <ProtoA3 keepPlace={!startTab && !startQueue} mode="tokens" sentence="paper" soundVariant="final" square stageVariant="j" soundLook={APP_SOUND_LOOK} playlists={APP_PLAYLISTS} menuSkin={APP_MENU_SKIN} smart={APP_SMART} allFilters={APP_ALL_FILTERS} {...shell} {...(APP_TOGETHER ? { cardAddon: <>{'cardAddon' in shell ? shell.cardAddon : null}<TogetherInCard /></>, cornerAddon: <TogetherInCorner />, rootAddon: <>{shell.rootAddon}<TogetherInRoot /></> } : {})} barAddon={{ ...shell.barAddon, top: <>{shell.barAddon.top}<QueueEndPrompt /></>, now: <TitleChip /> }} phone={APP_PHONE} folderLook={folderLook} startTab={startTab} queueSave={queueSave} startQueue={startQueue} filterSave={filterSave} />
    </div>
  );
}
