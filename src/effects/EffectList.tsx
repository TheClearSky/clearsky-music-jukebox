import { EFFECTS, valueOf, type FxGraph, type Knob } from '@/player/graph/effects';
import { removeEffect } from '@/player/graph/edit';
import { fold } from '@/ui/motion';

/** Frequencies move in even steps for the ear. */
const log = (k: Knob) => k.name.endsWith('Hz') && k.min > 0 && k.max / k.min > 20;
const toPos = (k: Knob, x: number) => (log(k) ? Math.log(x / k.min) / Math.log(k.max / k.min) : (x - k.min) / (k.max - k.min));
const fromPos = (k: Knob, p: number) => {
  const x = log(k) ? k.min * (k.max / k.min) ** p : k.min + p * (k.max - k.min);
  return Math.min(k.max, Math.max(k.min, +(Math.round(x / k.step) * k.step).toFixed(3)));
};

/** The effects as a list with sliders (phones): the same graph, changed without wiring. */
export function EffectList({ graph, onChange }: { graph: FxGraph; onChange: (g: FxGraph) => void }) {
  const set = (id: string, key: string, x: number) => onChange({ ...graph, nodes: graph.nodes.map((n) => (n.id === id ? { ...n, v: { ...n.v, [key]: x } } : n)) });
  if (!graph.nodes.length) return <p className="ae-wait">Pick a ready-made one, or add an effect.</p>;
  return (
    <ol className="ae-list">
      {graph.nodes.map((n) => {
        const e = EFFECTS[n.t];
        return (
          <li key={n.id} ref={fold} className="ae-card">
            <div className="ae-card-h">
              <div>
                <h3>{e.name}</h3>
                <p>{e.hint}</p>
              </div>
              <button type="button" className="ae-x" aria-label={`Remove ${e.name}`} onClick={() => onChange(removeEffect(graph, n.id))}>×</button>
            </div>
            {(e.knobs as readonly Knob[]).map((k) => {
              const x = valueOf(n, k.id);
              return (
                <label key={k.id} className="ae-knob" title={k.hint}>
                  <span>{k.name}</span>
                  {k.options ? (
                    <select value={x} onChange={(ev) => set(n.id, k.id, Number(ev.target.value))}>
                      {k.options.map((o, i) => <option key={o} value={i}>{o}</option>)}
                    </select>
                  ) : (
                    <>
                      <input type="range" min={0} max={1} step={0.001} value={toPos(k, x)} aria-valuetext={String(x)} onChange={(ev) => set(n.id, k.id, fromPos(k, Number(ev.target.value)))} />
                      <output>{x}</output>
                    </>
                  )}
                </label>
              );
            })}
          </li>
        );
      })}
    </ol>
  );
}
