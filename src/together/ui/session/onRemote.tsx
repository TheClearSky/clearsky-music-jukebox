import type { Track } from '@/library/model';
import { trackId } from '@/library/search';
import { libraryStore } from '@/library/store';
import { takeWaiting, tempWhenHere } from '@/collections/tempWhenHere';
import { setOnRemote, type OwnStart } from '@/player/sessionTrack';
import { toast } from '@/proto/kit';
import type { SessionLibrary } from '../../library/attach';
import { runShare } from '../../library/shareFlow';
import { sessionLib } from '../../sessionLib';
import { askFirst } from '../AskDialog';
import { addToRemote, MIX_MAX, offerAsk } from './menu';
import { putSeed } from './seed';

/**
 * This device is on Remote and somebody plays or queues its OWN songs (2026-12-21: "if host plays something from some
 * playlist other than remote playlist, it should show a modal confirming this replaces remote mix playlist, giving an
 * option to switch to local mode while remote keeps playing for everyone else"). Nothing in the mix yet: the songs simply
 * become it. The same on every device; what a guest may change is its powers' business, as always.
 */
const tracksOf = (ids: readonly string[]): Track[] => {
  const byId = new Map(libraryStore.get().tracks.map((t) => [trackId(t), t]));
  const seen = new Set<string>();
  const out: Track[] = [];
  for (const id of ids) {
    const t = byId.get(id);
    if (t && !t.unplayable && !seen.has(t.trackKey)) (seen.add(t.trackKey), out.push(t));
  }
  return out;
};
/** The songs in the order they will play, the chosen one first. */
export function inOrder(songs: readonly Track[], first: Track | undefined, shuffle: boolean, random: () => number = Math.random): Track[] {
  if (shuffle) {
    const a = [...songs];
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  }
  const at = Math.max(0, first ? songs.indexOf(first) : 0);
  return [...songs.slice(at), ...songs.slice(0, at)];
}

/** Where each song already is in the mix: this device's own copy first, else another one that is here. */
function sidsOf(lib: SessionLibrary, songs: readonly Track[]): Map<string, string> {
  const own = lib.shared();
  const rows = new Map(lib.list().rows.map((r) => [r.key, r]));
  const out = new Map<string, string>();
  for (const t of songs) {
    const sid = own.get(t.trackKey) ?? rows.get(t.trackKey)?.src.find((s) => !s.away)?.sid;
    if (sid) out.set(t.trackKey, sid);
  }
  return out;
}

let run = 0;
/** These songs become the remote queue and play for everyone, from song `at` on. That one starts as soon as it is ready;
 *  the rest follow, and the songs before it are its previous ones. */
export async function replaceMix(lib: SessionLibrary, all: readonly Track[], at: number, shuffled: boolean, what: string): Promise<void> {
  const my = ++run;
  const from = Math.max(0, Math.min(at, all.length - MIX_MAX));
  const songs = all.slice(from, from + MIX_MAX);
  const first = songs[at - from];
  const left = () => {
    const there = sidsOf(lib, songs);
    return songs.filter((t) => !there.has(t.trackKey));
  };
  const fresh = left();
  if (fresh.length && !lib.may('P10')) return offerAsk(lib, `play ${what} for everyone`);
  if (all.length > songs.length) toast(`${songs.length} of ${all.length} songs go in`);
  const m = await import('./ShareDialog');
  /** The queue is what is in the mix of them already. `keep`: what plays now plays on. */
  const put = async (keep: boolean) => {
    const there = sidsOf(lib, songs);
    const sids = songs.flatMap((t) => there.get(t.trackKey) ?? []);
    if (!sids.length) return;
    const i = Math.max(0, sids.indexOf(there.get(first.trackKey) ?? ''));
    if (keep) {
      const mine = new Set(sids);
      const now = (lib.queue()?.ord ?? []).filter((s) => mine.has(s));
      if (now.join() === sids.join()) return; // (they came in in this order)
      return void (await lib.play.play(sids, i, shuffled, { fresh: true, keep: true }));
    }
    if (await lib.play.play(sids, i, shuffled, { fresh: true })) setTimeout(() => my === run && lib.alive() && lib.only([...new Set([...sids, ...sidsOf(lib, songs).values()])]), 400); // (after the new queue plays: taking the old songs out must not skip it, nor take one of these that came in meanwhile)
  };
  if (fresh.length && !m.canAddQuietly(fresh)) return m.mountShare(fresh, null, () => void put(false));
  if (fresh.includes(first)) {
    const r = await runShare(lib, [first]);
    if (r.end === 'no-power') return offerAsk(lib, `play ${what} for everyone`);
    if (!r.took && !r.already) toast(`“${first.title}” can’t be read on this device now`);
  }
  if (my !== run) return;
  await put(false);
  const rest = left();
  if (!rest.length) return;
  putSeed({ done: 0, total: rest.length });
  try {
    await runShare(lib, rest, { group: 1, onChange: (x) => my === run && putSeed({ done: x.done, total: x.total }), cancelled: () => my !== run || !lib.alive() });
    if (my === run && lib.alive()) await put(true);
  } finally {
    if (my === run) putSeed(null);
  }
}

function start(own: OwnStart) {
  const waited = takeWaiting(own.label);
  const x: OwnStart = { ...own, here: () => (waited && tempWhenHere(waited), own.here()) };
  const lib = sessionLib.get();
  if (!lib) return void x.here();
  const byTap = tracksOf([x.ids[x.index]])[0];
  const list = tracksOf(x.ids);
  const songs = x.shuffle ? inOrder(list, byTap, true) : list;
  const at = x.shuffle || !byTap ? 0 : Math.max(0, list.findIndex((t) => t.trackKey === byTap.trackKey));
  if (!songs.length) return;
  const one = byTap && x.shuffle === null ? byTap : songs.length === 1 ? songs[0] : null;
  const what = one ? `“${one.title}”` : x.label ? `“${x.label}”` : `these ${songs.length} songs`;
  const go = () => void replaceMix(lib, songs, at, x.shuffle === true, what);
  if (!lib.line() && lib.list().total === 0) return go();
  const there = sidsOf(lib, [songs[at]]).get(songs[at].trackKey);
  if (there) lib.soon([there]); // (its start comes to every device while the question is open)
  askFirst({
    title: 'Replace the remote mix?',
    text: (
      <p>
        {what} {one || x.label ? 'is' : 'are'} not playing from the remote mix. {songs.length > 1 && one && x.label ? `Playing it here replaces the mix with “${x.label}” for everyone.` : 'Playing it here replaces the mix for everyone.'} On Local only you hear it, and the remote mix goes on for everyone else.
      </p>
    ),
    actions: [
      {
        label: 'Play on Local',
        main: true,
        run: () => void lib.setMode('local', false).then(() => x.here()),
      },
      ...(one ? [{ label: 'Play now', main: true, run: () => addToRemote([one], 'now', null) }, { label: 'Play next', main: true, run: () => addToRemote([one], 'next', null) }] : []),
      { label: one ? 'Add to end' : 'Add all to the end', main: true, run: () => addToRemote(one ? [one] : songs, 'end', null) },
      { label: 'Replace the remote mix', run: go },
    ],
  });
}

setOnRemote({
  start,
  now(id) {
    const songs = tracksOf([id]);
    if (songs.length) addToRemote(songs, 'now', null);
  },
  queue(ids, next) {
    const songs = tracksOf(ids);
    if (songs.length) addToRemote(songs, next ? 'next' : 'end', null);
  },
});
