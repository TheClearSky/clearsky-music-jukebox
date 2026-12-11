import { useRef, type KeyboardEvent, type RefObject } from 'react';
import { usePlaying } from '@/player/player';
import { EQ_FREQS, EQ_MAX_DB, FLAT, HIGHCUT, PITCH_MAX, PRESETS, fmtHz, fromFreq, isNeutral, sound, toFreq, useSound, type Sound } from '@/player/sound';
import { CTL, bandKey, dbText, fitCanvas, levelAt, logFreqs, pct, setBand, setPos, shortHz, sliderAria, sliderKey, speedHint, useDrag, useResponse, useSpectrumLoop, xOfHz, hzOfX, type Ctl, type Frame } from './shared';
import './sound-designs.css';

/**
 * R3s design "Playground" (Deepak 2026-12-11: "sound effects panel looks a bit too generic, experiment"): playful and
 * direct. Scenes are big tiles with their own little picture; one puck on a Tone x Space pad does most of the work
 * (left = dark, right = bright via the two filters; up = bigger space via reverb + echo) and says in words what it
 * set; the EQ curve itself is what you drag (paint across it); a record you spin for speed and a big pitch dial; the
 * rest are compact pill sliders. Double-click anything to put it back.
 */

const CURVE_N = 180;
const CURVE_FREQS = logFreqs(CURVE_N);
const SPEC_N = 90;
const RANGE = 15; // dB from the middle to the top of the curve box

/* ---------- the Tone x Space pad mapping ---------- */
const TONE_DARK = { min: 300, max: HIGHCUT.max };
const TONE_BRIGHT = { min: 20, max: 800 };
const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
function toneOf(s: Sound) {
  const dark = s.highcut >= HIGHCUT.max ? 0 : clamp01(1 - fromFreq(s.highcut, TONE_DARK.min, TONE_DARK.max));
  const bright = s.lowcut <= 20 ? 0 : clamp01(fromFreq(s.lowcut, TONE_BRIGHT.min, TONE_BRIGHT.max));
  return clamp01(0.5 - dark * 0.5 + bright * 0.5);
}
function toneAt(x: number): Partial<Sound> {
  x = clamp01(x);
  if (Math.abs(x - 0.5) < 0.015) return { lowcut: FLAT.lowcut, highcut: FLAT.highcut };
  if (x < 0.5) return { lowcut: FLAT.lowcut, highcut: toFreq(1 - (0.5 - x) * 2, TONE_DARK.min, TONE_DARK.max) };
  return { highcut: FLAT.highcut, lowcut: toFreq((x - 0.5) * 2, TONE_BRIGHT.min, TONE_BRIGHT.max) };
}
/** The puck's centre stays 26 px inside the pad's edge, so it is never clipped. */
const EDGE = 26;
const at = (v: number) => `calc(${EDGE}px + ${v.toFixed(4)} * (100% - ${2 * EDGE}px))`;
const unInset = (px: number, size: number) => (px - EDGE) / (size - 2 * EDGE);
const spaceOf = (s: Sound) => clamp01(s.reverb / 0.6);
function spaceAt(y: number): Partial<Sound> {
  y = clamp01(y);
  return { reverb: +(0.6 * y).toFixed(3), echo: y > 0.55 ? +(((y - 0.55) / 0.45) * 0.4).toFixed(3) : 0, room: +(0.25 + 0.7 * y).toFixed(3) };
}
const toneWord = (x: number) => (x < 0.1 ? 'Muffled' : x < 0.3 ? 'Dark' : x < 0.47 ? 'Warm' : x <= 0.53 ? 'Natural' : x < 0.7 ? 'Crisp' : x < 0.9 ? 'Bright' : 'Thin');
const spaceWord = (y: number) => (y < 0.04 ? 'Dry' : y < 0.3 ? 'Small room' : y < 0.6 ? 'Hall' : y < 0.85 ? 'Cathedral' : 'Huge');
function toneDetail(s: Sound) {
  const parts = [];
  if (s.lowcut > 20) parts.push(`bass cut below ${fmtHz(s.lowcut)}`);
  if (s.highcut < 20000) parts.push(`treble cut above ${fmtHz(s.highcut)}`);
  return parts.length ? parts.join(', ') : 'no filters';
}
const spaceDetail = (s: Sound) => `reverb ${pct(s.reverb).toLowerCase()}, echo ${pct(s.echo).toLowerCase()}`;

export function SoundPad() {
  const s = useSound();
  const playing = usePlaying();
  const flat = isNeutral(s);
  const root = useRef<HTMLDivElement>(null);
  const specRef = useRef<HTMLCanvasElement>(null);
  const smooth = useRef(new Float32Array(SPEC_N));
  useSpectrumLoop(root, (f) => drawSpec(specRef.current, f, smooth.current));
  const custom = s.preset === 'custom';
  return (
    <div className="xp" ref={root}>
      <div className="xp-top">
        <button type="button" role="switch" aria-checked={s.on} onClick={() => sound.set({ on: !s.on, preset: s.preset })} className="xp-power">
          <span className="xp-power-dot" aria-hidden />
          <span>
            <b>{s.on ? 'Effects on' : 'Effects off'}</b>
            <small>{s.on ? 'tap to hear the original' : 'you hear the original sound'}</small>
          </span>
        </button>
        <button type="button" onClick={() => sound.preset('flat')} disabled={flat} className="xp-reset">
          ↺ Reset
        </button>
      </div>

      <h3 className="xp-h">Scenes</h3>
      <div className="xp-scenes" role="radiogroup" aria-label="Presets">
        {PRESETS.map((p) => (
          <button key={p.id} type="button" role="radio" aria-checked={s.preset === p.id} onClick={() => sound.preset(p.id)} className="xp-tile">
            <span className="xp-art" data-p={p.id} aria-hidden />
            <span className="xp-tile-name">{p.name}</span>
          </button>
        ))}
        <div className="xp-tile xp-tile-custom" data-on={custom} aria-hidden={!custom}>
          <span className="xp-art" data-p="custom" aria-hidden />
          <span className="xp-tile-name">{custom ? 'Custom (yours)' : 'Custom'}</span>
        </div>
      </div>

      <div className={s.on ? 'xp-body' : 'xp-body xp-off'} inert={!s.on}>
        <h3 className="xp-h">
          Tone × Space <span>drag the puck anywhere</span>
        </h3>
        <XYPad s={s} />

        <h3 className="xp-h">
          Equalizer <span>drag the line up or down, or paint across it</span>
        </h3>
        <EqDraw s={s} specRef={specRef} />

        <h3 className="xp-h">
          Turntable <span>spin the record for speed, turn the dial for pitch</span>
        </h3>
        <div className="xp-deck">
          <Vinyl s={s} spinning={playing} />
          <PitchDial s={s} />
        </div>

        <h3 className="xp-h">
          Fine tune <span>double-click a pill to put it back</span>
        </h3>
        <div className="xp-pills">
          {[CTL.lowcut, CTL.highcut, CTL.reverb, CTL.echo, CTL.room, CTL.echoTime, CTL.drive, CTL.width].map((c) => (
            <Pill key={c.key} c={c} s={s} />
          ))}
        </div>
      </div>
    </div>
  );
}

/* ---------- XY pad ---------- */
function XYPad({ s }: { s: Sound }) {
  const x = toneOf(s), y = spaceOf(s);
  const drag = useDrag(
    (e) => (e.currentTarget as HTMLElement).getBoundingClientRect(),
    (e, from) => {
      const r = from.data;
      sound.set({ ...toneAt(unInset(e.clientX - r.left, r.width)), ...spaceAt(1 - unInset(e.clientY - r.top, r.height)) });
    },
  );
  const key = (e: KeyboardEvent) => {
    const st = e.shiftKey ? 0.005 : 0.025;
    const cur = sound.get();
    const cx = toneOf(cur), cy = spaceOf(cur);
    const m: Record<string, [number, number]> = { ArrowLeft: [-st, 0], ArrowRight: [st, 0], ArrowUp: [0, st], ArrowDown: [0, -st], Home: [-cx, 0], End: [1 - cx, 0], PageUp: [0, 0.1], PageDown: [0, -0.1] };
    const d = m[e.key];
    if (!d) return;
    e.preventDefault();
    sound.set({ ...(d[0] ? toneAt(cx + d[0]) : {}), ...(d[1] ? spaceAt(cy + d[1]) : {}) });
  };
  const resetPad = () => sound.set({ lowcut: FLAT.lowcut, highcut: FLAT.highcut, reverb: 0, echo: 0, room: FLAT.room });
  const rings = Math.round(y * 4);
  return (
    <div className="xp-xy-wrap">
      <div className="xp-xy" {...drag} onDoubleClick={resetPad}>
        <span className="xp-xy-cross" style={{ left: at(x) }} aria-hidden />
        <span className="xp-xy-cross is-h" style={{ top: at(1 - y) }} aria-hidden />
        <span className="xp-xy-lab is-top" aria-hidden>▲ Huge space</span>
        <span className="xp-xy-lab is-bottom" aria-hidden>Dry ▼</span>
        <span className="xp-xy-lab is-left" aria-hidden>◀ Dark</span>
        <span className="xp-xy-lab is-right" aria-hidden>Bright ▶</span>
        <div
          role="slider"
          tabIndex={0}
          aria-label="Tone (left, right) and space (up, down)"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(x * 100)}
          aria-valuetext={`Tone ${toneWord(x)}, space ${spaceWord(y)}`}
          className="xp-puck"
          style={{ left: at(x), top: at(1 - y) }}
          onKeyDown={key}
        >
          {Array.from({ length: rings }, (_, k) => (
            <i key={k} className="xp-ripple" style={{ ['--k' as string]: k + 1 }} aria-hidden />
          ))}
        </div>
      </div>
      <div className="xp-xy-read">
        <p>
          <b>Tone: {toneWord(x)}</b> <span>{toneDetail(s)}</span>
        </p>
        <p>
          <b>Space: {spaceWord(y)}</b> <span>{spaceDetail(s)}</span>
        </p>
      </div>
    </div>
  );
}

/* ---------- draggable EQ curve ---------- */
function EqDraw({ s, specRef }: { s: Sound; specRef: RefObject<HTMLCanvasElement | null> }) {
  const resp = useResponse(s, CURVE_FREQS);
  const yOf = (db: number) => 50 - (Math.max(-RANGE - 3, Math.min(RANGE, db)) / RANGE) * 46;
  const line = resp ? Array.from(resp, (d, i) => `${i ? 'L' : 'M'}${((i / (CURVE_N - 1)) * 1000).toFixed(1)},${yOf(d).toFixed(2)}`).join('') : '';
  const xs = EQ_FREQS.map((f) => xOfHz(f));
  const nearest = (fx: number) => xs.reduce((b, v, i) => (Math.abs(v - fx) < Math.abs(xs[b] - fx) ? i : b), 0);
  const drag = useDrag(
    (e) => ({ r: (e.currentTarget as HTMLElement).getBoundingClientRect(), last: -1 }),
    (e, from) => {
      const { r } = from.data;
      const i = nearest((e.clientX - r.left) / r.width);
      const db = ((50 - ((e.clientY - r.top) / r.height) * 100) / 46) * RANGE;
      // painting across: fill every band between the last one and this one
      const last = from.data.last < 0 ? i : from.data.last;
      const cur = sound.get();
      const lo = Math.min(last, i), hi = Math.max(last, i);
      const eq = cur.eq.slice();
      for (let k = lo; k <= hi; k++) eq[k] = Math.round(Math.max(-EQ_MAX_DB, Math.min(EQ_MAX_DB, db)) * 2) / 2;
      if (eq.some((g, k) => g !== cur.eq[k])) sound.set({ eq });
      from.data.last = i;
    },
  );
  return (
    <div className="xp-eq-wrap">
      <div className="xp-eq" {...drag}>
        <canvas ref={specRef} className="xp-spec" aria-hidden />
        <svg viewBox="0 0 1000 100" preserveAspectRatio="none" className="xp-eq-svg" aria-hidden>
          {[100, 1000, 10000].map((f) => (
            <line key={f} x1={xOfHz(f) * 1000} x2={xOfHz(f) * 1000} y1="0" y2="100" className="xp-grid" />
          ))}
          <line x1="0" x2="1000" y1="50" y2="50" className="xp-zero" />
          <path d={`${line}L1000,100L0,100Z`} className="xp-eq-fill" />
          <path d={line} className="xp-eq-line" />
        </svg>
        {EQ_FREQS.map((f, i) => (
          <div
            key={f}
            role="slider"
            tabIndex={0}
            aria-label={`${fmtHz(f)} band`}
            aria-valuemin={-EQ_MAX_DB}
            aria-valuemax={EQ_MAX_DB}
            aria-valuenow={s.eq[i]}
            aria-valuetext={dbText(s.eq[i])}
            aria-orientation="vertical"
            className={`xp-dot ${s.eq[i] !== 0 ? 'is-set' : ''}`}
            style={{ left: `${xs[i] * 100}%`, top: `${yOf(s.eq[i])}%` }}
            onKeyDown={(e) => bandKey(e, i, sound.get(), EQ_MAX_DB)}
            onDoubleClick={(e) => {
              e.stopPropagation();
              setBand(i, 0, sound.get(), EQ_MAX_DB);
            }}
          >
            <span className="xp-dot-tip">{dbText(s.eq[i])}</span>
          </div>
        ))}
        <span className="xp-eq-tag is-up" aria-hidden>
          louder
        </span>
        <span className="xp-eq-tag is-down" aria-hidden>
          quieter
        </span>
      </div>
      <div className="xp-eq-hz" aria-hidden>
        {EQ_FREQS.map((f, i) => (
          <span key={f} style={{ left: `${xs[i] * 100}%` }}>
            {shortHz(f)}
          </span>
        ))}
      </div>
      <div className="xp-eq-legend" aria-hidden>
        <span>← bass</span>
        <span>mids</span>
        <span>treble →</span>
      </div>
    </div>
  );
}

/* ---------- round controls (record, dial): drag around the centre ---------- */
function useTurn(c: Ctl, perTurn: number) {
  return useDrag(
    (e) => {
      const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
      const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
      return { cx, cy, a: Math.atan2(e.clientY - cy, e.clientX - cx), p: c.pos(sound.get()) };
    },
    (e, from) => {
      const d = from.data;
      const a = Math.atan2(e.clientY - d.cy, e.clientX - d.cx);
      let da = a - d.a;
      if (da > Math.PI) da -= 2 * Math.PI;
      if (da < -Math.PI) da += 2 * Math.PI;
      d.a = a;
      d.p = Math.min(1, Math.max(0, d.p + (da / (2 * Math.PI)) * perTurn));
      setPos(c, d.p);
    },
  );
}

function Vinyl({ s, spinning }: { s: Sound; spinning: boolean }) {
  const c = CTL.speed;
  const turn = useTurn(c, 0.5);
  return (
    <div className="xp-deck-unit">
      <div {...sliderAria(c, s, 'Speed (spin the record)')} className="xp-vinyl" onKeyDown={(e) => sliderKey(e, c, sound.get())} onDoubleClick={() => sound.set(c.reset)} {...turn}>
        <div className="xp-vinyl-spin" data-spin={spinning && s.on} style={{ ['--dur' as string]: `${(5 / s.speed).toFixed(2)}s` }}>
          <div className="xp-vinyl-disc" style={{ transform: `rotate(${(s.speed - 1) * 720}deg)` }}>
            <span className="xp-vinyl-shine" aria-hidden />
            <span className="xp-vinyl-label" aria-hidden />
          </div>
        </div>
        <span className="xp-vinyl-read" aria-hidden>
          <b>{s.speed.toFixed(2)}×</b>
        </span>
      </div>
      <p className="xp-unit-name">Speed</p>
      <p className="xp-unit-hint">{speedHint(s)}</p>
      <button type="button" role="switch" aria-checked={s.keepPitch} onClick={() => sound.set({ keepPitch: !s.keepPitch })} className="xp-keep">
        <span className="xp-keep-box" aria-hidden />
        Keep pitch when changing speed
      </button>
    </div>
  );
}

const D0 = -135, D1 = 135;
function PitchDial({ s }: { s: Sound }) {
  const c = CTL.pitch;
  const turn = useTurn(c, 1.35);
  const a = D0 + (D1 - D0) * c.pos(s);
  return (
    <div className="xp-deck-unit">
      <div {...sliderAria(c, s)} className="xp-dial" onKeyDown={(e) => sliderKey(e, c, sound.get())} onDoubleClick={() => sound.set(c.reset)} {...turn}>
        <svg viewBox="0 0 120 120" aria-hidden>
          {Array.from({ length: 2 * PITCH_MAX + 1 }, (_, k) => {
            const t = ((D0 + ((D1 - D0) * k) / (2 * PITCH_MAX)) * Math.PI) / 180;
            const st = k - PITCH_MAX;
            const big = st === 0 || Math.abs(st) === 12 || Math.abs(st) === 7 || Math.abs(st) === 5;
            const on = st !== 0 && Math.sign(st) === Math.sign(s.pitch) && Math.abs(st) <= Math.abs(s.pitch);
            return <circle key={k} cx={60 + 52 * Math.sin(t)} cy={60 - 52 * Math.cos(t)} r={big ? 3.2 : 2} className={on ? 'xp-pdot is-on' : big ? 'xp-pdot is-big' : 'xp-pdot'} />;
          })}
          <circle cx="60" cy="60" r="42" className="xp-dial-face" />
          <g style={{ transform: `rotate(${a}deg)`, transformOrigin: '60px 60px' }}>
            <circle cx="60" cy="25" r="7" className="xp-dial-handle" />
          </g>
        </svg>
        <span className="xp-dial-read" aria-hidden>
          <b>{s.pitch === 0 ? '0' : s.pitch > 0 ? `+${s.pitch}` : `−${-s.pitch}`}</b>
          <small>{s.pitch === 0 ? 'original' : Math.abs(s.pitch) === 1 ? 'semitone' : 'semitones'}</small>
        </span>
        <span className="xp-dial-end is-l" aria-hidden>
          lower
        </span>
        <span className="xp-dial-end is-r" aria-hidden>
          higher
        </span>
      </div>
      <p className="xp-unit-name">Pitch</p>
      <p className="xp-unit-hint">{c.hint}</p>
    </div>
  );
}

/* ---------- pill sliders ---------- */
function Pill({ c, s }: { c: Ctl; s: Sound }) {
  const p = c.pos(s);
  const drag = useDrag(
    (e) => (e.currentTarget as HTMLElement).getBoundingClientRect(),
    (e, from) => setPos(c, (e.clientX - from.data.left) / from.data.width),
  );
  const a = Math.min(p, c.home), b = Math.max(p, c.home);
  return (
    <div className="xp-pill-wrap">
      <div {...sliderAria(c, s)} className="xp-pill" onKeyDown={(e) => sliderKey(e, c, sound.get())} onDoubleClick={() => sound.set(c.reset)} {...drag}>
        <span className="xp-pill-fill" style={{ left: `${a * 100}%`, width: `${(b - a) * 100}%` }} aria-hidden />
        <span className="xp-pill-knob" style={{ left: `calc(7px + ${p} * (100% - 14px))` }} aria-hidden />
        <span className="xp-pill-label" aria-hidden>
          {c.label}
        </span>
        <span className="xp-pill-val" aria-hidden>
          {c.text(s)}
        </span>
      </div>
      <span className="xp-pill-hint">{c.hint}</span>
    </div>
  );
}

/* ---------- spectrum behind the EQ ---------- */
function drawSpec(c: HTMLCanvasElement | null, f: Frame | null, sm: Float32Array) {
  const fit = fitCanvas(c);
  if (!fit) return;
  const { g, w, h } = fit;
  g.clearRect(0, 0, w, h);
  if (!f) {
    sm.fill(0);
    return;
  }
  for (let k = 0; k < SPEC_N; k++) {
    const t = f ? levelAt(f, hzOfX(k / SPEC_N), hzOfX((k + 1) / SPEC_N)) ** 1.5 : 0;
    sm[k] += (t - sm[k]) * (t > sm[k] ? 0.3 : 0.05);
  }
  g.beginPath();
  g.moveTo(0, h);
  for (let k = 0; k < SPEC_N; k++) g.lineTo(((k + 0.5) / SPEC_N) * w, h - sm[k] * h * 0.85);
  g.lineTo(w, h);
  g.closePath();
  const grad = g.createLinearGradient(0, h, 0, 0);
  grad.addColorStop(0, 'rgba(179,153,203,0.38)');
  grad.addColorStop(1, 'rgba(179,153,203,0.04)');
  g.fillStyle = grad;
  g.fill();
}
