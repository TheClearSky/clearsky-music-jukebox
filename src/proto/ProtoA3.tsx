import { isMissing } from '@/library/missing';
import { normKey } from '@/library/identity';
import { useQueueName } from '@/collections/tempPlayerLink';
import { queueNameText } from '@/player/queueName';
import { fade, fold, pop } from '@/ui/motion';
import { PAGE, useBack } from '@/lib/back';
import { memo, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { formatLibraryLength } from '@/lib/format';
import { FACET_LABEL, NO_FILTERS, activeCount, filtersLabel, filtersOrigin, smartVibesOf, toggle, vibesOf, type FacetKind, type Filters, type Suggestion } from '@/library/filters';
import { player, usePlayerSel, useQueue } from '@/player/player';
import { MissingNote } from '@/collections/missingRows';
import { isSameSongs, type ListOrigin } from '@/player/queue';
import { PlayerBar, QueueCard, type BarAddon } from './bar';
import type { QueueSaveLook } from '@/collections/QueueSave';
import { FilterSaveHost, removeFromPreset, PhoneFilterRows, PresetLine, PresetStrip, SaveKey, SaveLinks, SheetPresets, type FilterSaveCtx, type FilterSaveLook } from '@/collections/FilterSave';
import { APPLY_FILTERS_EVENT, isPresetOn, useFilterPresets, type ApplyFiltersDetail } from '@/collections/filterPresets';
import { SoundCard, type SoundVariant } from './SoundPanel';
import type { StageVariant } from '@/stage/variants';
import { ArtistBar, useBarScrollsAway } from './filters/ArtistBar';
import { AllFiltersButton, FilterPalette, FilterSheet, PaletteButton, SentenceLine, TokenSearch, type AllFiltersAt } from './filters/FilterModes';
import { ActiveChips, FacetList, KindIcon, Popover, SuggestRows, useFilterModel, useSuggestKeys } from './filters/FilterUi';
import {
  AddHost, Cover, EmptyLibrary, I, NowPlayingOverlay, PlayAll, PrefsPanel, ScanKicker, ScanLine, ScanningLibrary, SongList, Toaster, formatDuration, go, playInOrder, queueMany, shufflePlay, toast, trackId, useBoot, useData, useEscape,
  useMotionAttr, useSearch, type ArtistGroup, type Track,
  ArtistOpen,
} from './kit';
import { soundView, useSoundView } from '@/understand/ui/view';
import { DescribeRow, SoundResultsHost, type SoundLook } from '@/understand/ui/SoundResults';
import { EditableTitle, ListKeys, PlaylistPageHost, PlaylistsTab, renameList, reopenList, usePage, usePlaylistCounts, type PlaylistsLook } from '@/collections/PlaylistsTab';
import { groupArtists } from '@/library/ui/groups';
import { APP_FOLDER_LOOK, type FolderLook } from '@/collections/folderPlaylists';
import { playlistsView, usePlaylistsView, type ListRef } from '@/collections/playlistsView';
import { keepScroll, place } from '@/lib/place';
import { willResume } from '@/together/keys';
import { SortKey, useSorted } from './SortKey';
import { groupSongs } from '@/library/listOrder';
import { MixSwitch, SessionKicker, SessionPane, SessionSearch, useMixSwitch, useSessionTitle } from '@/together/ui/session/shell';
import { FILTER_EVENT, MENU_EVENT, POPOVER_EVENT, TAB_EVENT, menuSkinClass, type MenuMix, type MenuSkin } from './menuSkin';
import { SmartHiddenNote, SmartSongList, SmartTop, useSmartShown, type SmartLook } from '@/understand/ui/SmartFilters';
import type { PhoneBarCtx, PhoneSlots } from './phone/slots';
import { Fold } from '@/ui/Fold';
import { prefs, usePrefs } from '@/prefs/prefs';
import './shells.css';
import './header.css';

/** Temporary, saved, folder and smart playlists open as the Songs page itself (title card, search and filters, artist bar,
 * rows) on that list (2026-12-20: "all temp playlists or normal playlists should still have that artists bar, search bar at
 * the place where it's in homepage, make it familiar across"). One switch: false = the separate deck page from before. */
const LISTS_IN_SHELL = true;
import './filters/filters.css';

/**
 * M3 R3c: the A x E shell picked in R3b (m3r3b-c/-d: title card + artist bar; d's aura bar colour + c's ribbon =
 * the `glow` bar), with his R3b notes on c (2026-12-11):
 *  - the artist bar scrolls sideways under the mouse wheel and by dragging; clicks still work (ArtistBar.tsx)
 *  - the artist bar is a multi-select filter for the song list (it no longer opens the artist page)
 *  - a general filter system as chips: length, artists, playlists, vibe, genre (src/library/filters.ts)
 *  - search suggests a filter when the text matches an artist, genre, playlist, vibe or length
 *  - "Prototype multiple ways to do it", then "try 5 variations": five `mode`s, same engine:
 *      rail     - a chip rail of filter menus under the artist bar; suggestions drop down under the search
 *      tokens   - filters live inside the search box as tokens; Tab accepts an inline ghost suggestion
 *      sheet    - one Filters button opens a sheet of every filter (length bars, vibe tiles); a suggestion card tops the list
 *      sentence - the title card reads as a sentence you edit ("Chill songs by Rinoa, under 3 min, from Liked")
 *      palette  - a command palette (Ctrl K) mixing filters, songs and artists in one list
 * Search now narrows the Songs list in place (filters apply to search results too); the numeral counts what is shown.
 */
export type FilterMode = 'rail' | 'tokens' | 'sheet' | 'sentence' | 'palette';
type Tab = 'songs' | 'artists' | 'playlists' | 'settings';
const TABS: { id: Tab; label: string }[] = [
  { id: 'songs', label: 'Songs' },
  { id: 'artists', label: 'Artists' },
  { id: 'playlists', label: 'Playlists' },
  { id: 'settings', label: 'Settings' },
];

/**
 * `sentence` (R3d, the R3c picks b + d): Tokens in search, and "+ Filter" unfolds the Sentence under the search
 * inside the title card. Both edit the same filters, so tokens, sentence and artist bar stay in sync both ways.
 * 'paper' = each phrase opens a paper menu right under it; 'shelf' = the phrase's options open as a shelf in the card.
 */
/** `square` + `stageVariant`: the real app (R4) passes the picked square cards and the R3u2-b stage; prototypes keep their old look. */
/** `barAddon` / `npAddon` / `startNp` (M9 WP4 boards): song-section pieces in the bar and Now Playing; absent in the app. */
/** `npLayer` / `npTop` / `rootAddon` (M4 lyrics): a layer over the Now Playing stage, buttons in its top bar, and pieces
 * drawn over the whole shell (the lyrics sheet). Any piece may ask for Now Playing with the `jukebox:now-playing` event. */
/** `soundLook` (M5): how "More like this" / "Sounds like your words" results appear (picker round m5r1); default card. */
/** `cardAddon` (M8): a piece inside the title card under the search (the chat's "Ask the jukebox…" line, m8r1-b). The
 * `jukebox:open-playlist` event (the chat's openPlaylist) shows that playlist's songs: the Playlist filter, Songs tab. */
/** `startQueue` / `queueFooter` (M5 m5r2 boards): open with the queue card showing; a piece pinned under the queue list
 * (given a function that closes the card). Absent in the app. */
/** `menuSkin` (M4 m4r3 boards): the paper treatment for every popover and menu (menuSkin.ts, menu-skins.css); m4r4: a
 * per-surface map instead (`MenuMix`, menu-mix.css). Absent =
 * every surface exactly as before. The Queue / Sound cards and a lyrics popover close each other (`jukebox:popover`). */
/** `playlists` (M5 temporary playlists, round m5r4): the Playlists tab in that look, and opened playlists as the deck
 * page (PlaylistsTab.tsx); `playlistsView.open` switches to it. Absent = no Playlists tab (older boards as they were).
 * `startTab`: the tab a board opens on. */
/** `extraTab` (M10 round m10r1-b, "Together"): one more tab after Playlists with its own page, title-card kicker, title and
 * numeral (`count`; absent = no numeral). It shows even with an empty library (a guest needs no songs). Absent = the tabs
 * exactly as before. `startTab: 'extra'` opens on it. */
export type ExtraTab = { label: string; title: string; kicker: string; count?: number; node: ReactNode };
type AnyTab = Tab | 'extra';
const PLACE_TABS: readonly string[] = ['songs', 'artists', 'playlists', 'settings', 'extra'];
/** What a reload found, checked: a tab this app has, whole filters, and the remote mix only while its session comes back. */
function placeNow() {
  const p = place.found();
  const f = (x: Record<string, string[]> | undefined): Filters => ({ ...NO_FILTERS, ...Object.fromEntries(Object.entries(x ?? {}).filter(([k]) => k in NO_FILTERS)) }) as Filters;
  // (an older build's `remote` page, the host's queue, is the remote mix's page now)
  const was = p.open?.kind === 'remote' ? { kind: 'session', id: 'songs' } : p.open;
  const far = was?.kind === 'session';
  const open = was && (!far || willResume()) ? (was as ListRef) : null;
  if (p.tab === 'playlists' && open) playlistsView.restore(open);
  return { tab: PLACE_TABS.includes(p.tab ?? '') ? (far && !open ? 'songs' : (p.tab as AnyTab)) : undefined, artist: p.artist, q: p.q, f: f(p.filters), list: p.list && { ...p.list, f: f(p.list.f) }, np: p.np, sentence: p.sentence };
}
/** `allFilters` (picker round m3r5, "All filters button"): where a button that opens the filter sheet sits in the tokens +
 * sentence shell (FilterModes.tsx `AllFiltersAt`). Absent = no way to the sheet, the app exactly as before. The sheet
 * opens and closes at once (no view transition) and gives focus back to what opened it. */
/** `phone` (picker round m14r1, "easier on phone"): board-only pieces that lay out the phone widths differently
 * (phone/slots.ts). Absent = the app exactly as before. */
/** `keepPlace` (the app): a reload opens the page this tab was on (lib/place.ts). */
const MIX_BACK = false;
export function ProtoA3({ keepPlace = false, mode, sentence, soundVariant = 'classic', startSound = false, square = false, stageVariant, barAddon, npAddon, startNp = false, npLayer, npTop, rootAddon, soundLook = 'card', cardAddon, cornerAddon, startQueue = false, queueFooter, menuSkin, playlists, startTab = 'songs', smart, extraTab, allFilters, phone, folderLook = APP_FOLDER_LOOK, queueSave, filterSave }: { keepPlace?: boolean; mode: FilterMode; sentence?: 'paper' | 'shelf'; soundVariant?: SoundVariant; startSound?: boolean; square?: boolean; stageVariant?: StageVariant; barAddon?: BarAddon; npAddon?: ReactNode; startNp?: boolean; npLayer?: ReactNode; npTop?: ReactNode; rootAddon?: ReactNode; soundLook?: SoundLook; cardAddon?: ReactNode; /** In the title card's corner, before the Local | Remote switch (Listen together). */ cornerAddon?: ReactNode; startQueue?: boolean; queueFooter?: (close: () => void) => ReactNode; menuSkin?: MenuSkin | MenuMix; playlists?: PlaylistsLook; startTab?: AnyTab; smart?: SmartLook; extraTab?: ExtraTab; allFilters?: AllFiltersAt; phone?: PhoneSlots; /** M11 WP5 (round m11r1): where folder playlists sit in Playlists and how the Folder phrase reads. */ folderLook?: FolderLook; /** M11 WP1 (round m11r2): Save queue / Clear / New session in the Queue card; absent = the card as before. */ queueSave?: QueueSaveLook; /** M11 WP2 + WP3 (round m11r3): save the shown songs / the filters, and apply saved filters; absent = none of it. */ filterSave?: FilterSaveLook }) {
  useBoot();
  const { lib, songs, artists, totalMs } = useData();
  const [was] = useState(() => (keepPlace ? placeNow() : null));
  const [tab, setTab] = useState<AnyTab>(was?.tab && (was.tab !== 'extra' || extraTab) ? was.tab : (startTab === 'playlists' && !playlists) || (startTab === 'extra' && !extraTab) ? 'songs' : startTab);
  const baseTabs: { id: AnyTab; label: string }[] = playlists ? TABS : TABS.filter((t) => t.id !== 'playlists');
  const tabs = extraTab ? baseTabs.flatMap((t) => (t.id === (playlists ? 'playlists' : 'artists') ? [t, { id: 'extra' as const, label: extraTab.label }] : [t])) : baseTabs;
  const plCounts = usePlaylistCounts();
  const [artistKey, setArtistKey] = useState<string | null>(was?.artist ?? null);
  // An open playlist has its own search words and filters (the Songs tab keeps its own), and starts clean each time.
  const plOpen = usePlaylistsView().open;
  const list = usePage(LISTS_IN_SHELL && playlists && tab === 'playlists' ? plOpen : null);
  const listId = list && plOpen ? `${plOpen.kind}:${plOpen.id}` : '';
  const [songsQ, setSongsQ] = useState(was?.q ?? '');
  const [songsF, setSongsF] = useState<Filters>(was?.f ?? NO_FILTERS);
  const [listQF, setListQF] = useState<{ id: string; q: string; f: Filters }>(was?.list ?? { id: '', q: '', f: NO_FILTERS });
  const own = listQF.id === listId ? listQF : { id: listId, q: '', f: NO_FILTERS };
  const query = list ? own.q : songsQ;
  const filters = list ? own.f : songsF;
  const setQuery = (q: string) => (list ? setListQF((o) => ({ ...(o.id === listId ? o : own), q })) : setSongsQ(q));
  const setFilters = (u: (f: Filters) => Filters) =>
    list ? setListQF((o) => ((o = o.id === listId ? o : own), { ...o, f: u(o.f) })) : setSongsF(u);
  const [np, setNp] = useState(was?.np || startNp);
  const [queue, setQueueRaw] = useState(startQueue);
  const [snd, setSndRaw] = useState(startSound);
  const [menu, setMenu] = useState<{ kind: FacetKind; anchor: HTMLElement } | null>(null);
  const [sheet, setSheet] = useState(false);
  const [palette, setPalette] = useState(false);
  const [searchFocus, setSearchFocus] = useState(false);
  const [sentOpen, setSentOpen] = useState(was?.sentence ?? false);
  const sounds = useSoundView();
  const [viewBack, setViewBack] = useState(() => !keepPlace || !place.found().view);
  useEffect(() => {
    if (keepPlace) place.set({ tab, artist: artistKey, open: tab === 'playlists' ? plOpen : null, q: songsQ, filters: songsF, list: listQF, np, sentence: sentOpen, ...(viewBack ? { view: sounds } : {}) });
  }, [keepPlace, tab, artistKey, plOpen, songsQ, songsF, listQF, np, sentOpen, viewBack, sounds]);
  // More like this / Sounds like your words, once the library knows its song.
  useEffect(() => {
    if (viewBack || !lib.ready) return;
    const v = place.found().view!;
    if (v.kind === 'describe') soundView.openDescribe(v.text);
    else if (lib.tracks.some((t) => t.trackKey === v.seedKey)) soundView.openSimilar({ trackKey: v.seedKey });
    setViewBack(true);
  }, [viewBack, lib.ready, lib.tracks]);
  useEffect(() => void (keepPlace && keepScroll()), [keepPlace]);
  const [shelf, setShelf] = useState<FacetKind | null>(null);
  const searchRef = useRef<HTMLLabelElement>(null);
  // m3r5: what opened the sheet gets focus back when it closes (a phrase menu's foot row gives its phrase).
  const sheetFrom = useRef<HTMLElement | null>(null);
  const openSheet = (from: HTMLElement) => ((sheetFrom.current = from), setMenu(null), setShelf(null), setSheet(true));
  const closeSheet = () => {
    setSheet(false);
    const el = sheetFrom.current;
    sheetFrom.current = null;
    if (el) requestAnimationFrame(() => el.isConnected && el.focus({ preventScroll: true }));
  };
  const res = useSearch(query);
  const sorted = useSorted(listId || 'songs', list ? list.all : songs, list ? 'list' : 'title', plOpen?.kind === 'saved' && list ? plOpen.id : undefined, list?.every);
  const base = useMemo(() => {
    if (!query.trim()) return sorted.tracks;
    if (!list) return res.songs;
    const here = new Set(list.tracks.map((t) => t.trackKey));
    const seen = new Set<string>();
    // (the search knows the library's songs; the unavailable ones are looked at by their names)
    const words = normKey(query).split(' ').filter(Boolean);
    const gone = list.all.filter((t) => isMissing(t) && words.every((w) => normKey(`${t.title} ${t.artist}`).includes(w)));
    return [...res.songs.filter((t) => here.has(t.trackKey) && !seen.has(t.trackKey) && seen.add(t.trackKey)), ...gone];
  }, [list, query, res.songs, sorted.tracks]);
  const listArtists = useMemo(() => (list ? groupArtists(list.tracks) : null), [list]);
  // `smart` (M9 WP6 round m9r4): the measured kinds join the filters; a = phrases in the sentence, b = chips, c = lenses.
  const m = useFilterModel(base, filters, query, smart ? { on: true, phrases: smart === 'a' } : undefined, list?.all);
  // Groups (not under a search: its best match comes first). They hold what is shown, in the chosen order.
  const group = query.trim() || smart === 'c' ? 'none' : sorted.group;
  const grouped = useMemo(() => groupSongs(m.shown, group, { folders: m.ctx.folders?.options, vibes: (t) => (m.ctx.smart ? smartVibesOf(t, m.ctx.smart.tags.get(t.trackKey)) : vibesOf(t)) }), [m.shown, m.ctx, group]);
  const lensShown = useSmartShown(m, smart);
  const smartShown = smart === 'c' ? lensShown : grouped.tracks;
  // M11 WP2 + WP3: what a save takes (the songs as shown, each once; the filters and search words as they are).
  const fsCtx: FilterSaveCtx = { live: m.filters, filters, query, shown: smartShown, label: m.label };
  const artist = useMemo(() => artists.find((a) => a.key === artistKey) ?? null, [artists, artistKey]);
  // Opening one card says so (POPOVER_EVENT): a lyrics popover closes; the old side sheets do not listen.
  const announce = (id: string) => window.dispatchEvent(new CustomEvent(POPOVER_EVENT, { detail: { id } }));
  const setSnd = (v: boolean) => go(() => (setQueueRaw(false), setSndRaw(v), v && announce('sound')));
  const setQueue = (v: boolean) => go(() => (setSndRaw(false), setQueueRaw(v), v && announce('queue')));
  const cards = useRef({ queue, snd });
  cards.current = { queue, snd };
  useEffect(() => {
    // Another popover (lyrics) opened: the Queue / Sound card closes.
    const other = (e: Event) => {
      const id = (e as CustomEvent<{ id?: string }>).detail?.id;
      if (id === 'queue' || id === 'sound' || !(cards.current.queue || cards.current.snd)) return;
      go(() => (setQueueRaw(false), setSndRaw(false)));
    };
    // m4r3 boards' "Open:" row: close this shell's popovers, then open the one asked for.
    const open = (e: Event) => {
      const id = (e as CustomEvent<{ id?: string }>).detail?.id;
      go(() => {
        setNp(false);
        setMenu(null);
        setShelf(null);
        setPalette(false);
        setSheet(id === 'sheet');
        setQueueRaw(id === 'queue');
        setSndRaw(id === 'sound');
        if (id === 'filter') setSentOpen(true);
        if (id === 'queue' || id === 'sound') announce(id);
      });
    };
    window.addEventListener(POPOVER_EVENT, other);
    window.addEventListener(MENU_EVENT, open);
    return () => (window.removeEventListener(POPOVER_EVENT, other), window.removeEventListener(MENU_EVENT, open));
  }, []);
  // "About this song": the Songs with that one filter; what was on before comes back with Undo.
  const filterBy = useRef((_: { kind: FacetKind; value: string; label: string }) => {});
  filterBy.current = ({ kind, value, label }) => {
    const before = { q: songsQ, f: songsF };
    pick('songs');
    go(() => (setNp(false), setQueueRaw(false), setSndRaw(false), setSheet(false), setSongsQ(''), setSongsF({ ...NO_FILTERS, [kind]: [value] })));
    toast(`Showing: ${label}`, before.q.trim() || Object.values(before.f).some((v) => v.length) ? { label: 'Undo', run: () => go(() => (setSongsQ(before.q), setSongsF(before.f))) } : undefined);
  };
  useEffect(() => {
    const on = (e: Event) => filterBy.current((e as CustomEvent<{ kind: FacetKind; value: string; label: string }>).detail);
    window.addEventListener(FILTER_EVENT, on);
    return () => window.removeEventListener(FILTER_EVENT, on);
  }, []);
  const openArtist = (name: string) => go(() => (setNp(false), setQueueRaw(false), setSndRaw(false), setTab('artists'), setArtistKey(name.toLowerCase())));
  const pick = (t: AnyTab) => go(() => ((LISTS_IN_SHELL || playlistsView.get().open?.kind === 'session') && playlistsView.close(), setTab(t), t === 'artists' || setArtistKey(null)));
  // R3d note: a pick inside an open menu applies at once. A page cross-fade there lifted the header over the menu,
  // drew the menu twice and blinked its arrow ("content from back spilling over the popover ... glitchy").
  const soft = (u: () => void) => (menu || shelf ? u() : go(u));
  const { presets } = useFilterPresets();
  const onToggle = (k: FacetKind, v: string) => {
    // Remove on a red filter of saved filters that are on now: the saved ones lose it too (Undo in the toast).
    const saved = !list && m.isMissing(k, v) ? presets.find((p) => isPresetOn(p, filters, query)) : undefined;
    soft(() => setFilters((f) => toggle(f, k, v)));
    if (saved) removeFromPreset(saved, k, v, m.label(k, v), () => setSongsF((f) => (f[k].includes(v) ? f : toggle(f, k, v))));
  };
  const clearAll = () => go(() => setFilters(() => NO_FILTERS));
  const acceptInto = (s: Suggestion) => {
    if (list) return setListQF((o) => ({ ...(o.id === listId ? o : own), q: '', f: toggle(filters, s.kind, s.value) }));
    setSongsF((f) => toggle(f, s.kind, s.value)), setSongsQ(''), setTab('songs');
  };
  const accept = (s: Suggestion) => go(() => acceptInto(s));
  const motion = useMotionAttr();
  // Already in the asked state = nothing to do. (Running the view transition anyway lifted the title card, which has its
  // own transition name, over whatever opened at the same moment: M5-R3 "the header opens behind existing header".)
  const npNow = useRef(np);
  npNow.current = np;
  useEffect(() => {
    const onNp = (e: Event) => {
      const open = Boolean((e as CustomEvent<{ open: boolean }>).detail?.open);
      if (open === npNow.current) return;
      go(() => (open && (setQueueRaw(false), setSndRaw(false)), setNp(open)));
    };
    window.addEventListener('jukebox:now-playing', onNp);
    return () => window.removeEventListener('jukebox:now-playing', onNp);
  }, []);
  useEffect(() => {
    const onPlaylist = (e: Event) => {
      const id = (e as CustomEvent<{ id: string }>).detail?.id;
      if (id) go(() => (setNp(false), setQueueRaw(false), setSndRaw(false), setSongsQ(''), setTab('songs'), setArtistKey(null), setSongsF({ ...NO_FILTERS, playlist: [id] })));
    };
    window.addEventListener('jukebox:open-playlist', onPlaylist);
    return () => window.removeEventListener('jukebox:open-playlist', onPlaylist);
  }, []);
  // M11 WP3: saved filters applied (a preset key, the phone menu, a smart playlist's page, the chat): the Songs tab with
  // those filters and search words; Undo puts the ones before back.
  const nowFilters = useRef({ filters: songsF, query: songsQ });
  nowFilters.current = { filters: songsF, query: songsQ };
  useEffect(() => {
    const onApply = (e: Event) => {
      const d = (e as CustomEvent<ApplyFiltersDetail>).detail;
      if (!d) return;
      const before = nowFilters.current;
      go(() => (setNp(false), setQueueRaw(false), setSndRaw(false), setTab('songs'), setArtistKey(null), setSongsF(d.filters), setSongsQ(d.query)));
      toast(`Your filters “${d.name}”`, { label: 'Undo', run: () => go(() => (setSongsF(before.filters), setSongsQ(before.query))) });
    };
    window.addEventListener(APPLY_FILTERS_EVENT, onApply);
    return () => window.removeEventListener(APPLY_FILTERS_EVENT, onApply);
  }, []);
  // M8 chat ("show my playlists"): a tab was asked for (TAB_EVENT). Popovers close; a tab this shell lacks is ignored.
  useEffect(() => {
    const onTab = (e: Event) => {
      const t = (e as CustomEvent<{ tab?: Tab }>).detail?.tab;
      if (!t || !TABS.some((x) => x.id === t) || (t === 'playlists' && !playlists)) return;
      go(() => (setNp(false), setQueueRaw(false), setSndRaw(false), setTab(t), setArtistKey(null)));
    };
    window.addEventListener(TAB_EVENT, onTab);
    return () => window.removeEventListener(TAB_EVENT, onTab);
  }, [playlists]);
  // M5: a playlist page was asked for (a play on "More like this", the Queue card's "Playing from"): the Playlists tab.
  useEffect(() => {
    if (!playlists) return;
    let seq = playlistsView.get().seq;
    const plain = playlistsView.showVia(go);
    const stop = playlistsView.subscribe(() => {
      const v = playlistsView.get();
      if (v.seq === seq) return;
      seq = v.seq;
      // (the store's change itself runs in the page transition: showVia above)
      setNp(false), setQueueRaw(false), setSndRaw(false), setSheet(false), setMenu(null), setTab('playlists'), setArtistKey(null);
    });
    return () => (plain(), stop());
  }, [playlists]);
  // Back (a phone's key or swipe): the open card, then the search words, the artist or list, the tab, back to Songs.
  useBack(queue, () => setQueue(false));
  useBack(snd, () => setSnd(false));
  useBack(tab !== 'songs', () => pick('songs'), PAGE);
  useBack(tab === 'artists' && artist !== null, () => go(() => setArtistKey(null)), PAGE);
  useBack(tab === 'playlists' && plOpen !== null && (LISTS_IN_SHELL || plOpen.kind === 'session'), () => go(() => playlistsView.close()), PAGE);
  useBack(query !== '' && (tab === 'songs' || !!list), () => setQuery(''), PAGE);
  useEscape(queue && !np, () => setQueue(false));
  useEscape(snd && !np, () => setSnd(false));
  useEscape(!queue && !snd && !np && !menu && !sheet && !palette && (artist !== null || query !== ''), () => (query ? setQuery('') : go(() => setArtistKey(null))));
  useEscape(!!list && query === '' && !queue && !snd && !np && !menu && !sheet && !palette, () => !document.querySelector(':is(.tg-pop, .cv-add, .px-menu, .snd-page):not(.is-leaving, .is-leaving *)') && go(() => playlistsView.close()));

  // The List a play button here would start, and whether the music plays a different one (D1-C strip).
  // (red filters are skipped, so they do not count here)
  const whole = activeCount(m.filters) === 0 && query.trim() === '';
  // (a playlist played whole keeps its own name, so "Playing from" finds it; a part of it says so)
  const listLabel = !list ? filtersLabel(m.filters, m.label, query) : whole ? list.label : `${filtersLabel(m.filters, m.label, query)} in ${list.name}`;
  const listOrigin: ListOrigin = list && whole ? list.origin : filtersOrigin(m.filters, query);
  const listSource = list && whole ? list.source : query.trim() || listOrigin === 'search' ? 'search' : 'songs';
  const differs = useListDiffers(m.shown, listLabel);
  const showArtist = tab === 'artists' && artist;
  // M13 WP-H: the session's songs, opened from Playlists or Listen together: this shell's own Songs page, on that list.
  const ses = tab === 'playlists' && plOpen?.kind === 'session';
  const sesHead = useSessionTitle();
  const mixOn = useMixSwitch();
  useBack(ses && sesHead.query !== '', sesHead.clear, PAGE);
  // "Local" goes back to the tab that was open before.
  const localTab = useRef<AnyTab>('songs');
  // (2026-12-21: not while the mix page opens: the tab turns to Playlists a moment before it, and Local went to the
  // Playlists overview instead of the page you were on.)
  if (!ses && plOpen?.kind !== 'session' && tab !== 'extra') localTab.current = tab;
  useEscape(ses && !queue && !snd && !np, () => !document.querySelector(':is(.tg-pop, .cv-add, .px-menu):not(.is-leaving, .is-leaving *)') && (sesHead.query ? sesHead.clear() : go(() => playlistsView.close())));
  const nFilters = activeCount(m.filters); // (the red ones are left out, as in the list)
  const nGone = activeCount(filters) - nFilters;
  const narrowed = !whole;
  const count = ses ? sesHead.songs : list ? m.shown.length : tab === 'extra' ? (extraTab?.count ?? 0) : showArtist ? artist.tracks.length : tab === 'artists' ? artists.length : tab === 'playlists' ? plCounts.total : m.shown.length;
  // M14 item 7: while a folder is scanned the kicker says so on every tab but Together (its kicker is the session's
  // state), and a line on the card's rule shows how far it got. The numeral counts up without replaying its fill.
  const scan = lib.scan;
  const scanFolder = scan ? (lib.folders.find((f) => f.id === scan.folderId)?.name ?? 'your folder') : null;
  const rankKey = `${ses ? 'session' : list ? listId : tab}-${artistKey}-${scan ? 'scan' : count}`;
  const kicker: ReactNode = ses
    ? <SessionKicker />
    : list
    ? narrowed
      ? <><span className="ax-scan-long">{list.kicker} · showing </span>{m.shown.length} of {list.all.length} songs</>
      : <>{list.kicker} · {list.all.length === 1 ? '1 song' : `${list.all.length} songs`}{list.gone.length > 0 && ` · ${list.gone.length} unavailable${list.all.length === list.tracks.length ? ' (hidden)' : ''}`}<span className="ax-scan-long"> · {formatDuration(list.tracks.reduce((a, t) => a + t.durationMs, 0))}</span></>
    : scan && tab !== 'extra'
    ? <ScanKicker />
    : tab === 'extra' && extraTab
    ? extraTab.kicker
    : tab === 'playlists'
    ? plCounts.folders
      ? // M11 WP5: with folder playlists the line drops "Playlists · " on phones (ax-scan-long) and a zero temporary count, so it stays one line.
        <><span className="ax-scan-long">Playlists · </span>{plCounts.saved} saved · {plCounts.folders} {plCounts.folders === 1 ? 'folder' : 'folders'}{plCounts.smart ? ` · ${plCounts.smart} smart` : ''}{plCounts.temporary ? ` · ${plCounts.temporary} temporary` : ''}</>
      : `Playlists · ${plCounts.saved} saved${plCounts.smart ? ` · ${plCounts.smart} smart` : ''} · ${plCounts.temporary} temporary`
    : showArtist
    ? `Artist · ${artist.tracks.length} songs · ${formatDuration(artist.tracks.reduce((s, t) => s + t.durationMs, 0))}`
    : tab === 'artists'
      ? 'Artists · A to Z'
      : narrowed
        ? <><span className="ax-scan-long">Showing </span>{m.shown.length} of {lib.tracks.length} songs</>
        : <><span className="ax-scan-long">Library · </span>{lib.tracks.length === 1 ? '1 song' : `${lib.tracks.length} songs`} · {formatLibraryLength(totalMs)}</>;
  // M14 (2026-12-19): phones drop the kicker's first word (ax-scan-long), like the scan kicker, so it stays one line down
  // to 320 px and the card does not change height when a scan ends; "1 hour" / "45 min" instead of "1 hours" / "0 hours".
  const title: ReactNode = ses ? sesHead.title : list ? (query.trim() ? `“${query.trim()}”` : <EditableTitle key={list.name} name={list.name} bare onRename={renameList(list)} />) : tab === 'extra' && extraTab ? extraTab.title : showArtist ? artist.artist : tab === 'artists' ? 'Artists' : tab === 'playlists' ? 'Playlists' : tab === 'settings' ? 'Settings' : query.trim() ? `“${query.trim()}”` : 'All Songs';
  // The header folds to one row (this browser remembers it); its small title is plain words.
  const mini = usePrefs().headerFolded;
  const plainTitle = ses ? sesHead.title : query.trim() && (tab === 'songs' || list) ? `“${query.trim()}”` : list ? list.name : tab === 'extra' && extraTab ? extraTab.title : showArtist ? artist.artist : tab === 'artists' ? 'Artists' : tab === 'playlists' ? 'Playlists' : tab === 'settings' ? 'Settings' : 'All Songs';
  const foldHead = (folded: boolean, find = false) => {
    prefs.set({ headerFolded: folded });
    if (find) requestAnimationFrame(() => document.querySelector<HTMLInputElement>('.hd-main input[type=search]')?.focus());
  };
  const typing = (v: string) => {
    setQuery(v);
    if (v.trim() && tab !== 'songs' && !list) go(() => (setTab('songs'), setArtistKey(null)));
  };

  // rail / sentence / sheet: plain search; the suggestions show as each mode's own UI.
  const [sugActive, sugKey] = useSuggestKeys(m.suggestions, accept, { enterPicksFirst: mode === 'sentence' });
  const plainSearch = (
    <label ref={searchRef} className="sa-search ax-search fx-search">
      <I.search size={18} />
      <input
        type="search"
        value={query}
        onChange={(e) => typing(e.target.value)}
        onKeyDown={sugKey}
        onFocus={() => setSearchFocus(true)}
        onBlur={() => setSearchFocus(false)}
        placeholder="Search, or try “chill”…"
        aria-label="Search songs; matching filters are suggested"
        aria-expanded={mode === 'rail' && searchFocus && m.suggestions.length > 0}
        aria-activedescendant={sugActive >= 0 ? `fx-sug-${sugActive}` : undefined}
      />
    </label>
  );
  const search =
    mode === 'tokens' ? (
      <TokenSearch
        m={m}
        filters={filters}
        query={query}
        onQuery={typing}
        onAccept={accept}
        onToggle={onToggle}
        sentenceOpen={sentOpen}
        canSave={filterSave === 'line' && !list}
        onSentence={sentence ? () => go(() => (setSentOpen((o) => !o), setMenu(null), setShelf(null))) : undefined}
        after={
          allFilters === 'search' || phone?.searchAfter || filterSave === 'key' ? (
            <>
              {allFilters === 'search' && <AllFiltersButton at="search" n={nFilters} open={sheet} onOpen={openSheet} />}
              {filterSave === 'key' && <SaveKey ctx={fsCtx} withPresets label="Saved" className="fs-skey" />}
              {phone?.searchAfter?.({ nFilters, sentOpen, toggleSentence: () => go(() => (setSentOpen((o) => !o), setMenu(null), setShelf(null))), openSheet, sheetOpen: sheet, filterRows: filterSave ? (close, anchor) => <PhoneFilterRows ctx={fsCtx} close={close} anchor={anchor} /> : undefined })}
            </>
          ) : undefined
        }
      />
    ) : mode === 'palette' ? (
      <PaletteButton onOpen={() => setPalette(true)} query={query} onClearQuery={() => setQuery('')} />
    ) : (
      plainSearch
    );

  // 2026-12-21 ("have no layout shift"): with the Local | Remote switch on the card, the mix page has no back arrow, so its
  // title, search and switch sit exactly where the Local page has them (Esc still goes back). MIX_BACK = true: as before.
  const back = (ses && (MIX_BACK || !mixOn)) || list ? (
    <button type="button" aria-label="Back to playlists" onClick={() => go(() => playlistsView.close())} className="px-ibtn ax-back">
      <I.back size={20} />
    </button>
  ) : showArtist && (
    <button type="button" aria-label="Back to artists" onClick={() => go(() => setArtistKey(null))} className="px-ibtn ax-back">
      <I.back size={20} />
    </button>
  );

  const bar = (
    <ArtistBar
      key={listId}
      artists={listArtists ?? artists}
      selected={filters.artist}
      onToggle={(k) => onToggle('artist', k)}
      onClear={() => go(() => setFilters((f) => ({ ...f, artist: [] })))}
      lead={
        <>
          {mode === 'sheet' && (
            <button type="button" className="fx-filters-btn" onClick={() => setSheet(true)} aria-haspopup="dialog">
              <I.sliders size={16} />
              Filters
              {nFilters > 0 && <span className="fx-badge">{nFilters}</span>}
            </button>
          )}
          <PlayAll tracks={smartShown} source={listSource} label={listLabel} origin={listOrigin} before={list && whole ? () => reopenList(list) : undefined} />{/* the strip below carries "these N"; round pills stay Play / Shuffle */}
          {list && <ListKeys data={list} />}
          {smart !== 'c' && !query.trim() && <SortKey s={sorted} />}
          <span className="mx-1 h-5 w-px shrink-0 bg-violet-300/30" aria-hidden />
        </>
      }
    />
  );

  const kinds: FacetKind[] = ['duration', 'vibe', 'playlist', ...(m.hasGenres ? (['genre'] as const) : [])];
  const openNp = () => go(() => (setQueueRaw(false), setSndRaw(false), setNp(true)));
  const barCtx: PhoneBarCtx = { onOpen: openNp, onQueue: () => setQueue(!queue), queueOpen: queue, onSound: () => setSnd(!snd), soundOpen: snd, addon: barAddon, onArtist: openArtist };
  // M14 filter leftovers: everything above the song list; on short phones it scrolls away WITH the list (SongList
  // `head`, switch phoneFit.artistBarScrolls). Not for the smart list (c), which has no head.
  const barAway = useBarScrollsAway() && smart !== 'c';
  const listTop = (
    <>
      {smart && <SmartTop look={smart} m={m} filters={filters} onToggle={onToggle} />}
      {bar}
      {list && <MissingNote gone={list.gone} />}
      {list?.note && whole && <p ref={fold} className="pl-basis">{list.note}</p>}
      {filterSave === 'strip' && !list && <PresetStrip ctx={fsCtx} />}
      {mode === 'rail' && (
        <div className="fx-rail" role="toolbar" aria-label="Filters">
          {kinds.map((k) => {
            const n = filters[k].length;
            return (
              <button
                key={k}
                type="button"
                className="fx-kind"
                aria-haspopup="dialog"
                aria-expanded={menu?.kind === k}
                data-on={n > 0 || undefined}
                onClick={(e) => {
                  const anchor = e.currentTarget;
                  setMenu((cur) => (cur?.kind === k ? null : { kind: k, anchor }));
                }}
              >
                <KindIcon kind={k} />
                {n === 1 ? m.label(k, filters[k][0]) : n > 1 ? `${FACET_LABEL[k]} · ${n}` : FACET_LABEL[k]}
                <I.chevronDown size={14} />
              </button>
            );
          })}
          <ActiveChips m={m} filters={filters} onToggle={onToggle} onClear={clearAll} artists={false} className="fx-rail-active" />
        </div>
      )}
      {(mode === 'sheet' || mode === 'palette') && <ActiveChips m={m} filters={filters} onToggle={onToggle} onClear={clearAll} artists={mode === 'palette'} className="fx-under" />}
      {mode === 'sheet' && query.trim() && m.suggestions.length > 0 && (
        <div className="fx-insight" role="note">
          <KindIcon kind={m.suggestions[0].kind} size={18} />
          <p>
            <b>{m.suggestions[0].label}</b> is {m.suggestions[0].kind === 'artist' ? 'an artist' : `a ${FACET_LABEL[m.suggestions[0].kind].toLowerCase()}`} with {m.suggestions[0].total}{' '}
            {m.suggestions[0].total === 1 ? 'song' : 'songs'}.
            {m.suggestions.length > 1 && (
              <span className="fx-insight-more">
                {' '}
                Also:{' '}
                {m.suggestions.slice(1, 3).map((s) => (
                  <button key={`${s.kind}:${s.value}`} type="button" onClick={() => accept(s)}>
                    {s.label}
                  </button>
                ))}
              </span>
            )}
          </p>
          <button type="button" className="fx-insight-go" onClick={() => accept(m.suggestions[0])}>
            Show only {m.suggestions[0].label}
          </button>
        </div>
      )}
      <DescribeRow query={query} noTextHits={query.trim() !== '' && m.shown.length === 0} />
      {smart && <SmartHiddenNote m={m} onToggle={onToggle} />}
      {/* Not while a scan adds songs: the list playing would "differ" at every join and the strip would push the
          list down under the finger. It shows once the scan ends, as it did before. */}
      {differs && !scan && !list && <StillPlaying shown={smartShown} label={listLabel} origin={listOrigin} />}
    </>
  );

  const empty = list && !list.all.length ? (list.gone.length ? 'None of its songs are on this device right now. “Show unavailable” above lists them.' : 'No songs in this playlist yet.') : narrowed ? 'No songs match these filters. Remove one, or Clear all.' : 'No songs.';
  const songsPane = (
    <>
      {!barAway && listTop}
      {smart === 'c' ? (
        <SmartSongList m={m} tracks={m.shown} filters={filters} onToggle={onToggle} source={listSource} label={listLabel} origin={listOrigin} onArtist={openArtist} className="min-h-0 flex-1" empty={empty} />
      ) : (
        <SongList
          head={barAway ? listTop : undefined}
          drag={sorted.dragOf(m.shown, narrowed || !!scan, group !== 'none')}
          tracks={grouped.tracks}
          heads={grouped.heads}
          source={listSource}
          label={listLabel}
          origin={listOrigin}
          before={list && whole ? () => reopenList(list) : undefined}
          onArtist={openArtist}
          className="min-h-0 flex-1"
          empty={empty}
        />
      )}
    </>
  );

  return (
    <div className={`px-root sa ax ax-hybrid fx fxm-${mode} ${sentence ? `fxs-${sentence}` : ''} ${square ? 'pb-square' : ''}${allFilters ? ` fxa fxa-${allFilters}` : ''}${menuSkinClass(menuSkin)}${phone ? ` ${phone.className}` : ''}`} data-place={keepPlace ? '' : undefined} {...motion}>
      <div className="sa-shell">
        <header className={`va-titlecard ax-card hd${mini ? ' is-mini' : ''}`}>
          {scan && <ScanLine />}
          <div className="hd-top">
            <div className="hd-lead">
              {back}
              <div className="hd-mini" {...(mini ? { role: 'heading', 'aria-level': 1 } : { 'aria-hidden': true })}>
                <span>{plainTitle}</span>
              </div>
              <p className="va-kicker">{kicker}</p>
            </div>
            <div className="hd-corner">
              {mini && nFilters + nGone > 0 && (tab === 'songs' || list) && (
                <button ref={fade} type="button" className={`hd-key hd-sum${nGone ? ' is-missing' : ''}`} onClick={() => foldHead(false)} title={nGone ? `${nGone === 1 ? 'A filter is' : `${nGone} filters are`} not in your library any more and left out` : 'The filters that are on'} aria-label={`${nFilters === 1 ? '1 filter' : `${nFilters} filters`} on${nFilters ? `: ${filtersLabel(m.filters, m.label, '')}` : ''}${nGone ? `; ${nGone} not found and left out` : ''}. Open the header`}>
                  <I.sliders size={15} />
                  <span>{[nFilters ? filtersLabel(m.filters, m.label, '') : '', nGone ? `${nGone} not found` : ''].filter(Boolean).join(' · ')}</span>
                  <b>{nFilters + nGone}</b>
                </button>
              )}
              {mini && (
                <button ref={fade} type="button" className="hd-key hd-find" aria-label="Search" title="Search" onClick={() => foldHead(false, true)}>
                  <I.search size={17} />
                </button>
              )}
              {cornerAddon}
              {mixOn && <MixSwitch on={ses} onLocal={() => pick(localTab.current)} />}
              <button type="button" className="hd-key hd-chev" aria-expanded={!mini} aria-label={mini ? 'Open the header' : 'Fold the header'} title={mini ? 'Open the header' : 'Fold the header'} onClick={() => foldHead(!mini)}>
                <I.chevronDown size={18} />
              </button>
            </div>
          </div>
          <Fold open={!mini} keep>
          <div className="hd-body">
          <div className="hd-main">
          <h1 className="va-title ax-title" aria-hidden={mini || undefined}>{title}</h1>
          {mode === 'sentence' && (tab === 'songs' || list) && (
            <SentenceLine m={m} filters={filters} preview={query.trim() ? (m.suggestions[0] ?? null) : null} onOpen={(kind, anchor) => setMenu({ kind, anchor })} folderPhrase={folderLook.phrase} folderAlways={folderLook.always} />
          )}
          {ses ? <SessionSearch icon={<I.search size={18} />} /> : search}
          {/* (a Fold: to Remote and back it also moves inside the page's own transition, so nothing below jumps) */}
          <Fold open={!!sentence && sentOpen && !ses}>
            <div className={`fx-spanel is-${sentence}`}>
              <SentenceLine
                id="fx-sentence-panel"
                className="is-panel"
                folderPhrase={folderLook.phrase} folderAlways={folderLook.always}
                m={m}
                filters={filters}
                preview={query.trim() ? (m.suggestions[0] ?? null) : null}
                openKind={sentence === 'paper' ? (menu?.kind ?? null) : shelf}
                tail={allFilters === 'sentence' || filterSave === 'strip' ? <>{allFilters === 'sentence' && <> <AllFiltersButton at="sentence" n={nFilters} open={sheet} onOpen={openSheet} /></>}{filterSave === 'strip' && <SaveLinks ctx={fsCtx} />}</> : undefined}
                onOpen={(kind, anchor) => (sentence === 'paper' ? setMenu((cur) => (cur?.kind === kind ? null : { kind, anchor })) : go(() => setShelf((cur) => (cur === kind ? null : kind))))}
              />
              {sentence === 'shelf' && shelf && (
                <div className="fx-shelf" role="group" aria-label={`Choose ${FACET_LABEL[shelf].toLowerCase()}`}>
                  <p className="fx-shelf-h">
                    <KindIcon kind={shelf} size={14} /> {FACET_LABEL[shelf]} <small>choose any</small>
                    <button type="button" className="fx-shelf-done" onClick={() => go(() => setShelf(null))}>
                      Done
                    </button>
                  </p>
                  <FacetList m={m} kind={shelf} filters={filters} onToggle={onToggle} autoFocus />
                </div>
              )}
              {filterSave === 'line' && !list && <PresetLine ctx={fsCtx} />}
            </div>
          </Fold>
          {mode === 'sentence' && m.suggestions.length > 1 && (
            <p className="fx-also">
              or:{' '}
              {m.suggestions.slice(1, 4).map((s) => (
                <button key={`${s.kind}:${s.value}`} type="button" className="fx-also-btn" onClick={() => accept(s)}>
                  {FACET_LABEL[s.kind]} · {s.label}
                </button>
              ))}
            </p>
          )}
          </div>
          {tab !== 'settings' && !(tab === 'extra' && extraTab?.count === undefined) && <div className="hd-count">{allFilters === 'count' && (tab === 'songs' || list) ? (
            // m3r5-d: the song count is the door to every filter.
            <button type="button" className="fx-allf-count" aria-haspopup="dialog" aria-expanded={sheet} onClick={(e) => openSheet(e.currentTarget)} aria-label={`All filters: ${count === 1 ? '1 song' : `${count} songs`} shown${nFilters ? `, ${nFilters} ${nFilters === 1 ? 'filter' : 'filters'} on` : ''}`}>
              <span key={rankKey} className="va-rank ax-rank" aria-hidden>
                {count}
              </span>
              <span className="fx-allf-cap" aria-hidden>
                <I.sliders size={13} />
                <span className="fx-allf-cap-all">All </span>Filters
                {nFilters > 0 && <span className="fx-allf-n">{nFilters}</span>}
              </span>
            </button>
          ) : (
            <span key={rankKey} className={`va-rank ax-rank ax-rank-d${Math.min(5, String(count).length)}`} aria-hidden>
              {count}
            </span>
          )}</div>}
          </div>
          </Fold>
          <div className="hd-notes">
            <div>{cardAddon}</div>
          </div>
        </header>

        <nav className="va-tabs sa-tabs" aria-label="Sections">
          {tabs.map((t) => (
            <button key={t.id} type="button" className="va-tab" aria-current={tab === t.id} onClick={() => pick(t.id)}>
              {t.label}
            </button>
          ))}
        </nav>
        {phone?.tabs?.({ tabs, tab, pick: (id) => pick(id as AnyTab), onOpenNp: openNp, bar: barCtx })}

        <main className="sa-main">
          {!lib.ready ? null : lib.tracks.length === 0 && tab !== 'settings' && tab !== 'extra' && !ses && !(tab === 'playlists' && (list || plCounts.total > 0)) ? (
            scan ? <ScanningLibrary name={scanFolder ?? ''} /> : <EmptyLibrary />
          ) : (
            <>
              <SongsPane hidden={tab !== 'songs'}>{list ? null : songsPane}</SongsPane>
              {list && (
                <section className="sa-pane" key={listId} aria-label={list.name}>
                  {songsPane}
                </section>
              )}
              <ArtistDeck artists={artists} hidden={tab !== 'artists' || !!artist} onPick={setArtistKey} />
              {tab === 'artists' && artist && (
                <section key={artist.key} className="sa-pane">
                  <PlayAll tracks={artist.tracks} source="artist" label={artist.artist} origin="artist" className="ax-inset py-3" />
                  <ArtistOpen.Provider value={artist.key}>
                  <SongList tracks={artist.tracks} source="artist" label={artist.artist} origin="artist" onArtist={openArtist} className="min-h-0 flex-1" />
                  </ArtistOpen.Provider>
                </section>
              )}
              {extraTab && (
                <section className="sa-pane" hidden={tab !== 'extra'}>
                  {extraTab.node}
                </section>
              )}
              {playlists && (
                <section className="sa-pane" hidden={tab !== 'playlists' || ses || !!list}>
                  <PlaylistsTab look={playlists} folderPlace={folderLook.place} />
                </section>
              )}
              {ses && (
                <section className="sa-pane" aria-label="Remote mix">
                  <SessionPane onArtist={openArtist} />
                </section>
              )}
              <section className="sa-pane sa-narrow overflow-y-auto" hidden={tab !== 'settings'}>
                <PrefsPanel />
                {/* 2026-12-12: "dont have eq and effects in settings, there's an effects panel" (the bar's Sound button). */}
              </section>
            </>
          )}
        </main>
        <PlayerBar look="glow" onArtist={openArtist} onOpen={openNp} onQueue={barCtx.onQueue} queueOpen={queue} onSound={barCtx.onSound} soundOpen={snd} addon={barAddon} phone={phone?.bar && (() => phone.bar!(barCtx))} />
      </div>

      {mode === 'rail' && searchFocus && query.trim() !== '' && m.suggestions.length > 0 && searchRef.current && (
        <Popover anchor={searchRef.current} onClose={() => setSearchFocus(false)} label="Suggested filters">
          <p className="fx-pop-h">Turn your search into a filter</p>
          <SuggestRows items={m.suggestions} active={sugActive} onPick={accept} />
          <p className="fx-pop-foot">↑ ↓ to choose · Enter to add · keep typing to just search</p>
        </Popover>
      )}
      {menu && (
        <Popover anchor={menu.anchor} onClose={() => setMenu(null)} label={`Filter by ${FACET_LABEL[menu.kind].toLowerCase()}`} paper={!!sentence}>
          <p className="fx-pop-h">
            <KindIcon kind={menu.kind} /> {FACET_LABEL[menu.kind]} <small>choose any</small>
          </p>
          <FacetList m={m} kind={menu.kind} filters={filters} onToggle={onToggle} autoFocus />
          {allFilters === 'menus' && (
            <div className="fx-pop-allf">
              <AllFiltersButton at="menus" n={nFilters} open={false} onOpen={() => openSheet(menu.anchor)} />
            </div>
          )}
        </Popover>
      )}
      {sheet && (
        <FilterSheet
          m={m} filters={filters} onToggle={onToggle} onClear={clearAll} onClose={closeSheet} count={m.shown.length}
          top={filterSave === 'line' ? <SheetPresets ctx={fsCtx} /> : undefined}
          foot={filterSave === 'line' ? <SaveKey ctx={fsCtx} /> : filterSave === 'key' ? <SaveKey ctx={fsCtx} withPresets label="Saved" /> : filterSave === 'strip' ? <SaveLinks ctx={fsCtx} keys /> : undefined}
        />
      )}
      {palette && (
        <FilterPalette
          m={m}
          filters={filters}
          onToggle={onToggle}
          onClear={clearAll}
          onClose={() => setPalette(false)}
          onSearchAll={(q) => go(() => (setQuery(q), setTab('songs'), setPalette(false)))}
          onArtistFilter={(k) => (onToggle('artist', k), setTab('songs'))}
        />
      )}
      {queue && <QueueCard onClose={() => setQueue(false)} onArtist={openArtist} footer={queueFooter?.(() => setQueue(false))} saveLook={queueSave} />}
      {snd && <SoundCard variant={soundVariant} onClose={() => setSnd(false)} />}
      {np && <NowPlayingOverlay onClose={() => go(() => setNp(false))} onQueue={() => go(() => (setNp(false), setQueueRaw(true), announce('queue')))} onArtist={openArtist} stageVariant={stageVariant} addon={npAddon} layer={npLayer} topExtra={npTop} />}
      {rootAddon}
      {playlists && <PlaylistPageHost inShell={LISTS_IN_SHELL} />}
      <SoundResultsHost look={soundLook} />
      {filterSave && <FilterSaveHost ctx={fsCtx} />}
      <Toaster />
      <AddHost />
    </div>
  );
}

/** The Songs tab's pane. Hidden (another tab, or an open playlist) it keeps what it last showed, so its scroll place stays
 *  and nothing re-renders behind the open page. */
function SongsPane({ hidden, children }: { hidden: boolean; children: ReactNode }) {
  const last = useRef<ReactNode>(children);
  if (!hidden) last.current = children;
  return (
    <section className="sa-pane" hidden={hidden}>
      {last.current}
    </section>
  );
}

/**
 * The Artists tab's card deck. It stays mounted while hidden (its scroll position is kept), but a hidden deck does not
 * re-render: while a scan adds songs about once a second, every card was rebuilt each time on whatever tab was open
 * (M14 item 7). Shown again, it renders the current artists. `onPick` must be stable (a state setter).
 */
const ArtistDeck = memo(
  function ArtistDeck({ artists, hidden, onPick }: { artists: readonly ArtistGroup[]; hidden: boolean; onPick: (key: string) => void }) {
    return (
      <section className="sa-pane" hidden={hidden}>
        <div className="h-full overflow-y-auto">
          <div className="va-deck sa-deck">
            {artists.map((a, i) => (
              <button key={a.key} type="button" className="va-card text-left" style={{ ['--i' as string]: Math.min(i, 12) }} onClick={() => go(() => onPick(a.key))}>
                <div className="va-window">
                  <Cover coverId={a.coverId} size={160} label={a.artist} fill />
                </div>
                <h3 className="va-name">{a.artist}</h3>
                <p className="va-foot">
                  <span>{a.tracks.length === 1 ? '1 song' : `${a.tracks.length} songs`}</span>
                  <span>✦</span>
                </p>
              </button>
            ))}
          </div>
        </div>
      </section>
    );
  },
  (a, b) => (a.hidden && b.hidden) || (a.artists === b.artists && a.hidden === b.hidden && a.onPick === b.onPick),
);

/** True while something is loaded and the List it plays is not the one this screen shows (by name or by songs). */
function useListDiffers(shown: readonly Track[], label: string): boolean {
  const q = useQueue();
  return useMemo(() => q.current !== null && !isSameSongs(q, shown.map(trackId), label), [q, shown, label]);
}

/**
 * D1-C (filters never change what plays): one line above the song list while the music plays a different
 * List. "Update the mix" (keeps the playing song and what was heard) shows only when the playing List came from this
 * screen's filters or a playlist. Phones fold the buttons into one "Play these N" menu (spec R1).
 */
function StillPlaying({ shown, label, origin }: { shown: readonly Track[]; label: string; origin: ListOrigin }) {
  const q = useQueue();
  const own = queueNameText(useQueueName());
  const name = usePlayerSel((s) => s.sessionMode) ? q.label : own; // (on Remote: the mix, not the queue set aside)
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  useBack(open, () => setOpen(false));
  useEffect(() => {
    if (!open) return;
    const close = (e: Event) => !wrap.current?.contains(e.target as Node) && setOpen(false);
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && (e.preventDefault(), setOpen(false));
    window.addEventListener('pointerdown', close);
    window.addEventListener('keydown', esc);
    return () => (window.removeEventListener('pointerdown', close), window.removeEventListener('keydown', esc));
  }, [open]);
  const n = shown.length;
  const source = origin === 'search' ? 'search' : 'songs';
  const o = { label, origin };
  const canUpdate = q.origin === 'filters' || q.origin === 'playlist';
  const update = () => {
    const before = player.updateMix(shown.map(trackId), o);
    toast(`Now playing from ${label}`, { label: 'Undo', run: () => player.undoMix(before) });
  };
  if (n === 0)
    return (
      <div ref={fold} className="fx-still" role="status">
        <p>
          No songs match these filters · still playing <b>{name}</b>
        </p>
      </div>
    );
  const actions: { id: string; label: string; run: () => void; gold?: boolean }[] = [
    { id: 'play', label: `Play these ${n}`, run: () => playInOrder(shown, source, o), gold: true },
    { id: 'shuffle', label: `Shuffle these ${n}`, run: () => shufflePlay(shown, source, o) },
    ...(q.ended ? [] : [{ id: 'queue', label: `Add ${n} to queue`, run: () => queueMany(shown) }]),
    ...(canUpdate ? [{ id: 'update', label: 'Update the mix', run: update }] : []),
  ];
  return (
    <div ref={fold} className="fx-still" role="status">
      <p>
        {q.ended ? 'Last played' : 'Still playing'} <b>{name}</b>
      </p>
      <div className="fx-still-btns">
        {actions.map((a) => (
          <button key={a.id} type="button" onClick={a.run} className={`px-pill ${a.gold ? 'is-gold' : ''}`} title={a.id === 'update' ? 'Keep the playing song and what you heard; songs here join, songs not here leave' : a.id === 'queue' ? 'They play after everything that waits now' : undefined}>
            {a.label}
          </button>
        ))}
      </div>
      <div className="fx-still-more" ref={wrap}>
        <button type="button" className="px-pill is-gold" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
          Play these {n} <I.chevronDown size={14} />
        </button>
        {open && (
          <div ref={pop} role="menu" aria-label="Play these songs" className="px-menu">
            {actions.map((a) => (
              <button key={a.id} type="button" role="menuitem" className="px-menu-item" onClick={() => (setOpen(false), a.run())}>
                {a.id === 'play' ? 'Play' : a.id === 'shuffle' ? 'Shuffle' : a.id === 'queue' ? 'Add to queue' : a.label}
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
