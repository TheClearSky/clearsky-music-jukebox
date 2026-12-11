import { useEffect, useRef, type ReactNode, type RefObject } from 'react';
import { EQ_FREQS, EQ_MAX_DB, PRESETS, fmtHz, isNeutral, sound, useSound, type Sound } from '@/player/sound';
import { CTL, bandKey, dbText, fitCanvas, levelAt, rmsDb, setBand, setPos, shortHz, sliderAria, sliderKey, speedHint, useDrag, useResponse, useSpectrumLoop, type Ctl, type Frame } from './shared';
import './sound-designs.css';

/**
 * R3s design "Console" (Deepak 2026-12-11: "sound effects panel looks a bit too generic, experiment"): a hardware
 * mixing desk in the ClearSky style. Gold engraved labels on a deep night panel; the EQ as ten faders with the live
 * spectrum glowing behind them and the real filter curve drawn across; rotary knobs (drag up/down, mouse wheel,
 * arrow keys; double-click resets) for the filters, effects, speed and pitch (pitch clicks in semitone detents); a
 * needle level meter; presets as lit hardware buttons.
 */

/* The faders sit one octave apart, so the spectrum and the curve use an octave axis: column i is centred on EQ_FREQS[i]. */
const N_OCT = EQ_FREQS.length;
const hzAt = (x: number) => 31.25 * 2 ** (x * N_OCT - 0.5);
const CURVE_N = 140;
const CURVE_FREQS = new Float32Array(Array.from({ length: CURVE_N }, (_, i) => hzAt(i / (CURVE_N - 1))));
const BARS = 70;

export function SoundConsole() {
  const s = useSound();
  const flat = isNeutral(s);
  const root = useRef<HTMLDivElement>(null);
  const specRef = useRef<HTMLCanvasElement>(null);
  const vuRef = useRef<HTMLCanvasElement>(null);
  const anim = useRef({ bars: new Float32Array(BARS), needle: -60 });

  useSpectrumLoop(root, (f) => {
    drawSpectrum(specRef.current, f, anim.current.bars);
    const a = anim.current;
    const target = f ? rmsDb(f) : -60;
    // VU ballistics: about 300 ms to settle, no jumps.
    a.needle += (target - a.needle) * Math.min(1, (f?.dt ?? 1) * 7);
    drawVu(vuRef.current, a.needle);
  });

  const resp = useResponse(s, CURVE_FREQS);
  const range = 15; // dB shown top to bottom of the fader travel (faders reach ±12)
  const curve = resp ? Array.from(resp, (d, i) => `${i ? 'L' : 'M'}${((i / (CURVE_N - 1)) * 1000).toFixed(1)},${(50 - (Math.max(-range - 4, Math.min(range, d)) / range) * 50).toFixed(2)}`).join('') : '';

  return (
    <div className="xc" ref={root}>
      <div className="xc-head">
        <button type="button" role="switch" aria-checked={s.on} onClick={() => sound.set({ on: !s.on, preset: s.preset })} className="xc-power">
          <span className="xc-rocker" aria-hidden>
            <span />
          </span>
          <span className="xc-power-text">
            <b>{s.on ? 'Effects on' : 'Effects off'}</b>
            <small>{s.on ? 'tap for the original sound' : 'original sound'}</small>
          </span>
        </button>
        <div className="xc-vu" title="Output level">
          <canvas ref={vuRef} aria-hidden />
          <span>Level</span>
        </div>
        <button type="button" onClick={() => sound.preset('flat')} disabled={flat} className="xc-hwbtn xc-reset">
          Reset
        </button>
      </div>

      <Plate title="Presets" hint="one press sets everything">
        <div className="xc-presets" role="radiogroup" aria-label="Presets">
          {PRESETS.map((p) => (
            <button key={p.id} type="button" role="radio" aria-checked={s.preset === p.id} onClick={() => sound.preset(p.id)} className="xc-hwbtn xc-preset">
              <i className="xc-led" aria-hidden />
              {p.name}
            </button>
          ))}
          <span className="xc-preset xc-custom" data-lit={s.preset === 'custom'} aria-hidden={s.preset !== 'custom'}>
            <i className="xc-led" aria-hidden />
            Custom
          </span>
        </div>
      </Plate>

      <div className={s.on ? 'xc-body' : 'xc-body xc-off'} inert={!s.on}>
        <Plate title="Equalizer" hint="bass · mids · treble — drag a fader, double-click for 0" className="xc-eq-plate">
          <div className="xc-eq">
            <div className="xc-scale" aria-hidden>
              {[12, 6, 0, -6, -12].map((d) => (
                <span key={d} style={{ top: `${50 - (d / range) * 50}%` }}>
                  {d > 0 ? `+${d}` : d < 0 ? `−${-d}` : '0 dB'}
                </span>
              ))}
            </div>
            <div className="xc-eq-bay">
              <canvas ref={specRef} className="xc-spec" aria-hidden />
              <svg className="xc-curve" viewBox="0 0 1000 100" preserveAspectRatio="none" aria-hidden>
                <line x1="0" x2="1000" y1="50" y2="50" className="xc-zero" />
                <path d={curve} className="xc-curve-line" />
              </svg>
              <div className="xc-faders">
                {EQ_FREQS.map((f, i) => (
                  <Fader key={f} i={i} s={s} range={range} />
                ))}
              </div>
            </div>
          </div>
          <div className="xc-hz" aria-hidden>
            <span />
            {EQ_FREQS.map((f) => (
              <span key={f}>{shortHz(f)}</span>
            ))}
          </div>
        </Plate>

        <div className="xc-racks">
          <Plate title="Filters" hint="cut the lows or the highs" className="xc-rack-filters">
            <Knob c={CTL.lowcut} s={s} />
            <Knob c={CTL.highcut} s={s} />
          </Plate>
          <Plate title="Colour" hint="grit, width" className="xc-rack-colour">
            <Knob c={CTL.drive} s={s} />
            <Knob c={CTL.width} s={s} />
          </Plate>
          <Plate title="Space" hint="room, echo" className="xc-rack-space">
            <Knob c={CTL.reverb} s={s} />
            <Knob c={CTL.room} s={s} />
            <Knob c={CTL.echo} s={s} />
            <Knob c={CTL.echoTime} s={s} />
          </Plate>
          <Plate title="Time & pitch" hint="speed, key" className="xc-rack-time">
            <Knob c={CTL.speed} s={s} hint={speedHint(s)} />
            <Knob c={CTL.pitch} s={s} />
            <div className="xc-mod xc-toggle-mod">
              <span className="xc-mod-label">Keep pitch</span>
              <button type="button" role="switch" aria-checked={s.keepPitch} aria-label="Keep pitch when changing speed" onClick={() => sound.set({ keepPitch: !s.keepPitch })} className="xc-toggle">
                <span aria-hidden />
              </button>
              <span className="xc-lcd" aria-hidden>
                {s.keepPitch ? 'On' : 'Off'}
              </span>
              <small className="xc-mod-hint">when changing speed</small>
            </div>
          </Plate>
        </div>
      </div>
    </div>
  );
}

function Plate({ title, hint, className = '', children }: { title: string; hint: string; className?: string; children: ReactNode }) {
  return (
    <section className={`xc-plate ${className}`}>
      <h3 className="xc-engrave">
        {title} <span>{hint}</span>
      </h3>
      <div className="xc-plate-in">{children}</div>
    </section>
  );
}

/* ---------- a rotary knob ---------- */
const A0 = -135, A1 = 135;
const ang = (p: number) => A0 + (A1 - A0) * p;
const polar = (a: number, r: number) => [50 + r * Math.sin((a * Math.PI) / 180), 50 - r * Math.cos((a * Math.PI) / 180)] as const;
function arc(p0: number, p1: number, r: number) {
  const [a, b] = p0 <= p1 ? [p0, p1] : [p1, p0];
  const [x0, y0] = polar(ang(a), r), [x1, y1] = polar(ang(b), r);
  const large = ang(b) - ang(a) > 180 ? 1 : 0;
  return `M${x0.toFixed(2)},${y0.toFixed(2)}A${r},${r} 0 ${large} 1 ${x1.toFixed(2)},${y1.toFixed(2)}`;
}

function Knob({ c, s, hint = c.hint }: { c: Ctl; s: Sound; hint?: string }) {
  const p = c.pos(s);
  const ref = useRef<HTMLDivElement>(null);
  const drag = useDrag(
    () => c.pos(sound.get()),
    (e, from) => setPos(c, from.data + (from.y - e.clientY) / (e.shiftKey ? 900 : 180)),
  );
  useWheel(ref, c);
  const ticks = c.steps ?? 10;
  return (
    <div className="xc-mod" title={`${hint}. Double-click to reset.`}>
      <span className="xc-mod-label" id={`xc-l-${c.key}`}>
        {c.label}
      </span>
      <div ref={ref} {...sliderAria(c, s)} aria-describedby={`xc-h-${c.key}`} className={`xc-knob ${c.key === 'pitch' ? 'is-detent' : ''}`} onKeyDown={(e) => sliderKey(e, c, sound.get())} onDoubleClick={() => sound.set(c.reset)} {...drag}>
        <svg viewBox="0 0 100 100" aria-hidden>
          {Array.from({ length: ticks + 1 }, (_, k) => {
            const a = ang(k / ticks);
            const major = k === 0 || k === ticks || Math.abs(k / ticks - c.home) < 1e-6;
            const [x0, y0] = polar(a, major ? 41 : 43), [x1, y1] = polar(a, 47.5);
            return <line key={k} x1={x0} y1={y0} x2={x1} y2={y1} className={major ? 'xc-tick is-major' : 'xc-tick'} />;
          })}
          <path d={arc(0, 1, 38)} className="xc-arc-bg" />
          {Math.abs(p - c.home) > 0.002 && <path d={arc(c.home, p, 38)} className="xc-arc" />}
          <defs>
            <radialGradient id={`xc-cap-${c.key}`} cx="38%" cy="30%" r="80%">
              <stop offset="0" stopColor="#4a3f99" />
              <stop offset=".55" stopColor="#221b5c" />
              <stop offset="1" stopColor="#0c0a2c" />
            </radialGradient>
          </defs>
          <circle cx="50" cy="50" r="31" className="xc-knurl" />
          <circle cx="50" cy="50" r="27" fill={`url(#xc-cap-${c.key})`} className="xc-cap" />
          <circle cx="50" cy="50" r="19" className="xc-cap-in" />
          <g style={{ transform: `rotate(${ang(p)}deg)`, transformOrigin: '50px 50px' }}>
            <line x1="50" y1="30" x2="50" y2="17" className="xc-pointer" />
          </g>
        </svg>
      </div>
      <span className="xc-lcd" aria-hidden>
        {c.text(s)}
      </span>
      <small className="xc-mod-hint" id={`xc-h-${c.key}`}>
        {hint}
      </small>
    </div>
  );
}

/** Mouse wheel turns a knob (a native non-passive listener, so the card does not scroll at the same time). */
function useWheel(ref: RefObject<HTMLElement | null>, c: Ctl) {
  const cRef = useRef(c);
  cRef.current = c;
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const on = (e: WheelEvent) => {
      if (!sound.get().on) return;
      e.preventDefault();
      const k = cRef.current;
      const step = k.steps ? 1 / k.steps : e.shiftKey ? 0.004 : 0.02;
      setPos(k, k.pos(sound.get()) + (e.deltaY < 0 ? step : -step));
    };
    el.addEventListener('wheel', on, { passive: false });
    return () => el.removeEventListener('wheel', on);
  }, [ref]);
}

/* ---------- an EQ fader ---------- */
function Fader({ i, s, range }: { i: number; s: Sound; range: number }) {
  const g = s.eq[i];
  const drag = useDrag(
    (e) => (e.currentTarget as HTMLElement).getBoundingClientRect(),
    (e, from) => setBand(i, ((from.data.top + from.data.height / 2 - e.clientY) / (from.data.height / 2)) * range, sound.get(), EQ_MAX_DB),
  );
  const y = 50 - (g / range) * 50;
  return (
    <div className="xc-fader" {...drag} onDoubleClick={() => setBand(i, 0, sound.get(), EQ_MAX_DB)} title={`${fmtHz(EQ_FREQS[i])}: double-click for 0 dB`}>
      <span className="xc-slot" aria-hidden />
      <div
        role="slider"
        tabIndex={0}
        aria-label={`${fmtHz(EQ_FREQS[i])} band`}
        aria-valuemin={-EQ_MAX_DB}
        aria-valuemax={EQ_MAX_DB}
        aria-valuenow={g}
        aria-valuetext={dbText(g)}
        aria-orientation="vertical"
        className="xc-cap-f"
        style={{ top: `${y}%` }}
        onKeyDown={(e) => bandKey(e, i, sound.get(), EQ_MAX_DB)}
      >
        <span className="xc-db">{g > 0 ? `+${g}` : g < 0 ? `−${-g}` : '0'}</span>
      </div>
    </div>
  );
}

/* ---------- canvases ---------- */
function drawSpectrum(c: HTMLCanvasElement | null, f: Frame | null, bars: Float32Array) {
  const fit = fitCanvas(c);
  if (!fit) return;
  const { g, w, h } = fit;
  g.clearRect(0, 0, w, h);
  const bw = w / BARS;
  for (let k = 0; k < BARS; k++) {
    const target = f ? levelAt(f, hzAt(k / BARS), hzAt((k + 1) / BARS)) ** 1.6 : 0;
    // fast rise, slow calm fall
    bars[k] += (target - bars[k]) * (target > bars[k] ? 0.35 : 0.06);
    if (!f) bars[k] = 0;
    const v = bars[k];
    if (v < 0.01) continue;
    const bh = v * h * 0.92;
    const grad = g.createLinearGradient(0, h, 0, h - bh);
    grad.addColorStop(0, 'rgba(179,153,203,0.42)');
    grad.addColorStop(1, 'rgba(156,143,191,0.10)');
    g.fillStyle = grad;
    g.fillRect(k * bw + 0.5, h - bh, Math.max(1, bw - 1.5), bh);
    // a soft gold cap on each bar: the glow line of the spectrum
    g.fillStyle = `rgba(244,226,166,${(0.35 + v * 0.5).toFixed(2)})`;
    g.fillRect(k * bw + 0.5, h - bh - 1, Math.max(1, bw - 1.5), 2);
  }
}

const VU_MIN = -40, VU_MAX = 0;
export function drawVu(c: HTMLCanvasElement | null, db: number) {
  const fit = fitCanvas(c);
  if (!fit) return;
  const { g, w, h } = fit;
  g.clearRect(0, 0, w, h);
  const cx = w / 2, cy = h * 1.55, r = h * 1.3;
  const a = (d: number) => -0.62 + ((Math.max(VU_MIN, Math.min(VU_MAX, d)) - VU_MIN) / (VU_MAX - VU_MIN)) * 1.24;
  g.lineCap = 'round';
  // scale arc: lilac, the top 6 dB gold
  g.lineWidth = 2;
  g.strokeStyle = 'rgba(179,153,203,0.6)';
  g.beginPath();
  g.arc(cx, cy, r, -Math.PI / 2 + a(VU_MIN), -Math.PI / 2 + a(-6));
  g.stroke();
  g.strokeStyle = '#d9a93c';
  g.lineWidth = 3;
  g.beginPath();
  g.arc(cx, cy, r, -Math.PI / 2 + a(-6), -Math.PI / 2 + a(VU_MAX));
  g.stroke();
  for (let d = VU_MIN; d <= VU_MAX; d += 5) {
    const t = a(d) - Math.PI / 2;
    const r0 = r + 3, r1 = r + (d % 10 === 0 ? 8 : 6);
    g.strokeStyle = d > -6 ? '#f4e2a6' : 'rgba(216,205,234,0.7)';
    g.lineWidth = 1;
    g.beginPath();
    g.moveTo(cx + r0 * Math.cos(t), cy + r0 * Math.sin(t));
    g.lineTo(cx + r1 * Math.cos(t), cy + r1 * Math.sin(t));
    g.stroke();
  }
  // needle
  const t = a(db) - Math.PI / 2;
  g.strokeStyle = '#f4f1e8';
  g.lineWidth = 1.5;
  g.beginPath();
  g.moveTo(cx + (r - h * 0.95) * Math.cos(t), cy + (r - h * 0.95) * Math.sin(t));
  g.lineTo(cx + (r + 6) * Math.cos(t), cy + (r + 6) * Math.sin(t));
  g.stroke();
}
