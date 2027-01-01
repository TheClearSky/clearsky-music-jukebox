import { useEffect, useSyncExternalStore, type ComponentType } from 'react';
import { useBack } from '@/lib/back';
import { POPOVER_EVENT } from '@/proto/menuSkin';
import { useTogether } from '../../session';
import { muteLine, talk, useTalk } from '../../talk';
import { TalkKey, TalkView, type TalkProps } from './Talk';

/** What draws the chat (the local pick page puts other looks here). */
export const shown: { View: ComponentType<TalkProps> } = { View: TalkView };

let open = false;
const subs = new Set<() => void>();
const store = {
  get: () => open,
  set(v: boolean) {
    if (v === open) return;
    open = v;
    talk.look(v);
    if (v) window.dispatchEvent(new CustomEvent(POPOVER_EVENT, { detail: { id: 'talk' } }));
    subs.forEach((l) => l());
  },
  subscribe: (l: () => void) => (subs.add(l), () => void subs.delete(l)),
};
const useOpen = () => useSyncExternalStore(store.subscribe, store.get);

/** The chat, and the lines that pass by while it is closed. */
export function TalkRoot() {
  const t = useTalk(), o = useOpen(), s = useTogether();
  useEffect(() => void (!t.on && store.set(false)), [t.on]);
  // (another card opens: this one goes, as they all do)
  useEffect(() => {
    const other = (e: Event) => (e as CustomEvent<{ id?: string }>).detail?.id !== 'talk' && store.set(false);
    window.addEventListener(POPOVER_EVENT, other);
    return () => window.removeEventListener(POPOVER_EVENT, other);
  }, []);
  useBack(o && t.on, () => store.set(false));
  if (!t.on) return null;
  const note = muteLine(t.mute, (id) => s.versions.some((v) => v.id === id && v.reload === 'them'));
  return <shown.View open={o} lines={t.lines} who={t.here.map((m) => m.name)} note={note} nobody={t.mute.length === t.here.length} onOpen={() => store.set(true)} onClose={() => store.set(false)} onSay={talk.say} />;
}

/** In the strip of the title card. */
export function TalkStripKey() {
  const t = useTalk(), o = useOpen();
  return t.on ? <TalkKey unread={t.unread} open={o} onClick={() => store.set(!o)} /> : null;
}
