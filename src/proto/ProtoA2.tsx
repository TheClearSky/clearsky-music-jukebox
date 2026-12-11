import { useMemo, useState } from 'react';
import { PlayerBar, QueueCard, type BarLook } from './bar';
import { SoundCard, SoundPanel, type SoundVariant } from './SoundPanel';
import {
  AddHost, Cover, EmptyLibrary, I, NowPlayingOverlay, PlayAll, PrefsPanel, SongList, Toaster, formatDuration, go, useBoot, useData, useEscape, useMotionAttr, useSearch,
} from './kit';
import './shells.css';

/**
 * M3 R3b: Deck Tabs refined, from Deepak's R3 notes (2026-12-10):
 *  - A stays the base ("overall best, flows are best"); its Artists page is unchanged ("Artists page looks good").
 *  - The song list takes E's spacing: full width, rows aligned with the title card ("spacing of music list is kinda weird").
 *  - No Queue tab ("i dont like having queue as a separate tab"): E's fan of the next covers sits in the player bar and
 *    opens the queue as a card rising out of it ("adopt the queue idea into a too").
 *  - The player bar takes its colour from the playing cover (three looks, see bar.tsx), always readable.
 * `hybrid` = the A x E version: E's title card (song count as the big outlined numeral) with A's search inside it, and
 * E's artist chip bar over the songs ("i also like the header and artist bar, but id like to have the search from A").
 * Clicks from home: Songs/Artists/Settings 1, queue 1 (the fan), an artist's songs 2 (1 from a chip in the hybrid),
 * search 0, now playing 1, play next 2.
 */
type Tab = 'songs' | 'artists' | 'settings' | 'results';
const TABS: { id: Exclude<Tab, 'results'>; label: string }[] = [
  { id: 'songs', label: 'Songs' },
  { id: 'artists', label: 'Artists' },
  { id: 'settings', label: 'Settings' },
];

/** `square`: R3w, Deepak: the cards (Sound, Queue) "too rounded compared to rest of the design" -> square-ish like the paper title card. */
export function ProtoA2({ hybrid = false, look, soundVariant = 'classic', startSound = false, square = false }: { hybrid?: boolean; look: BarLook; soundVariant?: SoundVariant; startSound?: boolean; square?: boolean }) {
  useBoot();
  const { lib, songs, artists, hours } = useData();
  const [tab, setTab] = useState<Tab>('songs');
  const [artistKey, setArtistKey] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [np, setNp] = useState(false);
  const [queue, setQueueRaw] = useState(false);
  const [snd, setSndRaw] = useState(startSound);
  const setSnd = (v: boolean) => go(() => (setQueueRaw(false), setSndRaw(v)));
  const res = useSearch(query);
  const artist = useMemo(() => artists.find((a) => a.key === artistKey) ?? null, [artists, artistKey]);
  const setQueue = (v: boolean) => go(() => (setSndRaw(false), setQueueRaw(v)));
  const openArtist = (name: string) => go(() => (setNp(false), setQueueRaw(false), setSndRaw(false), setQuery(''), setTab('artists'), setArtistKey(name.toLowerCase())));
  const pick = (t: Tab) => go(() => (setTab(t), t === 'artists' || setArtistKey(null)));
  const motion = useMotionAttr();
  useEscape(queue && !np, () => setQueue(false));
  useEscape(snd && !np, () => setSnd(false));
  useEscape(!queue && !snd && !np && (artist !== null || query !== ''), () => (query ? (setQuery(''), setTab('songs')) : go(() => setArtistKey(null))));
  const showArtist = tab === 'artists' && artist;
  const count = showArtist ? artist.tracks.length : tab === 'results' ? res.songs.length : tab === 'artists' ? artists.length : songs.length;

  const search = (
    <label className={`sa-search ${hybrid ? 'ax-search' : ''}`}>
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
  );
  const back = showArtist && (
    <button type="button" aria-label="Back to artists" onClick={() => go(() => setArtistKey(null))} className={`px-ibtn ${hybrid ? 'ax-back' : 'sa-back'}`}>
      <I.back size={20} />
    </button>
  );
  const kicker = showArtist
    ? `Artist · ${artist.tracks.length} songs · ${formatDuration(artist.tracks.reduce((s, t) => s + t.durationMs, 0))}`
    : tab === 'results'
      ? `Search · “${res.q}”`
      : tab === 'artists'
        ? `Artists · A to Z`
        : `Library · ${lib.tracks.length} songs · ${hours} hours`;
  const title = showArtist ? artist.artist : tab === 'results' ? 'Results' : tab === 'artists' ? 'Artists' : hybrid ? 'All Songs' : 'Your Music';

  return (
    <div className={`px-root sa ax ${hybrid ? 'ax-hybrid' : ''} ${square ? 'pb-square' : ''}`} {...motion}>
      <div className="sa-shell">
        {hybrid ? (
          <header className="va-titlecard ax-card">
            {back}
            <p className="va-kicker">{kicker}</p>
            <h1 className="va-title ax-title">{title}</h1>
            {search}
            {tab !== 'settings' && (
              <span key={`${tab}-${artistKey}`} className="va-rank ax-rank" aria-hidden>
                {count}
              </span>
            )}
          </header>
        ) : (
          <header className="sa-card">
            {back}
            <div className="min-w-0">
              <p className="va-kicker">{showArtist ? kicker : `Library · ${lib.tracks.length} songs · ${hours} hours`}</p>
              <h1 className="sa-title">{showArtist ? artist.artist : 'Your Music'}</h1>
            </div>
            {search}
          </header>
        )}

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
                {hybrid ? (
                  <div className="sa-chips ax-chips">
                    <PlayAll tracks={songs} source="songs" />
                    <span className="mx-1 h-5 w-px shrink-0 bg-violet-300/30" aria-hidden />
                    {artists.slice(0, 24).map((a) => (
                      <button key={a.key} type="button" onClick={() => openArtist(a.artist)} className="sa-chip">
                        <Cover coverId={a.coverId} size={24} label={a.artist} className="rounded-full" />
                        {a.artist}
                      </button>
                    ))}
                  </div>
                ) : (
                  <PlayAll tracks={songs} source="songs" className="ax-inset py-3" />
                )}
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
                  <PlayAll tracks={artist.tracks} source="artist" className="ax-inset py-3" />
                  <SongList tracks={artist.tracks} source="artist" className="min-h-0 flex-1" />
                </section>
              )}
              <section className="sa-pane sa-narrow overflow-y-auto" hidden={tab !== 'settings'}>
                <PrefsPanel />
                <h2 className="ax-sound-h">Sound · equalizer and effects</h2>
                <SoundPanel />
              </section>
              {tab === 'results' && (
                <section className="sa-pane">
                  {res.artists.length > 0 && (
                    <div className="sa-chips ax-chips">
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
        <PlayerBar look={look} onOpen={() => go(() => (setQueueRaw(false), setSndRaw(false), setNp(true)))} onQueue={() => setQueue(!queue)} queueOpen={queue} onSound={() => setSnd(!snd)} soundOpen={snd} />
      </div>
      {queue && <QueueCard onClose={() => setQueue(false)} onArtist={openArtist} />}
      {snd && <SoundCard variant={soundVariant} onClose={() => setSnd(false)} />}
      {np && <NowPlayingOverlay onClose={() => go(() => setNp(false))} onQueue={() => go(() => (setNp(false), setQueueRaw(true)))} onArtist={openArtist} />}
      <Toaster />
      <AddHost />
    </div>
  );
}
