import { fold } from '@/ui/motion';
import { isMissing } from '@/library/missing';
import type { Track } from '@/library/model';
import { prefs, usePrefs } from '@/prefs/prefs';
import { Cover, formatDuration, I, toast } from '@/proto/kit';
import { getSongs, useGettable, useGetting } from '@/together/getSongs';
import { useSessionLib } from '@/together/sessionLib';
import { collections } from './collections';
import { queueHistory } from './queueHistory';
import { playlistsView, type ListRef } from './playlistsView';

/**
 * Songs of a playlist that are not on this device (2026-12-27: "playlists should support missing songs that show as
 * unavailable and you can get them by being in the session and clicking download on it, bulk downloads allowed too",
 * "bulk removal/hiding of unavailable songs should be allowed too").
 */
const canRemove = (ref: ListRef | null): ref is ListRef => ref?.kind === 'saved' || ref?.kind === 'queue';
async function removeGone(ref: ListRef, gone: readonly Track[]) {
  const keys = gone.map((t) => t.trackKey);
  const said = gone.length === 1 ? `Removed “${gone[0].title}”` : `Removed ${gone.length} unavailable songs`;
  if (ref.kind === 'saved') {
    const was = await collections().removeKeys(ref.id, keys);
    if (was) toast(said, { label: 'Undo', run: () => void collections().putAllBack(ref.id, was) });
  } else {
    const h = queueHistory();
    const was = h.get().list.filter((q) => q.id === ref.id);
    await h.removeSongs(ref.id, keys);
    toast(said, { label: 'Undo', run: () => void h.restore(was) });
  }
}

/** A song that is not here: its name stays readable, and what can be done about it stands beside it. */
export function MissingRow({ t, index }: { t: Track; index: number }) {
  const from = useGettable().get(t.trackKey);
  const at = useGetting().get(t.trackKey);
  const ref = playlistsView.get().open;
  return (
    <div className={`px-row is-gone ${index % 2 ? 'is-odd' : ''}`} aria-label={`${t.title}, ${t.artist}, unavailable`}>
      <span className="px-row-n"><span className="px-row-i">{index + 1}</span></span>
      <Cover coverId={null} size={40} label={t.title} />
      <div className="min-w-0 flex-1">
        <p className="px-row-t">{t.title}</p>
        <p className="px-row-a"><b className="px-gone">Unavailable</b> · {t.artist}</p>
      </div>
      {at !== undefined ? (
        <span className="px-gone-at" role="status">{at === 'waiting' ? 'Waiting' : `${Math.round(at * 100)}%`}</span>
      ) : from ? (
        <button type="button" className="px-pill px-gone-get shrink-0 !px-3 !py-1 text-xs" onClick={() => getSongs([{ key: t.trackKey, title: t.title }])} aria-label={`Download ${t.title} from the session`}>
          <span className="px-gone-word">Download</span>
          <svg className="px-gone-icon" width={18} height={18} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <path d="M12 4v11M7 10.5l5 5 5-5M5 20h14" />
          </svg>
        </button>
      ) : null}
      {canRemove(ref) && (
        <button type="button" className="px-ibtn" onClick={() => void removeGone(ref, [t])} aria-label={`Remove ${t.title} from this list`} title="Remove from this list">
          <I.close size={16} />
        </button>
      )}
      <span className="px-row-d">{t.durationMs ? formatDuration(t.durationMs) : ''}</span>
    </div>
  );
}

/** The open list's keys for all of them. */
export function MissingKeys({ gone }: { gone: readonly Track[] }) {
  const { hideMissing } = usePrefs();
  const from = useGettable();
  const at = useGetting();
  const ref = playlistsView.get().open;
  if (!gone.length) return null;
  const can = gone.filter((t) => from.has(t.trackKey) && !at.has(t.trackKey));
  return (
    <>
      {can.length > 0 && (
        <button type="button" className="px-pill shrink-0" onClick={() => getSongs(can.map((t) => ({ key: t.trackKey, title: t.title })))} title="From the session, into this device's library">
          Download {can.length}
        </button>
      )}
      <button type="button" className="px-pill shrink-0" aria-pressed={hideMissing} onClick={() => prefs.set({ hideMissing: !hideMissing })}>
        {hideMissing ? `Show ${gone.length} unavailable` : 'Hide unavailable'}
      </button>
      {canRemove(ref) && (
        <button type="button" className="px-pill shrink-0" onClick={() => void removeGone(ref, gone)}>
          Remove {gone.length} unavailable
        </button>
      )}
    </>
  );
}
/** In a session, but some are only in somebody's library: how they get here (a line of its own under the keys). */
export function MissingNote({ gone }: { gone: readonly Track[] }) {
  const from = useGettable();
  const at = useGetting();
  const lib = useSessionLib();
  if (!lib || !gone.some((t) => !from.has(t.trackKey) && !at.has(t.trackKey))) return null;
  return <p ref={fold} className="pl-basis">Unavailable songs can be downloaded once somebody who has them adds them to the remote mix.</p>;
}
/** The songs of a list that can be played now. */
export const playables = (list: readonly Track[]): readonly Track[] => (list.some(isMissing) ? list.filter((t) => !isMissing(t)) : list);
