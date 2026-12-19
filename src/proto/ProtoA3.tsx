import { memo, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { formatLibraryLength } from '@/lib/format';
import { FACET_LABEL, NO_FILTERS, activeCount, filtersLabel, filtersOrigin, toggle, type FacetKind, type Filters, type Suggestion } from '@/library/filters';
import { player, useQueue } from '@/player/player';
import { isSameList, type ListOrigin } from '@/player/queue';
import { PlayerBar, QueueCard, type BarAddon } from './bar';
import { SoundCard, type SoundVariant } from './SoundPanel';
import type { StageVariant } from '@/stage/variants';
import { ArtistBar } from './filters/ArtistBar';
import { AllFiltersButton, FilterPalette, FilterSheet, PaletteButton, SentenceLine, TokenSearch, type AllFiltersAt } from './filters/FilterModes';
import { ActiveChips, FacetList, KindIcon, Popover, SuggestRows, useFilterModel, useSuggestKeys } from './filters/FilterUi';
import {
  AddHost, Cover, EmptyLibrary, I, NowPlayingOverlay, PlayAll, PrefsPanel, ScanKicker, ScanLine, ScanningLibrary, SongList, Toaster, formatDuration, go, playInOrder, shufflePlay, toast, trackId, useBoot, useData, useEscape,
  useMotionAttr, useSearch, type ArtistGroup, type Track,
} from './kit';
import { DescribeRow, SoundResultsHost, type SoundLook } from '@/understand/ui/SoundResults';
import { PlaylistPageHost, PlaylistsTab, usePlaylistCounts, type PlaylistsLook } from '@/collections/PlaylistsTab';
import { playlistsView } from '@/collections/playlistsView';
import { MENU_EVENT, POPOVER_EVENT, TAB_EVENT, menuSkinClass, type MenuMix, type MenuSkin } from './menuSkin';
import { SmartHiddenNote, SmartSongList, SmartTop, useSmartShown, type SmartLook } from '@/understand/ui/SmartFilters';
import type { PhoneBarCtx, PhoneSlots } from './phone/slots';
import './shells.css';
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
/** `allFilters` (picker round m3r5, "All filters button"): where a button that opens the filter sheet sits in the tokens +
 * sentence shell (FilterModes.tsx `AllFiltersAt`). Absent = no way to the sheet, the app exactly as before. The sheet
 * opens and closes at once (no view transition) and gives focus back to what opened it. */
/** `phone` (picker round m14r1, "easier on phone"): board-only pieces that lay out the phone widths differently
 * (phone/slots.ts). Absent = the app exactly as before. */
export function ProtoA3({ mode, sentence, soundVariant = 'classic', startSound = false, square = false, stageVariant, barAddon, npAddon, startNp = false, npLayer, npTop, rootAddon, soundLook = 'card', cardAddon, startQueue = false, queueFooter, menuSkin, playlists, startTab = 'songs', smart, extraTab, allFilters, phone }: { mode: FilterMode; sentence?: 'paper' | 'shelf'; soundVariant?: SoundVariant; startSound?: boolean; square?: boolean; stageVariant?: StageVariant; barAddon?: BarAddon; npAddon?: ReactNode; startNp?: boolean; npLayer?: ReactNode; npTop?: ReactNode; rootAddon?: ReactNode; soundLook?: SoundLook; cardAddon?: ReactNode; startQueue?: boolean; queueFooter?: (close: () => void) => ReactNode; menuSkin?: MenuSkin | MenuMix; playlists?: PlaylistsLook; startTab?: AnyTab; smart?: SmartLook; extraTab?: ExtraTab; allFilters?: AllFiltersAt; phone?: PhoneSlots }) {
  useBoot();
  const { lib, songs, artists, totalMs } = useData();
  const rankRef = useRankSize();
  const [tab, setTab] = useState<AnyTab>((startTab === 'playlists' && !playlists) || (startTab === 'extra' && !extraTab) ? 'songs' : startTab);
  const baseTabs: { id: AnyTab; label: string }[] = playlists ? TABS : TABS.filter((t) => t.id !== 'playlists');
  const tabs = extraTab ? baseTabs.flatMap((t) => (t.id === (playlists ? 'playlists' : 'artists') ? [t, { id: 'extra' as const, label: extraTab.label }] : [t])) : baseTabs;
  const plCounts = usePlaylistCounts();
  const [artistKey, setArtistKey] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [filters, setFilters] = useState<Filters>(NO_FILTERS);
  const [np, setNp] = useState(startNp);
  const [queue, setQueueRaw] = useState(startQueue);
  const [snd, setSndRaw] = useState(startSound);
  const [menu, setMenu] = useState<{ kind: FacetKind; anchor: HTMLElement } | null>(null);
  const [sheet, setSheet] = useState(false);
  const [palette, setPalette] = useState(false);
  const [searchFocus, setSearchFocus] = useState(false);
  const [sentOpen, setSentOpen] = useState(false);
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
  const base = query.trim() ? res.songs : songs;
  // `smart` (M9 WP6 round m9r4): the measured kinds join the filters; a = phrases in the sentence, b = chips, c = lenses.
  const m = useFilterModel(base, filters, query, smart ? { on: true, phrases: smart === 'a' } : undefined);
  const smartShown = useSmartShown(m, smart);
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
  const openArtist = (name: string) => go(() => (setNp(false), setQueueRaw(false), setSndRaw(false), setTab('artists'), setArtistKey(name.toLowerCase())));
  const pick = (t: AnyTab) => go(() => (setTab(t), t === 'artists' || setArtistKey(null)));
  // R3d note: a pick inside an open menu applies at once. A page cross-fade there lifted the header over the menu,
  // drew the menu twice and blinked its arrow ("content from back spilling over the popover ... glitchy").
  const soft = (u: () => void) => (menu || shelf ? u() : go(u));
  const onToggle = (k: FacetKind, v: string) => soft(() => setFilters((f) => toggle(f, k, v)));
  const clearAll = () => go(() => setFilters(NO_FILTERS));
  const accept = (s: Suggestion) => go(() => (setFilters((f) => toggle(f, s.kind, s.value)), setQuery(''), setTab('songs')));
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
      if (id) go(() => (setNp(false), setQueueRaw(false), setSndRaw(false), setQuery(''), setTab('songs'), setArtistKey(null), setFilters({ ...NO_FILTERS, playlist: [id] })));
    };
    window.addEventListener('jukebox:open-playlist', onPlaylist);
    return () => window.removeEventListener('jukebox:open-playlist', onPlaylist);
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
    return playlistsView.subscribe(() => {
      const v = playlistsView.get();
      if (v.seq === seq) return;
      seq = v.seq;
      // No view transition: the playlist page opens over everything, and a transition would lift the title card (its own
      // transition name) over the opening page (M5-R4 note: "still exists when i open a playlist").
      setNp(false), setQueueRaw(false), setSndRaw(false), setTab('playlists'), setArtistKey(null);
    });
  }, [playlists]);
  useEscape(queue && !np, () => setQueue(false));
  useEscape(snd && !np, () => setSnd(false));
  useEscape(!queue && !snd && !np && !menu && !sheet && !palette && (artist !== null || query !== ''), () => (query ? setQuery('') : go(() => setArtistKey(null))));

  // The List a play button here would start, and whether the music plays a different one (D1-C strip).
  const listLabel = filtersLabel(filters, m.label, query);
  const listOrigin = filtersOrigin(filters, query);
  const differs = useListDiffers(m.shown, listLabel);
  const showArtist = tab === 'artists' && artist;
  const nFilters = activeCount(filters);
  const narrowed = nFilters > 0 || query.trim() !== '';
  const count = tab === 'extra' ? (extraTab?.count ?? 0) : showArtist ? artist.tracks.length : tab === 'artists' ? artists.length : tab === 'playlists' ? plCounts.total : m.shown.length;
  // M14 item 7: while a folder is scanned the kicker says so on every tab but Together (its kicker is the session's
  // state), and a line on the card's rule shows how far it got. The numeral counts up without replaying its fill.
  const scan = lib.scan;
  const scanFolder = scan ? (lib.folders.find((f) => f.id === scan.folderId)?.name ?? 'your folder') : null;
  const rankKey = `${tab}-${artistKey}-${scan ? 'scan' : count}`;
  const kicker: ReactNode = scan && tab !== 'extra'
    ? <ScanKicker />
    : tab === 'extra' && extraTab
    ? extraTab.kicker
    : tab === 'playlists'
    ? `Playlists · ${plCounts.saved} saved · ${plCounts.temporary} temporary`
    : showArtist
    ? `Artist · ${artist.tracks.length} songs · ${formatDuration(artist.tracks.reduce((s, t) => s + t.durationMs, 0))}`
    : tab === 'artists'
      ? 'Artists · A to Z'
      : narrowed
        ? <><span className="ax-scan-long">Showing </span>{m.shown.length} of {lib.tracks.length} songs</>
        : <><span className="ax-scan-long">Library · </span>{lib.tracks.length} songs · {formatLibraryLength(totalMs)}</>;
  // M14 (2026-12-19): phones drop the kicker's first word (ax-scan-long), like the scan kicker, so it stays one line down
  // to 320 px and the card does not change height when a scan ends; "1 hour" / "45 min" instead of "1 hours" / "0 hours".
  const title = tab === 'extra' && extraTab ? extraTab.title : showArtist ? artist.artist : tab === 'artists' ? 'Artists' : tab === 'playlists' ? 'Playlists' : tab === 'settings' ? 'Settings' : query.trim() ? `“${query.trim()}”` : 'All Songs';
  const typing = (v: string) => {
    setQuery(v);
    if (v.trim() && tab !== 'songs') go(() => (setTab('songs'), setArtistKey(null)));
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
        onSentence={sentence ? () => go(() => (setSentOpen((o) => !o), setMenu(null), setShelf(null))) : undefined}
        after={
          allFilters === 'search' || phone?.searchAfter ? (
            <>
              {allFilters === 'search' && <AllFiltersButton at="search" n={nFilters} open={sheet} onOpen={openSheet} />}
              {phone?.searchAfter?.({ nFilters, sentOpen, toggleSentence: () => go(() => (setSentOpen((o) => !o), setMenu(null), setShelf(null))), openSheet, sheetOpen: sheet })}
            </>
          ) : undefined
        }
      />
    ) : mode === 'palette' ? (
      <PaletteButton onOpen={() => setPalette(true)} query={query} onClearQuery={() => setQuery('')} />
    ) : (
      plainSearch
    );

  const back = showArtist && (
    <button type="button" aria-label="Back to artists" onClick={() => go(() => setArtistKey(null))} className="px-ibtn ax-back">
      <I.back size={20} />
    </button>
  );

  const bar = (
    <ArtistBar
      artists={artists}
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
          <PlayAll tracks={smartShown} source={listOrigin === 'search' ? 'search' : 'songs'} label={listLabel} origin={listOrigin} />{/* the strip below carries "these N"; round pills stay Play / Shuffle */}
          <span className="mx-1 h-5 w-px shrink-0 bg-violet-300/30" aria-hidden />
        </>
      }
    />
  );

  const kinds: FacetKind[] = ['duration', 'vibe', 'playlist', ...(m.hasGenres ? (['genre'] as const) : [])];
  const openNp = () => go(() => (setQueueRaw(false), setSndRaw(false), setNp(true)));
  const barCtx: PhoneBarCtx = { onOpen: openNp, onQueue: () => setQueue(!queue), queueOpen: queue, onSound: () => setSnd(!snd), soundOpen: snd, addon: barAddon };

  return (
    <div className={`px-root sa ax ax-hybrid fx fxm-${mode} ${sentence ? `fxs-${sentence}` : ''} ${square ? 'pb-square' : ''}${allFilters ? ` fxa fxa-${allFilters}` : ''}${menuSkinClass(menuSkin)}${phone ? ` ${phone.className}` : ''}`} {...motion}>
      <div className="sa-shell">
        <header className="va-titlecard ax-card">
          {back}
          <p className="va-kicker">{kicker}</p>
          {scan && <ScanLine />}
          <h1 className="va-title ax-title">{title}</h1>
          {mode === 'sentence' && tab === 'songs' && (
            <SentenceLine m={m} filters={filters} preview={query.trim() ? (m.suggestions[0] ?? null) : null} onOpen={(kind, anchor) => setMenu({ kind, anchor })} />
          )}
          {search}
          {cardAddon}
          {sentence && sentOpen && (
            <div className={`fx-spanel is-${sentence}`}>
              <SentenceLine
                id="fx-sentence-panel"
                className="is-panel"
                m={m}
                filters={filters}
                preview={query.trim() ? (m.suggestions[0] ?? null) : null}
                openKind={sentence === 'paper' ? (menu?.kind ?? null) : shelf}
                tail={allFilters === 'sentence' ? <> <AllFiltersButton at="sentence" n={nFilters} open={sheet} onOpen={openSheet} /></> : undefined}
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
            </div>
          )}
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
          {tab !== 'settings' && !(tab === 'extra' && extraTab?.count === undefined) && (allFilters === 'count' && tab === 'songs' ? (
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
            <span key={rankKey} ref={rankRef} className={`va-rank ax-rank ax-rank-d${Math.min(5, String(count).length)}`} aria-hidden>
              {count}
            </span>
          ))}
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
          {!lib.ready ? null : lib.tracks.length === 0 && tab !== 'settings' && tab !== 'extra' ? (
            scan ? <ScanningLibrary name={scanFolder ?? ''} /> : <EmptyLibrary />
          ) : (
            <>
              <section className="sa-pane" hidden={tab !== 'songs'}>
                {smart && <SmartTop look={smart} m={m} filters={filters} onToggle={onToggle} />}
                {bar}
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
                {differs && !scan && <StillPlaying shown={m.shown} label={listLabel} origin={listOrigin} />}
                {smart === 'c' ? (
                  <SmartSongList m={m} tracks={m.shown} filters={filters} onToggle={onToggle} source={query.trim() ? 'search' : 'songs'} label={listLabel} origin={listOrigin} onArtist={openArtist} className="min-h-0 flex-1" empty={narrowed ? 'No songs match these filters. Remove one, or Clear all.' : 'No songs.'} />
                ) : (
                <SongList
                  tracks={m.shown}
                  source={query.trim() ? 'search' : 'songs'}
                  label={listLabel}
                  origin={listOrigin}
                  onArtist={openArtist}
                  className="min-h-0 flex-1"
                  empty={narrowed ? 'No songs match these filters. Remove one, or Clear all.' : 'No songs.'}
                />
                )}
              </section>
              <ArtistDeck artists={artists} hidden={tab !== 'artists' || !!artist} onPick={setArtistKey} />
              {tab === 'artists' && artist && (
                <section className="sa-pane">
                  <PlayAll tracks={artist.tracks} source="artist" label={artist.artist} origin="artist" className="ax-inset py-3" />
                  <SongList tracks={artist.tracks} source="artist" label={artist.artist} origin="artist" className="min-h-0 flex-1" />
                </section>
              )}
              {extraTab && (
                <section className="sa-pane" hidden={tab !== 'extra'}>
                  {extraTab.node}
                </section>
              )}
              {playlists && (
                <section className="sa-pane" hidden={tab !== 'playlists'}>
                  <PlaylistsTab look={playlists} />
                </section>
              )}
              <section className="sa-pane sa-narrow overflow-y-auto" hidden={tab !== 'settings'}>
                <PrefsPanel />
                {/* 2026-12-12: "dont have eq and effects in settings, there's an effects panel" (the bar's Sound button). */}
              </section>
            </>
          )}
        </main>
        <PlayerBar look="glow" onOpen={openNp} onQueue={barCtx.onQueue} queueOpen={queue} onSound={barCtx.onSound} soundOpen={snd} addon={barAddon} phone={phone?.bar && (() => phone.bar!(barCtx))} />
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
      {sheet && <FilterSheet m={m} filters={filters} onToggle={onToggle} onClear={clearAll} onClose={closeSheet} count={m.shown.length} />}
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
      {queue && <QueueCard onClose={() => setQueue(false)} onArtist={openArtist} footer={queueFooter?.(() => setQueue(false))} />}
      {snd && <SoundCard variant={soundVariant} onClose={() => setSnd(false)} />}
      {np && <NowPlayingOverlay onClose={() => go(() => setNp(false))} onQueue={() => go(() => (setNp(false), setQueueRaw(true), announce('queue')))} onArtist={openArtist} stageVariant={stageVariant} addon={npAddon} layer={npLayer} topExtra={npTop} />}
      {rootAddon}
      {playlists && <PlaylistPageHost />}
      <SoundResultsHost look={soundLook} />
      <Toaster />
      <AddHost />
    </div>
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
/**
 * M14 (2026-12-19): the title card's numeral size as `--rank-w` / `--rank-h` on the card, so the Listen together seal
 * can sit beside it (PC) or under it (phones) without ever covering it, whatever its digit count (together.css). Written
 * straight on the element (no re-render); a ResizeObserver follows font loading and count changes (the span remounts
 * per count, so the ref runs again).
 */
function useRankSize() {
  const ro = useRef<ResizeObserver | null>(null);
  const was = useRef<HTMLElement | null>(null);
  return useCallback((el: HTMLElement | null) => {
    ro.current?.disconnect();
    ro.current = null;
    // No numeral (Settings): back to the seal's own place (the CSS fallbacks).
    was.current?.style.removeProperty('--rank-w');
    was.current?.style.removeProperty('--rank-h');
    const card = (was.current = el?.closest<HTMLElement>('.va-titlecard') ?? null);
    if (!el || !card) return;
    const put = () => (card.style.setProperty('--rank-w', `${el.offsetWidth}px`), card.style.setProperty('--rank-h', `${el.offsetHeight}px`));
    put();
    if (typeof ResizeObserver === 'undefined') return;
    ro.current = new ResizeObserver(put);
    ro.current.observe(el);
  }, []);
}

function useListDiffers(shown: readonly Track[], label: string): boolean {
  const q = useQueue();
  return useMemo(() => q.current !== null && !isSameList(q, shown.map(trackId), label), [q, shown, label]);
}

/**
 * D1-C (filters never change what plays): one line above the song list while the music plays a different
 * List. "Update the mix" (keeps the playing song and what was heard) shows only when the playing List came from this
 * screen's filters or a playlist. Phones fold the buttons into one "Play these N" menu (spec R1).
 */
function StillPlaying({ shown, label, origin }: { shown: readonly Track[]; label: string; origin: ListOrigin }) {
  const q = useQueue();
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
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
      <div className="fx-still" role="status">
        <p>
          No songs match these filters · still playing <b>{q.label}</b>
        </p>
      </div>
    );
  const actions: { id: string; label: string; run: () => void; gold?: boolean }[] = [
    { id: 'play', label: `Play these ${n}`, run: () => playInOrder(shown, source, o), gold: true },
    { id: 'shuffle', label: `Shuffle these ${n}`, run: () => shufflePlay(shown, source, o) },
    ...(canUpdate ? [{ id: 'update', label: 'Update the mix', run: update }] : []),
  ];
  return (
    <div className="fx-still" role="status">
      <p>
        {q.ended ? 'Last played' : 'Still playing'} <b>{q.label}</b>
      </p>
      <div className="fx-still-btns">
        {actions.map((a) => (
          <button key={a.id} type="button" onClick={a.run} className={`px-pill ${a.gold ? 'is-gold' : ''}`} title={a.id === 'update' ? 'Keep the playing song and what you heard; songs here join, songs not here leave' : undefined}>
            {a.label}
          </button>
        ))}
      </div>
      <div className="fx-still-more" ref={wrap}>
        <button type="button" className="px-pill is-gold" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
          Play these {n} <I.chevronDown size={14} />
        </button>
        {open && (
          <div role="menu" aria-label="Play these songs" className="px-menu">
            {actions.map((a) => (
              <button key={a.id} type="button" role="menuitem" className="px-menu-item" onClick={() => (setOpen(false), a.run())}>
                {a.id === 'play' ? 'Play' : a.id === 'shuffle' ? 'Shuffle' : a.label}
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
