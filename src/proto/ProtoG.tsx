import { memo, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { player, useCurrentId, usePlayerSel, useTrack } from '@/player/player';
import {
  AddHost, Cover, EmptyLibrary, I, NowPlayingOverlay, PlayAll, PrefsPanel, QueuePanel, SongList, SongMenu, Toaster, azLetter, go, play, trackId, useBoot, useData, useEscape, useMotionAttr, useSearch, type ArtistGroup, type Track,
} from './kit';
import './shells.css';

/**
 * G · Gallery Wall + Dock. The whole library as one wall of gold-framed covers (sort A-Z, by artist, or newest)
 * under a paper title card, and a floating dock: the song (tap = stage), play/pause, then Search, Artists, Queue,
 * Settings. Each opens a card that rises out of the dock (a scrim behind it; tap outside or Esc closes); picking an
 * artist filters the wall. The wall is windowed: only the rows on screen exist.
 * Clicks: everything 1 from the dock, an artist's songs 2, now playing 1, play next 2 (⋯ on a tile).
 */
type Panel = null | 'search' | 'artists' | 'queue' | 'settings';
type Sort = 'az' | 'artist' | 'new';

export function ProtoG() {
  useBoot();
  const { lib, songs, artists, artistsAZ, recent } = useData();
  const [sort, setSort] = useState<Sort>('az');
  const [panel, setPanelRaw] = useState<Panel>(null);
  const [artistKey, setArtistKey] = useState<string | null>(null);
  const [np, setNp] = useState(false);
  const [query, setQuery] = useState('');
  const motion = useMotionAttr();
  const artist = artists.find((a) => a.key === artistKey) ?? null;
  const setPanel = (p: Panel) => go(() => setPanelRaw(p));
  const openArtist = (name: string) => go(() => (setNp(false), setPanelRaw(null), setArtistKey(name.toLowerCase())));
  const toggle = (p: Panel) => setPanel(panel === p ? null : p);
  useEscape(panel !== null && !np, () => setPanel(null));
  useEscape(panel === null && !np && artist !== null, () => go(() => setArtistKey(null)));

  const wall: Track[] = useMemo(() => {
    if (artist) return artist.tracks;
    if (sort === 'new') return recent;
    if (sort === 'artist') return artistsAZ.flatMap((a) => a.tracks.filter((t) => t.artist.toLowerCase() === a.key));
    return songs;
  }, [artist, sort, recent, artistsAZ, songs]);
  const source = artist ? 'artist' : 'songs';
  const onPlay = useMemo(() => (i: number) => play(wall, i, source), [wall, source]);

  const head = (
    <header className="sg-head">
      <div className="va-titlecard sg-card">
        <p className="va-kicker">{artist ? 'Artist' : sort === 'new' ? 'The wall · newest first' : sort === 'artist' ? 'The wall · by artist' : 'The wall · A to Z'}</p>
        <h1 className="va-title sg-title">{artist ? artist.artist : 'Every Song You Keep'}</h1>
        <span className="va-rank" aria-hidden>{wall.length}</span>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {artist ? (
          <button type="button" onClick={() => go(() => setArtistKey(null))} className="px-pill sg-filter">
            <I.close size={14} /> {artist.artist}
          </button>
        ) : (
          <div className="px-seg" role="radiogroup" aria-label="Sort">
            {(['az', 'artist', 'new'] as const).map((s) => (
              <button key={s} type="button" role="radio" aria-checked={sort === s} onClick={() => go(() => setSort(s))}>
                {s === 'az' ? 'A–Z' : s === 'artist' ? 'Artist' : 'Newest'}
              </button>
            ))}
          </div>
        )}
        <PlayAll tracks={wall} source={source} />
      </div>
    </header>
  );

  return (
    <div className="px-root sg" {...motion}>
      {!lib.ready ? null : lib.tracks.length === 0 ? (
        <div className="h-full overflow-y-auto">
          {head}
          <EmptyLibrary />
        </div>
      ) : (
        <WallGrid tracks={wall} header={head} onPlay={onPlay} onArtist={openArtist} resetKey={`${sort}-${artistKey}`} />
      )}

      {panel && <div className="sg-scrim" onClick={() => setPanel(null)} aria-hidden />}
      {panel && (
        <div className={`sg-panel is-${panel}`} role="dialog" aria-label={panel}>
          {panel === 'search' ? (
            <SearchG q={query} setQ={setQuery} onArtist={openArtist} />
          ) : panel === 'artists' ? (
            <ArtistsG artists={artistsAZ} onPick={(a) => openArtist(a.artist)} />
          ) : panel === 'queue' ? (
            <QueuePanel onArtist={openArtist} />
          ) : (
            <div className="h-full overflow-y-auto">
              <PrefsPanel />
            </div>
          )}
        </div>
      )}

      <Dock panel={panel} onPanel={toggle} onOpen={() => go(() => (setPanelRaw(null), setNp(true)))} />
      {np && <NowPlayingOverlay onClose={() => go(() => setNp(false))} onQueue={() => go(() => (setNp(false), setPanelRaw('queue')))} onArtist={openArtist} />}
      <Toaster className="sg-toast" />
      <AddHost />
    </div>
  );
}

/**
 * The wall, windowed: tiles are laid out in rows of N (N from the width), and only the rows near the screen are
 * rendered. The header scrolls with the wall. A new `resetKey` (sort or filter) scrolls back to the top.
 */
function WallGrid({ tracks, header, onPlay, onArtist, resetKey }: { tracks: Track[]; header: ReactNode; onPlay: (i: number) => void; onArtist: (n: string) => void; resetKey: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const headRef = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState({ w: 1000, h: 800, head: 160 });
  const [rows, setRows] = useState({ first: 0, last: 4 });
  const narrow = box.w < 768;
  const padX = narrow ? 14 : 32;
  const gapX = narrow ? 12 : 22;
  const gapY = narrow ? 18 : 26;
  const cols = narrow ? 2 : Math.max(2, Math.floor((box.w - 2 * padX + gapX) / (168 + gapX)));
  const tileW = (box.w - 2 * padX - (cols - 1) * gapX) / cols;
  const rowH = tileW + 58 + gapY;
  const nRows = Math.ceil(tracks.length / cols);

  useEffect(() => {
    const el = ref.current;
    const hd = headRef.current;
    if (!el || !hd) return;
    const measure = () => setBox((b) => (b.w === el.clientWidth && b.h === el.clientHeight && b.head === hd.offsetHeight ? b : { w: el.clientWidth, h: el.clientHeight, head: hd.offsetHeight }));
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    ro.observe(hd);
    return () => ro.disconnect();
  }, []);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const update = () => {
      const top = el.scrollTop - box.head;
      const first = Math.max(0, Math.floor(top / rowH) - 2);
      const last = Math.min(nRows, Math.ceil((top + el.clientHeight) / rowH) + 2);
      setRows((r) => (r.first === first && r.last === last ? r : { first, last }));
    };
    update();
    el.addEventListener('scroll', update, { passive: true });
    return () => el.removeEventListener('scroll', update);
  }, [rowH, nRows, box.head]);
  useEffect(() => {
    ref.current?.scrollTo({ top: 0 });
  }, [resetKey]);

  const out: ReactNode[] = [];
  for (let r = rows.first; r < rows.last; r++) {
    out.push(
      <div key={r} className="sg-row" style={{ top: r * rowH, left: padX, right: padX, gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`, columnGap: gapX }}>
        {tracks.slice(r * cols, r * cols + cols).map((t, c) => (
          <Tile key={trackId(t)} t={t} i={r * cols + c} onPlay={onPlay} onArtist={onArtist} />
        ))}
      </div>,
    );
  }
  return (
    <div ref={ref} className="h-full overflow-y-auto">
      <div ref={headRef}>{header}</div>
      <div className="relative" style={{ height: nRows * rowH + 110 }} role="list" aria-label="Songs">
        {out}
      </div>
    </div>
  );
}

const Tile = memo(function Tile({ t, i, onPlay, onArtist }: { t: Track; i: number; onPlay: (i: number) => void; onArtist: (n: string) => void }) {
  const isCur = useCurrentId() === trackId(t);
  return (
    <div className={`sg-tile ${isCur ? 'is-current' : ''}`} role="listitem" style={i < 12 ? { ['--i' as string]: i } : { animation: 'none' }}>
      <button type="button" onClick={() => onPlay(i)} className="block w-full text-left" aria-label={`Play ${t.title}`}>
        <div className="ve-frame sb-frame">
          <div>
            <Cover coverId={t.coverId} size={180} label={t.title} fill />
          </div>
          <span className="sb-frame-play" aria-hidden>
            <I.play size={18} />
          </span>
        </div>
      </button>
      <div className="mt-2 flex items-start gap-1">
        <div className="min-w-0 flex-1">
          <p className="ve-t mt-0">{t.title}</p>
          <button type="button" onClick={() => onArtist(t.artist)} className="ve-a block max-w-full text-left">
            {t.artist}
          </button>
        </div>
        <SongMenu t={t} onArtist={onArtist} />
      </div>
    </div>
  );
});

function ArtistsG({ artists, onPick }: { artists: ArtistGroup[]; onPick: (a: ArtistGroup) => void }) {
  const groups = useMemo(() => {
    const m = new Map<string, ArtistGroup[]>();
    for (const a of artists) {
      const L = azLetter(a.artist);
      m.set(L, [...(m.get(L) ?? []), a]);
    }
    return [...m.entries()];
  }, [artists]);
  return (
    <div className="h-full overflow-y-auto pb-4">
      {groups.map(([L, list]) => (
        <section key={L}>
          <p className="se-letter">{L}</p>
          <div className="sg-artists">
            {list.map((a) => (
              <button key={a.key} type="button" onClick={() => onPick(a)} className="ve-item text-left">
                <div className="ve-frame sb-round">
                  <div>
                    <Cover coverId={a.coverId} size={96} label={a.artist} fill />
                  </div>
                </div>
                <p className="ve-t text-center text-xs">{a.artist}</p>
              </button>
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}

function SearchG({ q, setQ, onArtist }: { q: string; setQ: (s: string) => void; onArtist: (n: string) => void }) {
  const res = useSearch(q);
  return (
    <div className="flex h-full flex-col">
      <label className="sc-search m-3">
        <I.search size={16} />
        <input autoFocus type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Songs and artists" aria-label="Search songs and artists" />
      </label>
      {res.artists.length > 0 && (
        <div className="sa-chips">
          {res.artists.map((a) => (
            <button key={a.key} type="button" onClick={() => onArtist(a.artist)} className="sa-chip">
              <Cover coverId={a.coverId} size={26} label={a.artist} className="rounded-full" />
              {a.artist}
            </button>
          ))}
        </div>
      )}
      {res.q ? <SongList tracks={res.songs} source="search" onArtist={onArtist} className="min-h-0 flex-1" empty={`Nothing matches “${res.q}”.`} /> : <p className="px-4 text-sm text-lilac">Type a song or an artist.</p>}
    </div>
  );
}

function Dock({ panel, onPanel, onOpen }: { panel: Panel; onPanel: (p: Panel) => void; onOpen: () => void }) {
  const t = useTrack();
  const playing = usePlayerSel((s) => s.playing);
  const btn = (id: Exclude<Panel, null>, label: string, Ico: (typeof I)[keyof typeof I]) => (
    <button type="button" aria-pressed={panel === id} onClick={() => onPanel(id)} className={`sg-dock-btn ${panel === id ? 'is-on' : ''}`}>
      <Ico size={20} />
      <span>{label}</span>
    </button>
  );
  return (
    <nav className="sg-dock px-bar" aria-label="Dock">
      {t && (
        <>
          <button type="button" onClick={onOpen} className="sg-dock-now" aria-label="Open now playing">
            <DockRing coverId={t.coverId} title={t.title} />
            <span className="sg-dock-title min-w-0">
              <span className="block truncate text-sm text-paper">{t.title}</span>
              <span className="block truncate text-xs text-lilac">{t.artist}</span>
            </span>
          </button>
          <button type="button" aria-label={playing ? 'Pause' : 'Play'} onClick={() => void player.toggle()} className="px-play sg-dock-play">
            {playing ? <I.pause size={17} /> : <I.play size={17} />}
          </button>
          <button type="button" aria-label="Next" onClick={() => void player.next()} className="px-ibtn sg-dock-next">
            <I.next size={18} />
          </button>
          <span className="sg-dock-sep" aria-hidden />
        </>
      )}
      {btn('search', 'Search', I.search)}
      {btn('artists', 'Artists', I.artists)}
      {btn('queue', 'Queue', I.queue)}
      {btn('settings', 'Settings', I.gear)}
    </nav>
  );
}

/** The progress ring around the dock cover: its own subscription (position changes ~4x/s). */
function DockRing({ coverId, title }: { coverId: string | null; title: string }) {
  const pct = usePlayerSel((s) => {
    const d = s.duration || (s.track ? s.track.durationMs / 1000 : 0);
    return d ? Math.round((1000 * s.position) / d) / 10 : 0;
  });
  return (
    <span className="sg-ring px-np-src" style={{ ['--pct' as string]: `${pct}%`, viewTransitionName: 'px-np-cover' }}>
      <Cover coverId={coverId} size={40} label={title} className="rounded-full" />
    </span>
  );
}
