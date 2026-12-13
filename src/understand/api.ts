import { z } from 'zod';
import type { Track } from '@/library/model';
import { trackId } from '@/library/search';
import { models } from '@/models/manager';
import { CLAP_AUDIO, CLAP_TEXT } from '@/models/registry';
import { prefs } from '@/prefs/prefs';
import { embedDescription, requestEmbedding, clapQueue } from './clap/clapService';
import { currentPool, resolveTrack } from './pool';
import { keyName, type SoundProfile } from './profile';
import { radioStore, startRadio, stopRadio, type RadioStart, type RadioState } from './radio';
import { autoPlaylists as makeAutoPlaylists, energyScores, moreLikeThis, rankByText, type By } from './similar';
import { requestProfile, signalQueue } from './signalService';

/**
 * M5 -> M8: what "Ask the jukebox" (and the app's own UI) can call. Every function takes a song as a trackKey (the
 * stable id stats use) or a queue trackId, and returns both ids. Read-only functions never change playback;
 * `startRadio` does (M8 puts it behind its approval gate, like playNow). Argument schemas (zod) are exported for the
 * chat's tool layer.
 */

export type SongRef = { trackKey: string; trackId: string; title: string; artist: string };
export type SimilarSong = SongRef & { score: number; by: By };
export type DescribedSong = SongRef & { score: number };
export type UnderstandStatus = {
  signalMaths: { on: boolean; profiled: number; total: number; running: boolean };
  clapAudio: { on: boolean; model: string; embedded: number; total: number; running: boolean };
  clapText: { on: boolean; model: string };
};
export type SoundSummary = {
  trackKey: string;
  bpm: number | null;
  /** 0..1, how much the beat can be trusted. */
  bpmConfidence: number;
  loudnessLufs: number;
  /** 0..1 within this library (1 = the brightest song). */
  brightness: number;
  /** 0..1 within this library (1 = the most energetic). */
  energy: number;
  /** "A minor"; null when unsure (confidence under 0.5). Unverified on labelled songs. */
  key: string | null;
  /** One line for a person or a chat model: "112 BPM, loud, bright, high energy". */
  text: string;
};
export type AutoPlaylistOut = { id: string; name: string; description: string; songs: SongRef[] };

const ref = (t: Track): SongRef => ({ trackKey: t.trackKey, trackId: trackId(t), title: t.title, artist: t.artist });

export const SimilarArgs = z.object({ song: z.string().min(1), limit: z.number().int().min(1).max(100).default(20) });
export const DescribeArgs = z.object({ text: z.string().min(2).max(200), limit: z.number().int().min(1).max(100).default(30) });
export const RadioArgs = z.object({ song: z.string().min(1) });
export const SongArg = z.object({ song: z.string().min(1) });

function rankWithin(values: number[], v: number): number {
  if (values.length < 2) return 0.5;
  let below = 0;
  for (const x of values) if (x < v) below++;
  return below / (values.length - 1);
}

export const understanding = {
  /** What is on, what is ready, how far the background work is. */
  async status(): Promise<UnderstandStatus> {
    const pool = await currentPool();
    const p = prefs.get();
    const total = pool.items.length;
    return {
      signalMaths: { on: p.signalMaths, profiled: pool.withProfile, total, running: signalQueue().state().running },
      clapAudio: { on: p.clapAudio, model: models().status(CLAP_AUDIO.id).state, embedded: pool.withVec, total, running: clapQueue().state().running },
      clapText: { on: p.clapText, model: models().status(CLAP_TEXT.id).state },
    };
  },

  /**
   * Songs that sound like `song`, best first (at most 2 per artist; never the song itself or another copy of it).
   * Uses the sound model's vectors when both songs have one, the signal-maths profile otherwise; `by` says which.
   * Empty when nothing is measured yet (the song is then queued for measuring first).
   */
  async similarTo(song: string, limit = 20): Promise<SimilarSong[]> {
    const t = resolveTrack(song);
    if (!t) throw new Error('That song is not in the library.');
    const pool = await currentPool();
    const seed = pool.byKey.get(t.trackKey);
    if (!seed?.profile) requestProfile(t.trackKey);
    if (!seed?.vec) requestEmbedding(t.trackKey);
    if (!seed || (!seed.vec && !seed.profile)) return [];
    return moreLikeThis(seed, pool.items, pool.stats, { limit }).map((h) => ({ ...ref(pool.tracks.get(h.key)!), score: Math.round(h.score * 1000) / 1000, by: h.by }));
  },

  /** Songs that match a description ("rainy night piano"), best first, close matches only (at least 5). Needs CLAP text on (and CLAP audio for the songs). */
  async searchByDescription(text: string, limit = 30): Promise<DescribedSong[]> {
    const v = await embedDescription(text);
    const pool = await currentPool();
    const hits = rankByText(v, pool.items, limit);
    // Only the close matches: within 0.15 of the best (text-to-audio scores bunch together), but at least 5.
    const top = hits[0]?.score ?? 0;
    return hits
      .filter((h, i) => i < 5 || h.score >= top - 0.15)
      .map((h) => ({ ...ref(pool.tracks.get(h.key)!), score: Math.round(h.score * 1000) / 1000 }));
  },

  /** CHANGES PLAYBACK: start an endless radio from `song` (see radio.ts for the queue rules). */
  startRadio: (song: string): Promise<RadioStart> => startRadio(song),
  stopRadio,
  radio: (): RadioState | null => radioStore.get(),

  /** Playlists made from the measurements (High energy, Calm, tempo bands); read-only, never saved by itself. */
  async autoPlaylists(): Promise<AutoPlaylistOut[]> {
    const pool = await currentPool();
    const profiles = pool.items.flatMap((i) => (i.profile ? [i.profile] : []));
    return makeAutoPlaylists(profiles).map((l) => ({ id: l.id, name: l.name, description: l.description, songs: l.keys.map((k) => ref(pool.tracks.get(k)!)) }));
  },

  /** A song's measurements in plain terms; null until it has been measured (it is then queued first). */
  async soundOf(song: string): Promise<SoundSummary | null> {
    const t = resolveTrack(song);
    if (!t) throw new Error('That song is not in the library.');
    const pool = await currentPool();
    const p: SoundProfile | null | undefined = pool.byKey.get(t.trackKey)?.profile;
    if (!p) {
      requestProfile(t.trackKey);
      return null;
    }
    const all = pool.items.flatMap((i) => (i.profile ? [i.profile] : []));
    const brightness = rankWithin(all.map((x) => x.bright), p.bright);
    const energy = energyScores(all).get(p.trackKey) ?? 0.5;
    const bpm = p.bpmConf >= 0.3 ? Math.round(p.bpm) : null;
    const loud = p.lufs > -9 ? 'loud' : p.lufs < -16 ? 'quiet' : 'medium loud';
    const words = [bpm ? `${bpm} BPM` : 'no steady beat', loud, brightness > 0.66 ? 'bright' : brightness < 0.33 ? 'dark' : 'warm', energy > 0.75 ? 'high energy' : energy < 0.25 ? 'calm' : 'medium energy'];
    return {
      trackKey: p.trackKey, bpm, bpmConfidence: p.bpmConf, loudnessLufs: p.lufs, brightness: Math.round(brightness * 100) / 100,
      energy: Math.round(energy * 100) / 100, key: p.key && p.key.conf >= 0.5 ? keyName(p.key) : null, text: words.join(', '),
    };
  },
};
export type Understanding = typeof understanding;
