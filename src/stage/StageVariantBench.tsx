import { useState } from 'react';
import { NowPlayingStage, type StageId } from './NowPlayingStage';
import type { StageVariant } from './variants';

const SCENES: { id: StageId; label: string }[] = [
  { id: 'turntable', label: 'Turntable' },
  { id: 'orrery', label: 'Orrery' },
  { id: 'constellation', label: 'Constellation' },
];

/**
 * Picker bench for one M3-R3t stage variant: the Now Playing stage with a small switcher above it, so every variant
 * can be seen on all three scenes. The chosen scene is shared across variants (localStorage), so flipping between
 * variants compares the same scene.
 */
export function StageVariantBench({ variant }: { variant: StageVariant }) {
  const [scene, setScene] = useState<StageId>(() => {
    const s = localStorage.getItem('clearsky-music-jukebox-r3t-scene');
    return s === 'orrery' || s === 'constellation' || s === 'turntable' ? s : 'turntable';
  });
  const pick = (s: StageId) => {
    setScene(s);
    localStorage.setItem('clearsky-music-jukebox-r3t-scene', s);
  };
  return (
    <div className="relative h-full w-full">
      <NowPlayingStage key={`${scene}-${variant}`} stage={scene} variant={variant} />
      <div className="absolute top-3 left-1/2 z-10 flex -translate-x-1/2 gap-1 rounded-full border border-gold-500/30 bg-black/70 p-1 font-ui text-xs" role="tablist" aria-label="Scene">
        {SCENES.map((s) => (
          <button
            key={s.id}
            type="button"
            role="tab"
            aria-selected={scene === s.id}
            onClick={() => pick(s.id)}
            className={`rounded-full px-3 py-1 ${scene === s.id ? 'bg-gold-500 text-black' : 'text-paper hover:text-gold-100'}`}
          >
            {s.label}
          </button>
        ))}
      </div>
    </div>
  );
}
