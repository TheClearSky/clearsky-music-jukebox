import type { Track } from '@/library/model';
import { demoClock, playerStore } from '@/player/player';
import { lrcTime, parseLrc } from './lrc';
import type { ResolvedLyrics } from './sources';
import { clearDemoLyrics, setDemoLyrics } from './store';

/**
 * M4 boards: a demo song with ORIGINAL lyrics (written for this app; no copyrighted text), played on the player's
 * silent demo clock, so the lyrics designs can be reviewed without audio or a folder permission. Word times are spread
 * over each line by syllable weight, the way a singer stretches long words.
 */
export const DEMO_LYRICS_KEY = 'demo:lyrics';
const DURATION = 92;

const SONG: [number, string][] = [
  [6, 'Paper lanterns on the river'],
  [10, 'carry every name we know'],
  [14, 'hold the light a little longer'],
  [18, 'let the slow water go'],
  [22, ''],
  [24, 'Count the bridges, count the windows'],
  [28, 'every lamp a little star'],
  [32, 'if the night forgets the morning'],
  [36, 'I will tell it where you are'],
  [40, ''],
  [42, 'Oh, the city hums in silver'],
  [46, 'and the tide is turning slowly underneath the arches of the old stone square'],
  [51, 'paper lanterns on the river'],
  [55, 'carry every name we know'],
  [59, ''],
  [61, 'Fold the paper, light the candle'],
  [65, 'set it down and let it go'],
  [69, 'paper lanterns on the river'],
  [73, 'carry every name we know'],
  [77, ''],
  [80, 'Oh, carry every name we know'],
  [86, ''],
];

const syllables = (w: string) => Math.max(1, (w.toLowerCase().match(/[aeiouy]+/g) ?? []).length);

/** Enhanced LRC with word times (each line sung over ~85% of the gap to the next). */
export function demoLrc(words: boolean): string {
  const out = ['[ti:Paper Lanterns]', '[ar:The Demo Choir]'];
  SONG.forEach(([t, text], i) => {
    if (!words || !text) return void out.push(`[${lrcTime(t)}]${text}`);
    const next = SONG[i + 1]?.[0] ?? DURATION;
    const span = Math.min(4.6, (next - t) * 0.85);
    const ws = text.split(' ');
    const weights = ws.map(syllables);
    const total = weights.reduce((a, b) => a + b, 0);
    let at = t;
    const body = ws.map((w, k) => {
      const tag = `<${lrcTime(at)}>${w}${k < ws.length - 1 ? ' ' : ''}`;
      at += (span * weights[k]) / total;
      return tag;
    });
    out.push(`[${lrcTime(t)}]${body.join('')}<${lrcTime(at)}>`);
  });
  return out.join('\n');
}

export const DEMO_STATES = {
  words: 'Word-timed (karaoke)',
  lines: 'Line-timed',
  plain: 'Text only (not timed)',
  auto: 'Auto-transcribed (Whisper)',
  none: 'No lyrics found',
  loading: 'Still looking',
} as const;
export type DemoLyricsState = keyof typeof DEMO_STATES;

export function demoLyrics(s: DemoLyricsState): ResolvedLyrics | null {
  if (s === 'loading') return null;
  if (s === 'none') return { kind: 'none' };
  if (s === 'plain') return { kind: 'plain', source: 'embedded', text: SONG.map(([, l]) => l).join('\n').replace(/\n{2,}/g, '\n\n').trim() };
  const lines = parseLrc(demoLrc(s === 'words')).lines;
  return { kind: 'synced', source: s === 'auto' ? 'whisper' : s === 'words' ? 'lrclib' : 'sidecar', lines, hasWords: s === 'words', auto: s === 'auto' };
}

function stubTrack(): Track {
  return {
    fileKey: 'demo/The Demo Choir - Paper Lanterns.opus', folderId: 'demo', trackKey: DEMO_LYRICS_KEY, title: 'Paper Lanterns', artist: 'The Demo Choir', featuring: [], album: 'Night Market',
    albumArtist: null, trackNo: null, discNo: null, year: null, uploadDate: null, genres: [], durationMs: DURATION * 1000, codec: null, bitrate: null, sampleRate: null, coverId: null,
    coverSource: null, plainLyrics: null, sourceUrl: null, raw: { title: null, artist: null, genre: null }, sizeBytes: 0, lastModified: 0, scannedAt: 0, metadataVersion: 0, unplayable: false,
  };
}

let current: DemoLyricsState | null = null;
const track = stubTrack();
/** Play the demo song from `at` seconds with lyrics in state `s` (none / loading / plain / timed / auto). */
export function startLyricsDemo(s: DemoLyricsState, at?: number) {
  current = s;
  const l = demoLyrics(s);
  setDemoLyrics(DEMO_LYRICS_KEY, l, s === 'none' ? { onlineChecked: false } : undefined);
  const playingDemo = playerStore.get().track === track;
  if (!playingDemo) demoClock.start(track, DURATION, at ?? 25);
  else if (at !== undefined) demoClock.start(track, DURATION, at);
}
export function stopLyricsDemo() {
  current = null;
  clearDemoLyrics(DEMO_LYRICS_KEY);
  if (playerStore.get().track === track) demoClock.stop();
}
export const lyricsDemoState = () => current;

// Dev server only: the screenshot script drives the demo (window.__lyDemo.start('words', 30)).
if (import.meta.env.DEV && typeof window !== 'undefined') (window as unknown as { __lyDemo: unknown }).__lyDemo = { start: startLyricsDemo, stop: stopLyricsDemo };
