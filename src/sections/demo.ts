import { useSyncExternalStore } from 'react';
import type { SongAnalysis } from '@/analysis/model';
import type { Track } from '@/library/model';
import { demoClock, playerStore } from '@/player/player';

/**
 * M9 WP4 boards: demo songs with real saved analyses (trimmed; made-up titles), played on the player's silent demo
 * clock as a stub track. `findingMs` holds the analysis back, to show the "not ready yet" state.
 */
export const DEMO_SONGS = [
  { id: 'demo-1', title: 'Fox Parade', artist: 'Stormlight', note: 'two drops' },
  { id: 'demo-2', title: 'Running Through The Dusk', artist: 'HIKARIYO', note: 'no drop, many sections' },
  { id: 'demo-3', title: 'Wave Theory', artist: 'Unknown artist', note: '40 short sections, 4 drops' },
  { id: 'demo-4', title: 'Dim The Lamps', artist: 'Kaito feat. Jun', note: '1 s chorus at the start' },
] as const;
export type DemoId = (typeof DEMO_SONGS)[number]['id'];

const files = import.meta.glob<Omit<SongAnalysis, 'beats' | 'downbeats' | 'energy' | 'bass' | 'analysedAt' | 'ms' | 'curveHz'>>('./demo/*.json', { import: 'default' });

type DemoState = { id: DemoId | null; track: Track | null; analysis: SongAnalysis | null; ready: boolean };
let st: DemoState = { id: null, track: null, analysis: null, ready: false };
const listeners = new Set<() => void>();
const set = (p: Partial<DemoState>) => ((st = { ...st, ...p }), listeners.forEach((l) => l()));
let readyTimer: ReturnType<typeof setTimeout> | undefined;
let seq = 0;

export const demoStore = { get: () => st, subscribe: (l: () => void) => (listeners.add(l), () => listeners.delete(l)) };
export const useDemo = () => useSyncExternalStore(demoStore.subscribe, demoStore.get);

function stubTrack(id: DemoId, durationSec: number): Track {
  const song = DEMO_SONGS.find((s) => s.id === id)!;
  return {
    fileKey: `demo/${song.artist} - ${song.title} [${id}].opus`, folderId: 'demo', trackKey: `demo:${id}`, title: song.title, artist: song.artist, featuring: [], album: null, albumArtist: null,
    trackNo: null, discNo: null, year: null, uploadDate: null, genres: [], durationMs: Math.round(durationSec * 1000), codec: null, bitrate: null, sampleRate: null, coverId: null,
    coverSource: null, plainLyrics: null, sourceUrl: null, raw: { title: null, artist: null, genre: null }, sizeBytes: 0, lastModified: 0, scannedAt: 0, metadataVersion: 0, unplayable: false,
  };
}

/** Start a demo song at `at` seconds; its sections appear after `findingMs` (0 = at once). */
export async function startDemo(id: DemoId, opts: { at?: number; findingMs?: number } = {}): Promise<void> {
  const my = ++seq;
  const load = files[`./demo/${id}.json`];
  if (!load) return;
  const raw = await load();
  if (my !== seq) return;
  const analysis: SongAnalysis = { analysedAt: 0, ms: 0, curveHz: 0, beats: [], downbeats: [], energy: [], bass: [], ...raw };
  const track = stubTrack(id, analysis.durationSec);
  clearTimeout(readyTimer);
  const findingMs = opts.findingMs ?? 0;
  set({ id, track, analysis, ready: findingMs <= 0 });
  demoClock.start(track, analysis.durationSec, opts.at ?? 0);
  if (findingMs > 0) readyTimer = setTimeout(() => my === seq && set({ ready: true }), findingMs);
}

export function stopDemo(): void {
  seq++;
  clearTimeout(readyTimer);
  set({ id: null, track: null, analysis: null, ready: false });
  demoClock.stop();
}

/** True while the player plays the demo song (the user may have started a real song since). */
export const demoPlaying = (s = st) => s.track !== null && playerStore.get().track === s.track;

// Dev server only: lets the screenshot script drive the demo (window.__sxDemo.start('demo-1', { at: 60 })).
if (import.meta.env.DEV && typeof window !== 'undefined') (window as unknown as { __sxDemo: unknown }).__sxDemo = { start: startDemo, stop: stopDemo };
