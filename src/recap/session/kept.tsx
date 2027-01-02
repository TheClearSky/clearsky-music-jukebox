import { useEffect, useState, useSyncExternalStore } from 'react';
import { Segmented, toast } from '@/proto/kit';
import { worth, type Note } from '@/together/recap/note';
import { recapStore } from '@/together/recap/store';
import { fold } from '@/ui/motion';
import { openSession, recapPrefs } from './open';

/** Notebooks whose page is gone become recaps, unless no recap is wanted; what is over its time goes. */
export const sweepNow = () => recapStore.sweep((n) => recapPrefs.get().after !== 'off' && worth(n));
/** The recaps that are kept; they are looked through first. */
function useKept() {
  useEffect(() => void sweepNow(), []);
  return useSyncExternalStore(recapStore.subscribe, recapStore.list);
}

const day = (n: Note) => new Date(n.from).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
const withWhom = (n: Note) => {
  const names = [...new Set(n.people.filter((p) => p.id !== n.me && p.here > 0).map((p) => p.name || 'someone'))];
  return names.length > 2 ? `${names[0]} and ${names.length - 1} others` : names.join(' and ');
};
/** Under "Your year" in Playlists: the sessions whose recap is still kept. */
export function LastSession() {
  const list = useKept();
  const [busy, setBusy] = useState(false);
  const [last, ...older] = list;
  if (!last) return null;
  const open = (n: Note, near: HTMLElement) => (setBusy(true), void openSession(n, near).finally(() => setBusy(false)));
  return (
    <div ref={fold} className="pl-last" aria-busy={busy}>
      <button type="button" className="pl-year" onClick={(e) => open(last, e.currentTarget)}>
        <svg width="34" height="34" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.600" strokeLinecap="round" strokeLinejoin="round" aria-hidden><circle cx="8.500" cy="8" r="3.200" /><circle cx="16.500" cy="9.500" r="2.500" /><path d="M2.500 19c.4-3.700 2.700-5.800 6-5.800s5.600 2.100 6 5.800M16.500 14.300c2.600 0 4.500 1.600 5 4.700" /></svg>
        <span><strong>Your last session</strong><small>{day(last)}, with {withWhom(last)}: the songs, who brought them, an award for everybody</small></span>
      </button>
      {older.length > 0 && <p className="pl-before">Before that: {older.map((n) => <button key={n.id} type="button" aria-label={`The session of ${day(n)}, with ${withWhom(n)}`} onClick={(e) => open(n, e.currentTarget)}>{day(n)}</button>)}</p>}
    </div>
  );
}

/** In Settings, under "Your year". */
export function RecapSettings() {
  const { after } = recapPrefs.use();
  const list = useKept();
  const clear = async () => {
    const was = list;
    await recapStore.clear();
    toast(was.length === 1 ? 'The session recap is deleted' : `${was.length} session recaps are deleted`, { label: 'Undo', run: () => was.forEach((n) => void recapStore.put(n)) });
  };
  return (
    <div className="mt-4">
      <p className="mb-2 text-xs leading-snug text-lilac">After a session of Listen together you get its recap: the songs, who brought them, an award for everybody. This device writes it from what it saw, with the names of the others. It is kept here for 30 days, the last five, and sent nowhere.</p>
      <Segmented label="After a session" value={after} onChange={(v) => (recapPrefs.set({ after: v }), v === 'off' && void recapStore.forget())} options={[{ id: 'show', label: 'Show it' }, { id: 'keep', label: 'Only keep it' }, { id: 'off', label: 'No recap' }]} />
      <button type="button" className="px-pill mt-3" disabled={!list.length} onClick={() => void clear()}>Delete session recaps{list.length ? ` (${list.length})` : ''}</button>
    </div>
  );
}
