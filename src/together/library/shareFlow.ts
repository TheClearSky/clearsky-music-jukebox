import type { Track } from '@/library/model';
import type { SessionLibrary, ShareOutcome } from './attach';

/**
 * M13 WP-H, sharing songs into the session from the dialog or a song's menu (P10). Pure (the library is handed in), so
 * the tests drive every state. Songs go in small groups: the list on every device fills as they get ready, Cancel keeps
 * what went, and a missing power stops the whole run after one group instead of hashing a folder for nothing.
 */
export type ShareWhy = ShareOutcome['refused'][number]['why'];
export type ShareRun = {
  done: number;
  total: number;
  took: number;
  /** Songs not taken, by reason (the dialog's list). `dup` counts as shared already, not as a refusal. */
  refused: { title: string; why: ShareWhy }[];
  already: number;
  end: null | 'done' | 'cancelled' | 'no-power';
};
export const SHARE_GROUP = 4;

export const SHARE_WHY: Record<ShareWhy, string> = {
  'not-allowed': 'the host has not allowed it',
  'too-big': 'the file is over the host’s size limit',
  cap: 'too many of your songs are waiting already',
  full: 'the session has as many songs as it can hold',
  out: 'taken out of the mix',
  dup: 'already shared',
  bad: 'it has no title the session can show',
  empty: 'the file is empty',
  'no-file': 'this device can’t read the file now',
  'no-answer': 'the host did not answer',
};

export async function runShare(lib: Pick<SessionLibrary, 'shareTracks'>, tracks: readonly Track[], o: { onChange?: (r: ShareRun) => void; cancelled?: () => boolean; group?: number } = {}): Promise<ShareRun> {
  let r: ShareRun = { done: 0, total: tracks.length, took: 0, refused: [], already: 0, end: null };
  const put = (patch: Partial<ShareRun>) => ((r = { ...r, ...patch }), o.onChange?.(r));
  put({});
  const n = o.group ?? SHARE_GROUP;
  for (let i = 0; i < tracks.length; i += n) {
    if (o.cancelled?.()) return put({ end: 'cancelled' }), r;
    const part = tracks.slice(i, i + n);
    let ready = 0;
    const out = await lib.shareTracks(part, () => put({ done: i + Math.min(part.length, ++ready) }));
    const refused = out.refused.filter((x) => x.why !== 'dup');
    put({ done: i + part.length, took: r.took + out.took.length, already: r.already + out.refused.length - refused.length, refused: [...r.refused, ...refused.map((x) => ({ title: x.title ?? 'A song', why: x.why }))] });
    if (out.need === 'P10') return put({ end: 'no-power' }), r;
  }
  put({ end: 'done' });
  return r;
}

const songs = (n: number) => (n === 1 ? '1 song' : `${n} songs`);
/** The result in one line. */
export function shareLine(r: ShareRun): string {
  const bits = [r.took ? `Added ${songs(r.took)}` : r.already && !r.refused.length ? 'Already in the remote mix' : 'Nothing was added'];
  if (r.took && r.already) bits.push(`${songs(r.already)} already there`);
  if (r.refused.length) bits.push(`${songs(r.refused.length)} not added`);
  return bits.join(' · ');
}
