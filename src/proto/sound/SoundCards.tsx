import { saveLocal } from '@/lib/keepStorage';
import { useRef, useState } from 'react';
import { EQ_FREQS, EQ_MAX_DB, FLAT, HIGHCUT, LOWCUT, PRESETS, fmtHz, isNeutral, sound, useSound, type Sound } from '@/player/sound';
import { CTL, bandKey, dbText, setBand, setPos, shortHz, sliderAria, sliderKey, speedHint, useDrag, type Ctl } from './shared';
import './sound-designs.css';

/**
 * R3s design "Pedalboard" (2026-12-11: "sound effects panel looks a bit too generic, experiment"; five
 * variations asked): every effect is a stompbox with one or two big knobs and a footswitch that switches it off and
 * back on (its settings are kept while off); the EQ is a wide graphic-EQ pedal; pedals can be moved left or right on
 * the board (only the look: the sound chain order is fixed); "Surprise me" dials in a random but tasteful mix.
 */

type PedalId = 'filter' | 'reverb' | 'echo' | 'drive' | 'width' | 'time';
type Pedal = { id: PedalId; name: string; tag: string; knobs: Ctl[]; keys: (keyof Sound)[]; isOn: (s: Sound) => boolean; wake: Partial<Sound> };
const PEDALS: Record<PedalId, Pedal> = {
  filter: { id: 'filter', name: 'Filter', tag: 'cut lows · cut highs', knobs: [CTL.lowcut, CTL.highcut], keys: ['lowcut', 'highcut'], isOn: (s) => s.lowcut > LOWCUT.min || s.highcut < HIGHCUT.max, wake: { lowcut: 80, highcut: 9000 } },
  reverb: { id: 'reverb', name: 'Reverb', tag: 'the room around you', knobs: [CTL.reverb, CTL.room], keys: ['reverb', 'room'], isOn: (s) => s.reverb > 0, wake: { reverb: 0.3 } },
  echo: { id: 'echo', name: 'Echo', tag: 'repeats that fade', knobs: [CTL.echo, CTL.echoTime], keys: ['echo', 'echoTime'], isOn: (s) => s.echo > 0, wake: { echo: 0.25 } },
  drive: { id: 'drive', name: 'Drive', tag: 'warm to crunchy', knobs: [CTL.drive], keys: ['drive'], isOn: (s) => s.drive > 0, wake: { drive: 0.3 } },
  width: { id: 'width', name: 'Stereo', tag: 'mono to extra wide', knobs: [CTL.width], keys: ['width'], isOn: (s) => s.width !== 1, wake: { width: 1.5 } },
  time: { id: 'time', name: 'Time', tag: 'speed and pitch', knobs: [CTL.speed, CTL.pitch], keys: ['speed', 'pitch', 'keepPitch'], isOn: (s) => s.speed !== 1 || s.pitch !== 0, wake: { speed: 0.9 } },
};
const DEFAULT_ORDER: PedalId[] = ['filter', 'drive', 'echo', 'reverb', 'width', 'time'];
const ORDER_KEY = 'clearsky-music-jukebox-pedal-order-v1';
const readOrder = (): PedalId[] => {
  try {
    const v = JSON.parse(localStorage.getItem(ORDER_KEY) ?? 'null') as unknown;
    if (Array.isArray(v) && v.length === DEFAULT_ORDER.length && DEFAULT_ORDER.every((id) => v.includes(id))) return v as PedalId[];
  } catch {
    /* fall through */
  }
  return DEFAULT_ORDER;
};

/* ---------- "Surprise me": random but tasteful ---------- */
function surprise(): Partial<Sound> {
  const r = Math.random;
  const pick = <T,>(xs: T[]) => xs[Math.floor(r() * xs.length)];
  const round = (v: number, d = 2) => +v.toFixed(d);
  // a gentle EQ: a tilt plus one soft bump, never more than about 5 dB
  const tilt = (r() - 0.5) * 5, bumpAt = 2 + Math.floor(r() * 6), bump = (r() - 0.4) * 6;
  const eq = EQ_FREQS.map((_, i) => Math.round(Math.max(-6, Math.min(6, tilt * ((i - 4.5) / 4.5) + bump * Math.exp(-((i - bumpAt) ** 2) / 2))) * 2) / 2);
  const out: Partial<Sound> = { ...FLAT, on: true, preset: 'custom', eq };
  const flavours = pick(['space', 'echo', 'warm', 'wide', 'lofi', 'dreamy']);
  if (flavours === 'space' || flavours === 'dreamy') Object.assign(out, { reverb: round(0.25 + r() * 0.25), room: round(0.55 + r() * 0.35) });
  if (flavours === 'echo' || flavours === 'dreamy') Object.assign(out, { echo: round(0.15 + r() * 0.2), echoTime: round(0.22 + r() * 0.3, 3) });
  if (flavours === 'warm') Object.assign(out, { drive: round(0.1 + r() * 0.2), highcut: 7000 + Math.round(r() * 5000), reverb: round(0.1 + r() * 0.1) });
  if (flavours === 'wide') Object.assign(out, { width: round(1.3 + r() * 0.4), reverb: round(0.12 + r() * 0.15) });
  if (flavours === 'lofi') Object.assign(out, { lowcut: 150 + Math.round(r() * 200), highcut: 3500 + Math.round(r() * 2500), drive: round(0.2 + r() * 0.2), width: round(0.3 + r() * 0.3) });
  if (flavours === 'dreamy' && r() < 0.5) Object.assign(out, { speed: 0.92, keepPitch: false });
  return out;
}

export function SoundCards() {
  const s = useSound();
  const flat = isNeutral(s);
  const [order, setOrder] = useState<PedalId[]>(readOrder);
  const stash = useRef<Partial<Record<PedalId, Partial<Sound>>>>({});
  const move = (id: PedalId, d: -1 | 1) => {
    const i = order.indexOf(id), j = i + d;
    if (j < 0 || j >= order.length) return;
    const next = order.slice();
    [next[i], next[j]] = [next[j], next[i]];
    setOrder(next);
    saveLocal(ORDER_KEY, JSON.stringify(next));
  };
  const stomp = (p: Pedal) => {
    const cur = sound.get();
    if (p.isOn(cur)) {
      stash.current[p.id] = Object.fromEntries(p.keys.map((k) => [k, cur[k]])) as Partial<Sound>;
      sound.set(Object.fromEntries(p.keys.map((k) => [k, FLAT[k]])) as Partial<Sound>);
    } else sound.set(stash.current[p.id] ?? p.wake);
  };
  const pi = PRESETS.findIndex((p) => p.id === s.preset);
  const step = (d: number) => sound.preset(PRESETS[(((pi < 0 ? 0 : pi) + d) % PRESETS.length + PRESETS.length) % PRESETS.length].id);
  return (
    <div className="xk">
      <div className="xk-top">
        <button type="button" role="switch" aria-checked={s.on} onClick={() => sound.set({ on: !s.on, preset: s.preset })} className="xk-master">
          <span className="xk-master-sw" aria-hidden />
          <span>
            <b>{s.on ? 'Board on' : 'Board bypassed'}</b>
            <small>{s.on ? 'stomp for the original sound' : 'you hear the original sound'}</small>
          </span>
        </button>
        <div className="xk-top-btns">
          <button type="button" className="xk-btn xk-surprise" onClick={() => sound.set(surprise())}>
            <span aria-hidden>⚄</span> Surprise me
          </button>
          <button type="button" className="xk-btn" onClick={() => sound.preset('flat')} disabled={flat}>
            Reset
          </button>
        </div>
      </div>

      <div className="xk-bank">
        <button type="button" className="xk-bank-step" aria-label="Previous preset" onClick={() => step(-1)}>
          ‹
        </button>
        <div className="xk-bank-screen" aria-live="polite">
          <small>Preset {s.preset === 'custom' ? '' : `${pi + 1} of ${PRESETS.length}`}</small>
          <b>{s.preset === 'custom' ? 'Custom' : (PRESETS[pi]?.name ?? 'Flat')}</b>
        </div>
        <button type="button" className="xk-bank-step" aria-label="Next preset" onClick={() => step(1)}>
          ›
        </button>
      </div>
      <div className="xk-bank-list" role="radiogroup" aria-label="Presets">
        {PRESETS.map((p) => (
          <button key={p.id} type="button" role="radio" aria-checked={s.preset === p.id} onClick={() => sound.preset(p.id)} className="xk-tab">
            {p.name}
          </button>
        ))}
        {s.preset === 'custom' && <span className="xk-tab is-custom">Custom</span>}
      </div>

      <div className={s.on ? 'xk-board' : 'xk-board xk-off'} inert={!s.on}>
        <EqPedal s={s} />
        <div className="xk-pedals">
          {order.map((id, i) => (
            <PedalCard key={id} p={PEDALS[id]} s={s} first={i === 0} last={i === order.length - 1} onMove={(d) => move(id, d)} onStomp={() => stomp(PEDALS[id])} />
          ))}
        </div>
        <p className="xk-foot">Footswitch off keeps a pedal's settings until you switch it back on. Moving pedals only changes the board, not the sound.</p>
      </div>
    </div>
  );
}

function PedalCard({ p, s, first, last, onMove, onStomp }: { p: Pedal; s: Sound; first: boolean; last: boolean; onMove: (d: -1 | 1) => void; onStomp: () => void }) {
  const on = p.isOn(s);
  return (
    <section className={`xk-pedal is-${p.id}`} aria-label={`${p.name} pedal`}>
      <div className="xk-pedal-head">
        <button type="button" className="xk-move" aria-label={`Move ${p.name} left`} disabled={first} onClick={() => onMove(-1)}>
          ‹
        </button>
        <span className="xk-led" data-on={on} aria-hidden />
        <span className="xk-led-t" aria-hidden>
          {on ? 'ON' : 'OFF'}
        </span>
        <button type="button" className="xk-move" aria-label={`Move ${p.name} right`} disabled={last} onClick={() => onMove(1)}>
          ›
        </button>
      </div>
      <div className={`xk-knobs n${p.knobs.length}`}>
        {p.knobs.map((c) => (
          <PedalKnob key={c.key} c={c} s={s} hint={c.key === 'speed' ? speedHint(s) : c.hint} />
        ))}
      </div>
      {p.id === 'time' && (
        <button type="button" role="switch" aria-checked={s.keepPitch} onClick={() => sound.set({ keepPitch: !s.keepPitch })} className="xk-mini-sw">
          <span aria-hidden />
          Keep pitch: {s.keepPitch ? 'on' : 'off'}
        </button>
      )}
      <h3 className="xk-pedal-name">{p.name}</h3>
      <p className="xk-pedal-tag">{p.tag}</p>
      <button type="button" role="switch" aria-checked={on} aria-label={`${p.name} pedal on`} className="xk-stomp" onClick={onStomp}>
        <span aria-hidden />
      </button>
    </section>
  );
}

const K0 = -140, K1 = 140;
function PedalKnob({ c, s, hint }: { c: Ctl; s: Sound; hint: string }) {
  const p = c.pos(s);
  const drag = useDrag(
    () => c.pos(sound.get()),
    (e, from) => setPos(c, from.data + (from.y - e.clientY) / (e.shiftKey ? 800 : 160)),
  );
  return (
    <div className="xk-knob-unit" title={`${hint}. Drag up or down; double-click to reset.`}>
      <div {...sliderAria(c, s)} className="xk-knob" onKeyDown={(e) => sliderKey(e, c, sound.get())} onDoubleClick={() => sound.set(c.reset)} {...drag}>
        <span className="xk-knob-cap" style={{ transform: `rotate(${K0 + (K1 - K0) * p}deg)` }} aria-hidden>
          <i />
        </span>
      </div>
      <span className="xk-knob-l">{c.key === 'width' ? 'Width' : c.key === 'echoTime' ? 'Time' : c.key === 'room' ? 'Room' : c.label}</span>
      <span className="xk-knob-v">{c.text(s)}</span>
    </div>
  );
}

/* ---------- the wide graphic EQ pedal ---------- */
function EqPedal({ s }: { s: Sound }) {
  const on = s.eq.some((g) => g !== 0);
  return (
    <section className="xk-eq" aria-label="Graphic EQ pedal">
      <div className="xk-eq-head">
        <h3 className="xk-pedal-name">Graphic EQ</h3>
        <span className="xk-pedal-tag">bass on the left, treble on the right · double-click a slider for 0</span>
        <button type="button" className="xk-btn xk-eq-flat" disabled={!on} onClick={() => sound.set({ eq: EQ_FREQS.map(() => 0) })}>
          Flat EQ
        </button>
      </div>
      <div className="xk-eq-bands">
        <div className="xk-eq-scale" aria-hidden>
          <span>+12</span>
          <span>0</span>
          <span>−12</span>
        </div>
        {EQ_FREQS.map((f, i) => (
          <EqSlider key={f} i={i} s={s} />
        ))}
      </div>
    </section>
  );
}
function EqSlider({ i, s }: { i: number; s: Sound }) {
  const g = s.eq[i];
  const drag = useDrag(
    (e) => ((e.currentTarget as HTMLElement).querySelector('.xk-eq-slot') as HTMLElement).getBoundingClientRect(),
    (e, from) => setBand(i, ((from.data.top + from.data.height / 2 - e.clientY) / (from.data.height / 2)) * EQ_MAX_DB, sound.get(), EQ_MAX_DB),
  );
  const y = 50 - (g / EQ_MAX_DB) * 50;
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
      className="xk-eq-band"
      onKeyDown={(e) => bandKey(e, i, sound.get(), EQ_MAX_DB)}
      onDoubleClick={() => setBand(i, 0, sound.get(), EQ_MAX_DB)}
      {...drag}
    >
      <span className="xk-eq-v" aria-hidden>
        {g > 0 ? `+${g}` : g < 0 ? `−${-g}` : '0'}
      </span>
      <span className="xk-eq-slot" aria-hidden>
        <span className="xk-eq-fill" style={g >= 0 ? { top: `${y}%`, bottom: '50%' } : { top: '50%', bottom: `${100 - y}%` }} />
        <span className="xk-eq-cap" style={{ top: `${y}%` }} />
      </span>
      <span className="xk-eq-hz" aria-hidden>
        {shortHz(EQ_FREQS[i])}
      </span>
    </div>
  );
}
