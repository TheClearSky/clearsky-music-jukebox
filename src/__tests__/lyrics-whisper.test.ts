import { describe, expect, it } from 'vitest';
import { parseLrc } from '@/lyrics/lrc';
import { cleanSegments, segmentsToLrc, type Segment } from '@/lyrics/whisper/segments';

// The shapes Whisper gives on music (research/browser-ml.md 1b): captions in breaks, boilerplate, repetition loops.
const SEGS: Segment[] = [
  { timestamp: [0, 8.5], text: ' [Music]' },
  { timestamp: [9.1, 12.3], text: ' Paper lanterns on the river' },
  { timestamp: [12.3, 15.8], text: ' carry every name we know' },
  { timestamp: [16, 30], text: ' ♪ ♪' },
  { timestamp: [31, 34], text: ' hold the light' },
  { timestamp: [34, 37], text: ' hold the light' },
  { timestamp: [37, 40], text: ' hold the light' },
  { timestamp: [40, 43], text: ' hold the light' },
  { timestamp: [43, 46], text: ' hold the light' },
  { timestamp: [50, 70], text: ' Oh yeah' },
  { timestamp: [88, null], text: ' Thanks for watching!' },
];

describe('Whisper segments to LRC', () => {
  it('drops captions, boilerplate and loops; keeps a chorus repeat', () => {
    const c = cleanSegments(SEGS, 90);
    expect(c.map((s) => s.text)).toEqual(['Paper lanterns on the river', 'carry every name we know', 'hold the light', 'hold the light', 'hold the light', 'Oh yeah']);
    // a short phrase stretched over 20 s starts near its end
    expect(c.at(-1)!.timestamp).toEqual([66, 70]);
  });
  it('makes LRC with pause lines in long gaps', () => {
    const { lines } = parseLrc(segmentsToLrc(SEGS, 90));
    expect(lines.map((l) => [Math.round(l.t * 10) / 10, l.text])).toEqual([
      [9.1, 'Paper lanterns on the river'],
      [12.3, 'carry every name we know'],
      [15.8, ''],
      [31, 'hold the light'],
      [34, 'hold the light'],
      [37, 'hold the light'],
      [40, ''],
      [66, 'Oh yeah'],
      [70, ''],
    ]);
  });
});
