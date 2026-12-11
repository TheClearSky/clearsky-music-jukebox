import { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { collections } from '@/collections/collections';
import { AddToPlaylistDialog, LikeButton, LikedView, PlaylistsView } from '@/collections/CollectionsViews';
import { canLinkFolders, pickFolder } from '@theclearsky/easy-folder-management-ui';
import { formatDuration } from '@/lib/format';
import type { Track } from '../model';
import { searchTracks, trackId } from '../search';
import { library, useLibrary } from '../store';
import { Cover } from './Cover';
import { byTitle, groupAlbums, groupArtists, groupFolders } from './groups';
import { VirtualList } from './VirtualList';
import { NowPlayingBar } from '@/player/NowPlayingBar';
import { player, recoverCheckpoint, restoreResume, usePlayer } from '@/player/player';
import type { SourceKind } from '@/player/playLog';

type Tab = 'songs' | 'liked' | 'playlists' | 'albums' | 'artists' | 'folders';
const TABS: { id: Tab; label: string }[] = [
  { id: 'songs', label: 'Songs' },
  { id: 'liked', label: 'Liked' },
  { id: 'playlists', label: 'Playlists' },
  { id: 'albums', label: 'Albums' },
  { id: 'artists', label: 'Artists' },
  { id: 'folders', label: 'Folders' },
];

/** Rows open the "Add to playlist" dialog through this (rows live deep inside virtual lists). */
const AddCtx = createContext<(t: Track) => void>(() => {});

/**
 * M1 library page: functional first. M3 replaces the look through the style picker; this layout only
 * follows the standing rules (readable sans body text, gold accents on night, no horizontal scroll).
 */
export function LibraryPage() {
  const lib = useLibrary();
  const [tab, setTab] = useState<Tab>('songs');
  const [query, setQuery] = useState('');
  const fileInput = useRef<HTMLInputElement>(null);
  const [adding, setAdding] = useState<Track | null>(null);

  useEffect(() => {
    // Library first; then turn a crash checkpoint into a log row and restore the last queue (paused).
    void library.load().then(() => recoverCheckpoint()).then(() => restoreResume());
    void collections().load();
  }, []);

  const byId = useMemo(() => new Map(lib.tracks.map((t) => [trackId(t), t])), [lib.tracks]);
  const visible: Track[] = useMemo(() => {
    if (!query.trim() || !lib.index) return [...lib.tracks].sort(byTitle);
    return searchTracks(lib.index, query, 500)
      .map((r) => byId.get(String(r.id)))
      .filter((t): t is Track => Boolean(t));
  }, [query, lib.index, lib.tracks, byId]);

  const onLink = () => {
    // The picker must open inside the click, before any await (user activation).
    void pickFolder({ access: 'read', id: 'music' }).then((h) => h && library.linkFolder(h));
  };

  const totalMs = lib.tracks.reduce((s, t) => s + t.durationMs, 0);
  const scan = lib.scan?.progress;

  return (
    <div className="@container flex h-full flex-col bg-night-950 font-ui text-paper">
      <header className="border-b border-gold-500/20 bg-night-900/80 px-4 py-3 @xl:px-6">
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="font-title text-lg font-semibold tracking-wide text-gold-100">ClearSky Music Jukebox</h1>
          <span className="text-sm text-lilac">
            {lib.tracks.length.toLocaleString()} songs · {formatDuration(totalMs)}
          </span>
          <div className="ml-auto flex flex-wrap gap-2">
            {canLinkFolders() && (
              <button type="button" onClick={onLink} className="rounded-full border border-gold-500/60 px-4 py-1.5 text-sm text-gold-100 hover:bg-gold-500/10">
                Link music folder
              </button>
            )}
            <button type="button" onClick={() => fileInput.current?.click()} className="rounded-full border border-violet-300/50 px-4 py-1.5 text-sm text-spell hover:bg-violet-500/10" title="Works in every browser; the folder is remembered only until you close the tab">
              Open a folder for this visit
            </button>
            <input
              ref={fileInput}
              type="file"
              multiple
              hidden
              data-testid="folder-input"
              {...({ webkitdirectory: '', directory: '' } as Record<string, string>)}
              onChange={(e) => {
                const files = [...(e.target.files ?? [])];
                e.target.value = '';
                void library.openFiles(files);
              }}
            />
          </div>
        </div>

        {lib.folders.some((f) => f.access === 'prompt' || f.access === 'session-lost') && (
          <div className="mt-3 flex flex-wrap gap-2">
            {lib.folders
              .filter((f) => f.access === 'prompt' || f.access === 'session-lost')
              .map((f) =>
                f.access === 'prompt' ? (
                  <button key={f.id} type="button" onClick={() => void library.reconnect(f.id)} className="rounded-full bg-crystal/15 px-3 py-1 text-sm text-crystal hover:bg-crystal/25">
                    Tap to reconnect “{f.name}”
                  </button>
                ) : (
                  <button key={f.id} type="button" onClick={() => fileInput.current?.click()} className="rounded-full bg-violet-500/15 px-3 py-1 text-sm text-spell hover:bg-violet-500/25">
                    Open “{f.name}” again to play it
                  </button>
                ),
              )}
          </div>
        )}

        {scan && (
          <div className="mt-3" role="status" aria-live="polite">
            <div className="flex justify-between text-xs text-lilac">
              <span>
                {scan.phase === 'listing' ? `Finding songs… ${scan.found}` : `Reading songs… ${scan.done} / ${scan.found}`}
                {scan.failed > 0 && ` · ${scan.failed} could not be read`}
              </span>
              <button type="button" onClick={library.cancelScan} className="text-gold-200 hover:underline">
                Stop
              </button>
            </div>
            <div className="mt-1 h-1 overflow-hidden rounded bg-night-950">
              <div className="h-full bg-gold-500 transition-[width]" style={{ width: `${scan.found ? (100 * scan.done) / scan.found : 0}%` }} />
            </div>
          </div>
        )}
        {lib.error && <p className="mt-2 text-sm text-rose-300">{lib.error}</p>}

        <div className="mt-3 flex flex-wrap items-center gap-2">
          <input
            type="search"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setTab('songs');
            }}
            placeholder="Search songs, artists, albums…"
            className="min-w-0 basis-full rounded-lg @xl:basis-0 @xl:flex-1 border border-violet-300/30 bg-night-950 px-3 py-2 text-sm text-paper placeholder:text-lilac/70 focus:border-gold-500/70 focus:outline-none"
          />
          <nav className="flex gap-1" aria-label="Library views">
            {TABS.map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setTab(t.id)}
                aria-current={tab === t.id ? 'page' : undefined}
                className={`rounded-md px-3 py-1.5 text-sm ${tab === t.id ? 'bg-gold-500/15 text-gold-100' : 'text-lilac hover:text-paper'}`}
              >
                {t.label}
              </button>
            ))}
          </nav>
        </div>
      </header>

      <main className="min-h-0 flex-1">
        {!lib.ready ? null : lib.tracks.length === 0 && !scan ? (
          <EmptyState />
        ) : tab === 'songs' ? (
          <AddCtx.Provider value={setAdding}>
            <Songs tracks={visible} source={query.trim() ? 'search' : 'songs'} />
          </AddCtx.Provider>
        ) : tab === 'liked' ? (
          <AddCtx.Provider value={setAdding}>
            <LikedView tracks={lib.tracks} renderList={(list, source) => <Songs tracks={list} source={source} />} />
          </AddCtx.Provider>
        ) : tab === 'playlists' ? (
          <AddCtx.Provider value={setAdding}>
            <PlaylistsView tracks={lib.tracks} renderList={(list, source) => <Songs tracks={list} source={source} />} />
          </AddCtx.Provider>
        ) : tab === 'albums' ? (
          <Albums tracks={lib.tracks} />
        ) : tab === 'artists' ? (
          <Artists tracks={lib.tracks} />
        ) : (
          <AddCtx.Provider value={setAdding}>
            <Folders tracks={lib.tracks} names={new Map(lib.folders.map((f) => [f.id, f.name]))} />
          </AddCtx.Provider>
        )}
      </main>
      <NowPlayingBar />
      {adding && <AddToPlaylistDialog track={adding} onClose={() => setAdding(null)} />}
    </div>
  );
}

function EmptyState() {
  return (
    <div className="flex h-full items-center justify-center p-8 text-center">
      <div className="max-w-md">
        <p className="font-title text-xl text-gold-100">No music yet</p>
        <p className="mt-3 text-lilac">Link the folder where your songs live. Nothing is uploaded: the app reads the files on this device.</p>
      </div>
    </div>
  );
}

function SongRow({ t, index, onPlay }: { t: Track; index: number; onPlay?: () => void }) {
  const current = usePlayer().track;
  const openAdd = useContext(AddCtx);
  const isCurrent = current !== null && trackId(current) === trackId(t);
  return (
    <div
      role={onPlay ? 'button' : undefined}
      tabIndex={onPlay ? 0 : undefined}
      onClick={onPlay}
      onKeyDown={(e) => onPlay && (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), onPlay())}
      className={`flex h-full items-center gap-3 border-b border-violet-300/10 px-4 @xl:px-6 ${onPlay ? 'cursor-pointer hover:bg-gold-500/5' : ''}`}
    >
      <span className={`w-8 shrink-0 text-right text-xs tabular-nums ${isCurrent ? 'text-crystal' : 'text-lilac/70'}`}>{isCurrent ? '♪' : index + 1}</span>
      <Cover coverId={t.coverId} size={40} label={t.title} />
      <div className="min-w-0 flex-1">
        <p className={`truncate text-sm ${isCurrent ? 'text-crystal' : 'text-paper'}`}>{t.title}</p>
        <p className="truncate text-xs text-lilac">
          {t.artist}
          {t.featuring.length > 0 && <span className="text-lilac/70"> · feat. {t.featuring.join(', ')}</span>}
        </p>
      </div>
      <span className="hidden w-48 truncate text-xs text-lilac/80 @3xl:block">{t.album ?? ''}</span>
      <LikeButton t={t} />
      <button
        type="button"
        aria-label={`Add ${t.title} to a playlist`}
        onClick={(e) => {
          e.stopPropagation();
          openAdd(t);
        }}
        className="rounded-full px-1.5 text-base leading-none text-lilac/50 hover:text-gold-200"
      >
        ＋
      </button>
      <span className="w-12 shrink-0 text-right text-xs tabular-nums text-lilac">{formatDuration(t.durationMs)}</span>
    </div>
  );
}

function Songs({ tracks, source }: { tracks: Track[]; source: SourceKind }) {
  const ids = useMemo(() => tracks.map(trackId), [tracks]);
  if (tracks.length === 0) return <p className="p-6 text-lilac">No songs match.</p>;
  return <VirtualList items={tracks} rowHeight={56} className="h-full" render={(t, i) => <SongRow t={t} index={i} onPlay={() => void player.playList(ids, i, source)} />} />;
}

function Albums({ tracks }: { tracks: readonly Track[] }) {
  const albums = useMemo(() => groupAlbums(tracks), [tracks]);
  if (albums.length === 0) return <p className="p-6 text-lilac">No album tags in this library yet.</p>;
  return (
    <div className="grid h-full grid-cols-[repeat(auto-fill,minmax(150px,1fr))] content-start gap-4 overflow-y-auto p-4 @xl:p-6">
      {albums.map((a) => (
        <div key={a.key} className="min-w-0">
          <Cover coverId={a.coverId} size={150} label={a.album} fill />
          <p className="mt-2 truncate text-sm text-paper">{a.album}</p>
          <p className="truncate text-xs text-lilac">
            {a.artist} · {a.tracks.length} {a.tracks.length === 1 ? 'song' : 'songs'}
          </p>
        </div>
      ))}
    </div>
  );
}

function Artists({ tracks }: { tracks: readonly Track[] }) {
  const artists = useMemo(() => groupArtists(tracks), [tracks]);
  return (
    <VirtualList
      items={artists}
      rowHeight={60}
      className="h-full"
      render={(a) => (
        <div className="flex h-full items-center gap-3 border-b border-violet-300/10 px-4 @xl:px-6">
          <Cover coverId={a.coverId} size={44} label={a.artist} className="rounded-full" />
          <div className="min-w-0">
            <p className="truncate text-sm text-paper">{a.artist}</p>
            <p className="text-xs text-lilac">
              {a.tracks.length} {a.tracks.length === 1 ? 'song' : 'songs'}
              {a.albums > 0 && ` · ${a.albums} ${a.albums === 1 ? 'album' : 'albums'}`}
            </p>
          </div>
        </div>
      )}
    />
  );
}

function Folders({ tracks, names }: { tracks: readonly Track[]; names: ReadonlyMap<string, string> }) {
  const folders = useMemo(() => groupFolders(tracks, names), [tracks, names]);
  return (
    <div className="h-full overflow-y-auto p-4 @xl:p-6">
      {folders.map((f) => (
        <details key={f.key} className="mb-2 rounded-lg border border-violet-300/15 bg-night-900/60">
          <summary className="cursor-pointer px-4 py-2 text-sm text-gold-100">
            {f.path} <span className="text-lilac">· {f.tracks.length}</span>
          </summary>
          <div className="px-2 pb-2">
            {(() => {
              const list = [...f.tracks].sort(byTitle).slice(0, 200);
              const ids = list.map(trackId);
              return list.map((t, i) => (
                <div key={t.fileKey} style={{ height: 56 }}>
                  <SongRow t={t} index={i} onPlay={() => void player.playList(ids, i, 'folder')} />
                </div>
              ));
            })()}
          </div>
        </details>
      ))}
    </div>
  );
}
