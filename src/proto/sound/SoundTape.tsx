import { useRef, type ReactNode } from 'react';
import { usePlaying } from '@/player/player';
import { EQ_FREQS, EQ_MAX_DB, PRESETS, fmtHz, isNeutral, sound, useSound, type Sound } from '@/player/sound';
import { CTL, bandKey, dbText, fitCanvas, levelAt, setBand, setPos, shortHz, sliderAria, sliderKey, speedHint, useDrag, useSpectrumLoop, type Ctl } from './shared';
import './sound-designs.css';

/**
 * R3s design "Tape deck" (Deepak 2026-12-11: "sound effects panel looks a bit too generic, experiment"; five
 * variations asked): a retro hi-fi cassette deck in the night palette. A cassette window whose reels turn with the
 * speed, two needle meters (bass and treble, from the live sound), presets as chunky piano keys, the EQ as an LED
 * ladder graphic equalizer, and the rest as long tape-deck slide pots with printed scales.
 */

const LEDS = 12; // segments each way (1 per dB)

export function SoundTape() {
  const s = useSound();
  const playing = usePlaying();
  const flat = isNeutral(s);
  const root = useRef<HTMLDivElement>(null);
  const vuB = useRef<HTMLCanvasElement>(null);
  const vuT = useRef<HTMLCanvasElement>(null);
  const needles = useRef({ b: 0, t: 0 });
  useSpectrumLoop(root, (f) => {
    const n = needles.current;
    const k = Math.min(1, (f?.dt ?? 1) * 6);
    n.b += ((f ? levelAt(f, 30, 250) : 0) - n.b) * k;
    n.t += ((f ? levelAt(f, 3000, 14000) : 0) - n.t) * k;
    drawNeedle(vuB.current, n.b, 'BASS');
    drawNeedle(vuT.current, n.t, 'TREBLE');
  });
  const presetName = s.preset === 'custom' ? 'Custom mix' : (PRESETS.find((p) => p.id === s.preset)?.name ?? 'Flat');
  return (
    <div className="xt" ref={root}>
      <div className="xt-face">
        <div className="xt-brand" aria-hidden>
          <b>ClearSky</b> <span>stereo sound deck · {s.on ? 'effects in' : 'effects bypassed'}</span>
        </div>
        <div className="xt-window">
          <Cassette label={presetName} spin={playing} speed={s.speed} />
          <div className="xt-meters">
            <canvas ref={vuB} aria-hidden />
            <canvas ref={vuT} aria-hidden />
          </div>
        </div>
        <div className="xt-transport">
          <button type="button" role="switch" aria-checked={s.on} onClick={() => sound.set({ on: !s.on, preset: s.preset })} className="xt-key xt-key-wide">
            <span className="xt-key-led" aria-hidden />
            <span>
              {s.on ? 'Effects in' : 'Bypass'}
              <small>{s.on ? 'press for the original sound' : 'original sound'}</small>
            </span>
          </button>
          <button type="button" onClick={() => sound.preset('flat')} disabled={flat} className="xt-key">
            Reset
            <small>all flat</small>
          </button>
        </div>
      </div>

      <h3 className="xt-h">Presets</h3>
      <div className="xt-keys" role="radiogroup" aria-label="Presets">
        {PRESETS.map((p, i) => (
          <button key={p.id} type="button" role="radio" aria-checked={s.preset === p.id} onClick={() => sound.preset(p.id)} className="xt-pkey">
            <span className="xt-pkey-n" aria-hidden>
              {String(i + 1).padStart(2, '0')}
            </span>
            {p.name}
          </button>
        ))}
        <span className="xt-pkey is-custom" data-on={s.preset === 'custom'} aria-hidden={s.preset !== 'custom'}>
          <span className="xt-pkey-n" aria-hidden>
            ✎
          </span>
          Custom
        </span>
      </div>

      <div className={s.on ? 'xt-body' : 'xt-body xt-off'} inert={!s.on}>
        <h3 className="xt-h">
          Graphic equalizer <span>drag a column up or down; double-click for 0 dB</span>
        </h3>
        <div className="xt-geq">
          <div className="xt-geq-scale" aria-hidden>
            <span>+12</span>
            <span>0</span>
            <span>−12</span>
          </div>
          {EQ_FREQS.map((f, i) => (
            <LedBand key={f} i={i} s={s} />
          ))}
        </div>

        <div className="xt-groups">
          <Group title="Filter" hint="cut the lows or the highs">
            <Pot c={CTL.lowcut} s={s} scale={['off', '60', '200', '600', '2k']} />
            <Pot c={CTL.highcut} s={s} scale={['200', '600', '2k', '6k', 'off']} />
          </Group>
          <Group title="Ambience" hint="room and echo">
            <Pot c={CTL.reverb} s={s} scale={['0', '25', '50', '75', '100']} />
            <Pot c={CTL.room} s={s} scale={['small', '', 'hall', '', 'cathedral']} />
            <Pot c={CTL.echo} s={s} scale={['0', '25', '50', '75', '100']} />
            <Pot c={CTL.echoTime} s={s} scale={['50', '290', '525', '760', '1000 ms']} />
          </Group>
          <Group title="Colour" hint="grit and width">
            <Pot c={CTL.drive} s={s} scale={['0', '25', '50', '75', '100']} />
            <Pot c={CTL.width} s={s} scale={['mono', '', 'normal', '', 'wide']} />
          </Group>
          <Group title="Transport" hint="speed and pitch">
            <Pot c={CTL.speed} s={s} hint={speedHint(s)} scale={['0.5×', '0.75', '1×', '1.25', '1.5×']} />
            <Pot c={CTL.pitch} s={s} scale={['−12', '−6', '0', '+6', '+12']} />
            <button type="button" role="switch" aria-checked={s.keepPitch} onClick={() => sound.set({ keepPitch: !s.keepPitch })} className="xt-latch">
              <span className="xt-key-led" aria-hidden />
              Keep pitch when changing speed: <b>{s.keepPitch ? 'on' : 'off'}</b>
            </button>
          </Group>
        </div>
      </div>
    </div>
  );
}

function Group({ title, hint, children }: { title: string; hint: string; children: ReactNode }) {
  return (
    <section className="xt-group">
      <h4>
        {title} <span>{hint}</span>
      </h4>
      {children}
    </section>
  );
}

/* ---------- the cassette ---------- */
function Cassette({ label, spin, speed }: { label: string; spin: boolean; speed: number }) {
  const reel = (cx: number) => (
    <g className="xt-reel" style={{ transformOrigin: `${cx}px 78px` }}>
      <circle cx={cx} cy="78" r="21" className="xt-reel-hub" />
      {[0, 60, 120, 180, 240, 300].map((a) => (
        <rect key={a} x={cx - 2} y={78 - 19} width="4" height="9" rx="1.5" transform={`rotate(${a} ${cx} 78)`} className="xt-reel-tooth" />
      ))}
      <circle cx={cx} cy="78" r="7" className="xt-reel-core" />
    </g>
  );
  return (
    <svg viewBox="0 0 300 160" className="xt-cassette" data-spin={spin} style={{ ['--dur' as string]: `${(3.2 / speed).toFixed(2)}s` }} aria-hidden>
      <rect x="4" y="4" width="292" height="152" rx="12" className="xt-shell" />
      <rect x="18" y="14" width="264" height="36" rx="4" className="xt-label" />
      <text x="28" y="38" className="xt-label-side">A</text>
      <text x="50" y="39" className="xt-label-text">{label}</text>
      <rect x="60" y="56" width="180" height="46" rx="23" className="xt-win" />
      <circle cx="98" cy="78" r="30" className="xt-tape" />
      <circle cx="202" cy="78" r="24" className="xt-tape" />
      {reel(98)}
      {reel(202)}
      <path d="M40 156 L60 120 H240 L260 156" className="xt-shell-foot" />
      <circle cx="100" cy="140" r="4" className="xt-hole" />
      <circle cx="200" cy="140" r="4" className="xt-hole" />
    </svg>
  );
}

/* ---------- LED ladder EQ band ---------- */
function LedBand({ i, s }: { i: number; s: Sound }) {
  const g = s.eq[i];
  const drag = useDrag(
    (e) => ((e.currentTarget as HTMLElement).querySelector('.xt-ladder') as HTMLElement).getBoundingClientRect(),
    (e, from) => setBand(i, ((from.data.top + from.data.height / 2 - e.clientY) / (from.data.height / 2)) * EQ_MAX_DB, sound.get(), EQ_MAX_DB),
  );
  const lit = Math.round(g);
  return (
    <div
      role="slider"
      tabIndex={0}
      aria-label={`${fmtHz(EQ_FREQS[i])} band`}
      aria-valuemin={-EQ_MAX_DB}
      aria-valuemax={EQ_MAX_DB}
      aria-valuenow={g}
      aria-valuetext={dbText(g)}
      aria-orientation="vertical"
      className="xt-band"
      onKeyDown={(e) => bandKey(e, i, sound.get(), EQ_MAX_DB)}
      onDoubleClick={() => setBand(i, 0, sound.get(), EQ_MAX_DB)}
      {...drag}
    >
      <span className="xt-band-db" aria-hidden>
        {g > 0 ? `+${g}` : g < 0 ? `−${-g}` : '0'}
      </span>
      <span className="xt-ladder" aria-hidden>
        {Array.from({ length: LEDS * 2 }, (_, k) => {
          // top to bottom: +12 ... +1 | -1 ... -12
          const v = k < LEDS ? LEDS - k : -(k - LEDS + 1);
          const on = (lit > 0 && v > 0 && v <= lit) || (lit < 0 && v < 0 && v >= lit);
          return <i key={k} className={on ? (v > 0 ? 'is-up' : 'is-down') : ''} />;
        })}
        <b className="xt-ladder-zero" />
      </span>
      <span className="xt-band-hz" aria-hidden>
        {shortHz(EQ_FREQS[i])}
      </span>
    </div>
  );
}

/* ---------- long slide pot ---------- */
function Pot({ c, s, scale, hint = c.hint }: { c: Ctl; s: Sound; scale: string[]; hint?: string }) {
  const p = c.pos(s);
  const drag = useDrag(
    (e) => ((e.currentTarget as HTMLElement).querySelector('.xt-slot') as HTMLElement).getBoundingClientRect(),
    (e, from) => setPos(c, (e.clientX - from.data.left) / from.data.width),
  );
  return (
    <div className="xt-pot" onDoubleClick={() => sound.set(c.reset)} title="Double-click to put it back">
      <div className="xt-pot-head">
        <span className="xt-pot-name">
          {c.label}
          <small>{hint}</small>
        </span>
        <span className="xt-pot-val">{c.text(s)}</span>
      </div>
      <div {...sliderAria(c, s)} className="xt-pot-track" onKeyDown={(e) => sliderKey(e, c, sound.get())} {...drag}>
        <span className="xt-slot" aria-hidden>
          <span className="xt-slot-fill" style={{ left: `${Math.min(p, c.home) * 100}%`, width: `${Math.abs(p - c.home) * 100}%` }} />
        </span>
        <span className="xt-cap" style={{ left: `${p * 100}%` }} aria-hidden />
      </div>
      <div className="xt-scale" aria-hidden>
        {scale.map((t, k) => (
          <span key={k} style={{ left: `${(k / (scale.length - 1)) * 100}%` }}>
            {t}
          </span>
        ))}
      </div>
    </div>
  );
}

/* ---------- needle meters ---------- */
function drawNeedle(c: HTMLCanvasElement | null, v: number, name: string) {
  const fit = fitCanvas(c);
  if (!fit) return;
  const { g, w, h } = fit;
  g.clearRect(0, 0, w, h);
  const cx = w / 2, cy = h + 18, r = h + 4;
  const a = (x: number) => -Math.PI / 2 - 0.7 + Math.max(0, Math.min(1, x)) * 1.4;
  g.lineWidth = 2;
  g.strokeStyle = 'rgba(179,153,203,0.6)';
  g.beginPath();
  g.arc(cx, cy, r - 14, a(0), a(0.75));
  g.stroke();
  g.strokeStyle = '#d9a93c';
  g.lineWidth = 3;
  g.beginPath();
  g.arc(cx, cy, r - 14, a(0.75), a(1));
  g.stroke();
  for (let k = 0; k <= 10; k++) {
    const t = a(k / 10);
    g.strokeStyle = k >= 8 ? '#f4e2a6' : 'rgba(216,205,234,0.75)';
    g.lineWidth = 1;
    g.beginPath();
    g.moveTo(cx + (r - 18) * Math.cos(t), cy + (r - 18) * Math.sin(t));
    g.lineTo(cx + (r - (k % 5 === 0 ? 26 : 22)) * Math.cos(t), cy + (r - (k % 5 === 0 ? 26 : 22)) * Math.sin(t));
    g.stroke();
  }
  g.font = '600 11px system-ui, sans-serif';
  g.fillStyle = '#d8cdea';
  g.textAlign = 'center';
  g.fillText(name, cx, h - 8);
  const t = a(v);
  g.strokeStyle = '#f4f1e8';
  g.lineWidth = 1.5;
  g.beginPath();
  g.moveTo(cx + (r - h * 0.85) * Math.cos(t), cy + (r - h * 0.85) * Math.sin(t));
  g.lineTo(cx + (r - 8) * Math.cos(t), cy + (r - 8) * Math.sin(t));
  g.stroke();
}

