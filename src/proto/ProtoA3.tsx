import { useEffect, useMemo, useRef, useState } from 'react';
import { FACET_LABEL, NO_FILTERS, activeCount, filtersLabel, filtersOrigin, toggle, type FacetKind, type Filters, type Suggestion } from '@/library/filters';
import { player, useQueue } from '@/player/player';
import { isSameList, type ListOrigin } from '@/player/queue';
import { PlayerBar, QueueCard } from './bar';
import { SoundCard, SoundPanel, type SoundVariant } from './SoundPanel';
import type { StageVariant } from '@/stage/variants';
import { ArtistBar } from './filters/ArtistBar';
import { FilterPalette, FilterSheet, PaletteButton, SentenceLine, TokenSearch } from './filters/FilterModes';
import { ActiveChips, FacetList, KindIcon, Popover, SuggestRows, useFilterModel, useSuggestKeys } from './filters/FilterUi';
import {
  AddHost, Cover, EmptyLibrary, I, NowPlayingOverlay, PlayAll, PrefsPanel, SongList, Toaster, formatDuration, go, playInOrder, shufflePlay, toast, trackId, useBoot, useData, useEscape,
  useMotionAttr, useSearch, type Track,
} from './kit';
import './shells.css';
import './filters/filters.css';

/**
 * M3 R3c: the A x E shell Deepak picked in R3b (m3r3b-c/-d: title card + artist bar; d's aura bar colour + c's ribbon =
 * the `glow` bar), with his R3b notes on c (2026-12-11):
 *  - the artist bar scrolls sideways under the mouse wheel and by dragging; clicks still work (ArtistBar.tsx)
 *  - the artist bar is a multi-select filter for the song list (it no longer opens the artist page)
 *  - a general filter system as chips: length, artists, playlists, vibe, genre (src/library/filters.ts)
 *  - search suggests a filter when the text matches an artist, genre, playlist, vibe or length
 *  - "Prototype multiple ways to do it", then "try 5 variations": five `mode`s, same engine:
 *      rail     - a chip rail of filter menus under the artist bar; suggestions drop down under the search
 *      tokens   - filters live inside the search box as tokens; Tab accepts an inline ghost suggestion
 *      sheet    - one Filters button opens a sheet of every filter (length bars, vibe tiles); a suggestion card tops the list
 *      sentence - the title card reads as a sentence you edit ("Chill songs by Rihanna, under 3 min, from Liked")
 *      palette  - a command palette (Ctrl K) mixing filters, songs and artists in one list
 * Search now narrows the Songs list in place (filters apply to search results too); the numeral counts what is shown.
 */
export type FilterMode = 'rail' | 'tokens' | 'sheet' | 'sentence' | 'palette';
type Tab = 'songs' | 'artists' | 'settings';
const TABS: { id: Tab; label: string }[] = [
  { id: 'songs', label: 'Songs' },
  { id: 'artists', label: 'Artists' },
  { id: 'settings', label: 'Settings' },
];

/**
 * `sentence` (R3d, Deepak's R3c picks b + d): Tokens in search, and "+ Filter" unfolds the Sentence under the search
 * inside the title card. Both edit the same filters, so tokens, sentence and artist bar stay in sync both ways.
 * 'paper' = each phrase opens a paper menu right under it; 'shelf' = the phrase's options open as a shelf in the card.
 */
/** `square` + `stageVariant`: the real app (R4) passes the picked square cards and the R3u2-b stage; prototypes keep their old look. */
export function ProtoA3({ mode, sentence, soundVariant = 'classic', startSound = false, square = false, stageVariant }: { mode: FilterMode; sentence?: 'paper' | 'shelf'; soundVariant?: SoundVariant; startSound?: boolean; square?: boolean; stageVariant?: StageVariant }) {
  useBoot();
  const { lib, songs, artists, hours } = useData();
  const [tab, setTab] = useState<Tab>('songs');
  const [artistKey, setArtistKey] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [filters, setFilters] = useState<Filters>(NO_FILTERS);
  const [np, setNp] = useState(false);
  const [queue, setQueueRaw] = useState(false);
  const [snd, setSndRaw] = useState(startSound);
  const [menu, setMenu] = useState<{ kind: FacetKind; anchor: HTMLElement } | null>(null);
  const [sheet, setSheet] = useState(false);
  const [palette, setPalette] = useState(false);
  const [searchFocus, setSearchFocus] = useState(false);
  const [sentOpen, setSentOpen] = useState(false);
  const [shelf, setShelf] = useState<FacetKind | null>(null);
  const searchRef = useRef<HTMLLabelElement>(null);
  const res = useSearch(query);
  const base = query.trim() ? res.songs : songs;
  const m = useFilterModel(base, filters, query);
  const artist = useMemo(() => artists.find((a) => a.key === artistKey) ?? null, [artists, artistKey]);
  const setSnd = (v: boolean) => go(() => (setQueueRaw(false), setSndRaw(v)));
  const setQueue = (v: boolean) => go(() => (setSndRaw(false), setQueueRaw(v)));
  const openArtist = (name: string) => go(() => (setNp(false), setQueueRaw(false), setSndRaw(false), setTab('artists'), setArtistKey(name.toLowerCase())));
  const pick = (t: Tab) => go(() => (setTab(t), t === 'artists' || setArtistKey(null)));
  // R3d note: a pick inside an open menu applies at once. A page cross-fade there lifted the header over the menu,
  // drew the menu twice and blinked its arrow ("content from back spilling over the popover ... glitchy").
  const soft = (u: () => void) => (menu || shelf ? u() : go(u));
  const onToggle = (k: FacetKind, v: string) => soft(() => setFilters((f) => toggle(f, k, v)));
  const clearAll = () => go(() => setFilters(NO_FILTERS));
  const accept = (s: Suggestion) => go(() => (setFilters((f) => toggle(f, s.kind, s.value)), setQuery(''), setTab('songs')));
  const motion = useMotionAttr();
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
  const count = showArtist ? artist.tracks.length : tab === 'artists' ? artists.length : m.shown.length;
  const kicker = showArtist
    ? `Artist · ${artist.tracks.length} songs · ${formatDuration(artist.tracks.reduce((s, t) => s + t.durationMs, 0))}`
    : tab === 'artists'
      ? 'Artists · A to Z'
      : narrowed
        ? `Showing ${m.shown.length} of ${lib.tracks.length} songs`
        : `Library · ${lib.tracks.length} songs · ${hours} hours`;
  const title = showArtist ? artist.artist : tab === 'artists' ? 'Artists' : tab === 'settings' ? 'Settings' : query.trim() ? `“${query.trim()}”` : 'All Songs';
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
          <PlayAll tracks={m.shown} source={listOrigin === 'search' ? 'search' : 'songs'} label={listLabel} origin={listOrigin} />{/* the strip below carries "these N"; round pills stay Play / Shuffle */}
          <span className="mx-1 h-5 w-px shrink-0 bg-violet-300/30" aria-hidden />
        </>
      }
    />
  );

  const kinds: FacetKind[] = ['duration', 'vibe', 'playlist', ...(m.hasGenres ? (['genre'] as const) : [])];

  return (
    <div className={`px-root sa ax ax-hybrid fx fxm-${mode} ${sentence ? `fxs-${sentence}` : ''} ${square ? 'pb-square' : ''}`} {...motion}>
      <div className="sa-shell">
        <header className="va-titlecard ax-card">
          {back}
          <p className="va-kicker">{kicker}</p>
          <h1 className="va-title ax-title">{title}</h1>
          {mode === 'sentence' && tab === 'songs' && (
            <SentenceLine m={m} filters={filters} preview={query.trim() ? (m.suggestions[0] ?? null) : null} onOpen={(kind, anchor) => setMenu({ kind, anchor })} />
          )}
          {search}
          {sentence && sentOpen && (
            <div className={`fx-spanel is-${sentence}`}>
              <SentenceLine
                id="fx-sentence-panel"
                className="is-panel"
                m={m}
                filters={filters}
                preview={query.trim() ? (m.suggestions[0] ?? null) : null}
                openKind={sentence === 'paper' ? (menu?.kind ?? null) : shelf}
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
          {tab !== 'settings' && (
            <span key={`${tab}-${artistKey}-${count}`} className="va-rank ax-rank" aria-hidden>
              {count}
            </span>
          )}
        </header>

        <nav className="va-tabs sa-tabs" aria-label="Sections">
          {TABS.map((t) => (
            <button key={t.id} type="button" className="va-tab" aria-current={tab === t.id} onClick={() => pick(t.id)}>
              {t.label}
            </button>
          ))}
        </nav>

        <main className="sa-main">
          {!lib.ready ? null : lib.tracks.length === 0 && tab !== 'settings' ? (
            <EmptyLibrary />
          ) : (
            <>
              <section className="sa-pane" hidden={tab !== 'songs'}>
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
                {differs && <StillPlaying shown={m.shown} label={listLabel} origin={listOrigin} />}
                <SongList
                  tracks={m.shown}
                  source={query.trim() ? 'search' : 'songs'}
                  label={listLabel}
                  origin={listOrigin}
                  onArtist={openArtist}
                  className="min-h-0 flex-1"
                  empty={narrowed ? 'No songs match these filters. Remove one, or Clear all.' : 'No songs.'}
                />
              </section>
              <section className="sa-pane" hidden={tab !== 'artists' || !!artist}>
                <div className="h-full overflow-y-auto">
                  <div className="va-deck sa-deck">
                    {artists.map((a, i) => (
                      <button key={a.key} type="button" className="va-card text-left" style={{ ['--i' as string]: Math.min(i, 12) }} onClick={() => go(() => setArtistKey(a.key))}>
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
              {tab === 'artists' && artist && (
                <section className="sa-pane">
                  <PlayAll tracks={artist.tracks} source="artist" label={artist.artist} origin="artist" className="ax-inset py-3" />
                  <SongList tracks={artist.tracks} source="artist" label={artist.artist} origin="artist" className="min-h-0 flex-1" />
                </section>
              )}
              <section className="sa-pane sa-narrow overflow-y-auto" hidden={tab !== 'settings'}>
                <PrefsPanel />
                <h2 className="ax-sound-h">Sound · equalizer and effects</h2>
                <SoundPanel />
              </section>
            </>
          )}
        </main>
        <PlayerBar look="glow" onOpen={() => go(() => (setQueueRaw(false), setSndRaw(false), setNp(true)))} onQueue={() => setQueue(!queue)} queueOpen={queue} onSound={() => setSnd(!snd)} soundOpen={snd} />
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
        </Popover>
      )}
      {sheet && <FilterSheet m={m} filters={filters} onToggle={onToggle} onClear={clearAll} onClose={() => setSheet(false)} count={m.shown.length} />}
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
      {queue && <QueueCard onClose={() => setQueue(false)} onArtist={openArtist} />}
      {snd && <SoundCard variant={soundVariant} onClose={() => setSnd(false)} />}
      {np && <NowPlayingOverlay onClose={() => go(() => setNp(false))} onQueue={() => go(() => (setNp(false), setQueueRaw(true)))} onArtist={openArtist} stageVariant={stageVariant} />}
      <Toaster />
      <AddHost />
    </div>
  );
}

/** True while something is loaded and the List it plays is not the one this screen shows (by name or by songs). */
function useListDiffers(shown: readonly Track[], label: string): boolean {
  const q = useQueue();
  return useMemo(() => q.current !== null && !isSameList(q, shown.map(trackId), label), [q, shown, label]);
}

/**
 * D1-C (Deepak: filters never change what plays): one line above the song list while the music plays a different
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
