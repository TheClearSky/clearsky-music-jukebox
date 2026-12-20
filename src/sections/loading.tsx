import { useMemo } from 'react';
import type { BarAddon } from '@/proto/bar';
import { usePrefs } from '@/prefs/prefs';
import { useSongSections } from './useSongSections';
import { RibbonA } from './variants';

/**
 * M9-R2 (feedback on m9r1-a: "before sections load, if section is turned on, show normal bar but maybe add some skeleton
 * loading, try multiple designs"). While the song's sections are still being found, the plain seek line stays exactly
 * as it is (it seeks and shows progress); one of these quiet loading looks sits on top of it, never catching the
 * pointer. Once ready, the painted ribbon (m9r1-a, with the scrub ghost) takes over. None of them follow the beat.
 *   a Shimmer      - a soft light band sweeps along the line
 *   b Ghost blocks - faint placeholder section blocks breathe on the line
 *   c Scanner      - a small tick runs from the playhead to the end, like the analyser reading ahead
 *   d Quiet words  - the line untouched; "Finding sections…" in small italics just under its right end
 *   e Paint-in     - a dotted line waits on the seek line; when ready the colours paint in from left to right
 */
export type LoadingLook = 'a' | 'b' | 'c' | 'd' | 'e';

/** Placeholder block widths for the ghost blocks (a typical song's rhythm of sections, in % of the line). */
const GHOST = [9, 14, 11, 7, 14, 11, 16, 9, 9];

export function SectionsLoading({ look }: { look: LoadingLook }) {
  const { status, t, dur } = useSongSections();
  const head = dur ? Math.min(1, t / dur) : 0;
  const blocks = useMemo(() => {
    let x = 0;
    return GHOST.map((w) => ((x += w), { left: x - w, w }));
  }, []);
  const { seekSections } = usePrefs();
  if (!seekSections || status !== 'finding') return null;
  return (
    <div className={`sx-load is-${look}`} role="status" aria-label="Finding the song’s sections">
      {look === 'a' && <span className="sx-load-shine" />}
      {look === 'b' && blocks.map((b, i) => <span key={i} className="sx-load-block" style={{ left: `${b.left}%`, width: `${b.w}%`, animationDelay: `${i * 0.12}s` }} />)}
      {look === 'c' && (
        <span className="sx-load-scan" style={{ left: `${head * 100}%`, right: 0 }}>
          <i />
        </span>
      )}
      {look === 'd' && <span className="sx-load-words">Finding sections<b>.</b><b>.</b><b>.</b></span>}
      {look === 'e' && <span className="sx-load-dots" />}
    </div>
  );
}

/** The seek addon for the app: loading look while finding, the painted ribbon when ready. */
export function SeekSections({ look }: { look: LoadingLook }) {
  return (
    <>
      <SectionsLoading look={look} />
      <RibbonA reveal={look === 'e'} />
    </>
  );
}

export const sectionsAddon = (look: LoadingLook): BarAddon => ({ className: 'sx-has-a', seek: <SeekSections look={look} /> });
