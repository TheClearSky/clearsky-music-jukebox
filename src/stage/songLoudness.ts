import { libraryDb } from '@/library/store';
import { playerStore } from '@/player/player';
import { getProfile } from '@/understand/cache';
import { understandIndex } from '@/understand/soundIndex';

export type LoudnessDeps = {
  /** The playing song's trackKey ('' = none). */
  playing(): string;
  /** Its stored loudness (LUFS), null when it has none. */
  stored(trackKey: string): Promise<number | null>;
  /** What this visit's background listening found (no storage read). */
  fresh(trackKey: string): number | null;
  onFresh(l: () => void): () => void;
};
const app: LoudnessDeps = {
  playing: () => playerStore.get().track?.trackKey ?? '',
  stored: async (key) => (await getProfile(await libraryDb(), key))?.lufs ?? null,
  fresh: (key) => understandIndex().snapshot().profiles.get(key)?.lufs ?? null,
  onFresh: (l) => understandIndex().subscribe(l),
};

/**
 * How loud the playing song is as a whole, from its sound profile: read when the song changes, and again when the
 * profile is made while it plays. null while not known (the stage never waits; songLevel.ts then goes by ear).
 */
export function songLoudness(deps: LoudnessDeps = app) {
  const now: { key: string; lufs: number | null } = { key: '', lufs: null };
  const take = (lufs: number | null) => {
    if (now.lufs === null && lufs !== null && Number.isFinite(lufs)) now.lufs = lufs;
  };
  const off = deps.onFresh(() => now.key && take(deps.fresh(now.key)));
  return {
    /** Cheap: the stage asks on every frame. */
    get: () => {
      const key = deps.playing();
      if (key !== now.key) {
        now.key = key;
        now.lufs = null;
        if (key) {
          take(deps.fresh(key));
          // (an answer for a song that no longer plays is dropped; storage that cannot be read = not known)
          if (now.lufs === null) deps.stored(key).then((l) => key === now.key && take(l), () => {});
        }
      }
      return now;
    },
    stop: () => void off(),
  };
}
