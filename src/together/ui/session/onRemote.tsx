import type { Track } from '@/library/model';
import { trackId } from '@/library/search';
import { libraryStore } from '@/library/store';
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
/** The songs in the order they will play, the chosen one first; `MIX_MAX` at most. */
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
/** These songs become the remote mix and play for everyone. The first one starts as soon as it is ready; the rest follow. */
async function replaceMix(lib: SessionLibrary, all: readonly Track[], shuffled: boolean, what: string): Promise<void> {
  const my = ++run;
  const songs = all.slice(0, MIX_MAX);
  const fresh = songs.filter((t) => !sidsOf(lib, [t]).size);
  if (fresh.length && !lib.may('P10')) return offerAsk(lib, `play ${what} for everyone`);
  if (all.length > songs.length) toast(`The first ${songs.length} of ${all.length} songs go in`);
  const m = await import('./ShareDialog');
  /** Everything that is in the mix already, from the song that starts on. */
  const start = async (): Promise<string[]> => {
    const there = sidsOf(lib, songs);
    const sids = songs.map((t) => there.get(t.trackKey)).filter((x): x is string => !!x);
    if (sids.length && (await lib.play.play(sids, 0, shuffled))) setTimeout(() => my === run && lib.alive() && lib.only(sids), 400); // (after the new list plays: taking the old songs out must not skip it)
    return sids;
  };
  if (fresh.length && !m.canAddQuietly(fresh)) return m.mountShare(fresh, null, () => void start());
  if (fresh[0] === songs[0]) {
    const r = await runShare(lib, [songs[0]]);
    if (r.end === 'no-power') return offerAsk(lib, `play ${what} for everyone`);
    if (!r.took && !r.already) toast(`“${songs[0].title}” can’t be read on this device now`);
  }
  if (my !== run) return;
  const playing = new Set(await start());
  const rest = fresh.filter((t) => !sidsOf(lib, [t]).size);
  if (!rest.length) return;
  putSeed({ done: 0, total: rest.length });
  const more = () => {
    const there = sidsOf(lib, rest);
    const sids = rest.map((t) => there.get(t.trackKey)).filter((x): x is string => !!x && !playing.has(x));
    sids.forEach((s) => playing.add(s));
    if (sids.length) lib.append(sids);
  };
  try {
    await runShare(lib, rest, { group: 1, onChange: (x) => my === run && (putSeed({ done: x.done, total: x.total }), more()), cancelled: () => my !== run || !lib.alive() });
    if (my === run) more();
  } finally {
    if (my === run) putSeed(null);
  }
}

function start(x: OwnStart) {
  const lib = sessionLib.get();
  if (!lib) return void x.here();
  const byTap = tracksOf([x.ids[x.index]])[0];
  const songs = inOrder(tracksOf(x.ids), byTap, x.shuffle === true);
  if (!songs.length) return;
  const one = byTap && x.shuffle === null ? byTap : songs.length === 1 ? songs[0] : null;
  const what = one ? `“${one.title}”` : x.label ? `“${x.label}”` : `these ${songs.length} songs`;
  const go = () => void replaceMix(lib, songs, x.shuffle === true, what);
  if (!lib.line() && lib.list().total === 0) return go();
  const there = sidsOf(lib, [songs[0]]).get(songs[0].trackKey);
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
      ...(one ? [{ label: 'Play next', main: true, run: () => addToRemote([one], 'next', null) }] : []),
      { label: 'Replace the remote mix', run: go },
    ],
  });
}

setOnRemote({
  start,
  queue(ids, next) {
    const songs = tracksOf(ids);
    if (songs.length) addToRemote(songs, next ? 'next' : 'end', null);
  },
});
