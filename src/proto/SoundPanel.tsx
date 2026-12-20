import { lazy, Suspense, useMemo, useState, type ReactNode } from 'react';
import { useDecks } from './deck';
import '@/together/ui/session/mix.css';
import { createFx } from '@/player/fx';
import { EQ_FREQS, EQ_MAX_DB, HIGHCUT, LOWCUT, PITCH_MAX, PRESETS, fmtHz, fmtPitch, fromFreq, isNeutral, sound, toFreq, useSound, type Sound } from '@/player/sound';
import { I } from './kit';
import { SoundConsole } from './sound/SoundConsole';
import { SoundPad } from './sound/SoundPad';
import { SoundSky } from './sound/SoundSky';
import { SoundTape } from './sound/SoundTape';
import { SoundBlend } from './sound/SoundBlend';
import { SoundCards } from './sound/SoundCards';
import { DownloadSoundButton } from '@/download/open';
import { usePlayerSel } from '@/player/player';

/** M13 WP-H: the same panel on the OWNER's settings while a session song plays (loaded only then). */
const OwnerPanel = lazy(() => import('@/together/ui/session/OwnerPanel'));
const StreamSound = lazy(() => import('@/together/ui/session/OwnerPanel').then((m) => ({ default: m.StreamSound })));

/** R3s: which Sound panel design the card shows (2026-12-11: "sound effects panel looks a bit too generic, experiment"). */
export type SoundVariant = 'classic' | 'console' | 'pad' | 'sky' | 'tape' | 'cards' | 'blendA' | 'blendB' | 'blendC' | 'blendW1' | 'blendW2' | 'blendW3' | 'blendX1' | 'blendX2' | 'final';
/** R3v merged panels (the R3s notes): star knob look x keep-pitch lock look x effects as orbits or straight tracks. */
const BlendA = () => <SoundBlend star="halo" lock="padlock" effects="orbits" />;
const BlendB = () => <SoundBlend star="cap" lock="tidal" effects="orbits" />;
const BlendC = () => <SoundBlend star="lens" lock="bolt" effects="tracks" />;
/** R3w (picked R3v-a + c's effects): halo stars + padlock; three preset designs x three effect densities. */
const BlendW1 = () => <SoundBlend v2 star="halo" lock="padlock" effects="tracks" presets="caption" />;
const BlendW2 = () => <SoundBlend v2 star="halo" lock="padlock" effects="compact" presets="sleeves" />;
const BlendW3 = () => <SoundBlend v2 star="halo" lock="padlock" effects="lines" presets="list" />;
/** R3x (R3w notes): a's effects + lock, b's squares without the record, bigger, one-line names. */
const BlendX1 = () => <SoundBlend v2 star="halo" lock="padlock" effects="tracks" presets="squares" />;
const BlendX2 = () => <SoundBlend v2 star="halo" lock="padlock" effects="tracks" presets="squaresCap" />;
/** The picked Sound panel (R3x a + caption + "Slow+reverb"): the one the app will ship. */
export const SoundFinal = () => <SoundBlend v2 star="halo" lock="padlock" effects="tracks" presets="final" />;
const PANELS = { classic: SoundPanel, console: SoundConsole, pad: SoundPad, sky: SoundSky, tape: SoundTape, cards: SoundCards, blendA: BlendA, blendB: BlendB, blendC: BlendC, blendW1: BlendW1, blendW2: BlendW2, blendW3: BlendW3, blendX1: BlendX1, blendX2: BlendX2, final: SoundFinal } as const;

/**
 * The Sound panel: presets, a live EQ curve, a 10-band EQ, the two filters, and the effects. Every control says what
 * it does in plain words; double-click any slider to put it back. Changes apply live (fx.ts) and are kept in this browser.
 */
export function SoundPanel() {
  const s = useSound();
  const set = (p: Partial<Sound>) => sound.set(p);
  const flat = isNeutral(s);
  return (
    <div className="sp">
      <div className="sp-top">
        <button type="button" role="switch" aria-checked={s.on} onClick={() => set({ on: !s.on, preset: s.preset })} className="sp-power">
          <span className="px-switch-knob" aria-hidden />
          {s.on ? 'Effects on' : 'Effects off (original sound)'}
        </button>
        <button type="button" onClick={() => sound.preset('flat')} disabled={flat} className="sp-reset">
          Reset
        </button>
      </div>
      <div className="sp-presets" role="radiogroup" aria-label="Presets">
        {PRESETS.map((p) => (
          <button key={p.id} type="button" role="radio" aria-checked={s.preset === p.id} onClick={() => sound.preset(p.id)} className="sp-chip">
            {p.name}
          </button>
        ))}
        {s.preset === 'custom' && <span className="sp-chip is-custom">Custom</span>}
      </div>

      <div className={s.on ? '' : 'sp-off'}>
        <EqCurve s={s} />
        <Section title="Equalizer" hint="Boost or cut bass, mids and treble">
          <div className="sp-eq">
            {EQ_FREQS.map((f, i) => (
              <label key={f} className="sp-band" onDoubleClick={() => set({ eq: s.eq.map((g, k) => (k === i ? 0 : g)) })}>
                <span className="sp-db">{s.eq[i] > 0 ? '+' : ''}{s.eq[i].toFixed(0)}</span>
                <input
                  type="range"
                  aria-label={`${fmtHz(f)} band, decibels`}
                  min={-EQ_MAX_DB}
                  max={EQ_MAX_DB}
                  step={0.5}
                  value={s.eq[i]}
                  onChange={(e) => set({ eq: s.eq.map((g, k) => (k === i ? Number(e.target.value) : g)) })}
                  className="sp-vrange"
                  style={{ ['--pct' as string]: `${((s.eq[i] + EQ_MAX_DB) / (2 * EQ_MAX_DB)) * 100}%` }}
                />
                <span className="sp-hz">{f >= 1000 ? `${f / 1000}k` : f}</span>
              </label>
            ))}
          </div>
          <div className="sp-eq-legend" aria-hidden>
            <span>Bass</span>
            <span>Mids</span>
            <span>Treble</span>
          </div>
        </Section>

        <Section title="Filters" hint="Cut away the lows or the highs">
          <Slider
            label="Low cut (high-pass)"
            hint="removes bass below"
            value={fromFreq(s.lowcut, LOWCUT.min, LOWCUT.max)}
            shown={s.lowcut <= LOWCUT.min ? 'Off' : fmtHz(s.lowcut)}
            onChange={(v) => set({ lowcut: toFreq(v, LOWCUT.min, LOWCUT.max) })}
            onReset={() => set({ lowcut: LOWCUT.min })}
          />
          <Slider
            label="High cut (low-pass)"
            hint="removes treble above"
            value={fromFreq(s.highcut, HIGHCUT.min, HIGHCUT.max)}
            shown={s.highcut >= HIGHCUT.max ? 'Off' : fmtHz(s.highcut)}
            onChange={(v) => set({ highcut: toFreq(v, HIGHCUT.min, HIGHCUT.max) })}
            onReset={() => set({ highcut: HIGHCUT.max })}
          />
        </Section>

        <Section title="Effects" hint="Space, echo, grit, width and speed">
          <Slider label="Reverb" hint="the room around the music" value={s.reverb} shown={pct(s.reverb)} onChange={(v) => set({ reverb: v })} onReset={() => set({ reverb: 0 })} />
          <Slider label="Room size" hint="small room to cathedral" value={s.room} shown={s.room < 0.34 ? 'Small' : s.room < 0.67 ? 'Hall' : 'Cathedral'} onChange={(v) => set({ room: v })} onReset={() => set({ room: 0.5 })} />
          <Slider label="Echo" hint="repeats that fade away" value={s.echo} shown={pct(s.echo)} onChange={(v) => set({ echo: v })} onReset={() => set({ echo: 0 })} />
          <Slider label="Echo time" hint="gap between repeats" value={(s.echoTime - 0.05) / 0.95} shown={`${Math.round(s.echoTime * 1000)} ms`} onChange={(v) => set({ echoTime: +(0.05 + v * 0.95).toFixed(3) })} onReset={() => set({ echoTime: 0.35 })} />
          <Slider label="Drive" hint="warm to crunchy distortion" value={s.drive} shown={pct(s.drive)} onChange={(v) => set({ drive: v })} onReset={() => set({ drive: 0 })} />
          <Slider label="Stereo width" hint="mono to extra wide" value={s.width / 2} shown={s.width === 0 ? 'Mono' : s.width === 1 ? 'Normal' : `${Math.round(s.width * 100)}%`} onChange={(v) => set({ width: +(v * 2).toFixed(2) })} onReset={() => set({ width: 1 })} />
          <Slider label="Speed" hint={s.keepPitch ? 'faster or slower, same pitch' : 'faster = higher, slower = deeper'} value={s.speed - 0.5} shown={`${s.speed.toFixed(2)}×`} onChange={(v) => set({ speed: +(0.5 + v).toFixed(2) })} onReset={() => set({ speed: 1 })} />
          <Slider label="Pitch" hint="higher or lower, same speed" value={(s.pitch + PITCH_MAX) / (2 * PITCH_MAX)} shown={fmtPitch(s.pitch)} onChange={(v) => set({ pitch: Math.round(v * 2 * PITCH_MAX - PITCH_MAX) })} onReset={() => set({ pitch: 0 })} />
          <button type="button" role="switch" aria-checked={s.keepPitch} onClick={() => set({ keepPitch: !s.keepPitch })} className="sp-power sp-pitch">
            <span className="px-switch-knob" aria-hidden />
            Keep pitch when changing speed
          </button>
        </Section>
      </div>
    </div>
  );
}

const pct = (v: number) => (v === 0 ? 'Off' : `${Math.round(v * 100)}%`);

function Section({ title, hint, children }: { title: string; hint: string; children: ReactNode }) {
  return (
    <section className="sp-sec">
      <h3 className="sp-h">
        {title} <span>{hint}</span>
      </h3>
      {children}
    </section>
  );
}

function Slider({ label, hint, value, shown, onChange, onReset }: { label: string; hint: string; value: number; shown: string; onChange: (v: number) => void; onReset: () => void }) {
  return (
    <label className="sp-row" onDoubleClick={onReset} title="Double-click to reset">
      <span className="sp-label">
        {label}
        <small>{hint}</small>
      </span>
      <input type="range" min={0} max={1} step={0.005} value={value} onChange={(e) => onChange(Number(e.target.value))} aria-label={label} aria-valuetext={shown} className="sp-range" style={{ ['--pct' as string]: `${value * 100}%` }} />
      <span className="sp-val">{shown}</span>
    </label>
  );
}

/* The EQ + filter curve, computed by the same filters the audio runs through (on a silent offline context). */
const CURVE_N = 160;
const CURVE_FREQS = new Float32Array(Array.from({ length: CURVE_N }, (_, i) => 20 * 1000 ** (i / (CURVE_N - 1))));
let curveFx: ReturnType<typeof createFx> | null = null;
function EqCurve({ s }: { s: Sound }) {
  const path = useMemo(() => {
    if (typeof OfflineAudioContext === 'undefined') return '';
    curveFx ??= createFx(new OfflineAudioContext(1, 128, 48000), { pitch: false });
    // Read the response from the target values directly (no glide on an idle offline context).
    curveFx.apply({ ...(s.on ? s : { ...s, eq: s.eq.map(() => 0), lowcut: LOWCUT.min, highcut: HIGHCUT.max }), speed: 1 }, true);
    const r = curveFx.response(CURVE_FREQS);
    const W = 300, H = 70, range = 18;
    return Array.from(r, (dbv, i) => `${i ? 'L' : 'M'}${((i / (CURVE_N - 1)) * W).toFixed(1)},${(H / 2 - (Math.max(-range, Math.min(range, dbv)) / range) * (H / 2 - 4)).toFixed(1)}`).join('');
  }, [s]);
  return (
    <svg className="sp-curve" viewBox="0 0 300 70" preserveAspectRatio="none" aria-label="Equalizer curve" role="img">
      <line x1="0" x2="300" y1="35" y2="35" className="sp-curve-zero" />
      {[100, 1000, 10000].map((f) => {
        const x = (Math.log(f / 20) / Math.log(1000)) * 300;
        return <line key={f} x1={x} x2={x} y1="0" y2="70" className="sp-curve-grid" />;
      })}
      <path d={`${path}L300,70L0,70Z`} className="sp-curve-fill" />
      <path d={path} className="sp-curve-line" />
    </svg>
  );
}

/** The Sound card: rises from the bar like the queue. */
export function SoundCard({ onClose, variant = 'classic' }: { onClose: () => void; variant?: SoundVariant }) {
  const Panel = PANELS[variant];
  // M13 (Q1/Q3): a song from another device plays with its owner's sound: this panel shows and (P11) edits that one.
  const owner = usePlayerSel((s) => s.ownerSound);
  const ownPlays = usePlayerSel((s) => s.playing && !s.session);
  const decks = useDecks();
  // Somebody else's effects are what is heard: the switch (2026-12-20: "the effects popover has a remote/local toggle when
  // it's using someone else's effects ... local is unused when they are controlling it, it should say unused").
  const theirs = !!owner || (!!decks.remote && !ownPlays);
  const [side, setSide] = useState<'remote' | 'local'>('remote');
  const name = owner?.name || decks.remote?.from || 'The host';
  return (
    <>
      <div className="pb-scrim" onClick={onClose} aria-hidden />
      <section className={`pb-qcard pb-scard pb-scard-${variant}`} role="dialog" aria-label="Sound: equalizer and effects">
        <header className="flex items-center justify-between px-4 pt-3">
          <h2 className="pb-qtitle">Sound</h2>
          <span className="ml-auto flex"><DownloadSoundButton /></span>
          <button type="button" aria-label="Close sound" onClick={onClose} className="px-ibtn">
            <I.close size={20} />
          </button>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto">
          {theirs && (
            <div className="mx-snd">
              <div className="mx-sw is-wide" role="group" aria-label="Whose effects to show">
                <button type="button" aria-pressed={side === 'remote'} onClick={() => setSide('remote')}>
                  Remote
                </button>
                <button type="button" aria-pressed={side === 'local'} onClick={() => setSide('local')}>
                  Local · unused
                </button>
              </div>
              {side === 'local' && (
                <p className="mx-unused" role="status">
                  <b>Unused right now.</b> You are hearing {name}’s effects. These are your own; they apply again when your own music, or a song you added, plays.
                </p>
              )}
            </div>
          )}
          {theirs && side === 'remote' ? <Suspense fallback={null}>{owner ? <OwnerPanel o={owner}><Panel /></OwnerPanel> : <StreamSound><Panel /></StreamSound>}</Suspense> : <Panel />}
        </div>
      </section>
    </>
  );
}
