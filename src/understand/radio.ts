import { useSyncExternalStore } from 'react';
import { trackId } from '@/library/search';
import { player, playerStore } from '@/player/player';
import { tempPlaylists } from '@/collections/tempPlaylists';
import { currentPool, resolveTrack, type Pool } from './pool';
import { requestEmbedding } from './clap/clapService';
import { requestProfile } from './signalService';
import { radioBatch, rng } from './similar';
import { understandIndex } from './soundIndex';

/**
 * M5 Song radio: an endless List seeded from one song. It starts as "Radio · <title>" (origin `radio`) and is topped up
 * through `player.extendList` (songs are only ever added at the end of the List; Now, Added by you and the order of
 * Left are never touched). It stops by itself when the user starts any other List.
 */
export type RadioState = { seedKey: string; label: string; startedAt: number; added: number };
export const RADIO_FIRST = 15;
const TOP_UP_BELOW = 5;
const TOP_UP = 10;

let state: RadioState | null = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());
/** Asked for while the remote mix plays: the session asks what to do, and the radio starts if its List then plays here. */
let asked: Omit<RadioState, 'startedAt'> | null = null;
let random = rng(Date.now() >>> 0);
let busy = false;

export const radioLabel = (title: string) => `Radio · ${title}`;

function nextBatch(pool: Pool, seedKey: string, used: ReadonlySet<string>, lastKey: string | null, n: number): string[] {
  const seed = pool.byKey.get(seedKey);
  if (!seed) return [];
  const last = lastKey ? (pool.byKey.get(lastKey) ?? null) : null;
  return radioBatch(seed, last, pool.items, pool.stats, { n, used, random });
}

/** trackIds of the List -> trackKeys (what ranking works with). */
const keysOfIds = (ids: readonly string[]) => new Set(ids.map((id) => resolveTrack(id)?.trackKey).filter((k): k is string => !!k));

export type RadioStart = { label: string; songs: number; basedOn: 'sound-model' | 'signal' | 'mixed' | 'none'; /** The question on screen says the rest. */ asked?: true };

/**
 * Start a radio from a song (trackKey or trackId). The seed plays first; if it is already the song playing, it keeps
 * playing (no restart) and the radio becomes the List around it.
 */
export async function startRadio(ref: string): Promise<RadioStart> {
  const seedTrack = resolveTrack(ref);
  if (!seedTrack) throw new Error('That song is not in the library.');
  const pool = await currentPool();
  const seedItem = pool.byKey.get(seedTrack.trackKey);
  const label = radioLabel(seedTrack.title);
  if (!seedItem?.profile) requestProfile(seedTrack.trackKey);
  if (!seedItem?.vec) requestEmbedding(seedTrack.trackKey);
  const keys = nextBatch(pool, seedTrack.trackKey, new Set([seedTrack.trackKey]), null, RADIO_FIRST);
  const basedOn = !seedItem || (!seedItem.vec && !seedItem.profile) ? 'none' : seedItem.vec ? (seedItem.profile ? 'mixed' : 'sound-model') : 'signal';
  const ids = keys.map((k) => pool.tracks.get(k)).filter((t) => !!t).map((t) => trackId(t!));
  const seedId = trackId(seedTrack);
  const ps = playerStore.get();
  state = null; // an older radio ends here; the new one is set once its List is in place
  asked = null;
  if (ps.sessionMode) {
    asked = { seedKey: seedTrack.trackKey, label, added: ids.length };
    await player.playAll([seedId, ...ids], false, 'radio', { label, origin: 'radio' });
    emit();
    return { label, songs: ids.length, basedOn, asked: true };
  }
  if (ps.track && ps.track.trackKey === seedTrack.trackKey && ps.queue.current) {
    // Keep the playing song: the radio becomes the List around it ("Update the mix" rules).
    player.updateMix([ps.queue.current, ...ids], { label, origin: 'radio' });
  } else {
    await player.playAll([seedId, ...ids], false, 'radio', { label, origin: 'radio' });
  }
  const q = playerStore.get().queue;
  if (q.label === label && q.origin === 'radio') begin({ seedKey: seedTrack.trackKey, label, added: ids.length });
  emit();
  return { label, songs: ids.length, basedOn };
}

/** The radio's List plays: it is topped up from now on, and it is a temporary playlist wherever it was started. */
function begin(r: Omit<RadioState, 'startedAt'>) {
  state = { ...r, startedAt: Date.now() };
  asked = null;
  const temps = tempPlaylists();
  if (temps.get().current?.label !== r.label) temps.start({ name: r.label, label: r.label, origin: 'radio', kind: 'radio', seedKey: r.seedKey, items: [r.seedKey] });
  void topUp();
}

export function stopRadio(): void {
  if (!state) return;
  state = null;
  emit();
}

async function topUp() {
  const s = state;
  const q = player.ownQueue();
  if (!s || busy || q.label !== s.label || q.origin !== 'radio' || q.ended || q.items.length - 1 - q.index >= TOP_UP_BELOW) return;
  busy = true;
  try {
    const pool = await currentPool();
    const used = keysOfIds(q.source);
    const lastKey = resolveTrack(q.items[q.items.length - 1]?.id ?? '')?.trackKey ?? null;
    const keys = nextBatch(pool, s.seedKey, used, lastKey, TOP_UP);
    const ids = keys.map((k) => pool.tracks.get(k)).filter((t) => !!t).map((t) => trackId(t!));
    if (ids.length && state === s && player.extendList(ids, s.label)) {
      state = { ...s, added: s.added + ids.length };
      emit();
    }
  } finally {
    busy = false;
  }
}

if (typeof window !== 'undefined') {
  playerStore.subscribe(() => {
    if (!state && !asked) return;
    const q = player.ownQueue(); // (a session song in front of it changes nothing)
    if (asked) return void (q.label === asked.label && q.origin === 'radio' && begin(asked));
    if (!state) return;
    // The user started another List: the radio is over.
    if (q.label !== state.label || q.origin !== 'radio') return stopRadio();
    void topUp();
  });
  // A radio started before its seed was measured fills in once it is.
  understandIndex().subscribe(() => void (state && topUp()));
}

export const radioStore = { get: () => state, subscribe: (l: () => void) => (listeners.add(l), () => listeners.delete(l)) };
export const useRadio = () => useSyncExternalStore(radioStore.subscribe, radioStore.get);
