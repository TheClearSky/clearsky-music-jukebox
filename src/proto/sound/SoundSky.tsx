import { useRef, type KeyboardEvent, type RefObject } from 'react';
import { EQ_FREQS, EQ_MAX_DB, HIGHCUT, LOWCUT, PITCH_MAX, PRESETS, fmtHz, isNeutral, toFreq, fromFreq, type Sound } from '@/player/sound';
import { CTL, TOUCH_PAN_Y, bandKey, dbText, fitCanvas, levelAt, setBand, setPos, lockAria, shortHz, sliderAria, sliderKey, speedHint, useDrag, useSoundTarget, useSpectrumLoop, useTargetSound, xOfHz, hzOfX, type Ctl, type Frame } from './shared';
import './sound-designs.css';

/**
 * R3s design "Night Sky" (2026-12-11: "sound effects panel looks a bit too generic, experiment"): the app's
 * own theme. The ten EQ bands are stars of a constellation over a starfield (drag a star up to boost, down to cut;
 * the dashed horizon is 0 dB); the low cut and high cut are dark curtains drawn in from the left and right edges,
 * covering exactly the frequencies they remove; the effects are moons on orbit rings around a small planet; the
 * pitch is a moon rising above or setting below the horizon; speed is a comet. Every value is also written in words.
 */

export const SKY_TOP = 12, SKY_SPAN = 66; // % of the sky's height used by -12..+12 dB (the rest: labels at the bottom)
export const yOfDb = (g: number) => SKY_TOP + (1 - (g + EQ_MAX_DB) / (2 * EQ_MAX_DB)) * SKY_SPAN;
export const dbOfY = (pctY: number) => (1 - (pctY - SKY_TOP) / SKY_SPAN) * 2 * EQ_MAX_DB - EQ_MAX_DB;
export const XS = EQ_FREQS.map((f) => xOfHz(f));
export const AUR_N = 64;

/* a fixed starfield (seeded, so it never jumps between renders) */
const FIELD = (() => {
  let seed = 7;
  const r = () => ((seed = (seed * 1103515245 + 12345) >>> 0) / 4294967296);
  return Array.from({ length: 150 }, () => ({ x: r(), y: r() * 0.86, s: r() ** 3 * 1.4 + 0.35, a: 0.25 + r() * 0.55, tw: r() < 0.12, ph: r() * 6.28 }));
})();

export function SoundSky() {
  const sound = useSoundTarget();
  const s = useTargetSound();
  const flat = isNeutral(s);
  const root = useRef<HTMLDivElement>(null);
  const skyCv = useRef<HTMLCanvasElement>(null);
  const aur = useRef(new Float32Array(AUR_N));
  useSpectrumLoop(root, (f) => drawSky(skyCv.current, f, aur.current));
  return (
    <div className="xs" ref={root}>
      <div className="xs-top">
        <button type="button" {...lockAria(sound)} role="switch" aria-checked={s.on} onClick={() => sound.set({ on: !s.on, preset: s.preset })} className="xs-power">
          <span className="xs-power-orb" aria-hidden />
          <span>
            <b>{s.on ? 'Effects on' : 'Effects off'}</b>
            <small>{s.on ? 'turn off to hear the original' : 'the original sound'}</small>
          </span>
        </button>
        <button type="button" {...lockAria(sound)} onClick={() => sound.preset('flat')} disabled={flat} className="xs-reset">
          Reset the sky
        </button>
      </div>

      <div className="xs-presets" role="radiogroup" aria-label="Presets">
        {PRESETS.map((p) => (
          <button key={p.id} type="button" {...lockAria(sound)} role="radio" aria-checked={s.preset === p.id} onClick={() => sound.preset(p.id)} className="xs-chip">
            <MiniSky eq={p.set.eq} />
            {p.name}
          </button>
        ))}
        {s.preset === 'custom' && (
          <span className="xs-chip is-custom">
            <MiniSky eq={s.eq} />
            Custom
          </span>
        )}
      </div>

      <div className={s.on ? 'xs-body' : 'xs-body xs-off'} inert={!s.on}>
        <h3 className="xs-h">
          The constellation {!sound.locked && <span>each star is a band: drag it up to boost, down to cut</span>}
        </h3>
        <Sky s={s} canvasRef={skyCv} />
        <div className="xs-legend" aria-hidden>
          <span>← bass</span>
          <span>mids</span>
          <span>treble →</span>
        </div>

        <h3 className="xs-h">
          The orbits {!sound.locked && <span>drag a moon around its ring</span>}
        </h3>
        <Orbits s={s} />

        <h3 className="xs-h">
          Moon & comet <span>pitch and speed</span>
        </h3>
        <div className="xs-time">
          <PitchMoon s={s} />
          <Comet s={s} />
        </div>
      </div>
    </div>
  );
}

function MiniSky({ eq }: { eq?: number[] }) {
  const g = eq ?? EQ_FREQS.map(() => 0);
  const pts = g.map((v, i) => [3 + (i / 9) * 34, 10 - (v / EQ_MAX_DB) * 7] as const);
  return (
    <svg viewBox="0 0 40 20" className="xs-mini" aria-hidden>
      <polyline points={pts.map((p) => p.join(',')).join(' ')} />
      {pts.map(([x, y], i) => (
        <circle key={i} cx={x} cy={y} r={1.3} />
      ))}
    </svg>
  );
}

/* ---------- the sky: stars + curtains ---------- */
function Sky({ s, canvasRef }: { s: Sound; canvasRef: RefObject<HTMLCanvasElement | null> }) {
  const lowX = s.lowcut <= LOWCUT.min ? 0 : xOfHz(s.lowcut);
  const highX = s.highcut >= HIGHCUT.max ? 1 : xOfHz(s.highcut);
  const line = XS.map((x, i) => `${(x * 1000).toFixed(1)},${(yOfDb(s.eq[i]) * 10).toFixed(1)}`).join(' ');
  return (
    <div className="xs-sky">
      <canvas ref={canvasRef} className="xs-sky-cv" aria-hidden />
      <svg viewBox="0 0 1000 1000" preserveAspectRatio="none" className="xs-sky-svg" aria-hidden>
        <line x1="0" x2="1000" y1={yOfDb(0) * 10} y2={yOfDb(0) * 10} className="xs-horizon" />
        <polyline points={line} className="xs-const" />
      </svg>
      <span className="xs-hz0" style={{ top: `${yOfDb(0)}%` }} aria-hidden>
        horizon 0 dB
      </span>
      {EQ_FREQS.map((f, i) => (
        <Star key={f} i={i} s={s} hidden={XS[i] < lowX || XS[i] > highX} />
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

function Star({ i, s, hidden }: { i: number; s: Sound; hidden: boolean }) {
  const sound = useSoundTarget();
  const g = s.eq[i];
  const drag = useDrag(
    (e) => ((e.currentTarget as HTMLElement).parentElement as HTMLElement).getBoundingClientRect(),
    (e, from) => setBand(i, dbOfY(((e.clientY - from.data.top) / from.data.height) * 100), sound.get(), EQ_MAX_DB, sound),
  );
  const size = 16 + Math.abs(g) * 1.2;
  return (
    <div
      {...lockAria(sound)}
      role="slider"
      tabIndex={0}
      aria-label={`${fmtHz(EQ_FREQS[i])} star`}
      aria-valuemin={-EQ_MAX_DB}
      aria-valuemax={EQ_MAX_DB}
      aria-valuenow={g}
      aria-valuetext={dbText(g)}
      aria-orientation="vertical"
      className={`xs-star ${g > 0 ? 'is-up' : g < 0 ? 'is-down' : ''} ${hidden ? 'is-hidden' : ''}`}
      style={{ left: `${XS[i] * 100}%`, top: `${yOfDb(g)}%`, ['--sz' as string]: `${size}px` }}
      onKeyDown={(e) => bandKey(e, i, sound.get(), EQ_MAX_DB, sound)}
      onDoubleClick={() => setBand(i, 0, sound.get(), EQ_MAX_DB, sound)}
      {...drag}
    >
      <svg viewBox="-10 -10 20 20" aria-hidden>
        <path d="M0,-10 C1,-2 2,-1 10,0 C2,1 1,2 0,10 C-1,2 -2,1 -10,0 C-2,-1 -1,-2 0,-10Z" />
      </svg>
      <span className="xs-star-db">{g === 0 ? '0' : g > 0 ? `+${g}` : `−${-g}`}</span>
    </div>
  );
}

export function Curtain({ side, s, x }: { side: 'low' | 'high'; s: Sound; x: number }) {
  const sound = useSoundTarget();
  const c = side === 'low' ? CTL.lowcut : CTL.highcut;
  const range = side === 'low' ? LOWCUT : HIGHCUT;
  const drag = useDrag(
    (e) => ((e.currentTarget as HTMLElement).parentElement as HTMLElement).getBoundingClientRect(),
    (e, from) => {
      const fx = Math.min(1, Math.max(0, (e.clientX - from.data.left) / from.data.width));
      const hz = hzOfX(fx);
      sound.set({ [c.key]: toFreq(fromFreq(Math.min(range.max, Math.max(range.min, hz)), range.min, range.max), range.min, range.max) });
    },
    undefined,
    { touch: 'x' },
  );
  const off = side === 'low' ? s.lowcut <= LOWCUT.min : s.highcut >= HIGHCUT.max;
  return (
    <>
      <div className={`xs-curtain is-${side}`} style={side === 'low' ? { width: `${x * 100}%` } : { left: `${x * 100}%` }} aria-hidden />
      <div
        {...lockAria(sound)} {...sliderAria(c, s, side === 'low' ? 'Low cut (left curtain)' : 'High cut (right curtain)')}
        className={`xs-grip is-${side} ${off ? 'is-off' : ''}`}
        style={{ left: `${x * 100}%`, ...TOUCH_PAN_Y }}
        onKeyDown={(e) => sliderKey(e, c, sound.get(), sound)}
        onDoubleClick={() => sound.set(c.reset)}
        {...drag}
      >
        <span className="xs-grip-bar" aria-hidden />
        <span className="xs-grip-tag" aria-hidden>
          <b>{side === 'low' ? 'Low cut' : 'High cut'}</b> {c.text(s)}
        </span>
      </div>
    </>
  );
}

/* ---------- orbits ---------- */
export const ORBITS: Ctl[] = [CTL.reverb, CTL.room, CTL.echo, CTL.echoTime, CTL.drive, CTL.width];
export const O0 = -130, O1 = 130, OC = 150;
export const ringR = (k: number) => 56 + k * 17;
export const oAng = (p: number) => O0 + (O1 - O0) * p;
export const oPt = (a: number, r: number) => [OC + r * Math.sin((a * Math.PI) / 180), OC - r * Math.cos((a * Math.PI) / 180)] as const;
export function oArc(p0: number, p1: number, r: number) {
  const [a, b] = p0 <= p1 ? [p0, p1] : [p1, p0];
  const [x0, y0] = oPt(oAng(a), r), [x1, y1] = oPt(oAng(b), r);
  return `M${x0.toFixed(2)},${y0.toFixed(2)}A${r},${r} 0 ${oAng(b) - oAng(a) > 180 ? 1 : 0} 1 ${x1.toFixed(2)},${y1.toFixed(2)}`;
}

function Orbits({ s }: { s: Sound }) {
  const sound = useSoundTarget();
  const drag = useDrag(
    (e) => {
      const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
      const k = (e.clientX - r.left) / r.width * 300 - OC, l = (e.clientY - r.top) / r.height * 300 - OC;
      const d = Math.hypot(k, l);
      const ring = ORBITS.findIndex((_, i) => Math.abs(d - ringR(i)) <= 8.5);
      return ring < 0 ? null : { r, ring };
    },
    (e, from) => {
      const { r, ring } = from.data;
      const dx = (e.clientX - r.left) / r.width * 300 - OC, dy = (e.clientY - r.top) / r.height * 300 - OC;
      const a = (Math.atan2(dx, -dy) * 180) / Math.PI;
      const c = ORBITS[ring];
      const prev = c.pos(sound.get());
      const p = Math.abs(a) > O1 ? (prev > 0.5 ? 1 : 0) : (a - O0) / (O1 - O0);
      setPos(c, p, sound);
    },
  );
  return (
    <div className="xs-orbits">
      <div className="xs-planet-wrap" {...drag}>
        <svg viewBox="0 0 300 300" className="xs-orbit-svg" aria-hidden>
          <defs>
            <radialGradient id="xs-planet" cx="36%" cy="32%" r="75%">
              <stop offset="0" stopColor="#f4e2a6" />
              <stop offset=".45" stopColor="#b399cb" />
              <stop offset="1" stopColor="#1a1450" />
            </radialGradient>
          </defs>
          <circle cx={OC} cy={OC} r="34" fill="url(#xs-planet)" className="xs-planet" />
          <ellipse cx={OC} cy={OC} rx="46" ry="9" transform={`rotate(-18 ${OC} ${OC})`} className="xs-planet-ring" />
          {ORBITS.map((c, k) => {
            const p = c.pos(s);
            return (
              <g key={c.key}>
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
              className={`xs-moon ${Math.abs(c.pos(s) - c.home) > 0.003 ? 'is-set' : ''}`}
              style={{ left: `${(x / 300) * 100}%`, top: `${(y / 300) * 100}%` }}
              onKeyDown={(e) => sliderKey(e, c, sound.get(), sound)}
              onDoubleClick={() => sound.set(c.reset)}
            />
          );
        })}
      </div>
      <ul className="xs-orbit-list">
        {ORBITS.map((c, k) => (
          <li key={c.key} onDoubleClick={() => sound.set(c.reset)} title="Double-click to put it back">
            <span className="xs-ol-n" aria-hidden>
              {k + 1}
            </span>
            <span className="xs-ol-t">
              <b>{c.label}</b>
              <small>{c.hint}</small>
            </span>
            <span className="xs-ol-v">{c.text(s)}</span>
          </li>
        ))}
        <li className="xs-ol-note">Ring 1 is the inner ring. Double-click a moon or a row to put it back.</li>
      </ul>
    </div>
  );
}

/* ---------- pitch moon ---------- */
const M_TOP = 10, M_SPAN = 80;
export function PitchMoon({ s }: { s: Sound }) {
  const sound = useSoundTarget();
  const c = CTL.pitch;
  const yOf = (st: number) => M_TOP + (1 - (st + PITCH_MAX) / (2 * PITCH_MAX)) * M_SPAN;
  const drag = useDrag(
    (e) => (e.currentTarget as HTMLElement).getBoundingClientRect(),
    (e, from) => setPos(c, 1 - (((e.clientY - from.data.top) / from.data.height) * 100 - M_TOP) / M_SPAN, sound),
    undefined,
    { touch: 'y', handle: '[role="slider"]' },
  );
  const ticks = [12, 7, 0, -7, -12];
  return (
    <div className="xs-unit">
      <div className="xs-moonbox" style={TOUCH_PAN_Y} {...drag} onDoubleClick={() => sound.set(c.reset)}>
        <span className="xs-moon-horizon" style={{ top: `${yOf(0)}%` }} aria-hidden />
        <span className="xs-moon-sea" style={{ top: `${yOf(0)}%` }} aria-hidden />
        {ticks.map((t) => (
          <span key={t} className="xs-moon-tick" style={{ top: `${yOf(t)}%` }} aria-hidden>
            {t === 0 ? '0' : t > 0 ? `+${t}` : `−${-t}`}
          </span>
        ))}
        <div {...lockAria(sound)} {...sliderAria(c, s, 'Pitch (the moon)')} className={`xs-pmoon ${s.pitch < 0 ? 'is-set' : ''}`} style={{ top: `${yOf(s.pitch)}%` }} onKeyDown={(e) => sliderKey(e, c, sound.get(), sound)} />
      </div>
      <p className="xs-unit-name">Pitch: {c.text(s)}</p>
      <p className="xs-unit-hint">moon up = higher, below the horizon = lower; same speed</p>
    </div>
  );
}

/* ---------- speed comet ---------- */
export function Comet({ s, keepToggle = true }: { s: Sound; keepToggle?: boolean }) {
  const sound = useSoundTarget();
  const c = CTL.speed;
  const p = c.pos(s);
  const drag = useDrag(
    (e) => (e.currentTarget as HTMLElement).getBoundingClientRect(),
    (e, from) => setPos(c, (e.clientX - from.data.left - 14) / (from.data.width - 28), sound),
    undefined,
    { touch: 'x' },
  );
  const key = (e: KeyboardEvent) => sliderKey(e, c, sound.get(), sound);
  return (
    <div className="xs-unit">
      <div className="xs-comet-track" style={TOUCH_PAN_Y} {...drag} onDoubleClick={() => sound.set(c.reset)}>
        <span className="xs-comet-mid" aria-hidden />
        <div {...lockAria(sound)} {...sliderAria(c, s, 'Speed (the comet)')} className="xs-comet" style={{ left: `calc(14px + ${p} * (100% - 28px))`, ['--tail' as string]: `${20 + s.speed * 50}px` }} onKeyDown={key} />
        <span className="xs-comet-end is-l" aria-hidden>
          0.5× slower
        </span>
        <span className="xs-comet-end is-r" aria-hidden>
          faster 1.5×
        </span>
      </div>
      <p className="xs-unit-name">Speed: {c.text(s)}</p>
      <p className="xs-unit-hint">{speedHint(s)}</p>
      {keepToggle && (
        <button type="button" {...lockAria(sound)} role="switch" aria-checked={s.keepPitch} onClick={() => sound.set({ keepPitch: !s.keepPitch })} className="xs-keep">
          <span className="xs-keep-star" aria-hidden />
          Keep pitch when changing speed: <b>{s.keepPitch ? 'on' : 'off'}</b>
        </button>
      )}
    </div>
  );
}

/* ---------- canvas: starfield + a soft aurora of the music ---------- */
export function drawSky(c: HTMLCanvasElement | null, f: Frame | null, aur: Float32Array) {
  const fit = fitCanvas(c);
  if (!fit) return;
  const { g, w, h } = fit;
  g.clearRect(0, 0, w, h);
  // aurora from the spectrum, low and calm
  if (f) {
    for (let k = 0; k < AUR_N; k++) {
      const t = levelAt(f, hzOfX(k / AUR_N), hzOfX((k + 1) / AUR_N)) ** 1.8;
      aur[k] += (t - aur[k]) * (t > aur[k] ? 0.12 : 0.03);
    }
    // a smoothed outline (neighbours averaged), low and faint: an aurora, not a bar chart
    const ys = Array.from(aur, (_, k) => (aur[Math.max(0, k - 1)] + 2 * aur[k] + aur[Math.min(AUR_N - 1, k + 1)]) / 4);
    g.beginPath();
    g.moveTo(0, h);
    for (let k = 0; k < AUR_N; k++) g.lineTo(((k + 0.5) / AUR_N) * w, h - ys[k] * h * 0.45);
    g.lineTo(w, h);
    g.closePath();
    const gr = g.createLinearGradient(0, h, 0, h * 0.4);
    gr.addColorStop(0, 'rgba(179,153,203,0.22)');
    gr.addColorStop(1, 'rgba(179,153,203,0)');
    g.fillStyle = gr;
    g.fill();
    g.strokeStyle = 'rgba(216,205,234,0.18)';
    g.lineWidth = 1;
    g.beginPath();
    for (let k = 0; k < AUR_N; k++) g[k ? 'lineTo' : 'moveTo'](((k + 0.5) / AUR_N) * w, h - ys[k] * h * 0.45);
    g.stroke();
  } else aur.fill(0);
  for (const st of FIELD) {
    const a = st.tw && f ? st.a * (0.75 + 0.25 * Math.sin(f.t * 1.3 + st.ph)) : st.a;
    g.fillStyle = `rgba(244,241,232,${a.toFixed(3)})`;
    g.beginPath();
    g.arc(st.x * w, st.y * h, st.s, 0, Math.PI * 2);
    g.fill();
  }
}
