import { graphActs } from '@/player/graph/effects';
import { useSavedEffects } from '@/player/graph/saved';
import { lockAria, useSoundTarget, useTargetSound } from '@/proto/sound/shared';
import { sound } from '@/player/sound';
import { POPOVER_EVENT } from '@/proto/menuSkin';
import { useGoneEffects } from './last';
import { isKept, takeEffects } from './pick';
import { openEffects } from './open';
import './row.css';

/** On the Sound card: which wired effects are on, those saved by name, and the way into the editor. */
export function EffectsRow() {
  const target = useSoundTarget();
  const s = useTargetSound();
  const saved = useSavedEffects();
  const on = graphActs(s.graph);
  const mine = target === sound;
  const lost = useGoneEffects(); // (this device's own)
  const gone = mine ? lost : null;
  if (target.locked && !on) return null;
  return (
    <div className="er">
      <h3 className="xs-h">
        Advanced Effects {!target.locked && <span>wire your own: echoes, wobbles, crushed radios</span>}
      </h3>
      <div className="er-row">
        {on && <span className="er-now">On: <b>{s.graph!.name ?? 'Your effects'}</b></span>}
        {!target.locked && !on && gone && !isKept(gone) && (
          <button type="button" className="er-chip" onClick={() => target.set({ graph: gone, preset: s.preset })}>Bring back {gone.name ? (saved.some((x) => x.name === gone.name) ? `${gone.name} (changed)` : gone.name) : 'your effects'}</button>
        )}
        {!target.locked && saved.filter((x) => !on || x.name !== s.graph?.name).slice(0, 6).map((x) => (
          <button key={x.name} type="button" className="er-chip" onClick={() => takeEffects(target, x)}>{x.name}</button>
        ))}
        {!target.locked && on && <button type="button" {...lockAria(target)} className="er-chip" onClick={() => target.set({ graph: undefined, preset: s.preset })}>None</button>}
        {!target.locked && (
          <button type="button" className="er-open" onClick={(e) => {
            const near = e.currentTarget;
            void openEffects(near, !mine).then((ok) => ok && window.dispatchEvent(new CustomEvent(POPOVER_EVENT, { detail: { id: 'effects' } })));
          }}>
            {on ? 'Edit effects' : 'Open the editor'}
          </button>
        )}
      </div>
    </div>
  );
}
