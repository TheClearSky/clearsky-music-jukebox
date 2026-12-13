import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import type { BarAddon } from '@/proto/bar';
import { reducedMotion, usePrefs } from '@/prefs/prefs';
import { demoStore, DEMO_SONGS, startDemo, type DemoId } from './demo';
import {
  SECTION_NAME, SECTION_STYLE, clock, dropCountdown, highlights, jumpLabel, nextUp, progressIn, quickActions, sectionAt, sectionName, smartSkip, type DisplaySection, type Highlight, type SectionKind,
} from './sections';
import { jump, useSongSections } from './useSongSections';
import './sections.css';

/**
 * M9 WP4 picker round m9r1: five song-section designs, each on the real app shell (ProtoA3 as App.tsx renders it).
 * They differ in WHERE the sections show and HOW you jump, not in colour:
 *   a  Painted ribbon  - the progress ribbon itself is painted in sections; tap a segment = its start, drag = scrub
 *   b  Named lane      - a lane of named blocks right above the ribbon; tap a block
 *   c  Smart skip      - no map: "Chorus · Drop in 0:12" under the artist + ONE button that changes with the song
 *   d  Section chips   - Now Playing gets a scrolling row of section chips and quick actions; the bar stays as today
 *   e  Highlight pins  - only the moments that matter (chorus, drop, hook) pinned on the ribbon; build-ups drawn as a
 *                        rising wedge and a "Drop in 0:08" countdown you can tap
 * Every design shows nothing (or a quiet "Finding sections…") until the analysis exists, and never offers a jump then.
 */
const pct = (x: number, dur: number) => `${(100 * Math.min(Math.max(x, 0), dur)) / dur}%`;
const fill = (k: SectionKind) => SECTION_STYLE[k].fill;
const vars = (k: SectionKind, extra: Record<string, string | number> = {}) => ({ ['--sx-fill' as string]: fill(k), ['--sx-tile' as string]: SECTION_STYLE[k].tile, ...extra }) as CSSProperties;

/* ---------- small icons (currentColor) ---------- */
const Bolt = ({ size = 12 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden fill="currentColor">
    <path d="M13.5 2L4 13.5h6.5L9 22l11-13h-7z" />
  </svg>
);
const Diamond = ({ size = 10 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden fill="currentColor">
    <path d="M12 2l9 10-9 10-9-10z" />
  </svg>
);
const Note = ({ size = 11 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden fill="currentColor">
    <path d="M9 3v12.3A3.5 3.5 0 1 0 11 18.5V8h7V3z" />
  </svg>
);
const SkipIcon = ({ size = 14 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden fill="currentColor">
    <path d="M3 5l8 7-8 7zM12 5l8 7-8 7z" />
  </svg>
);

/** The element's width, following resizes. A callback ref: the element may appear only once the sections are ready. */
function useWidth<T extends HTMLElement>(): [T | null, (el: T | null) => void, number] {
  const [el, setEl] = useState<T | null>(null);
  const [w, setW] = useState(0);
  useLayoutEffect(() => {
    if (!el) return;
    setW(el.clientWidth);
    const ro = new ResizeObserver(() => setW(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, [el]);
  return [el, setEl, w];
}

/* =====================================================================================================
 * A · Painted ribbon: the glow bar's progress ribbon is painted section by section (played = full colour, ahead =
 * dimmed). Pointer: a TAP on a segment jumps to that section's start; a DRAG scrubs freely (the label of the section
 * under the finger follows it). Keyboard: Tab through the segments (Enter jumps); the normal seek slider is still
 * there underneath for arrow-key seeking.
 * ===================================================================================================== */
export function RibbonA({ reveal }: { reveal?: boolean } = {}) {
  const { status, secs, t, dur } = useSongSections();
  const [box, ref, w] = useWidth<HTMLDivElement>();
  const [tip, setTip] = useState<{ x: number; time: number; drag: boolean } | null>(null);
  const press = useRef<{ x0: number; moved: boolean } | null>(null);
  const { seekSections } = usePrefs();
  // "the setting to turn it off doesnt work" (the picker boards ignored it): the ribbon itself obeys it.
  if (!seekSections || status !== 'ready' || !dur) return null;
  const timeAt = (clientX: number) => {
    // "seek ... shows a bit on the left of where im clicking". The picker draws the app SCALED, so screen
    // pixels (getBoundingClientRect) and layout pixels (left: …px) differ: work in a 0..1 fraction, place in layout px.
    const r = box!.getBoundingClientRect();
    const f = r.width ? Math.min(Math.max((clientX - r.left) / r.width, 0), 1) : 0;
    return { x: f * box!.clientWidth, time: f * dur };
  };
  const down = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    press.current = { x0: e.clientX, moved: false };
    setTip({ ...timeAt(e.clientX), drag: false });
  };
  const move = (e: ReactPointerEvent<HTMLDivElement>) => {
    const p = press.current;
    if (p && Math.abs(e.clientX - p.x0) > 6) p.moved = true;
    if (p || e.pointerType === 'mouse') setTip({ ...timeAt(e.clientX), drag: !!p?.moved });
  };
  const up = (e: ReactPointerEvent<HTMLDivElement>) => {
    const p = press.current;
    press.current = null;
    if (!p) return;
    const { time } = timeAt(e.clientX);
    if (p.moved) jump(time);
    else jump(sectionAt(secs, time)!.start);
    setTip(e.pointerType === 'mouse' ? { ...timeAt(e.clientX), drag: false } : null);
  };
  const tipSec = tip ? sectionAt(secs, tip.time) : null;
  return (
    <div
      ref={ref}
      className={`sx-a ${reveal ? 'is-reveal' : ''}`}
      role="group"
      aria-label="Song sections: tap one to jump to its start, drag to seek"
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={up}
      onPointerCancel={() => ((press.current = null), setTip(null))}
      onPointerLeave={(e) => e.pointerType === 'mouse' && !press.current && setTip(null)}
    >
      {secs.map((s) => {
        const p = progressIn(s, t);
        return (
          <button
            key={s.i}
            type="button"
            className="sx-a-seg"
            data-on={(tipSec === s && !tip?.drag) || undefined}
            style={{ left: pct(s.start, dur), width: pct(s.end - s.start, dur), ...vars(s.label, { '--p': `${p * 100}%`, '--sx-i': Math.round((s.start / dur) * 700) }) }}
            aria-label={jumpLabel(sectionName(s), s.start)}
            aria-current={p > 0 && p < 1 ? 'true' : undefined}
            onClick={(e) => e.detail === 0 && jump(s.start)}
          >
            <span className="sx-a-paint" />
          </button>
        );
      })}
      {secs.filter((s) => s.label === 'drop').map((s) => (
        <span key={`d${s.i}`} className="sx-a-drop" style={{ left: pct(s.start, dur) }} aria-hidden />
      ))}
      {tip?.drag && w > 0 && (
        <>
          <span className="sx-a-wash" style={{ left: Math.min(tip.x, (t / dur) * w), width: Math.abs(tip.x - (t / dur) * w) }} aria-hidden />
          <span className="sx-a-ghost" style={{ left: tip.x }} aria-hidden />
        </>
      )}
      <span className="sx-a-head" style={{ left: pct(t, dur) }} aria-hidden />
      {tip && tipSec && (
        <span className="sx-a-tip" style={{ left: Math.min(Math.max(tip.x, 70), Math.max(70, w - 70)) }} aria-hidden>
          <i style={{ background: fill(tipSec.label) }} />
          {tip.drag ? `${clock(tip.time)} · ${sectionName(tipSec)}` : `${sectionName(tipSec)} · ${clock(tipSec.start)}`}
        </span>
      )}
    </div>
  );
}

/* =====================================================================================================
 * B · Named lane: a lane of section blocks with their names sits right above the ribbon, inside the bar. The playing
 * block is outlined; a hairline marks the position. Runs of one label are merged; narrow blocks show an initial or
 * nothing (they stay buttons with full names for screen readers and a tooltip).
 * ===================================================================================================== */
export function LaneB() {
  const { status, secs, t, dur } = useSongSections();
  const [, ref, w] = useWidth<HTMLDivElement>();
  const cur = sectionAt(secs, t);
  return (
    <div ref={ref} className="sx-b" role="group" aria-label="Song sections">
      {status === 'finding' && <p className="sx-wait sx-b-wait">Finding sections…</p>}
      {status === 'ready' &&
        dur > 0 &&
        secs.map((s) => {
          const px = ((s.end - s.start) / dur) * w;
          const name = sectionName(s);
          const text = px >= 30 + name.length * 6.4 ? name : px >= 22 + SECTION_NAME[s.label].length * 6.4 ? SECTION_NAME[s.label] : px >= 18 ? SECTION_NAME[s.label][0] : '';
          return (
            <button
              key={s.i}
              type="button"
              className={`sx-b-blk is-${s.label}`}
              style={{ left: pct(s.start, dur), width: pct(s.end - s.start, dur), ...vars(s.label) }}
              aria-label={jumpLabel(name, s.start)}
              aria-current={s === cur ? 'true' : undefined}
              title={`${name} · ${clock(s.start)}`}
              onClick={() => jump(s.start)}
            >
              {s.label === 'drop' && px >= 40 && <Bolt size={10} />}
              {text && <span>{text}</span>}
            </button>
          );
        })}
      {status === 'ready' && dur > 0 && <span className="sx-b-head" style={{ left: pct(t, dur) }} aria-hidden />}
    </div>
  );
}

/* =====================================================================================================
 * C · Smart skip: no map at all. Under the artist: "Chorus · Drop in 0:12". One button changes with the song:
 * Skip intro -> Skip to chorus -> Skip to drop -> Skip outro; it hides when nothing is worth skipping to.
 * PC: in the bar before Sound. Phone: it floats above the bar's right end (like a video player's "Skip intro").
 * ===================================================================================================== */
export function NowLineC() {
  const { status, secs, t } = useSongSections();
  if (status === 'finding') return <span className="sx-c-line sx-wait">Finding sections…</span>;
  if (status !== 'ready') return null;
  const cur = sectionAt(secs, t)!;
  const nx = nextUp(secs, t);
  return (
    <span className="sx-c-line">
      <i style={{ background: fill(cur.label) }} aria-hidden />
      <b>{sectionName(cur)}</b>
      {nx && (
        <span className="sx-c-next">
          {' '}
          · {SECTION_NAME[nx.sec.label]} in {clock(nx.inSec)}
        </span>
      )}
    </span>
  );
}
export function SkipC() {
  const { status, secs, t, dur } = useSongSections();
  if (status !== 'ready') return null;
  const s = smartSkip(secs, t, dur);
  if (!s) return null;
  return (
    <button
      key={`${s.kind}-${s.time}`}
      type="button"
      className={`sx-c-skip is-${s.kind}`}
      onClick={() => jump(s.time)}
      aria-label={s.kind === 'outro' ? 'Skip outro, to the next song' : `${s.label}: jump to ${s.target.toLowerCase()}, ${clock(s.time)}`}
    >
      {s.kind === 'drop' ? <Bolt size={14} /> : <SkipIcon size={13} />}
      <span>{s.label}</span>
    </button>
  );
}

/* =====================================================================================================
 * D · Section chips in Now Playing: the bar stays exactly as today. The big screen gets a row of chips (name + start
 * time) that scrolls to keep the playing one centred; the playing chip shows how far through it you are. Quick
 * actions on the right: Skip intro, Next chorus, Next drop, Play the hook. (This board opens Now Playing.)
 * ===================================================================================================== */
export function ChipsD() {
  const { status, secs, a, t } = useSongSections();
  const row = useRef<HTMLDivElement>(null);
  const cur = sectionAt(secs, t);
  useEffect(() => {
    const r = row.current, chip = r?.querySelector<HTMLElement>('[aria-current="true"]');
    if (!r || !chip) return;
    r.scrollTo({ left: chip.offsetLeft - r.clientWidth / 2 + chip.offsetWidth / 2, behavior: reducedMotion() ? 'auto' : 'smooth' });
  }, [cur?.i, status]);
  if (status === 'none') return null;
  const acts = a && status === 'ready' ? quickActions(secs, a, t) : [];
  return (
    <div className="sx-d" role="group" aria-label="Song sections">
      <div className="sx-d-head">
        <span className="px-cap sx-d-cap">Sections</span>
        <div className="sx-d-acts">
          {acts.map((x) => (
            <button key={x.id} type="button" className={`sx-d-act is-${x.id}`} onClick={() => jump(x.time)} aria-label={x.aria}>
              {x.id === 'drop' ? <Bolt size={12} /> : x.id === 'hook' ? <Note size={12} /> : <SkipIcon size={11} />}
              {x.label}
            </button>
          ))}
        </div>
      </div>
      {status === 'finding' ? (
        <p className="sx-wait sx-d-wait">Finding sections…</p>
      ) : (
        <div ref={row} className="sx-d-row">
          {secs.map((s) => {
            const on = s === cur;
            return (
              <button
                key={s.i}
                type="button"
                className={`sx-d-chip is-${s.label}`}
                style={vars(s.label, { '--p': `${progressIn(s, t) * 100}%` })}
                aria-current={on ? 'true' : undefined}
                aria-label={jumpLabel(sectionName(s), s.start)}
                onClick={() => jump(s.start)}
              >
                {s.label === 'drop' && <Bolt size={11} />}
                <b>{sectionName(s)}</b>
                <small>{clock(s.start)}</small>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

/* =====================================================================================================
 * E · Highlight pins: only the moments people skip to, pinned under the ribbon: a bolt for each drop, a diamond for
 * each chorus, a note for the hook (pins closer than 3.5 % of the song keep the strongest). A drop's build-up rises as
 * a wedge on the ribbon, and in its last seconds a "Drop in 0:08 · Skip" chip appears over the drop pin.
 * ===================================================================================================== */
export function PinsE() {
  const { status, secs, a, t, dur } = useSongSections();
  const hs = useMemo(() => (a && dur ? highlights(secs, a, dur * 0.035) : []), [a, secs, dur]);
  const [, ref, w] = useWidth<HTMLDivElement>();
  const [, chipRef, cw] = useWidth<HTMLButtonElement>();
  if (status !== 'ready' || !dur) return null;
  const cd = dropCountdown(hs, t);
  // The countdown sits centred over its drop pin, kept 8 px inside the bar's ends.
  const cdLeft = cd ? Math.min(Math.max((cd.drop.time / dur) * w - cw / 2, 8), Math.max(8, w - cw - 8)) : 0;
  const icon = (h: Highlight) => (h.kind === 'drop' ? <Bolt size={13} /> : h.kind === 'chorus' ? <Diamond size={9} /> : <Note size={10} />);
  return (
    <div ref={ref} className="sx-e" role="group" aria-label="Song highlights">
      {hs
        .filter((h) => h.kind === 'drop' && h.buildStart !== null && h.buildStart < h.time)
        .map((h) => (
          <span key={`w${h.time}`} className="sx-e-build" style={{ left: pct(h.buildStart!, dur), width: pct(h.time - h.buildStart!, dur) }} aria-hidden />
        ))}
      {hs.map((h) => (
        <button
          key={`${h.kind}${h.time}`}
          type="button"
          className={`sx-e-pin is-${h.kind}`}
          data-past={h.time <= t || undefined}
          style={{ left: pct(h.time, dur), ...vars(h.kind) }}
          aria-label={jumpLabel(h.name, h.time)}
          title={`${h.name} · ${clock(h.time)}`}
          onClick={() => jump(h.time)}
        >
          <span className="sx-e-stem" aria-hidden />
          <span className="sx-e-mark">{icon(h)}</span>
        </button>
      ))}
      {cd && (
        <button
          ref={chipRef}
          type="button"
          className="sx-e-count"
          style={{ left: cdLeft, visibility: cw ? undefined : 'hidden' }}
          onClick={() => jump(cd.drop.time)}
          aria-label={`${cd.drop.name} in ${Math.ceil(cd.inSec)} seconds. Skip to it`}
        >
          <Bolt size={12} />
          {SECTION_NAME.drop} in {clock(Math.ceil(cd.inSec))}
          <span className="sx-e-skip">Skip</span>
        </button>
      )}
    </div>
  );
}

/* ---------- board wiring ---------- */

/** `#/proto/m9r1-a?demo=demo-1&at=40&finding=2500` (or the same on #/picker): start a demo song on mount. */
export function DemoFromUrl() {
  useEffect(() => {
    const q = new URLSearchParams(window.location.hash.split('?')[1] ?? '');
    const id = q.get('demo') as DemoId | null;
    if (!id || !DEMO_SONGS.some((s) => s.id === id) || demoStore.get().id === id) return;
    void startDemo(id, { at: Number(q.get('at') ?? 0) || 0, findingMs: Number(q.get('finding') ?? 0) || 0 });
  }, []);
  return null;
}

export type SectionsBoard = { barAddon?: BarAddon; npAddon?: ReactNode; startNp?: boolean };
export const SECTION_BOARDS: Record<'a' | 'b' | 'c' | 'd' | 'e', SectionsBoard> = {
  a: { barAddon: { className: 'sx-has-a', seek: <RibbonA /> } },
  b: { barAddon: { className: 'sx-has-b', top: <LaneB /> } },
  c: { barAddon: { className: 'sx-has-c', under: <NowLineC />, aside: <SkipC /> } },
  d: { npAddon: <ChipsD />, startNp: true },
  e: { barAddon: { className: 'sx-has-e', seek: <PinsE /> } },
};

export type { DisplaySection };
