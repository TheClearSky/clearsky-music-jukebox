import { infoOf } from '@/library/missing';
import { pop } from '@/ui/motion';
import { useBack } from '@/lib/back';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { Track } from '@/library/model';
import { trackId } from '@/library/search';
import { Cover } from '@/library/ui/Cover';
import { byTitle } from '@/library/ui/groups';
import { player } from '@/player/player';
import { collections, useCollections } from './collections';

/** trackKey -> a playable track (the first file with that identity). */
export function useByTrackKey(tracks: readonly Track[]) {
  return useMemo(() => {
    const m = new Map<string, Track>();
    for (const t of tracks) if (!m.has(t.trackKey)) m.set(t.trackKey, t);
    return m;
  }, [tracks]);
}

export function LikeButton({ t }: { t: Track }) {
  const { likes } = useCollections();
  const liked = likes.has(t.trackKey);
  return (
    <button
      type="button"
      aria-label={liked ? `Unlike ${t.title}` : `Like ${t.title}`}
      aria-pressed={liked}
      onClick={(e) => {
        e.stopPropagation();
        void collections().toggleLike(t.trackKey);
      }}
      className={`rounded-full px-1.5 text-base leading-none transition-transform hover:scale-125 ${liked ? 'text-gold-500' : 'text-lilac/50 hover:text-gold-200'}`}
    >
      {liked ? '♥' : '♡'}
    </button>
  );
}

/**
 * "Add to playlist" dialog: existing playlists, or a new one. M14 leftovers (phone survey): Escape closes it, a close
 * key sits at the heading's end (in the dialog's own ink), Tab stays inside, and focus goes back to the opener (the
 * song's ⋯ key when it came from the song menu, else whatever had focus when it opened).
 */
export function AddToPlaylistDialog({ track, onClose, opener }: { track: Track; onClose: () => void; opener?: HTMLElement | null }) {
  const { playlists } = useCollections();
  const [name, setName] = useState('');
  const box = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  useBack(true, onClose);
  useEffect(() => {
    const back = opener ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    box.current?.focus({ preventScroll: true });
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        // the dialog is on top: Escape is its alone (a menu or the page under it must not also take it)
        e.preventDefault();
        e.stopPropagation();
        close.current();
      } else if (e.key === 'Tab' && box.current) {
        const all = [...box.current.querySelectorAll<HTMLElement>('button, input, [href], [tabindex]:not([tabindex="-1"])')].filter((el) => !el.hasAttribute('disabled'));
        if (!all.length) return;
        const first = all[0], last = all[all.length - 1], at = document.activeElement;
        if (e.shiftKey && (at === first || at === box.current)) (e.preventDefault(), last.focus());
        else if (!e.shiftKey && at === last) (e.preventDefault(), first.focus());
      }
    };
    window.addEventListener('keydown', key, true);
    return () => {
      window.removeEventListener('keydown', key, true);
      if (back?.isConnected) back.focus({ preventScroll: true });
    };
  }, [opener]);
  const add = async (id: string) => {
    await collections().addToPlaylist(id, [track.trackKey], { [track.trackKey]: infoOf(track) });
    onClose();
  };
  return (
    <div ref={pop} className="cv-add-scrim scrim-in fixed inset-0 z-[57] flex items-center justify-center bg-black/70 p-4" onClick={onClose} role="presentation">
      {/* cv-add*: hooks for the m4r3 paper menu skins (src/proto/menu-skins.css); no styles of their own */}
      <div ref={box} tabIndex={-1} role="dialog" aria-modal="true" aria-label="Add to playlist" onClick={(e) => e.stopPropagation()} className="cv-add pop-in relative w-full max-w-sm rounded-xl border border-gold-500/40 bg-night-900 p-5 shadow-2xl outline-none">
        <button type="button" aria-label="Close" title="Close (Esc)" onClick={onClose} className="cv-add-x px-ibtn absolute top-[11px] right-[14px]">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <path d="M6 6l12 12M18 6L6 18" />
          </svg>
        </button>
        <p className="cv-add-h pr-10 font-title text-sm tracking-[0.2em] text-gold-100 uppercase">Add to playlist</p>
        <p className="mt-1 truncate text-sm text-lilac">{track.title} · {track.artist}</p>
        <div className="mt-4 grid max-h-64 gap-1 overflow-y-auto">
          {playlists.map((p) => (
            <button key={p.id} type="button" onClick={() => void add(p.id)} className="cv-add-row rounded-md px-3 py-2 text-left text-sm text-paper hover:bg-gold-500/10">
              {p.name} <span className="text-xs text-lilac">· {p.items.length}</span>
              {/* M11 WP5: a song is in a playlist at most once; adding it again changes nothing. */}
              {p.items.includes(track.trackKey) && <span className="text-xs text-lilac"> · already in it</span>}
            </button>
          ))}
          {playlists.length === 0 && <p className="px-3 py-2 text-xs text-lilac">No playlists yet.</p>}
        </div>
        <form
          className="mt-3 flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void collections().createPlaylist(name || 'New playlist', [track.trackKey], { [track.trackKey]: infoOf(track) }).then(onClose);
          }}
        >
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="New playlist name" className="cv-add-in min-w-0 flex-1 rounded-md border border-violet-300/30 bg-night-950 px-3 py-1.5 text-sm" />
          <button type="submit" className="cv-add-go rounded-md bg-gold-500 px-3 py-1.5 text-sm font-semibold text-black hover:bg-gold-200">Create</button>
        </form>
      </div>
    </div>
  );
}

export function LikedView({ tracks, renderList }: { tracks: readonly Track[]; renderList: (list: Track[], source: 'liked') => React.ReactNode }) {
  const { likes } = useCollections();
  const list = useMemo(() => tracks.filter((t) => likes.has(t.trackKey)).sort(byTitle), [tracks, likes]);
  if (list.length === 0) return <p className="p-6 text-lilac">No liked songs yet. Tap ♡ on any song.</p>;
  return <>{renderList(list, 'liked')}</>;
}

export function PlaylistsView({ tracks, renderList }: { tracks: readonly Track[]; renderList: (list: Track[], source: 'playlist') => React.ReactNode }) {
  const { playlists } = useCollections();
  const byKey = useByTrackKey(tracks);
  const [open, setOpen] = useState<string | null>(null);
  const [name, setName] = useState('');
  const current = playlists.find((p) => p.id === open);

  if (current) {
    const list = current.items.map((k) => byKey.get(k)).filter((t): t is Track => Boolean(t));
    const missing = current.items.length - list.length;
    return (
      <div className="flex h-full flex-col">
        <div className="flex flex-wrap items-center gap-3 border-b border-violet-300/15 px-4 py-3 @xl:px-6">
          <button type="button" onClick={() => setOpen(null)} className="text-sm text-lilac hover:text-paper">← Playlists</button>
          <h2 className="font-title text-lg text-gold-100">{current.name}</h2>
          <span className="text-xs text-lilac">{list.length} songs{missing > 0 && ` · ${missing} not in this library`}</span>
          {list.length > 0 && (
            <button type="button" aria-label={`Play ${current.name}`} onClick={() => void player.playList(list.map(trackId), 0, 'playlist')} className="ml-auto rounded-full bg-gold-500 px-4 py-1.5 text-sm font-semibold text-black hover:bg-gold-200">
              Play
            </button>
          )}
        </div>
        <div className="min-h-0 flex-1">{list.length ? renderList(list, 'playlist') : <p className="p-6 text-lilac">Empty. Use ＋ on any song to add it here.</p>}</div>
      </div>
    );
  }
  return (
    <div className="h-full overflow-y-auto p-4 @xl:p-6">
      <form
        className="mb-4 flex max-w-md gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          void collections().createPlaylist(name || 'New playlist').then(() => setName(''));
        }}
      >
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder="New playlist name" className="min-w-0 flex-1 rounded-md border border-violet-300/30 bg-night-950 px-3 py-1.5 text-sm" />
        <button type="submit" className="rounded-md bg-gold-500 px-3 py-1.5 text-sm font-semibold text-black hover:bg-gold-200">Create playlist</button>
      </form>
      {playlists.length === 0 && <p className="text-lilac">No playlists yet.</p>}
      <div className="grid grid-cols-[repeat(auto-fill,minmax(150px,1fr))] gap-4">
        {playlists.map((p) => {
          const first = p.items.map((k) => byKey.get(k)).find(Boolean);
          return (
            <button key={p.id} type="button" onClick={() => setOpen(p.id)} className="min-w-0 text-left transition-transform hover:-translate-y-1">
              <Cover coverId={first?.coverId ?? null} size={150} label={p.name} fill />
              <p className="mt-2 truncate text-sm text-paper">{p.name}</p>
              <p className="text-xs text-lilac">{p.items.length} {p.items.length === 1 ? 'song' : 'songs'}</p>
            </button>
          );
        })}
      </div>
    </div>
  );
}
