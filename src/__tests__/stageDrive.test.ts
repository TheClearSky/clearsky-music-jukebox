import { describe, expect, it } from 'vitest';
import { analyse, initialAnalyser } from '@/stage/audioBands';
import { SR, songFrames, type Genre } from './synthSongs';

/**
 * The R3u layer drive on synthetic songs of different kinds (synthSongs.ts). Deepak 2026-12-12: the stage "works best
 * for deep bass songs but fails for mid bass and others" - every kind of beat must land, a held pad must not move
 * anything, the motion must be of a similar size across genres, and a voice-only song still follows the voice.
 * The full before/after table is in .claude/research/stage-perceptual-audio.md section 3.
 */
function measure(g: Genre, secs = 20, bpm = 120) {
  const gen = songFrames(g, bpm, 7);
  let st = initialAnalyser();
  const dt = 1000 / 60;
  const mains: number[] = [], onsets: number[] = [];
  let motion = 0, prev = 0, frames = 0, mode = '';
  let period = 0, conf = 0;
  for (let t = 0; t < secs * 1000; t += dt) {
    const fr = gen(t);
    const r = analyse(st, fr.mid, SR, t, dt, { side: fr.side });
    st = r.state;
    if (t < 3000) continue;
    const f = r.f;
    if (fr.events & 1) mains.push(t);
    if (f.onset) onsets.push(t);
    const m = f.drive.low + f.drive.mid + 0.6 * f.drive.high;
    motion += Math.abs(m - prev);
    prev = m;
    frames++;
    mode = f.mode;
    period = f.drive.beat.period;
    conf = f.drive.beat.conf;
  }
  const hit = mains.filter((e) => onsets.some((o) => o - e >= -17 && o - e <= 67)).length;
  return { recall: mains.length ? hit / mains.length : 1, perMin: (onsets.length / frames) * 3600, motion: (motion / frames) * 60, mode, bpm: 60000 / period, conf };
}

describe('layer drive across genres', { timeout: 120_000 }, () => {
  const ref = measure('sub808').motion;

  it.each(['sub808', 'midKick', 'snareLed', 'guitarStrum', 'bandSinger'] as Genre[])('%s: the main hits land (>= 95 %)', (g) => {
    expect(measure(g).recall).toBeGreaterThanOrEqual(0.95);
  });

  it.each(['bassGuitar', 'padHats'] as Genre[])('%s: most hits land (>= 70 %)', (g) => {
    expect(measure(g).recall).toBeGreaterThanOrEqual(0.7);
  });

  it.each(['midKick', 'bassGuitar', 'snareLed', 'guitarStrum', 'padHats', 'bandSinger'] as Genre[])('%s moves about as much as a deep-bass 808 track (0.5x .. 2x)', (g) => {
    const m = measure(g).motion / ref;
    expect(m).toBeGreaterThan(0.5);
    expect(m).toBeLessThan(2);
  });

  it('a held pad (slow LFO, vibrato) makes no hits at all and no tempo', () => {
    const r = measure('padOnly');
    expect(r.perMin).toBe(0);
    expect(r.motion).toBe(0);
    expect(r.conf).toBeLessThan(0.1);
  });

  it('an a cappella still follows the voice: voice mode, a hit on (nearly) every syllable', () => {
    const r = measure('acappella', 25);
    expect(r.mode).toBe('voice');
    expect(r.recall).toBeGreaterThanOrEqual(0.9);
  });

  it.each([90, 120, 150])('finds the tempo of a %i BPM kick pattern within 2 %, confidently', (bpm) => {
    const r = measure('midKick', 20, bpm);
    expect(Math.abs(r.bpm - bpm) / bpm).toBeLessThan(0.02);
    expect(r.conf).toBeGreaterThan(0.5);
  });
});
