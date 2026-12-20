import { useEffect, useSyncExternalStore } from 'react';
import type { Track } from '@/library/model';
import { libraryDb } from '@/library/store';
import { playerStore } from '@/player/player';
import { prefs } from '@/prefs/prefs';
import { readAudioFile, readEmbedded, readSidecar } from './files';
import { lookupLrclib } from './lrclib';
import { sharedInfo } from '@/lib/sharedInfo';
import { resolveLyrics, type ResolveInfo } from './resolve';
import type { ResolvedLyrics } from './sources';

/**
 * The playing song's lyrics, for every lyrics view (M4). Lazy: nothing is read or fetched until a view subscribes
 * (useLyrics), so a user who never opens lyrics never pays for them. Re-resolves when the song changes or when the
 * "Look up lyrics online" switch flips.
 */
export type LyricsState = {
  trackKey: string | null;
  status: 'idle' | 'loading' | 'ready';
  lyrics: ResolvedLyrics;
  info: ResolveInfo;
};
const NO_INFO: ResolveInfo = { onlineChecked: false, onlineError: null, localReadable: false };
const IDLE: LyricsState = { trackKey: null, status: 'idle', lyrics: { kind: 'none' }, info: NO_INFO };

let state: LyricsState = IDLE;
const listeners = new Set<() => void>();
const set = (s: LyricsState) => ((state = s), listeners.forEach((l) => l()));

/** Board demos: lyrics for a stub track, never written anywhere. `null` lyrics = stay "loading". */
const demo = new Map<string, { lyrics: ResolvedLyrics | null; info?: Partial<ResolveInfo> }>();
export function setDemoLyrics(trackKey: string, lyrics: ResolvedLyrics | null, info?: Partial<ResolveInfo>) {
  demo.set(trackKey, { lyrics, info });
  if (playerStore.get().track?.trackKey === trackKey) void refresh();
}
export function clearDemoLyrics(trackKey: string) {
  demo.delete(trackKey);
}

let seq = 0;
let lastTrack: Track | null = null;
let lastOnline = prefs.get().lyricsOnline;

async function refresh(opts: { forceOnline?: boolean } = {}) {
  const t = playerStore.get().track;
  lastTrack = t;
  const my = ++seq;
  if (!t) return set(IDLE);
  const d = demo.get(t.trackKey);
  if (d) {
    return set(d.lyrics ? { trackKey: t.trackKey, status: 'ready', lyrics: d.lyrics, info: { ...NO_INFO, ...d.info } } : { ...IDLE, trackKey: t.trackKey, status: 'loading' });
  }
  if (state.trackKey !== t.trackKey || opts.forceOnline) set({ ...IDLE, trackKey: t.trackKey, status: 'loading', info: state.trackKey === t.trackKey ? state.info : NO_INFO, lyrics: state.trackKey === t.trackKey ? state.lyrics : IDLE.lyrics });
  try {
    const res = await resolveLyrics(t, {
      db: await libraryDb(),
      online: prefs.get().lyricsOnline,
      forceOnline: opts.forceOnline,
      readSidecar,
      readAudioFile,
      readEmbedded,
      lookup: (q) => lookupLrclib(q),
    });
    if (my === seq) set({ trackKey: t.trackKey, status: 'ready', lyrics: orShared(t.trackKey, res.lyrics), info: res.info });
  } catch (e) {
    if (my === seq) set({ trackKey: t.trackKey, status: 'ready', lyrics: { kind: 'none' }, info: { ...NO_INFO, onlineError: e instanceof Error ? e.message : String(e) } });
  }
}

/** A song of the remote mix: the words from the device that has it, when this one finds none. */
const orShared = (key: string, own: ResolvedLyrics): ResolvedLyrics => (own.kind === 'none' ? (sharedInfo.get(key)?.lyrics ?? own) : own);

let users = 0;
let unsubs: (() => void)[] = [];
function start() {
  unsubs = [
    playerStore.subscribe(() => {
      const t = playerStore.get().track;
      if (t !== lastTrack && t?.trackKey !== lastTrack?.trackKey) void refresh();
      else lastTrack = t;
    }),
    sharedInfo.subscribe(() => {
      if (state.status !== 'ready' || !state.trackKey || state.lyrics.kind !== 'none') return;
      const lyrics = orShared(state.trackKey, state.lyrics);
      if (lyrics !== state.lyrics) set({ ...state, lyrics });
    }),
    prefs.subscribe(() => {
      const on = prefs.get().lyricsOnline;
      if (on !== lastOnline) ((lastOnline = on), void refresh());
    }),
  ];
  void refresh();
}

export const lyricsStore = {
  get: () => state,
  subscribe(l: () => void) {
    listeners.add(l);
    return () => listeners.delete(l);
  },
  /** "Look again": ask LRCLIB now even after a cached "not found". */
  lookAgain: () => refresh({ forceOnline: true }),
  /** Re-read everything (after a transcription was saved, or a folder was reconnected). */
  refresh: () => refresh(),
};

/** The playing song's lyrics; mounting this is what starts lyrics loading. */
export function useLyrics(): LyricsState {
  useEffect(() => {
    if (users++ === 0) start();
    return () => {
      if (--users === 0) {
        unsubs.forEach((u) => u());
        unsubs = [];
      }
    };
  }, []);
  return useSyncExternalStore(lyricsStore.subscribe, lyricsStore.get);
}
