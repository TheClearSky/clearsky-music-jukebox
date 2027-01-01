import { Component, lazy, Suspense, useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { useBack } from '@/lib/back';
import { EFFECTS, EFFECT_IDS, NAME_MAX, NODES_MAX, graphActs, problemOf, type EffectId, type FxGraph } from '@/player/graph/effects';
import { appendEffect, sameEffects } from '@/player/graph/edit';
import { EMPTY, READY } from '@/player/graph/ready';
import { savedEffects, useSavedEffects, type Saved } from '@/player/graph/saved';
import { usePlayerSel } from '@/player/player';
import { useSoundTarget, useTargetSound } from '@/proto/sound/shared';
import { toast } from '@/proto/kit';
import { pop, useBoth } from '@/ui/motion';
import { AskSound } from './AskSound';
import { EffectList } from './EffectList';
import { takeEffects } from './pick';
import './effects.css';

const GraphCanvas = lazy(() => import('./GraphCanvas'));
/** The wiring view comes as a file of its own. When that cannot be had (offline, or the page is older than the server), the list does. */
class CanvasOr extends Component<{ instead: ReactNode; children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError = () => ({ failed: true });
  override render = () => (this.state.failed ? this.props.instead : this.props.children);
}
const OwnerEffects = lazy(() => import('@/together/ui/session/OwnerPanel').then((m) => ({ default: m.OwnerEffects })));

let root: Root | null = null;
let host: HTMLElement | null = null;
let back: HTMLElement | null = null;
function close() {
  root?.unmount();
  host?.remove();
  root = host = null;
  back?.focus?.({ preventScroll: true });
  back = null;
}
export function mountEffects(near: HTMLElement | null, theirs = false) {
  close();
  back = near;
  host = document.createElement('div');
  (document.querySelector('.px-root') ?? document.body).appendChild(host);
  root = createRoot(host);
  root.render(theirs ? <Suspense fallback={null}><OwnerEffects onEnd={close}>{(name) => <AdvancedEffects onClose={close} whose={name} />}</OwnerEffects></Suspense> : <AdvancedEffects onClose={close} />);
}

const wideQuery = typeof matchMedia === 'function' ? matchMedia('(min-width: 700px)') : null;
/** Wiring by hand needs room; a phone gets the same effects as a list. */
const useWide = () => useSyncExternalStore((l) => (wideQuery?.addEventListener('change', l), () => wideQuery?.removeEventListener('change', l)), () => wideQuery?.matches ?? true);

/** The page ends where the player bar starts, so the music can be paused and changed meanwhile. */
function useAboveBar() {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current, bar = document.querySelector<HTMLElement>('.px-root .pb');
    if (!el || !bar) return;
    const fit = () => void (el.style.bottom = `${Math.max(0, innerHeight - bar.getBoundingClientRect().top)}px`);
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(bar);
    window.addEventListener('resize', fit);
    return () => (ro.disconnect(), window.removeEventListener('resize', fit));
  }, []);
  return ref;
}

/** M15: the effects of this device's sound (`whose`: of the person who added the playing session song), wired as nodes.
 *  What is changed here is heard at once. */
function AdvancedEffects({ onClose, whose }: { onClose: () => void; whose?: string }) {
  const sound = useSoundTarget();
  const s = useTargetSound();
  const saved = useSavedEffects();
  const wide = useWide();
  const box = useAboveBar();
  const boxRef = useBoth(box, pop);
  const title = useId();
  const [problem, setProblem] = useState<string | null>(null);
  const [naming, setNaming] = useState<string | null>(null);
  const other = usePlayerSel((x) => x.ownerSound);
  const g = s.graph ?? EMPTY;
  const from = g.name ? (saved.find((x) => x.name === g.name) ?? READY.find((r) => r.graph.name === g.name)?.graph) : undefined;
  const changed = !!from && !sameEffects(from, g);

  useBack(true, onClose);
  useEffect(() => box.current?.focus({ preventScroll: true }), [box]);
  useEffect(() => {
    // (Escape first closes what is open inside the editor: a menu, a list)
    const key = (e: KeyboardEvent) => e.key === 'Escape' && !e.defaultPrevented && !document.querySelector('[role="menu"], [data-radix-popper-content-wrapper]') && (e.preventDefault(), onClose());
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [onClose]);

  /** Heard at once; the sliders stay. Refused with words when it cannot be. */
  const put = (next: FxGraph | undefined) => {
    const why = next ? problemOf(next) : null;
    setProblem(why);
    if (!why) sound.set({ graph: next, preset: s.preset });
  };
  const pick = (next: FxGraph) => {
    setProblem(null);
    takeEffects(sound, next);
  };
  const adder = useRef<((t: EffectId) => void) | null>(null); // (while the node editor is open: a step of its own Undo)
  const add = (t: EffectId) => {
    if (g.nodes.length >= NODES_MAX) return setProblem(`At most ${NODES_MAX} effects fit.`);
    setProblem(null);
    if (adder.current) adder.current(t);
    else put(appendEffect(g, t));
  };
  const save = () => {
    const name = (naming ?? '').trim();
    if (!name) return;
    const over = savedEffects.has(name);
    if (!savedEffects.save(g, name)) return toast('The list is full: remove one first');
    put({ ...g, name });
    setNaming(null);
    toast(over ? `“${name}” is updated` : `Saved as “${name}”`);
  };
  const forget = (x: Saved) => {
    const was = savedEffects.remove(x.name);
    toast(`Removed “${x.name}”`, { label: 'Undo', run: () => savedEffects.restore(was) });
  };
  const chip = (x: FxGraph, hint?: string) => (
    <button type="button" className="ae-chip" title={hint} aria-pressed={g.name === x.name && !changed} onClick={() => pick(x)}>
      {x.name}
    </button>
  );
  return (
    <div ref={boxRef} tabIndex={-1} className="ae" role="dialog" aria-labelledby={title}>
      <header className="ae-head">
        <div className="ae-top">
          <div className="ae-title">
            <p className="ae-kicker">{whose ? `${whose}’s effects` : 'Advanced Effects'}</p>
            <h2 id={title}>{g.nodes.length ? `${g.name ?? (whose ? 'Wired effects' : 'Your effects')}${changed ? ' (changed)' : ''}` : 'No effects yet'}</h2>
          </div>
          <div className="ae-keys">
            <button type="button" className="ae-key" role="switch" aria-checked={s.on} onClick={() => sound.set({ on: !s.on, preset: s.preset })} title="Compare with the original sound">
              {s.on ? 'Effects on' : 'Original sound'}
            </button>
            {naming === null ? (
              <button type="button" className="ae-key" disabled={!g.nodes.length} onClick={() => setNaming(g.name ?? '')}>Save…</button>
            ) : (
              <form className="ae-name" onSubmit={(e) => (e.preventDefault(), save())}>
                <input type="text" autoFocus value={naming} maxLength={NAME_MAX} placeholder="Name" aria-label="Name for these effects" onChange={(e) => setNaming(e.target.value)} onKeyDown={(e) => e.key === 'Escape' && (e.preventDefault(), e.stopPropagation(), setNaming(null))} />
                <button type="submit" className="ae-key" disabled={!naming.trim()}>{savedEffects.has(naming) ? 'Replace' : 'Save'}</button>
              </form>
            )}
            <button type="button" className="ae-key" disabled={!g.nodes.length} onClick={() => { const was = s.graph; put(undefined); toast('Effects removed', { label: 'Undo', run: () => put(was) }); }}>Remove all</button>
            <button type="button" className="ae-key is-main" onClick={onClose}>Done</button>
          </div>
        </div>
        <div className="ae-rows">
          <div className="ae-row" role="group" aria-label="Ready-made effects">
            <span className="ae-label">Ready-made</span>
            {READY.map((r) => <span key={r.graph.name}>{chip(r.graph, r.hint)}</span>)}
          </div>
          {saved.length > 0 && (
            <div className="ae-row" role="group" aria-label="Your saved effects">
              <span className="ae-label">Yours</span>
              {saved.map((x) => (
                <span key={x.name} className="ae-own">
                  {chip(x)}
                  <button type="button" className="ae-x" aria-label={`Remove ${x.name}`} onClick={() => forget(x)}>×</button>
                </span>
              ))}
            </div>
          )}
        </div>
      </header>
      <div className="ae-bar">
        {!whose && <AskSound />}
        <select className="ae-add" aria-label="Add an effect" value="" onChange={(e) => e.target.value && add(e.target.value as EffectId)}>
          <option value="">+ Add effect</option>
          {(['tone', 'dirt', 'move', 'space', 'pitch'] as const).map((k) => (
            <optgroup key={k} label={{ tone: 'Tone', dirt: 'Dirt', move: 'Movement', space: 'Space', pitch: 'Pitch and width' }[k]}>
              {EFFECT_IDS.filter((t) => EFFECTS[t].kind === k).map((t) => <option key={t} value={t}>{EFFECTS[t].name}</option>)}
            </optgroup>
          ))}
        </select>
        <p className={problem ? 'ae-problem' : 'ae-hint'} role={problem ? 'alert' : undefined}>
          {problem ?? (whose ? `You are changing ${whose}’s effects: everyone hears them, and they stay in ${whose}’s settings.` : other ? `You hear ${other.name}’s sound with this song. These effects are for your own songs.` : g.nodes.length && !graphActs(g) ? 'Nothing goes from In through an effect to Out yet: the song plays as it is.' : wide ? 'Drag from one dot to another to wire. Select an effect or a wire, then Remove (or the Delete key) takes it away.' : 'The song goes through these from top to bottom. Wiring them freely needs a wider screen.')}
        </p>
      </div>
      {wide ? (
        <CanvasOr
          instead={
            <>
              <p className="ae-wait" role="status">The wiring view could not load. The list works without it.</p>
              <EffectList graph={g} onChange={put} />
            </>
          }
        >
          <Suspense fallback={<p className="ae-wait">Opening the editor…</p>}>
            <GraphCanvas graph={g} onChange={put} adder={adder} />
          </Suspense>
        </CanvasOr>
      ) : (
        <EffectList graph={g} onChange={put} />
      )}
    </div>
  );
}
