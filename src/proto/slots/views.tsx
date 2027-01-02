import { Component, Suspense, useEffect, type ComponentType, type ReactNode } from 'react';
import { useBack } from '@/lib/back';
import { fade } from '@/ui/motion';
import { SLOTS } from './list';
import { npMode, useNpMode } from './mode';
import type { SettingsPlace, Slot } from './slot';

/** One piece of a feature: while it loads, and when it crashes, it is not there. */
class Piece extends Component<{ of: string; View: ComponentType }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError = () => ({ failed: true });
  override componentDidCatch = (e: unknown) => console.warn(`slot ${this.props.of}:`, e);
  override render = () => (this.state.failed ? null : <Suspense fallback={null}><this.props.View /></Suspense>);
}
const pieces = (pick: (s: Slot) => ComponentType | undefined): ReactNode =>
  SLOTS.map((s) => {
    const View = pick(s);
    return View && <Piece key={s.name} of={s.name} View={View} />;
  });

export const SingKeys = () => <>{pieces((s) => s.SingKey)}</>;
export const QueueRows = () => <>{pieces((s) => s.QueueRow)}</>;
export const SettingsParts = ({ at }: { at: SettingsPlace }) => <>{pieces((s) => s.settings?.find((x) => x.at === at)?.View)}</>;

const has = (k: 'Singing' | 'Reactions') => SLOTS.some((s) => s[k]);

/** Between the lyrics and the keys of Now Playing. */
export function NpLayers() {
  const singing = useNpMode() === 'singing' && has('Singing');
  useBack(singing, () => npMode.set('none'));
  // (singing is only there in Now Playing: with the page closed it is over)
  useEffect(() => () => void (npMode.get() === 'singing' && npMode.set('none')), []);
  return (
    <>
      {singing && <div ref={fade} className="px-np-layer is-singing">{pieces((s) => s.Singing)}</div>}
      {has('Reactions') && <div className="px-np-layer is-reactions">{pieces((s) => s.Reactions)}</div>}
    </>
  );
}
