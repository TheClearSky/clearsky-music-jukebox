import { useCallback } from 'react';
import { Cover } from '@/library/ui/Cover';
import { player, usePlayer } from '@/player/player';
import type { SceneFactory } from './engine';
import { StageHost } from './StageHost';
import type { StageVariant } from './variants';

export type StageId = 'orrery' | 'constellation' | 'turntable';
export const LOADERS: Record<StageId, () => Promise<SceneFactory>> = {
  orrery: () => import('./scenes/orrery').then((m) => m.createOrrery),
  constellation: () => import('./scenes/constellation').then((m) => m.createConstellation),
  turntable: () => import('./scenes/turntable').then((m) => m.createTurntable),
};

/**
 * Now Playing: the 3D stage with the track on a dark scrim at the bottom (TXT-03: text sits on a window or the void,
 * never over a half-dimmed busy scene; contrast >= 7:1). The UI is never graded by the stage's post. `variant` = the
 * colour-and-motion profile (M3-R3t, variants.ts); the default 'a' is closest to the original look.
 */
export function NowPlayingStage({ stage, variant }: { stage: StageId; variant?: StageVariant }) {
  const p = usePlayer();
  const load = useCallback(() => LOADERS[stage](), [stage]);
  const t = p.track;
  return (
    <div className="@container relative h-full w-full overflow-hidden bg-black font-ui text-paper">
      <StageHost load={load} variant={variant} />
      <div className="pointer-events-none absolute inset-x-0 bottom-0 h-56 bg-gradient-to-t from-black via-black/80 to-transparent" />
      <div className="absolute inset-x-0 bottom-0 flex items-end gap-4 p-5 @xl:p-8">
        {t ? (
          <>
            <Cover coverId={t.coverId} size={72} label={t.title} className="shadow-[0_10px_30px_rgb(0_0_0/0.6)] ring-1 ring-gold-500/50" />
            <div className="min-w-0 flex-1">
              <p className="font-[Cinzel_Variable,serif] text-[11px] font-semibold tracking-[0.3em] text-crystal uppercase">Now playing</p>
              <p className="truncate font-[Cormorant_Garamond,serif] text-3xl font-semibold leading-tight text-gold-100">{t.title}</p>
              <p className="truncate text-sm text-paper/85">{[t.artist, ...t.featuring].join(', ')}</p>
            </div>
            <div className="flex items-center gap-1">
              <button type="button" aria-label="Previous" onClick={() => void player.prev()} className="rounded-full px-2 py-1 text-xl text-paper hover:text-gold-100">⏮</button>
              <button type="button" aria-label={p.playing ? 'Pause' : 'Play'} onClick={() => void player.toggle()} className="flex h-12 w-12 items-center justify-center rounded-full bg-gold-500 text-xl text-black hover:bg-gold-200">
                {p.playing ? '❚❚' : '▶'}
              </button>
              <button type="button" aria-label="Next" onClick={() => void player.next()} className="rounded-full px-2 py-1 text-xl text-paper hover:text-gold-100">⏭</button>
            </div>
          </>
        ) : (
          <p className="text-sm text-lilac">Play a song from “Today” (or the library) and come back: the stage reacts to it. Drag to look around.</p>
        )}
      </div>
    </div>
  );
}
