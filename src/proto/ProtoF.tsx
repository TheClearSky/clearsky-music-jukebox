import { useMemo, useRef, useState } from 'react';
import { useTrack } from '@/player/player';
import { reducedMotion } from '@/prefs/prefs';
import {
  AddHost, NpCoverSrc, Cover, EmptyLibrary, I, NowPlayingOverlay, PlayAll, PrefsPanel, QueuePanel, Seek, SongList, Toaster, Transport, Volume, azLetter, formatDuration, go, useBoot, useData, useEscape, useMotionAttr, useSearch, type ArtistGroup,
} from './kit';
import './shells.css';

/**
 * F · Artist Index. A browser built around artists: an A-Z column (with a letter rail on PC) on the left, and the
 * chosen artist as a paper TITLE CARD (name in Shippori, the song count as the big outlined numeral) over their
 * songs. "All songs" is the first entry. Queue and Settings share one side drawer from the player.
 * Phone: opens on All songs; the index is one tap back (the card's back arrow); an artist pushes in.
 * Clicks: an artist 1 (PC) / 2 (phone), all songs 0, search 0-1, queue 1, settings 1, now playing 1, play next 2.
 */
const ALL = '\u0000all';
const RESULTS = '\u0000results';

export function ProtoF() {
  useBoot();
  const { lib, songs, artistsAZ, artists, hours } = useData();
  const [sel, setSel] = useState<string>(ALL);
  const [phoneDetail, setPhoneDetail] = useState(true);
  const [query, setQuery] = useState('');
  const [drawer, setDrawerRaw] = useState<null | 'queue' | 'settings'>(null);
  const [np, setNp] = useState(false);
  const res = useSearch(query);
  const motion = useMotionAttr();
  const root = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const narrow = () => (root.current?.offsetWidth ?? 1000) < 768;
  // On a phone the push is a CSS slide; on PC the detail cross-fades through a view transition.
  const nav = (fn: () => void) => (narrow() ? fn() : go(fn));
  const setDrawer = (d: null | 'queue' | 'settings') => go(() => setDrawerRaw(d));

  const searching = query.trim() !== '';
  const shownArtists = searching ? res.artists : artistsAZ;
  const artist = sel === ALL || sel === RESULTS ? null : (artists.find((a) => a.key === sel) ?? null);
  const showResults = sel === RESULTS && searching;
  const pickArtist = (key: string) => nav(() => (setSel(key), setPhoneDetail(true)));
  const openArtist = (name: string) => nav(() => (setNp(false), setDrawerRaw(null), setQuery(''), setSel(name.toLowerCase()), setPhoneDetail(true)));
  useEscape(drawer !== null && !np, () => setDrawer(null));
  useEscape(drawer === null && !np && (searching || (phoneDetail && narrow())), () => (searching ? (setQuery(''), setSel(ALL)) : setPhoneDetail(false)));

  const letters = useMemo(() => {
    const m = new Map<string, string>();
    for (const a of artistsAZ) {
      const L = azLetter(a.artist);
      if (!m.has(L)) m.set(L, a.key);
    }
    return m;
  }, [artistsAZ]);
  const jump = (key: string) => listRef.current?.querySelector(`[data-key="${CSS.escape(key)}"]`)?.scrollIntoView({ block: 'start', behavior: reducedMotion() ? 'auto' : 'smooth' });

  const detailTracks = showResults ? res.songs : artist ? artist.tracks : songs;
  const title = showResults ? 'Results' : artist ? artist.artist : 'All Songs';
  const source = showResults ? 'search' : artist ? 'artist' : 'songs';

  return (
    <div ref={root} className={`px-root sf ${phoneDetail ? 'show-detail' : ''}`} {...motion}>
      <div className="flex h-full flex-col">
        <div className="sf-cols">
          <aside className="sf-index" aria-label="Artists">
            <label className="sc-search m-3">
              <I.search size={16} />
              <input
                type="search"
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  // PC: results show on the right at once. Phone: the index lists them; "Songs matching" pushes in.
                  if (e.target.value.trim() && !narrow()) setSel(RESULTS);
                  if (!e.target.value.trim() && sel === RESULTS) setSel(ALL);
                }}
                placeholder="Search"
                aria-label="Search songs and artists"
              />
            </label>
            <div className="relative min-h-0 flex-1">
              <ul ref={listRef} className="sf-list">
                <li>
                  {searching ? (
                    <button type="button" onClick={() => pickArtist(RESULTS)} aria-current={sel === RESULTS} className="sf-a">
                      <span className="sf-all" aria-hidden>
                        <I.search size={17} />
                      </span>
                      <span className="min-w-0 flex-1 truncate">Songs matching “{res.q}”</span>
                      <span className="sf-n">{res.songs.length}</span>
                    </button>
                  ) : (
                    <button type="button" onClick={() => pickArtist(ALL)} aria-current={sel === ALL} className="sf-a">
                      <span className="sf-all" aria-hidden>
                        <I.songs size={18} />
                      </span>
                      <span className="min-w-0 flex-1 truncate">All songs</span>
                      <span className="sf-n">{songs.length}</span>
                    </button>
                  )}
                </li>
                {shownArtists.map((a: ArtistGroup) => (
                  <li key={a.key} data-key={a.key}>
                    <button type="button" onClick={() => pickArtist(a.key)} aria-current={sel === a.key} className="sf-a">
                      <Cover coverId={a.coverId} size={36} label={a.artist} className="rounded-full" />
                      <span className="min-w-0 flex-1 truncate">{a.artist}</span>
                      <span className="sf-n">{a.tracks.length}</span>
                    </button>
                  </li>
                ))}
                {searching && shownArtists.length === 0 && <li className="px-4 py-2 text-xs text-lilac">No artist matches.</li>}
              </ul>
              {!searching && (
                <nav className="sf-rail" aria-label="Jump to letter">
                  {[...letters.entries()].map(([L, key]) => (
                    <button key={L} type="button" onClick={() => jump(key)} aria-label={`Artists starting with ${L}`}>
                      {L}
                    </button>
                  ))}
                </nav>
              )}
            </div>
          </aside>

          <section className="sf-detail" aria-label={title}>
            {!lib.ready ? null : lib.tracks.length === 0 ? (
              <EmptyLibrary />
            ) : (
              <div className="flex h-full flex-col">
                <header className="va-titlecard sf-card">
                  <button type="button" aria-label="Back to artists" onClick={() => setPhoneDetail(false)} className="px-ibtn sf-back">
                    <I.back size={20} />
                  </button>
                  <p className="va-kicker">{showResults ? `Search · “${res.q}”` : artist ? `Artist · ${formatDuration(artist.tracks.reduce((s, t) => s + t.durationMs, 0))}` : `Library · ${hours} hours`}</p>
                  <h1 className="va-title sf-title">{title}</h1>
                  <span className="va-rank" aria-hidden>{detailTracks.length}</span>
                </header>
                <PlayAll tracks={detailTracks} source={source} className="sf-inset pb-2" />
                <SongList key={sel + (showResults ? res.q : '')} tracks={detailTracks} source={source} onArtist={openArtist} className="min-h-0 flex-1" empty={`Nothing matches “${res.q}”.`} />
              </div>
            )}
          </section>
        </div>
        <BarF onOpen={() => go(() => setNp(true))} onDrawer={setDrawer} />
      </div>
      {drawer && (
        <div className="sc-scrim" onClick={() => setDrawer(null)} role="presentation">
          <aside className="sc-settings" role="dialog" aria-label={drawer === 'queue' ? 'Queue' : 'Settings'} onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between px-4 pt-4">
              <div className="px-seg">
                <button type="button" aria-pressed={drawer === 'queue'} onClick={() => setDrawerRaw('queue')}>Queue</button>
                <button type="button" aria-pressed={drawer === 'settings'} onClick={() => setDrawerRaw('settings')}>Settings</button>
              </div>
              <button type="button" aria-label="Close" onClick={() => setDrawer(null)} className="px-ibtn">
                <I.close size={20} />
              </button>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto">{drawer === 'queue' ? <QueuePanel onArtist={openArtist} /> : <PrefsPanel />}</div>
          </aside>
        </div>
      )}
      {np && <NowPlayingOverlay onClose={() => go(() => setNp(false))} onQueue={() => go(() => (setNp(false), setDrawerRaw('queue')))} onArtist={openArtist} />}
      <Toaster />
      <AddHost />
    </div>
  );
}

function BarF({ onOpen, onDrawer }: { onOpen: () => void; onDrawer: (d: 'queue' | 'settings') => void }) {
  const t = useTrack();
  return (
    <div className="sf-bar px-bar" role="region" aria-label="Player">
      {t ? (
        <button type="button" onClick={onOpen} className="flex min-w-0 flex-1 items-center gap-3 text-left @3xl:max-w-80" aria-label="Open now playing">
          <NpCoverSrc>
            <Cover coverId={t.coverId} size={44} label={t.title} className="ring-1 ring-gold-500/50" />
          </NpCoverSrc>
          <span className="min-w-0">
            <span className="block truncate text-sm text-paper">{t.title}</span>
            <span className="block truncate text-xs text-lilac">{t.artist}</span>
          </span>
        </button>
      ) : (
        <span className="flex-1 text-xs text-lilac">Nothing playing</span>
      )}
      {t && (
        <div className="hidden flex-1 flex-col items-center @3xl:flex">
          <Transport size={40} />
          <Seek className="w-full max-w-xl" />
        </div>
      )}
      {t && <Transport size={40} minimal className="@3xl:hidden" />}
      <Volume className="hidden @5xl:block" />
      <button type="button" aria-label="Queue" onClick={() => onDrawer('queue')} className="sf-bar-btn">
        <I.queue size={20} />
        <span>Queue</span>
      </button>
      <button type="button" aria-label="Settings" onClick={() => onDrawer('settings')} className="sf-bar-btn">
        <I.gear size={20} />
        <span>Settings</span>
      </button>
    </div>
  );
}
