import { useMemo } from 'react';
import { useAnalysis } from '@/analysis/analysisService';
import type { SongAnalysis } from '@/analysis/model';
import { player, usePlayerSel, useTrack } from '@/player/player';
import { useDemo } from './demo';
import { displaySections, type DisplaySection } from './sections';

/**
 * The playing song's sections for the WP4 designs. `status`: 'none' (nothing loaded), 'finding' (no analysis yet: the
 * designs show nothing or a quiet line and NEVER offer a jump), 'ready'. A missing analysis is queued first in the
 * background analyser. The demo song (picker boards) uses its bundled analysis.
 */
export type SongSections = { status: 'none' | 'finding' | 'ready'; a: SongAnalysis | null; secs: DisplaySection[]; t: number; dur: number };

export function useSongSections(): SongSections {
  const track = useTrack();
  const demo = useDemo();
  const isDemo = demo.track !== null && track === demo.track;
  const real = useAnalysis(isDemo ? null : track, { request: true });
  const a = isDemo ? (demo.ready ? demo.analysis : null) : real && track && real.trackKey === track.trackKey ? real : null;
  const t = usePlayerSel((s) => s.position);
  const playerDur = usePlayerSel((s) => s.duration);
  const dur = playerDur || (a?.durationSec ?? 0) || (track ? track.durationMs / 1000 : 0);
  const secs = useMemo(() => (a ? displaySections(a) : []), [a]);
  return { status: !track ? 'none' : a && secs.length ? 'ready' : 'finding', a, secs, t, dur };
}

/** Jump the player to `sec` (a section start, a drop, the song's end for Skip outro). */
export const jump = (sec: number) => player.seek(sec);
