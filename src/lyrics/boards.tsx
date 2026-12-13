import { useEffect, useLayoutEffect, useState } from 'react';
import type { BarAddon } from '@/proto/bar';
import { ProtoA3 } from '@/proto/ProtoA3';
import { playerStore } from '@/player/player';
import { sectionsAddon } from '@/sections/loading';
import { DEMO_STATES, lyricsDemoState, startLyricsDemo, stopLyricsDemo, type DemoLyricsState } from './demo';
import { lyricsBoard, type LyricsLook, type SheetSkin } from './LyricsViews';
import { lyricsUi } from './ui';

/** The shell props a lyrics look adds, merged onto a bar addon the caller already passes (App: the sections). */
export function lyricsShellProps(look: LyricsLook, base: BarAddon, skin: SheetSkin = 'classic', pop = false) {
  const b = lyricsBoard(look, skin, pop);
  return {
    barAddon: { ...base, aside: <>{base.aside}{b.barAside}</>, top: <>{base.top}{b.barTop}</> } satisfies BarAddon,
    npLayer: b.npLayer,
    npTop: b.npTop,
    rootAddon: b.rootAddon,
  };
}

/**
 * M4-R1 boards: the app exactly as App.tsx builds it (same ProtoA3 props, the sections ribbon), plus one lyrics look.
 * a and c open in Now Playing with lyrics showing; b opens with the sheet; d shows its bar line (tap it for the sheet).
 */
export function LyricsBoardShell({ look, skin = 'classic' }: { look: LyricsLook; skin?: SheetSkin }) {
  const inNp = look === 'a' || look === 'c';
  useLayoutEffect(() => {
    lyricsUi.set(look !== 'd');
    return () => lyricsUi.set(false);
  }, [look]);
  // M4-R2 boards opened on their own (#/proto/m4r2-x, no picker header to start it): the demo song, mid-song.
  useEffect(() => {
    if (skin !== 'classic' && window.location.hash.startsWith('#/proto/') && !playerStore.get().track) startLyricsDemo('words', M4R2_START);
  }, [skin]);
  return <ProtoA3 mode="tokens" sentence="paper" soundVariant="final" square stageVariant="j" startNp={inNp} {...lyricsShellProps(look, sectionsAddon('e'), skin)} />;
}

/** Where the M4-R2 boards start the demo song: mid-song, just before the long line that wraps. */
const M4R2_START = 40;
/** Picker header for round m4r2: the same demo controls, starting mid-song. */
export const LyricsDemoToolsMid = () => <LyricsDemoTools startAt={M4R2_START} />;

/** Picker header for round m4r1: which lyrics state the silent demo song has. Leaving the round stops the demo. */
export function LyricsDemoTools({ startAt }: { startAt?: number } = {}) {
  const [s, setS] = useState<DemoLyricsState | ''>(() => {
    const q = new URLSearchParams(window.location.hash.split('?')[1] ?? '');
    const fromUrl = q.get('lyr') as DemoLyricsState | null;
    return fromUrl && fromUrl in DEMO_STATES ? fromUrl : (lyricsDemoState() ?? 'words');
  });
  useEffect(() => {
    const q = new URLSearchParams(window.location.hash.split('?')[1] ?? '');
    const at = Number(q.get('at'));
    if (s && (!playerStore.get().playing || lyricsDemoState())) startLyricsDemo(s, Number.isFinite(at) && at > 0 ? at : startAt);
    return () => stopLyricsDemo();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const pick = (v: string) => {
    setS(v as DemoLyricsState | '');
    if (v) startLyricsDemo(v as DemoLyricsState, 20);
    else stopLyricsDemo();
  };
  const btn = 'rounded-md border border-violet-300/40 px-2 py-1 hover:border-paper focus-visible:outline-2 focus-visible:outline-crystal';
  return (
    <span className="flex items-center gap-2 text-xs text-paper">
      <label className="flex items-center gap-1.5">
        Demo lyrics
        <select value={s} onChange={(e) => pick(e.target.value)} className="rounded-md border border-violet-300/40 bg-night-950 px-2 py-1 text-paper focus-visible:outline-2 focus-visible:outline-crystal">
          <option value="">Off (your own song)</option>
          {(Object.keys(DEMO_STATES) as DemoLyricsState[]).map((k) => (
            <option key={k} value={k}>
              {DEMO_STATES[k]}
            </option>
          ))}
        </select>
      </label>
      {s && (
        <button type="button" onClick={() => startLyricsDemo(s, 0)} className={btn}>
          From 0:00
        </button>
      )}
    </span>
  );
}
