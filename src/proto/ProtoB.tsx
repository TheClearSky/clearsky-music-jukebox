import { useMemo, useRef, useState } from 'react';
import { useCollections } from '@/collections/collections';
import { usePlayer } from '@/player/player';
import {
  AddHost, NpCoverSrc, ArtistHeader, Cover, EmptyLibrary, FlowSongs, I, LikeToggle, NowPlayingOverlay, PlayAll, PrefsPanel, QueuePanel, Seek, Toaster, Transport, go, play, useBoot, useData, useMotionAttr, useSearch, type ArtistGroup, type Track,
} from './kit';
import './shells.css';

/**
 * B · Gallery Rail. The Gallery pick as home: framed-cover shelves (recently added, artists, liked) above the full
 * song list; a rail (PC) or tab bar (phone) with Home, Search, Queue, Settings; a mini player that opens the stage.
 * Clicks: every section 1, an artist's songs 1 (from the shelf) or 2, now playing 1.
 */
type Page = 'home' | 'search' | 'queue' | 'settings';
const NAV: { id: Page; label: string; icon: keyof typeof I }[] = [
  { id: 'home', label: 'Home', icon: 'home' },
  { id: 'search', label: 'Search', icon: 'search' },
  { id: 'queue', label: 'Queue', icon: 'queue' },
  { id: 'settings', label: 'Settings', icon: 'gear' },
];

export function ProtoB() {
  useBoot();
  const { lib, songs, artists, recent, hours } = useData();
  const { likes } = useCollections();
  const [page, setPage] = useState<Page>('home');
  const [artistKey, setArtistKey] = useState<string | null>(null);
  const [np, setNp] = useState(false);
  const liked = useMemo(() => songs.filter((t) => likes.has(t.trackKey)), [songs, likes]);
  const artist = artists.find((a) => a.key === artistKey) ?? null;
  const openArtist = (name: string) => go(() => (setNp(false), setArtistKey(name.toLowerCase())));
  const nav = (p: Page) => go(() => (setPage(p), setArtistKey(null)));
  const motion = useMotionAttr();

  const body = !lib.ready ? null : artist ? (
    <div className="h-full overflow-y-auto">
      <ArtistHeader a={artist} skin="gallery" onBack={() => go(() => setArtistKey(null))} />
      <FlowSongs tracks={artist.tracks} source="artist" />
    </div>
  ) : lib.tracks.length === 0 && page !== 'settings' ? (
    <EmptyLibrary />
  ) : page === 'home' ? (
    <div className="h-full overflow-y-auto">
      <header className="sb-hello">
        <p className="px-cap text-violet-300">ClearSky Music Jukebox</p>
        <h1 className="sb-h1">Your gallery</h1>
        <p className="text-xs text-lilac">{lib.tracks.length} songs · {artists.length} artists · {hours} hours</p>
      </header>
      <Shelf title="Recently added" items={recent.slice(0, 20)} onPick={(i, list) => play(list, i, 'songs')} />
      <ArtistShelf title="Artists you keep the most of" items={artists.slice(0, 20)} onPick={(a) => openArtist(a.artist)} />
      {liked.length > 0 && <Shelf title="Liked" items={liked.slice(0, 20)} onPick={(i, list) => play(list, i, 'liked')} />}
      <section className="sb-all">
        <div className="flex flex-wrap items-end justify-between gap-3 px-4 pb-2 @3xl:px-7">
          <div>
            <h2 className="ve-row-h">All songs</h2>
            <p className="text-xs text-lilac">A to Z · {songs.length}</p>
          </div>
          <PlayAll tracks={songs} source="songs" />
        </div>
        <FlowSongs tracks={songs} source="songs" onArtist={openArtist} />
      </section>
    </div>
  ) : page === 'search' ? (
    <SearchB onArtist={openArtist} top={artists.slice(0, 12)} />
  ) : page === 'queue' ? (
    <QueueB onArtist={openArtist} />
  ) : (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-3xl">
        <h1 className="sb-h1 px-4 pt-6">Settings</h1>
        <PrefsPanel />
      </div>
    </div>
  );

  return (
    <div className="px-root sb" {...motion}>
      <div className="sb-grid">
        <nav className="sb-rail" aria-label="Sections">
          {NAV.map((n) => {
            const Ico = I[n.icon];
            return (
              <button key={n.id} type="button" aria-current={page === n.id && !artist} onClick={() => nav(n.id)} className="sb-nav">
                <Ico size={22} />
                <span>{n.label}</span>
              </button>
            );
          })}
        </nav>
        <main className="sb-main" key={`${page}-${artistKey ?? ''}`}>
          {body}
        </main>
        <MiniB onOpen={() => go(() => setNp(true))} />
      </div>
      {np && <NowPlayingOverlay onClose={() => go(() => setNp(false))} onQueue={() => go(() => (setNp(false), setPage('queue'), setArtistKey(null)))} onArtist={openArtist} />}
      <Toaster />
      <AddHost />
    </div>
  );
}

function Shelf({ title, items, onPick }: { title: string; items: Track[]; onPick: (i: number, list: Track[]) => void }) {
  return (
    <section className="ve-row">
      <h2 className="ve-row-h px-4 @3xl:px-7">{title}</h2>
      <div className="ve-shelf">
        {items.map((t, i) => (
          <button key={t.fileKey} type="button" className="ve-item text-left" onClick={() => onPick(i, items)} style={{ ['--i' as string]: i }}>
            <div className="ve-frame sb-frame">
              <div>
                <Cover coverId={t.coverId} size={166} label={t.title} fill />
              </div>
              <span className="sb-frame-play" aria-hidden>
                <I.play size={18} />
              </span>
            </div>
            <p className="ve-t">{t.title}</p>
            <p className="ve-a">{t.artist}</p>
          </button>
        ))}
      </div>
    </section>
  );
}

function ArtistShelf({ title, items, onPick }: { title: string; items: ArtistGroup[]; onPick: (a: ArtistGroup) => void }) {
  return (
    <section className="ve-row">
      <h2 className="ve-row-h px-4 @3xl:px-7">{title}</h2>
      <div className="ve-shelf">
        {items.map((a) => (
          <button key={a.key} type="button" className="ve-item text-left" onClick={() => onPick(a)}>
            <div className="ve-frame sb-round">
              <div>
                <Cover coverId={a.coverId} size={166} label={a.artist} fill />
              </div>
            </div>
            <p className="ve-t text-center">{a.artist}</p>
            <p className="ve-a text-center">{a.tracks.length} songs</p>
          </button>
        ))}
      </div>
    </section>
  );
}

function SearchB({ onArtist, top }: { onArtist: (n: string) => void; top: ArtistGroup[] }) {
  const [q, setQ] = useState('');
  const res = useSearch(q);
  const ref = useRef<HTMLInputElement>(null);
  return (
    <div className="h-full overflow-y-auto">
      <div className="sb-search-wrap">
        <label className="sb-search">
          <I.search size={20} />
          <input ref={ref} autoFocus type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Songs, artists, albums" aria-label="Search" />
        </label>
      </div>
      {!res.q ? (
        <ArtistShelf title="Start with an artist" items={top} onPick={(a) => onArtist(a.artist)} />
      ) : (
        <>
          {res.artists.length > 0 && <ArtistShelf title="Artists" items={res.artists} onPick={(a) => onArtist(a.artist)} />}
          <h2 className="ve-row-h px-4 pt-2 @3xl:px-7">Songs · {res.songs.length}</h2>
          <FlowSongs tracks={res.songs} source="search" onArtist={onArtist} />
          {res.songs.length === 0 && res.artists.length === 0 && <p className="px-7 text-sm text-lilac">Nothing matches “{res.q}”.</p>}
        </>
      )}
    </div>
  );
}

function QueueB({ onArtist }: { onArtist: (n: string) => void }) {
  const t = usePlayer().track;
  return (
    <div className="sb-queue">
      <div className="sb-queue-art">
        {t ? (
          <>
            <div className="ve-frame w-full max-w-72">
              <div>
                <Cover coverId={t.coverId} size={288} label={t.title} fill />
              </div>
            </div>
            <p className="mt-4 truncate font-[Cormorant_Garamond,serif] text-2xl font-semibold text-gold-100">{t.title}</p>
            <button type="button" onClick={() => onArtist(t.artist)} className="text-sm text-lilac hover:text-gold-100">
              {t.artist}
            </button>
            <Seek className="mt-3 w-full" />
            <div className="mt-1 flex items-center gap-2">
              <Transport size={48} />
              <LikeToggle t={t} />
            </div>
          </>
        ) : (
          <p className="text-sm text-lilac">Nothing playing yet.</p>
        )}
      </div>
      <div className="min-h-0 flex-1">
        <QueuePanel onArtist={onArtist} compact />
      </div>
    </div>
  );
}

function MiniB({ onOpen }: { onOpen: () => void }) {
  const p = usePlayer();
  const t = p.track;
  if (!t) return null;
  const pct = p.duration ? (100 * p.position) / p.duration : 0;
  return (
    <div className="sb-mini" role="region" aria-label="Player">
      <span className="sb-mini-line" style={{ width: `${pct}%` }} aria-hidden />
      <button type="button" onClick={onOpen} className="flex min-w-0 flex-1 items-center gap-3 text-left" aria-label="Open now playing">
        <NpCoverSrc><Cover coverId={t.coverId} size={42} label={t.title} className="ring-1 ring-gold-500/50" /></NpCoverSrc>
        <span className="min-w-0">
          <span className="block truncate text-sm text-paper">{t.title}</span>
          <span className="block truncate text-xs text-lilac">{t.artist}</span>
        </span>
      </button>
      <LikeToggle t={t} />
      <Transport size={38} extras={false} />
    </div>
  );
}
