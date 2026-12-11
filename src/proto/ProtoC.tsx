import { useEffect, useRef, useState } from 'react';
import { usePlayer } from '@/player/player';
import {
  AddHost, ArtistHeader, Cover, EmptyLibrary, I, LikeToggle, PlayAll, PrefsPanel, QueuePanel, Seek, SongList, Stage, Toaster, Transport, Volume, go, useBoot, useData, useMotionAttr, useSearch,
} from './kit';
import './shells.css';

/**
 * C · Three Panes. Everything on one screen. PC: library (Today rows) | the stage with the song | the queue, always
 * visible. Phone: the same three panes side by side, swiped or picked from a top switch. Settings slide over.
 * Clicks: songs/artists/search 0-1, queue 0 (PC) or 1, now playing 0 (PC) or 1, settings 1, an artist's songs 1-2.
 */
type Pane = 'library' | 'playing' | 'queue';

export function ProtoC() {
  useBoot();
  const { lib, songs, artistsAZ, artists } = useData();
  const [view, setView] = useState<'songs' | 'artists'>('songs');
  const [artistKey, setArtistKey] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [settings, setSettings] = useState(false);
  const [pane, setPane] = useState<Pane>('library');
  const res = useSearch(query);
  const artist = artists.find((a) => a.key === artistKey) ?? null;
  const pager = useRef<HTMLDivElement>(null);
  const motion = useMotionAttr();

  // Phone: the pager is a scroll-snap row; the switch follows the scroll and scrolls on tap.
  useEffect(() => {
    const el = pager.current;
    if (!el) return;
    const onScroll = () => {
      const i = Math.round(el.scrollLeft / Math.max(1, el.clientWidth));
      setPane((['library', 'playing', 'queue'] as const)[Math.min(2, Math.max(0, i))]);
    };
    el.addEventListener('scroll', onScroll, { passive: true });
    return () => el.removeEventListener('scroll', onScroll);
  }, []);
  const goPane = (p: Pane) => {
    const el = pager.current;
    const i = ['library', 'playing', 'queue'].indexOf(p);
    if (el && el.scrollWidth > el.clientWidth + 4) el.scrollTo({ left: i * el.clientWidth, behavior: 'smooth' });
    setPane(p);
  };
  const openArtist = (name: string) => go(() => (setQuery(''), setView('artists'), setArtistKey(name.toLowerCase()), goPane('library')));

  const library = (
    <section className="sc-pane sc-lib" aria-label="Library">
      <div className="sc-lib-top">
        <label className="sc-search">
          <I.search size={16} />
          <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search" aria-label="Search songs and artists" />
        </label>
        <div className="px-seg" role="tablist" aria-label="Library view">
          {(['songs', 'artists'] as const).map((v) => (
            <button key={v} type="button" role="tab" aria-selected={view === v && !query} onClick={() => go(() => (setQuery(''), setView(v), setArtistKey(null)))}>
              {v === 'songs' ? `Songs ${songs.length}` : `Artists ${artists.length}`}
            </button>
          ))}
        </div>
      </div>
      <div className="min-h-0 flex-1" key={`${view}-${artistKey}-${query ? 's' : ''}`}>
        {!lib.ready ? null : lib.tracks.length === 0 ? (
          <EmptyLibrary />
        ) : query.trim() ? (
          <div className="flex h-full flex-col">
            {res.artists.length > 0 && (
              <div className="sa-chips">
                {res.artists.map((a) => (
                  <button key={a.key} type="button" onClick={() => openArtist(a.artist)} className="sa-chip">
                    <Cover coverId={a.coverId} size={26} label={a.artist} className="rounded-full" />
                    {a.artist}
                  </button>
                ))}
              </div>
            )}
            <SongList tracks={res.songs} source="search" onArtist={openArtist} className="min-h-0 flex-1 px-enter" empty={`Nothing matches “${res.q}”.`} />
          </div>
        ) : view === 'songs' ? (
          <SongList tracks={songs} source="songs" onArtist={openArtist} className="h-full px-enter" />
        ) : artist ? (
          <div className="flex h-full flex-col">
            <ArtistHeader a={artist} skin="plain" onBack={() => go(() => setArtistKey(null))} />
            <SongList tracks={artist.tracks} source="artist" className="min-h-0 flex-1" />
          </div>
        ) : (
          <ul className="h-full overflow-y-auto px-enter">
            {artistsAZ.map((a) => (
              <li key={a.key}>
                <button type="button" onClick={() => go(() => setArtistKey(a.key))} className="sc-artist">
                  <Cover coverId={a.coverId} size={40} label={a.artist} className="rounded-full" />
                  <span className="min-w-0 flex-1 truncate text-sm text-paper">{a.artist}</span>
                  <span className="text-xs text-lilac tabular-nums">{a.tracks.length}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );

  return (
    <div className="px-root sc" {...motion}>
      <header className="sc-top">
        <p className="sc-brand">ClearSky <span>Jukebox</span></p>
        <div className="sc-switch px-seg" role="tablist" aria-label="Panes">
          {(['library', 'playing', 'queue'] as const).map((p) => (
            <button key={p} type="button" role="tab" aria-selected={pane === p} onClick={() => goPane(p)}>
              {p === 'library' ? 'Library' : p === 'playing' ? 'Playing' : 'Queue'}
            </button>
          ))}
        </div>
        <button type="button" aria-label="Settings" onClick={() => setSettings(true)} className="px-ibtn">
          <I.gear size={20} />
        </button>
      </header>
      <div ref={pager} className="sc-panes">
        {library}
        <PlayingC onArtist={openArtist} />
        <section className="sc-pane sc-q" aria-label="Queue">
          <QueuePanel onArtist={openArtist} compact />
        </section>
      </div>
      <MiniC onOpen={() => goPane('playing')} hidden={pane !== 'library'} />
      {settings && (
        <div className="sc-scrim" onClick={() => setSettings(false)} role="presentation">
          <aside className="sc-settings" role="dialog" aria-label="Settings" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between px-4 pt-4">
              <h2 className="font-[Cormorant_Garamond,serif] text-2xl font-semibold text-gold-100">Settings</h2>
              <button type="button" aria-label="Close settings" onClick={() => setSettings(false)} className="px-ibtn">
                <I.close size={20} />
              </button>
            </div>
            <PrefsPanel />
          </aside>
        </div>
      )}
      <Toaster />
      <AddHost />
    </div>
  );
}

function PlayingC({ onArtist }: { onArtist: (n: string) => void }) {
  const t = usePlayer().track;
  return (
    <section className="sc-pane sc-play" aria-label="Now playing">
      <Stage className="sc-stage" />
      <div className="sc-play-info">
        {t ? (
          <>
            <div className="flex items-end gap-3">
              <div className="min-w-0 flex-1">
                <p className="px-cap px-now">Now playing</p>
                <p className="truncate font-[Cormorant_Garamond,serif] text-[28px] font-semibold leading-tight text-gold-100">{t.title}</p>
                <button type="button" onClick={() => onArtist(t.artist)} className="max-w-full truncate text-left text-sm text-paper/85 hover:text-gold-100">
                  {[t.artist, ...t.featuring].join(', ')}
                </button>
              </div>
              <LikeToggle t={t} size={22} />
            </div>
            <Seek className="mt-3" />
            <Transport size={52} className="mt-1 justify-center" />
            <div className="mt-2 hidden justify-center @3xl:flex">
              <Volume />
            </div>
          </>
        ) : (
          <div className="text-center">
            <p className="text-sm text-lilac">Pick a song in the library.</p>
            <PlayAllHint />
          </div>
        )}
      </div>
    </section>
  );
}

function PlayAllHint() {
  const { songs } = useData();
  return songs.length ? <PlayAll tracks={songs} source="songs" className="mt-3 justify-center" /> : null;
}

function MiniC({ onOpen, hidden }: { onOpen: () => void; hidden: boolean }) {
  const t = usePlayer().track;
  if (!t || hidden) return null;
  return (
    <div className="sc-mini" role="region" aria-label="Player">
      <button type="button" onClick={onOpen} className="flex min-w-0 flex-1 items-center gap-3 text-left" aria-label="Open now playing">
        <Cover coverId={t.coverId} size={40} label={t.title} />
        <span className="min-w-0">
          <span className="block truncate text-sm text-paper">{t.title}</span>
          <span className="block truncate text-xs text-lilac">{t.artist}</span>
        </span>
      </button>
      <Transport size={38} extras={false} />
    </div>
  );
}
