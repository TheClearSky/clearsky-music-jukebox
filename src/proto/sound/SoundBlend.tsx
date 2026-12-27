import { EffectsRow } from '@/effects/EffectsRow';
import { useEffect, useRef, useState, type RefObject } from 'react';
import { EQ_FREQS, EQ_MAX_DB, HIGHCUT, LOWCUT, PRESETS, fmtHz, isNeutral, type Sound } from '@/player/sound';
import { CTL, TOUCH_PAN_Y, bandKey, dbText, rmsDb, setBand, setPos, shortHz, lockAria, sliderAria, sliderKey, useDrag, useSoundTarget, useSpectrumLoop, useTargetSound, xOfHz, type Ctl, type CtlKey } from './shared';
import { drawVu } from './SoundConsole';
import { AUR_N, Comet, Curtain, OC, ORBITS, PitchMoon, SKY_SPAN, XS, drawSky, O0, O1, oAng, oArc, oPt, ringR, yOfDb } from './SoundSky';
import './sound-designs.css';

/**
 * R3v Sound panel: the R3s notes merged into one panel (2026-12-12).
 *  - Console (a): "best effects on and level design" -> the rocker switch + needle level meter head.
 *  - Playground (b): "best scenes, but call it presets ... more compact cleaner and smaller, i dont wanna scroll" ->
 *    the picture tiles, small, all on screen, no sideways scroll.
 *  - Night Sky (c): "best equalizer" -> the constellation; stars get a bigger hover area and turn into a knob on hover
 *    ("try multiple designs, it should animate smoothly"): `star` = halo | cap | lens. "the orbits should be called
 *    effects"; holding an orbit lights its row and the reverse; a row is itself a drag surface (left/down = less,
 *    up/right = more). "keep pitch when changing speed" is a bigger lock between pitch and speed: `lock` =
 *    padlock | tidal | bolt.
 *  - Classic (z): "the ease of use of straight sliders in filters and effects but looking as pretty as night sky" ->
 *    `effects` = 'orbits' (rows fill like sliders) or 'tracks' (straight star-track sliders for filters + effects).
 */
export type StarLook = 'halo' | 'cap' | 'lens';
export type LockLook = 'padlock' | 'tidal' | 'bolt';
/**
 * R3w (the R3v notes, 2026-12-12; picked A): `v2` = no low/high-cut tracks (the sky's curtains have them), a
 * quick reset on every effect, a smaller padlock whose chains meet the boxes, squarer corners to match the title
 * card. `presets` = 'tiles' (R3v) | 'caption' (tiles + EQ curve + a line saying what the active one does) |
 * 'sleeves' (record sleeves; the record slides out) | 'list' (thumbnail + name + what it does).
 * `effects` 'compact' = two columns of short tracks; 'lines' = one line per effect.
 */
/** 'squares' (R3x, feedback on R3w b: "remove the disk ... i dont like 2 liner preset names, maybe make the squares a bit
 * bigger and reword so it fits"): bigger square pictures, one-line names (short wording; the full name is the label);
 * 'squaresCap' adds R3w a's line saying what the active one does. */
export type PresetLook = 'tiles' | 'caption' | 'sleeves' | 'list' | 'squares' | 'squaresCap' | 'final';
/** 'final' (picked R3x a: "can we fit "slow+reverb", also, add the caption"): R3x a's two rows of squares + caption. */
const FINALNAME: Record<string, string> = { hall: 'Big hall', slowed: 'Slow+reverb', custom: 'Custom' };
const SHORTNAME: Record<string, string> = { hall: 'Big hall', slowed: 'Slowed', custom: 'Custom' };
export type BlendOpts = { star: StarLook; lock: LockLook; effects: 'orbits' | 'tracks' | 'compact' | 'lines'; presets?: PresetLook; v2?: boolean };

const DESC: Record<string, string> = {
  flat: 'The song exactly as it was mixed',
  bass: 'More low end: kick and bass forward',
  treble: 'Crisper top: cymbals and air',
  vocal: 'Voices forward, mids lifted',
  night: 'Softer and warmer for quiet listening',
  radio: 'Thin and boxy, like an old radio',
  water: 'Muffled, as if heard from under water',
  hall: 'A big room around the band',
  space: 'Long repeats drifting into space',
  slowed: 'Slower and deeper, washed in reverb',
  nightcore: 'Faster and higher, bright',
  chipmunk: 'Pitched up, same speed',
  deep: 'Pitched down, same speed',
  mono: 'Both speakers play the same sound',
  custom: 'Your own settings',
};

const SHORT: Record<string, string> = {
  flat: 'As it was mixed', bass: 'Kick and bass forward', treble: 'Crisp cymbals and air', vocal: 'Voices forward',
  night: 'Soft and warm', radio: 'Thin, like an old radio', water: 'Muffled, from below', hall: 'A big room around it',
  space: 'Repeats drifting away', slowed: 'Slower, deeper, washed', nightcore: 'Faster, higher, bright',
  chipmunk: 'Higher, same speed', deep: 'Lower, same speed', mono: 'Same in both ears', custom: 'Your own settings',
};

export function SoundBlend({ star, lock, effects, presets = 'tiles', v2 = false }: BlendOpts) {
  const sound = useSoundTarget();
  const s = useTargetSound();
  const flat = isNeutral(s);
  const root = useRef<HTMLDivElement>(null);
  const skyCv = useRef<HTMLCanvasElement>(null);
  const vuRef = useRef<HTMLCanvasElement>(null);
  const anim = useRef({ aur: new Float32Array(AUR_N), needle: -60 });
  const [hot, setHot] = useState<CtlKey | null>(null);
  useSpectrumLoop(root, (f) => {
    drawSky(skyCv.current, f, anim.current.aur);
    const a = anim.current;
    a.needle += ((f ? rmsDb(f) : -60) - a.needle) * Math.min(1, (f?.dt ?? 1) * 7);
    drawVu(vuRef.current, a.needle);
  });
  return (
    <div className={`xs xb xb-star-${star} xb-lock-${lock} xb-fx-${effects} xb-pre-${presets} ${v2 ? 'xb-v2' : ''}`} ref={root}>
      <div className="xc-head xb-head">
        <button type="button" {...lockAria(sound)} role="switch" aria-checked={s.on} onClick={() => sound.set({ on: !s.on, preset: s.preset })} className="xc-power">
          <span className="xc-rocker" aria-hidden>
            <span />
          </span>
          <span className="xc-power-text">
            <b>{s.on ? 'Effects on' : 'Effects off'}</b>
            <small>{!s.on ? 'original sound' : sound.locked ? 'as its owner set it' : 'tap for the original sound'}</small>
          </span>
        </button>
        <div className="xc-vu" title="Output level">
          <canvas ref={vuRef} aria-hidden />
          <span>Level</span>
        </div>
        <button type="button" {...lockAria(sound)} onClick={() => sound.preset('flat')} disabled={flat} className="xb-reset">
          Reset
        </button>
      </div>

      <h3 className="xs-h">
        Presets {!sound.locked && <span>one tap sets everything</span>}
      </h3>
      <Presets s={s} look={presets} />

      <div className={s.on ? 'xs-body' : 'xs-body xs-off'} inert={!s.on}>
        <h3 className="xs-h">
          Equalizer {!sound.locked && <span>hover a star to turn it into a knob: drag up or down, or scroll</span>}
        </h3>
        <BlendSky s={s} canvasRef={skyCv} look={star} />
        <div className="xs-legend" aria-hidden>
          <span>← bass</span>
          <span>mids</span>
          <span>treble →</span>
        </div>

        {effects === 'tracks' && !v2 && (
          <>
            <h3 className="xs-h">
              Filters {!sound.locked && <span>or drag the curtains in the sky</span>}
            </h3>
            <div className="xb-tracks">
              {[CTL.lowcut, CTL.highcut].map((c) => (
                <Track key={c.key} c={c} s={s} hot={hot} setHot={setHot} />
              ))}
            </div>
          </>
        )}

        <h3 className="xs-h">
          Effects {!sound.locked && <span>{effects === 'orbits' ? 'drag a moon round its ring, or drag a row: left or down = less, up or right = more' : v2 ? 'drag along a line; ↺ puts one back' : 'drag along a line, or anywhere on its row'}</span>}
        </h3>
        {effects === 'orbits' ? (
          <BlendOrbits s={s} hot={hot} setHot={setHot} />
        ) : (
          <div className={`xb-tracks is-${effects}`}>
            {ORBITS.map((c) => (
              <Track key={c.key} c={c} s={s} hot={hot} setHot={setHot} reset={v2} />
            ))}
            {v2 && <Track c={CTL.pan} s={s} hot={hot} setHot={setHot} reset />}
            {v2 && (
              <label className="xb-auto">
                <input type="checkbox" checked={s.autoPan} disabled={sound.locked} onChange={(e) => sound.set({ autoPan: e.target.checked })} />
                <span className="xb-auto-box" aria-hidden>
                  <svg viewBox="0 0 16 16" width="13" height="13">
                    <path d="M3 8.5l3.2 3L13 4.5" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                </span>
                <span>
                  <b>Auto pan</b> <small>the music circles from ear to ear; best on headphones</small>
                </span>
              </label>
            )}
          </div>
        )}

        {v2 && <EffectsRow />}

        <h3 className="xs-h">
          Pitch & speed <span>the lock decides whether speed moves the pitch</span>
        </h3>
        <div className="xb-time">
          <PitchMoon s={s} />
          <KeepLock s={s} look={lock} v2={v2} />
          <Comet s={s} keepToggle={false} />
        </div>
      </div>
    </div>
  );
}

/* ---------- presets ---------- */
function Presets({ s, look }: { s: Sound; look: PresetLook }) {
  const sound = useSoundTarget();
  const custom = s.preset === 'custom';
  const active = PRESETS.find((p) => p.id === s.preset);
  const items = [...PRESETS.map((p) => ({ id: p.id, name: p.name, eq: p.set.eq })), { id: 'custom', name: custom ? 'Custom (yours)' : 'Custom', eq: s.eq }];
  return (
    <>
      <div className={`xb-presets is-${look}${look === 'squaresCap' || look === 'final' ? ' is-squares' : ''}`} role="radiogroup" aria-label="Presets">
        {items.map((p) => {
          const isCustom = p.id === 'custom';
          const on = s.preset === p.id;
          const inner = (
            <>
              {look === 'sleeves' ? (
                // the record sits behind its sleeve (siblings, so it can slide out from under it)
                <span className="xb-sleeve" aria-hidden>
                  <span className="xb-disc" />
                  <span className="xp-art xb-art" data-p={p.id} />
                </span>
              ) : (
                <span className="xp-art xb-art" data-p={p.id} aria-hidden>
                  {look === 'caption' && <EqLine eq={p.eq} />}
                </span>
              )}
              <span className="xb-tile-text">
                <span className="xb-tile-name">{look === 'final' ? (FINALNAME[p.id] ?? p.name) : look.startsWith('squares') ? (SHORTNAME[p.id] ?? p.name) : p.name}</span>
                {look === 'list' && <span className="xb-tile-desc">{SHORT[p.id]}</span>}
              </span>
            </>
          );
          return isCustom ? (
            <div key={p.id} className="xb-tile is-custom" data-on={on || undefined} aria-hidden={!on}>
              {inner}
            </div>
          ) : (
            <button key={p.id} type="button" {...lockAria(sound)} role="radio" aria-checked={on} aria-label={p.name} onClick={() => sound.preset(p.id)} className="xb-tile" title={`${p.name}: ${DESC[p.id]}`}>
              {inner}
            </button>
          );
        })}
      </div>
      {(look === 'caption' || look === 'squaresCap' || look === 'final') && (
        <p className="xb-pre-cap" aria-live="polite">
          <b>{active?.name ?? (custom ? 'Custom' : 'Flat')}</b> {!active && custom && sound.locked !== undefined ? 'Their own settings' : DESC[active?.id ?? (custom ? 'custom' : 'flat')]}
        </p>
      )}
    </>
  );
}

/** The preset's EQ as a tiny constellation line laid over its picture. */
function EqLine({ eq }: { eq?: number[] }) {
  const g = eq ?? EQ_FREQS.map(() => 0);
  const pts = g.map((v, i) => [4 + (i / 9) * 92, 50 - (v / EQ_MAX_DB) * 38] as const);
  return (
    <svg viewBox="0 0 100 100" preserveAspectRatio="none" className="xb-eqline">
      <polyline points={pts.map((q) => q.join(',')).join(' ')} vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

/* ---------- the sky: stars that become knobs ---------- */
function BlendSky({ s, canvasRef, look }: { s: Sound; canvasRef: RefObject<HTMLCanvasElement | null>; look: StarLook }) {
  const lowX = s.lowcut <= LOWCUT.min ? 0 : xOfHz(s.lowcut);
  const highX = s.highcut >= HIGHCUT.max ? 1 : xOfHz(s.highcut);
  const line = XS.map((x, i) => `${(x * 1000).toFixed(1)},${(yOfDb(s.eq[i]) * 10).toFixed(1)}`).join(' ');
  return (
    <div className="xs-sky xb-sky">
      <canvas ref={canvasRef} className="xs-sky-cv" aria-hidden />
      <svg viewBox="0 0 1000 1000" preserveAspectRatio="none" className="xs-sky-svg" aria-hidden>
        <line x1="0" x2="1000" y1={yOfDb(0) * 10} y2={yOfDb(0) * 10} className="xs-horizon" />
        <polyline points={line} className="xs-const" />
      </svg>
      <span className="xs-hz0" style={{ top: `${yOfDb(0)}%` }} aria-hidden>
        horizon 0 dB
      </span>
      {EQ_FREQS.map((f, i) => (
        <KnobStar key={f} i={i} s={s} hidden={XS[i] < lowX || XS[i] > highX} look={look} />
      ))}
      <Curtain side="low" s={s} x={lowX} />
      <Curtain side="high" s={s} x={highX} />
      {EQ_FREQS.map((f, i) => (
        <span key={f} className="xs-star-hz" style={{ left: `${XS[i] * 100}%` }} aria-hidden>
          {shortHz(f)}
        </span>
      ))}
    </div>
  );
}

const STAR_PATH = 'M0,-10 C1,-2 2,-1 10,0 C2,1 1,2 0,10 C-1,2 -2,1 -10,0 C-2,-1 -1,-2 0,-10Z';
const KA = 135; // knob sweep: -12 dB at -135 deg, 0 dB at the top, +12 dB at +135 deg
const R_ARC = 34;

/**
 * One EQ star. A 56 px hit circle (was 34); on hover, focus or drag it turns into a knob (CSS transitions only).
 *  halo: a tick ring and value arc appear round the star, and the star itself turns to point at the value.
 *  cap:  the star shrinks into the centre of a Console knob cap with a pointer.
 *  lens: a glass disc with the dB written large; the star slides out onto the rim and rides the arc as the thumb.
 * Drag up/down (Shift = fine), wheel, arrows; double-click = 0 dB.
 */
function KnobStar({ i, s, hidden, look }: { i: number; s: Sound; hidden: boolean; look: StarLook }) {
  const sound = useSoundTarget();
  const g = s.eq[i];
  const ref = useRef<HTMLDivElement>(null);
  const [dragging, setDragging] = useState(false);
  const drag = useDrag(
    (e) => {
      setDragging(true);
      return { rect: ((e.currentTarget as HTMLElement).parentElement as HTMLElement).getBoundingClientRect(), g0: sound.get().eq[i] };
    },
    // Relative, like a knob: a click anywhere in the (now bigger) hit circle never jumps the value; Shift = fine.
    (e, from) => {
      const dy = from.y - e.clientY;
      if (dy === 0) return;
      const perPx = (2 * EQ_MAX_DB) / ((from.data.rect.height * SKY_SPAN) / 100);
      setBand(i, from.data.g0 + dy * perPx * (e.shiftKey ? 0.2 : 1), sound.get(), EQ_MAX_DB, sound);
    },
    () => setDragging(false),
  );
  useWheelStep(ref, (dir) => setBand(i, sound.get().eq[i] + dir * 0.5, sound.get(), EQ_MAX_DB, sound));
  const a = (g / EQ_MAX_DB) * KA;
  const sz = (16 + Math.abs(g) * 1.2) / 20; // star scale, as in Night Sky
  const len = Math.abs(a);
  return (
    <div
      ref={ref}
      {...lockAria(sound)}
      role="slider"
      tabIndex={0}
      aria-label={`${fmtHz(EQ_FREQS[i])} star`}
      aria-valuemin={-EQ_MAX_DB}
      aria-valuemax={EQ_MAX_DB}
      aria-valuenow={g}
      aria-valuetext={dbText(g)}
      aria-orientation="vertical"
      data-drag={dragging || undefined}
      className={`xb-star ${g > 0 ? 'is-up' : g < 0 ? 'is-down' : ''} ${hidden ? 'is-hidden' : ''}`}
      style={{ left: `${XS[i] * 100}%`, top: `${yOfDb(g)}%`, ['--a' as string]: `${a}deg`, ['--sz' as string]: sz }}
      onKeyDown={(e) => bandKey(e, i, sound.get(), EQ_MAX_DB, sound)}
      onDoubleClick={() => setBand(i, 0, sound.get(), EQ_MAX_DB, sound)}
      {...drag}
    >
      {/* viewBox 0..100 with everything centred on (50, 50): CSS transforms turn about 50px 50px (view-box). */}
      <svg viewBox="0 0 100 100" className="xb-kn" aria-hidden>
        {look === 'lens' && <circle cx="50" cy="50" r="40" className="xb-glass" />}
        {look === 'cap' && (
          <g className="xb-cap">
            <circle cx="50" cy="50" r="27" className="xb-knurl" />
            <circle cx="50" cy="50" r="24" className="xb-capface" />
            <line x1="50" y1="27" x2="50" y2="35" className="xb-pointer" />
          </g>
        )}
        <g className="xb-ring">
          {Array.from({ length: 9 }, (_, k) => {
            const t = ((k - 4) / 4) * KA * (Math.PI / 180);
            const r0 = k === 4 ? 39 : 40.5, r1 = 44;
            return <line key={k} x1={50 + r0 * Math.sin(t)} y1={50 - r0 * Math.cos(t)} x2={50 + r1 * Math.sin(t)} y2={50 - r1 * Math.cos(t)} className={k === 4 ? 'xb-tick is-zero' : 'xb-tick'} />;
          })}
          <circle cx="50" cy="50" r={R_ARC} pathLength={360} className="xb-arc-bg" style={{ strokeDasharray: `${2 * KA} 360`, transform: `rotate(${-90 - KA}deg)` }} />
          <circle cx="50" cy="50" r={R_ARC} pathLength={360} className={`xb-arc ${g < 0 ? 'is-down' : ''}`} style={{ strokeDasharray: `${len} 360`, transform: `rotate(${-90 + Math.min(0, a)}deg)` }} />
        </g>
        {look === 'lens' && (
          <text className="xb-lens-db" x="50" y="57">
            {g === 0 ? '0' : g > 0 ? `+${g}` : `−${-g}`}
          </text>
        )}
        <g className="xb-star-g">
          <path d={STAR_PATH} className="xb-star-p" transform="translate(50 50)" />
        </g>
      </svg>
      <span className="xs-star-db xb-star-db">{g === 0 ? '0' : g > 0 ? `+${g}` : `−${-g}`}</span>
    </div>
  );
}

/** Wheel turns a control one step (a native non-passive listener, so the card does not scroll with it). */
function useWheelStep(ref: RefObject<HTMLElement | null>, step: (dir: 1 | -1) => void) {
  const sound = useSoundTarget();
  const fn = useRef(step);
  fn.current = step;
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const on = (e: WheelEvent) => {
      if (!sound.get().on || sound.locked) return; // (off or locked: the card scrolls)
      e.preventDefault();
      fn.current(e.deltaY < 0 ? 1 : -1);
    };
    el.addEventListener('wheel', on, { passive: false });
    return () => el.removeEventListener('wheel', on);
  }, [ref, sound]);
}

/* ---------- effects as orbits, with rows that are drag surfaces too ---------- */
const ROW_PX = 220; // px of (right + up) drag for the full range

function BlendOrbits({ s, hot, setHot }: { s: Sound; hot: CtlKey | null; setHot: (k: CtlKey | null) => void }) {
  const sound = useSoundTarget();
  const holding = useRef(false);
  const ringAt = (e: { clientX: number; clientY: number }, r: DOMRect) => {
    const k = ((e.clientX - r.left) / r.width) * 300 - OC, l = ((e.clientY - r.top) / r.height) * 300 - OC;
    const d = Math.hypot(k, l);
    return ORBITS.findIndex((_, i) => Math.abs(d - ringR(i)) <= 8.5);
  };
  const drag = useDrag(
    (e) => {
      const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
      const ring = ringAt(e, r);
      if (ring < 0) return null;
      holding.current = true;
      setHot(ORBITS[ring].key);
      return { r, ring };
    },
    (e, from) => {
      const { r, ring } = from.data;
      const dx = ((e.clientX - r.left) / r.width) * 300 - OC, dy = ((e.clientY - r.top) / r.height) * 300 - OC;
      const a = (Math.atan2(dx, -dy) * 180) / Math.PI;
      const c = ORBITS[ring];
      const prev = c.pos(sound.get());
      setPos(c, Math.abs(a) > O1 ? (prev > 0.5 ? 1 : 0) : (a - O0) / (O1 - O0), sound);
    },
    () => {
      holding.current = false;
      setHot(null);
    },
  );
  return (
    <div className="xs-orbits xb-orbits">
      <div
        className="xs-planet-wrap"
        {...drag}
        onPointerMove={(e) => {
          drag.onPointerMove(e);
          if (holding.current) return;
          const ring = ringAt(e, e.currentTarget.getBoundingClientRect());
          const k = ring < 0 ? null : ORBITS[ring].key;
          if (k !== hot) setHot(k);
        }}
        onPointerLeave={() => !holding.current && setHot(null)}
      >
        <svg viewBox="0 0 300 300" className="xs-orbit-svg" aria-hidden>
          <defs>
            <radialGradient id="xb-planet" cx="36%" cy="32%" r="75%">
              <stop offset="0" stopColor="#f4e2a6" />
              <stop offset=".45" stopColor="#b399cb" />
              <stop offset="1" stopColor="#1a1450" />
            </radialGradient>
          </defs>
          <circle cx={OC} cy={OC} r="34" fill="url(#xb-planet)" className="xs-planet" />
          <ellipse cx={OC} cy={OC} rx="46" ry="9" transform={`rotate(-18 ${OC} ${OC})`} className="xs-planet-ring" />
          {ORBITS.map((c, k) => {
            const p = c.pos(s);
            return (
              <g key={c.key} className={hot === c.key ? 'xb-orbit is-hot' : 'xb-orbit'}>
                <path d={oArc(0, 1, ringR(k))} className="xs-ring" />
                {Math.abs(p - c.home) > 0.003 && <path d={oArc(c.home, p, ringR(k))} className="xs-ring-val" />}
                <text x={OC} y={OC + ringR(k) + 4} className="xs-ring-name">
                  {c.key === 'width' ? 'Width' : c.key === 'echoTime' ? 'Echo time' : c.key === 'room' ? 'Room' : c.label}
                </text>
              </g>
            );
          })}
        </svg>
        {ORBITS.map((c, k) => {
          const [x, y] = oPt(oAng(c.pos(s)), ringR(k));
          return (
            <div
              key={c.key}
              {...lockAria(sound)} {...sliderAria(c, s)}
              className={`xs-moon ${Math.abs(c.pos(s) - c.home) > 0.003 ? 'is-set' : ''} ${hot === c.key ? 'is-hot' : ''}`}
              style={{ left: `${(x / 300) * 100}%`, top: `${(y / 300) * 100}%` }}
              onKeyDown={(e) => sliderKey(e, c, sound.get(), sound)}
              onFocus={() => setHot(c.key)}
              onBlur={() => setHot(null)}
              onDoubleClick={() => sound.set(c.reset)}
            />
          );
        })}
      </div>
      <ul className="xs-orbit-list xb-rows">
        {ORBITS.map((c, k) => (
          <EffectRow key={c.key} c={c} n={k + 1} s={s} hot={hot === c.key} setHot={setHot} />
        ))}
        <li className="xs-ol-note">Ring 1 is the inner ring. Double-click a moon or a row to put it back.</li>
      </ul>
    </div>
  );
}

/** A row that is also a slider surface: drag right or up = more, left or down = less; it fills like a slider. */
function EffectRow({ c, n, s, hot, setHot }: { c: Ctl; n: number; s: Sound; hot: boolean; setHot: (k: CtlKey | null) => void }) {
  const sound = useSoundTarget();
  const [dragging, setDragging] = useState(false);
  const drag = useDrag(
    () => {
      setDragging(true);
      setHot(c.key);
      return c.pos(sound.get());
    },
    (e, from) => {
      const d = (e.clientX - from.x - (e.clientY - from.y)) / (e.shiftKey ? ROW_PX * 5 : ROW_PX);
      if (d !== 0) setPos(c, from.data + d, sound);
    },
    () => {
      setDragging(false);
      setHot(null);
    },
    { touch: 'x' },
  );
  const p = c.pos(s);
  const [lo, hi] = p < c.home ? [p, c.home] : [c.home, p];
  return (
    <li
      className="xb-row"
      data-hot={hot || undefined}
      data-drag={dragging || undefined}
      style={{ ['--lo' as string]: lo, ['--hi' as string]: hi, ...TOUCH_PAN_Y }}
      onPointerEnter={() => setHot(c.key)}
      onPointerLeave={() => !dragging && setHot(null)}
      onDoubleClick={() => sound.set(c.reset)}
      title="Drag: right or up = more, left or down = less. Double-click to put it back."
      {...drag}
    >
      <span className="xb-row-fill" aria-hidden />
      <span className="xs-ol-n" aria-hidden>
        {n}
      </span>
      <span className="xs-ol-t">
        <b>{c.label}</b>
        <small>{c.hint}</small>
      </span>
      <span className="xs-ol-v">{c.text(s)}</span>
      <span className="xb-row-hint" aria-hidden>
        ⇠ ⇢
      </span>
    </li>
  );
}

/* ---------- straight star-track sliders (variant c) ---------- */
function Track({ c, s, hot, setHot, reset }: { c: Ctl; s: Sound; hot: CtlKey | null; setHot: (k: CtlKey | null) => void; reset?: boolean }) {
  const sound = useSoundTarget();
  const lineRef = useRef<HTMLDivElement>(null);
  const [dragging, setDragging] = useState(false);
  const toPos = (x: number) => {
    const r = lineRef.current!.getBoundingClientRect();
    return (x - r.left) / r.width;
  };
  const drag = useDrag(
    (e) => {
      setDragging(true);
      setHot(c.key);
      // On the line: the knob goes where the hand is. Anywhere else on the box: it moves from where it stands.
      return { line: !!lineRef.current?.contains(e.target as Node), from: c.pos(sound.get()) };
    },
    (e, d) => {
      if (d.data.line) return setPos(c, toPos(e.clientX), sound);
      const by = (e.clientX - d.x - (e.clientY - d.y)) / (e.shiftKey ? ROW_PX * 5 : ROW_PX);
      if (by !== 0) setPos(c, d.data.from + by, sound);
    },
    () => {
      setDragging(false);
      setHot(null);
    },
    { touch: 'x' },
  );
  const p = c.pos(s);
  const [lo, hi] = p < c.home ? [p, c.home] : [c.home, p];
  const isHot = hot === c.key;
  return (
    <div className="xb-track" style={TOUCH_PAN_Y} data-hot={isHot || undefined} data-drag={dragging || undefined} onPointerEnter={() => setHot(c.key)} onPointerLeave={() => !dragging && setHot(null)} onDoubleClick={() => sound.set(c.reset)} {...drag}>
      <span className="xb-track-l">
        <b>{c.label}</b>
        <small>{c.hint}</small>
      </span>
      <div className="xb-track-line" ref={lineRef} style={{ ['--p' as string]: p, ['--lo' as string]: lo, ['--hi' as string]: hi }}>
        <span className="xb-track-fill" aria-hidden />
        {Array.from({ length: 11 }, (_, k) => (
          <span key={k} className="xb-track-dot" style={{ left: `${k * 10}%` }} aria-hidden />
        ))}
        <div {...lockAria(sound)} {...sliderAria(c, s)} className={`xs-moon xb-track-moon ${Math.abs(p - c.home) > 0.003 ? 'is-set' : ''}`} onKeyDown={(e) => sliderKey(e, c, sound.get(), sound)} onFocus={() => setHot(c.key)} onBlur={() => setHot(null)} />
      </div>
      <span className="xs-ol-v">{c.text(s)}</span>
      {reset && (
        <button
          type="button"
          {...lockAria(sound)}
          className="xb-undo"
          aria-label={`Put ${c.label.toLowerCase()} back`}
          title={`Put back (${c.text({ ...s, ...c.reset } as Sound)})`}
          disabled={Math.abs(p - c.home) <= 0.003}
          onPointerDown={(e) => e.stopPropagation()}
          onDoubleClick={(e) => e.stopPropagation()}
          onClick={() => sound.set(c.reset)}
        >
          ↺
        </button>
      )}
    </div>
  );
}

/* ---------- keep pitch: a lock between the pitch moon and the speed comet ---------- */
const semisOf = (speed: number) => 12 * Math.log2(speed);
function KeepLock({ s, look, v2 }: { s: Sound; look: LockLook; v2?: boolean }) {
  const sound = useSoundTarget();
  const on = s.keepPitch;
  const st = semisOf(s.speed);
  const moved = Math.abs(st) >= 0.05;
  const caption = on ? 'Pitch stays put when speed changes' : moved ? `Speed moves the pitch ${st > 0 ? '+' : '−'}${Math.abs(st).toFixed(1)} semitones` : 'Speed will move the pitch, like a record';
  return (
    <div className={`xb-lock is-${look}`} data-on={on || undefined}>
      {!v2 && <span className="xb-chain is-l" aria-hidden />}
      {!v2 && <span className="xb-chain is-r" aria-hidden />}
      {/* v2: the chains are flex siblings of the button, so they sit on its centre line and run to the boxes' edges */}
      <div className="xb-lock-row">
        {v2 && <span className="xb-link" aria-hidden />}
        <button type="button" {...lockAria(sound)} role="switch" aria-checked={on} aria-label="Keep pitch when changing speed" onClick={() => sound.set({ keepPitch: !on })} className="xb-lock-btn">
          {look === 'padlock' && <Padlock />}
          {look === 'tidal' && <Tidal />}
          {look === 'bolt' && <Bolt />}
        </button>
        {v2 && <span className="xb-link" aria-hidden />}
      </div>
      <p className="xb-lock-name">{on ? 'Pitch locked' : 'Pitch free'}</p>
      <p className="xb-lock-cap">{caption}</p>
    </div>
  );
}

function Padlock() {
  return (
    <svg viewBox="0 0 64 80" className="xb-pad" aria-hidden>
      <path d="M18,38 V24 a14,14 0 0 1 28,0 V38" className="xb-shackle" />
      <rect x="8" y="36" width="48" height="38" rx="8" className="xb-body" />
      <circle cx="32" cy="52" r="5" className="xb-hole" />
      <rect x="30" y="54" width="4" height="10" rx="2" className="xb-hole" />
    </svg>
  );
}

/** Tidal lock: locked, the moon keeps the same face to its planet; free, it spins as it drifts. */
function Tidal() {
  return (
    <svg viewBox="-40 -40 80 80" className="xb-tidal" aria-hidden>
      <circle r="31" className="xb-tidal-orbit" />
      <circle r="12" className="xb-tidal-planet" />
      <g className="xb-tidal-swing">
        <g transform="translate(0 -31)">
          <g className="xb-tidal-moon">
            <circle r="7.5" className="xb-tidal-moonbody" />
            <path d="M-4,2.5 a4,4 0 0 0 8,0" className="xb-tidal-face" />
            <circle cx="-2.6" cy="-1.5" r="1" className="xb-tidal-eye" />
            <circle cx="2.6" cy="-1.5" r="1" className="xb-tidal-eye" />
          </g>
        </g>
      </g>
    </svg>
  );
}

/** Bolt: a vault dial; locked, it turns to the notch and a bolt slides out across to both sides. */
function Bolt() {
  return (
    <svg viewBox="-40 -40 80 80" className="xb-bolt" aria-hidden>
      <rect x="-40" y="-4" width="80" height="8" rx="4" className="xb-bolt-bar" />
      <circle r="26" className="xb-bolt-rim" />
      <g className="xb-bolt-dial">
        <circle r="20" className="xb-bolt-face" />
        {Array.from({ length: 12 }, (_, k) => (
          <line key={k} x1="0" y1="-20" x2="0" y2={k % 3 ? -17 : -14} transform={`rotate(${k * 30})`} className="xb-bolt-tick" />
        ))}
        <path d="M0,-12 L3.5,0 L-3.5,0Z" className="xb-bolt-needle" />
        <circle r="4" className="xb-bolt-hub" />
      </g>
      <path d="M0,-31 l-4,-6 h8z" className="xb-bolt-notch" />
    </svg>
  );
}
