import { useEffect, useRef, useState } from 'react';
import { getSideAnalyser, getStageAnalyser } from '@/player/player';
import { reducedMotion as prefersReducedMotion } from '@/prefs/prefs';
import type { SceneFactory } from './engine';
import { songLoudness } from './songLoudness';
import type { StageVariant } from './variants';

/**
 * Hosts one Now Playing stage. Adapted from watch-together's CinemaBackdrop.tsx (MIT, same author): a fresh canvas
 * per mount (a disposed renderer forces its context lost), three.js loaded on demand in its own chunk, drawing only
 * while on screen and the tab is visible, a fade-in after the first frame, and nothing at all if WebGL fails (the CSS
 * night gradient behind stays). `paused` lets a covering panel or a collapsed sheet stop drawing too. `variant` picks the
 * colour-and-motion profile (variants.ts; default 'a').
 */
export function StageHost({ load, paused = false, className, variant }: { load: () => Promise<SceneFactory>; paused?: boolean; className?: string; variant?: StageVariant }) {
  const hostRef = useRef<HTMLDivElement>(null);
  const pausedRef = useRef(paused);
  const updateRef = useRef<() => void>(() => {});
  const [failed, setFailed] = useState(false);
  // Bumped when the live stage loses its WebGL context (GPU reset, too many contexts): the stage is rebuilt on a fresh
  // canvas instead of staying frozen or blank.
  const [gen, setGen] = useState(0);

  useEffect(() => {
    pausedRef.current = paused;
    updateRef.current();
  }, [paused]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const canvas = document.createElement('canvas');
    const reducedMotion = prefersReducedMotion(); // the in-app Motion setting, else the system's
    Object.assign(canvas.style, { display: 'block', width: '100%', height: '100%', opacity: '0', transition: reducedMotion ? '' : 'opacity 1.4s ease', touchAction: 'pan-y' });
    host.appendChild(canvas);
    let cancelled = false;
    let stage: import('./engine').Stage | null = null;
    const loudness = songLoudness();
    const cleanups: (() => void)[] = [loudness.stop];
    let lostTimer = 0;
    const onLost = (e: Event) => {
      if (cancelled) return; // our own dispose forces a context loss too
      e.preventDefault();
      console.warn('[StageHost] WebGL context lost; rebuilding the stage');
      lostTimer = window.setTimeout(() => setGen((g) => g + 1), 300);
    };
    canvas.addEventListener('webglcontextlost', onLost);

    void Promise.all([import('./engine'), load()])
      .then(([{ createStage }, factory]) => {
        if (cancelled) return;
        stage = createStage(canvas, factory, {
          reducedMotion,
          analyser: getStageAnalyser,
          sideAnalyser: getSideAnalyser,
          variant,
          loudness: loudness.get,
          onLift: (db) => (host.dataset.lift = db.toFixed(1)), // (for the browser test and for a look by hand)
        });
        const s = stage;
        const size = () => {
          const r = canvas.getBoundingClientRect();
          s.resize(r.width, r.height);
        };
        size();
        const ro = new ResizeObserver(size);
        ro.observe(canvas);
        let onScreen = true;
        const update = () => (onScreen && !pausedRef.current && document.visibilityState === 'visible' ? s.resume() : s.pause());
        updateRef.current = update;
        const io = new IntersectionObserver((entries) => {
          onScreen = entries.some((e) => e.isIntersecting);
          update();
        });
        io.observe(canvas);
        document.addEventListener('visibilitychange', update);
        update();
        cleanups.push(() => {
          ro.disconnect();
          io.disconnect();
          document.removeEventListener('visibilitychange', update);
        });
        // Fade in only once the shaders are compiled and a first frame is on the canvas.
        void s.ready.then(() =>
          requestAnimationFrame(() => {
            if (!cancelled) canvas.style.opacity = '1';
          }),
        );
      })
      .catch((e: unknown) => {
        if (cancelled) return;
        console.warn('[StageHost] stage unavailable:', e);
        setFailed(true);
      });
    return () => {
      cancelled = true;
      clearTimeout(lostTimer);
      canvas.removeEventListener('webglcontextlost', onLost);
      for (const c of cleanups) c();
      stage?.dispose();
      canvas.remove();
    };
  }, [load, variant, gen]);

  return (
    <div className={className} style={{ position: 'absolute', inset: 0, overflow: 'hidden', background: 'radial-gradient(ellipse at 50% 35%, #1a1450 0%, #00001c 55%, #000 100%)' }}>
      {!failed && <div ref={hostRef} aria-hidden style={{ position: 'absolute', inset: 0 }} />}
    </div>
  );
}
