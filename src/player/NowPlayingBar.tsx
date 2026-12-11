import { useEffect } from 'react';
import { formatDuration } from '@/lib/format';
import { Cover } from '@/library/ui/Cover';
import { handlePlayerKey, player, usePlayer } from './player';

/** Functional M2 bar (styled by M3's picks later). Keyboard: Space, ←/→ seek 5 s, Shift+←/→ prev/next. */
export function NowPlayingBar() {
  const p = usePlayer();
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => void handlePlayerKey(e);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  if (!p.track) return null;
  const t = p.track;
  const q = p.queue;
  return (
    <div className="border-t border-gold-500/25 bg-night-900/95 px-3 py-2 @xl:px-6" role="region" aria-label="Now playing">
      {p.error && <p className="mb-1 text-xs text-rose-300">{p.error}</p>}
      <div className="flex items-center gap-3">
        <Cover coverId={t.coverId} size={44} label={t.title} />
        <div className="min-w-0 flex-1 @3xl:max-w-64">
          <p className="truncate text-sm text-paper">{t.title}</p>
          <p className="truncate text-xs text-lilac">{[t.artist, ...t.featuring].join(', ')}</p>
        </div>
        <div className="flex items-center gap-1">
          <button type="button" aria-label="Shuffle" aria-pressed={q.shuffle} onClick={() => player.shuffle(!q.shuffle)} className={`hidden rounded-md px-2 py-1 text-xs @xl:block ${q.shuffle ? 'text-crystal' : 'text-lilac hover:text-paper'}`}>
            Shuffle
          </button>
          <button type="button" aria-label="Previous" onClick={() => void player.prev()} className="rounded-full px-2 py-1 text-lg text-paper hover:text-gold-100">⏮</button>
          <button type="button" aria-label={p.playing ? 'Pause' : 'Play'} onClick={() => void player.toggle()} className="flex h-10 w-10 items-center justify-center rounded-full bg-gold-500 text-lg text-black hover:bg-gold-200">
            {p.playing ? '❚❚' : '▶'}
          </button>
          <button type="button" aria-label="Next" onClick={() => void player.next()} className="rounded-full px-2 py-1 text-lg text-paper hover:text-gold-100">⏭</button>
          <button
            type="button"
            aria-label={`Repeat ${q.repeat}`}
            onClick={() => player.repeat(q.repeat === 'off' ? 'all' : q.repeat === 'all' ? 'one' : 'off')}
            className={`hidden rounded-md px-2 py-1 text-xs @xl:block ${q.repeat !== 'off' ? 'text-crystal' : 'text-lilac hover:text-paper'}`}
          >
            {q.repeat === 'one' ? 'Repeat 1' : 'Repeat'}
          </button>
        </div>
        <label className="hidden items-center gap-2 text-xs text-lilac @3xl:flex">
          Vol
          <input type="range" min={0} max={1} step={0.01} value={p.volume} onChange={(e) => player.setVolume(Number(e.target.value))} className="w-24 accent-gold-500" />
        </label>
      </div>
      <div className="mt-1.5 flex items-center gap-2 text-[11px] tabular-nums text-lilac">
        <span className="w-10 text-right">{formatDuration(p.position * 1000)}</span>
        <input
          type="range"
          aria-label="Seek"
          min={0}
          max={p.duration || 0}
          step={0.5}
          value={Math.min(p.position, p.duration || 0)}
          onChange={(e) => player.seek(Number(e.target.value))}
          className="h-1 flex-1 accent-gold-500"
        />
        <span className="w-10">{formatDuration(p.duration * 1000)}</span>
      </div>
    </div>
  );
}
