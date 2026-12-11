import { useMemo, useState } from 'react';
import { useTrack } from '@/player/player';
import {
  AddHost, NpCoverSrc, Cover, EmptyLibrary, I, NowPlayingOverlay, PlayAll, PrefsPanel, QueuePanel, Seek, SongList, Toaster, Transport, Volume, formatDuration, go, useBoot, useData, useEscape, useMotionAttr, useSearch,
} from './kit';
import './shells.css';

/**
 * A · Deck Tabs. The Title Card Deck pick as the whole app: a paper title card with the search inside it, four
 * red-swash tabs (Songs, Artists, Queue, Settings; a temporary Results tab while searching), artists dealt as cream
 * cards, the Today row for songs. Every pane stays mounted, so a tab keeps its scroll. An open artist takes over
 * the title card (no second banner). Phone: the tabs sit at the bottom, in thumb reach.
 * Clicks from home: every tab 1, an artist's songs 2, now playing 1 (the bar's cover), play next 2 (⋯, Play next).
 */
type Tab = 'songs' | 'artists' | 'queue' | 'settings' | 'results';
const TABS: { id: Exclude<Tab, 'results'>; label: string }[] = [
  { id: 'songs', label: 'Songs' },
  { id: 'artists', label: 'Artists' },
  { id: 'queue', label: 'Queue' },
  { id: 'settings', label: 'Settings' },
];

export function ProtoA() {
  useBoot();
  const { lib, songs, artists, hours } = useData();
  const [tab, setTab] = useState<Tab>('songs');
  const [artistKey, setArtistKey] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [np, setNp] = useState(false);
  const res = useSearch(query);
  const artist = useMemo(() => artists.find((a) => a.key === artistKey) ?? null, [artists, artistKey]);
  const openArtist = (name: string) => go(() => (setNp(false), setTab('artists'), setArtistKey(name.toLowerCase())));
  const pick = (t: Tab) => go(() => (setTab(t), t === 'artists' || setArtistKey(null)));
  const motion = useMotionAttr();
  useEscape(!np && (artist !== null || query !== ''), () => (query ? (setQuery(''), setTab('songs')) : go(() => setArtistKey(null))));
  const showArtist = tab === 'artists' && artist;

  return (
    <div className="px-root sa" {...motion}>
      <div className="sa-shell">
        <header className="sa-card">
          {showArtist && (
            <button type="button" aria-label="Back to artists" onClick={() => go(() => setArtistKey(null))} className="px-ibtn sa-back">
              <I.back size={20} />
            </button>
          )}
          <div className="min-w-0">
            <p className="va-kicker">{showArtist ? `Artist · ${artist.tracks.length} songs · ${formatDuration(artist.tracks.reduce((s, t) => s + t.durationMs, 0))}` : `Library · ${lib.tracks.length} songs · ${hours} hours`}</p>
            <h1 className="sa-title">{showArtist ? artist.artist : 'Your Music'}</h1>
          </div>
          <label className="sa-search">
            <I.search size={18} />
            <input
              type="search"
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                if (e.target.value.trim()) setTab('results');
                else if (tab === 'results') setTab('songs');
              }}
              placeholder="Search songs and artists"
              aria-label="Search songs and artists"
            />
          </label>
        </header>

        <nav className="va-tabs sa-tabs" aria-label="Sections">
          {TABS.map((t) => (
            <button key={t.id} type="button" className="va-tab" aria-current={tab === t.id} onClick={() => pick(t.id)}>
              {t.label}
            </button>
          ))}
          {res.q && (
            <button type="button" className="va-tab sa-results-tab" aria-current={tab === 'results'} onClick={() => setTab('results')}>
              Results {res.songs.length + res.artists.length}
            </button>
          )}
        </nav>

        <main className="sa-main">
          {!lib.ready ? null : lib.tracks.length === 0 && tab !== 'settings' ? (
            <EmptyLibrary />
          ) : (
            <>
              <section className="sa-pane" hidden={tab !== 'songs'}>
                <PlayAll tracks={songs} source="songs" className="sa-inset py-3" />
                <SongList tracks={songs} source="songs" onArtist={openArtist} className="min-h-0 flex-1" />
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
                  <PlayAll tracks={artist.tracks} source="artist" className="sa-inset py-3" />
                  <SongList tracks={artist.tracks} source="artist" className="min-h-0 flex-1" />
                </section>
              )}
              <section className="sa-pane sa-narrow" hidden={tab !== 'queue'}>
                <QueuePanel onArtist={openArtist} />
              </section>
              <section className="sa-pane sa-narrow overflow-y-auto" hidden={tab !== 'settings'}>
                <PrefsPanel />
              </section>
              {tab === 'results' && (
                <section className="sa-pane">
                  {res.artists.length > 0 && (
                    <div className="sa-chips sa-inset">
                      {res.artists.map((a) => (
                        <button key={a.key} type="button" onClick={() => openArtist(a.artist)} className="sa-chip">
                          <Cover coverId={a.coverId} size={28} label={a.artist} className="rounded-full" />
                          {a.artist}
                        </button>
                      ))}
                    </div>
                  )}
                  <SongList tracks={res.songs} source="search" onArtist={openArtist} className="min-h-0 flex-1" empty={`Nothing matches “${res.q}”. Esc clears the search.`} />
                </section>
              )}
            </>
          )}
        </main>
        <BarA onOpen={() => go(() => setNp(true))} />
      </div>
      {np && <NowPlayingOverlay onClose={() => go(() => setNp(false))} onQueue={() => go(() => (setNp(false), setTab('queue')))} onArtist={openArtist} />}
      <Toaster />
      <AddHost />
    </div>
  );
}

function BarA({ onOpen }: { onOpen: () => void }) {
  const t = useTrack();
  if (!t) return null;
  return (
    <div className="sa-bar px-bar" role="region" aria-label="Player">
      <Seek times={false} className="sa-bar-seek" />
      <div className="flex items-center gap-3">
        <button type="button" onClick={onOpen} className="flex min-w-0 flex-1 items-center gap-3 text-left @3xl:max-w-80" aria-label="Open now playing">
          <NpCoverSrc>
            <Cover coverId={t.coverId} size={44} label={t.title} className="ring-1 ring-gold-500/50" />
          </NpCoverSrc>
          <span className="min-w-0">
            <span className="block truncate text-sm text-paper">{t.title}</span>
            <span className="block truncate text-xs text-lilac">{t.artist}</span>
          </span>
        </button>
        <Transport size={42} minimal className="@3xl:hidden" />
        <Transport size={42} className="hidden flex-1 justify-center @3xl:flex" />
        <Volume className="hidden @3xl:block" />
      </div>
    </div>
  );
}
