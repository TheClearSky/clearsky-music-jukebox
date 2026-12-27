import { fold } from '@/ui/motion';
import { useMemo, useState } from 'react';
import type { Track } from '@/library/model';
import { trackId } from '@/library/search';
import { useLibrary } from '@/library/store';
import { useOwnQueue } from '@/player/player';
import type { QueueState } from '@/player/queue';
import { askFirst, closeAsk } from '../AskDialog';
import { sessionLib, useNoOwnSongs, useRemoteKeys } from '../../sessionLib';
import { addToRemote, MIX_MAX } from './menu';

/**
 * "Import local queue": this device's own queue into the remote one. An empty remote queue simply becomes it; one with
 * songs is replaced, or gets them at its end.
 */
export type Part = 'all' | 'rest' | 'one';
/** The songs of a part, and which of them is the current one (-1: none). Songs that are not in the library are left out. */
export function partOf(q: Pick<QueueState, 'items' | 'index' | 'current'>, byId: ReadonlyMap<string, Track>, part: Part): { songs: Track[]; at: number } {
  const i = Math.max(0, q.index);
  const items = part === 'all' ? q.items : part === 'rest' ? q.items.slice(i) : q.items.slice(i, i + 1);
  const seen = new Set<string>();
  const songs = items.flatMap((x) => {
    const t = byId.get(x.id);
    return t && !t.unplayable && !seen.has(t.trackKey) ? (seen.add(t.trackKey), [t]) : [];
  });
  return { songs, at: songs.findIndex((t) => trackId(t) === q.current) };
}
export const useOwnSongs = (): { byId: ReadonlyMap<string, Track>; n: number; q: QueueState } => {
  const q = useOwnQueue();
  const { tracks } = useLibrary();
  const byId = useMemo(() => new Map(tracks.map((t) => [trackId(t), t])), [tracks]);
  return { q, byId, n: useMemo(() => partOf(q, byId, 'all').songs.length, [q, byId]) };
};

/** The import would bring songs in that this guest may not add (a press still offers to ask). */
export function useImportDim(): boolean {
  const on = useRemoteKeys();
  const noOwn = useNoOwnSongs();
  const { q, byId } = useOwnSongs();
  return noOwn && !!on && partOf(q, byId, 'all').songs.some((t) => !on.inMix(t));
}
export const openImport = () => askFirst({ title: 'Import local queue', text: <Import />, actions: [] });

const NAMES: Record<Part, string> = { all: 'Entire queue', rest: 'Current and future songs', one: 'Current song only' };
function Import() {
  const { q, byId } = useOwnSongs();
  const has = (sessionLib.get()?.list().total ?? 0) > 0;
  const [how, setHow] = useState<'replace' | 'end'>('replace');
  const [part, setPart] = useState<Part>('all');
  const [here, setHere] = useState(true);
  const { songs, at } = partOf(q, byId, part);
  const replace = !has || how === 'replace';
  const go = () => {
    closeAsk();
    const lib = sessionLib.get();
    if (!lib || !songs.length) return;
    if (!replace) return addToRemote(songs, 'end', null);
    void import('./onRemote').then((m) => m.replaceMix(lib, songs, part === 'all' && !here ? 0 : Math.max(0, at), false, 'your local queue'));
  };
  const count = (p: Part) => partOf(q, byId, p).songs.length;
  return (
    <div className="grid gap-3">
      {has && (
        <div className="px-seg im-seg" role="radiogroup" aria-label="What happens to the remote queue">
          <button type="button" role="radio" aria-checked={how === 'replace'} className="text-paper" onClick={() => setHow('replace')}>
            Replace queue
          </button>
          <button type="button" role="radio" aria-checked={how === 'end'} className="text-paper" onClick={() => setHow('end')}>
            Add to end
          </button>
        </div>
      )}
      <div className="grid gap-1" role="radiogroup" aria-label="Which songs">
        {(['all', 'one', 'rest'] as const).map((p) => (
          <button key={p} type="button" role="radio" aria-checked={part === p} onClick={() => setPart(p)} className="cv-add-row im-row rounded-md px-3 text-left text-sm text-paper">
            <span className="im-dot" aria-hidden />
            <span className="flex-1">{NAMES[p]}</span>
            <span className="text-xs text-lilac">{count(p) === 1 ? '1 song' : `${count(p)} songs`}</span>
          </button>
        ))}
      </div>
      {replace && part === 'all' && (
        <label ref={fold} className="im-sw">
          <span className="flex-1">Start playing at current local song</span>
          <input type="checkbox" role="switch" className="px-switch" checked={here} onChange={(e) => setHere(e.target.checked)} />
        </label>
      )}
      {songs.length > MIX_MAX && <p ref={fold} className="text-xs text-lilac">At most {MIX_MAX} songs go in at once{replace && here ? ', the current one among them' : ''}.</p>}
      <button type="button" disabled={!songs.length} onClick={go} className="cv-add-go min-h-[44px] rounded-md bg-gold-500 px-3 py-1.5 text-sm font-semibold text-black hover:bg-gold-200">
        {replace ? (has ? 'Replace the remote queue' : 'Import') : 'Add to the end'}
      </button>
    </div>
  );
}
