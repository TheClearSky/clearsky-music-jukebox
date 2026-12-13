import { describe, expect, it } from 'vitest';
import type { SectionLabel } from '@/analysis/model';
import { NO_FILTERS, allOptions, applyFilters, facetCounts, pendingHidden, smartVibesOf, suggestFilters, toggle, type Ctx } from '@/library/filters';
import type { Track } from '@/library/model';
import {
  ENERGY_EDGES, INTRO_EDGES, PENDING, TEMPO_EDGES, energyBand, energyScore, factsOf, feltBpm, hasBigChorus, introBand, introSeconds, orderByLens, shapeOf, smartTags, smartValues, tempoBand,
  type ProfileFacts, type SongFacts,
} from '@/understand/smart';
import { REAL } from './fixtures/smartReal';

/** The four real analyses bundled for the sections boards (trimmed). */
const files = import.meta.glob<SongFacts>('../sections/demo/*.json', { eager: true, import: 'default' });
const demo = (id: string) => factsOf(files[`../sections/demo/${id}.json`]);
const DEMO_A = demo('demo-1'), DEMO_B = demo('demo-2'), DEMO_C = demo('demo-4'), DEMO_D = demo('demo-3');

/** A synthetic song: [label, seconds, loudness dB] per section. */
function song(parts: [SectionLabel, number, number][], extra: Partial<SongFacts> = {}): SongFacts {
  let t = 0;
  const sections = parts.map(([label, len, loud], i) => ({ start: t, end: (t += len), label, group: String.fromCharCode(65 + (i % 5)), loud }));
  return { trackKey: 'syn', durationSec: t, bpm: 120, bpmConf: 0.9, sections, drops: [], ...extra };
}
const prof = (p: Partial<ProfileFacts>): ProfileFacts => ({ trackKey: 'syn', lufs: -9, onsetRate: 3.6, dense: 0.76, bright: -17.2, bass: -2.6, bpm: 117, bpmConf: 0.9, ...p });

describe('tempo bands', () => {
  it('real songs land where they should', () => {
    expect(tempoBand(DEMO_A.bpm, DEMO_A.bpmConf)).toBe('medium'); // 124 BPM
    expect(tempoBand(DEMO_B.bpm, DEMO_B.bpmConf)).toBe('fast'); // 130 BPM
    expect(tempoBand(DEMO_C.bpm, DEMO_C.bpmConf)).toBe('fast'); // 132 BPM
  });
  it('folds double-time readings unless the notes are that busy', () => {
    expect(feltBpm(DEMO_D.bpm)).toBeCloseTo(DEMO_D.bpm / 2, 0); // 219 read, no profile: halved
    expect(feltBpm(180, 3.4)).toBe(90); // a half-time pop song: sparse notes, so 90
    expect(feltBpm(174, 5.4)).toBe(174); // drum and bass: busy, stays fast
    expect(feltBpm(58)).toBe(116);
    expect(tempoBand(180, 0.9, 3.4)).toBe('slow');
    expect(tempoBand(174, 0.9, 5.4)).toBe('fast');
  });
  it('edges and an untrusted beat', () => {
    expect(tempoBand(TEMPO_EDGES.slow - 0.5, 0.9)).toBe('slow');
    expect(tempoBand(TEMPO_EDGES.slow, 0.9)).toBe('medium');
    expect(tempoBand(TEMPO_EDGES.fast, 0.9)).toBe('fast');
    expect(tempoBand(120, 0.1)).toBe('free');
  });
});

describe('intro', () => {
  it('demo A (EDM): soft verses count as intro, so a long intro', () => {
    expect(introSeconds(DEMO_A)).toBeCloseTo(41.9, 0);
    expect(introBand(DEMO_A)).toBe('long');
  });
  it('a song that opens on its chorus starts right away', () => {
    expect(introSeconds(DEMO_C)).toBe(0);
    expect(introBand(DEMO_C)).toBe('instant');
  });
  it('an intro section at full level is the song going, not intro', () => {
    expect(introSeconds(song([['intro', 17, -7], ['intro', 24, -2], ['chorus', 60, 0]]))).toBe(17);
  });
  it('edges', () => {
    expect(introBand(song([['intro', INTRO_EDGES.instant - 0.5, -10], ['verse', 100, -2]]))).toBe('instant');
    expect(introBand(song([['intro', 15, -10], ['verse', 100, -2]]))).toBeNull();
    expect(introBand(song([['intro', INTRO_EDGES.long + 1, -10], ['verse', 100, -2]]))).toBe('long');
  });
});

describe('moments and shape', () => {
  it('real drops count; a song without one has none', () => {
    expect(smartTags(DEMO_A, null).moments).toContain('drop');
    expect(smartTags(DEMO_B, null).moments).not.toContain('drop');
  });
  it('a big chorus lifts well over the verses', () => {
    expect(hasBigChorus(song([['verse', 30, -7], ['chorus', 25, -0.5], ['verse', 30, -7], ['chorus', 25, 0]]))).toBe(true);
    expect(hasBigChorus(song([['verse', 30, -1.5], ['chorus', 25, -0.5], ['verse', 30, -1.4], ['chorus', 25, 0]]))).toBe(false);
    expect(hasBigChorus(DEMO_B)).toBe(false);
  });
  it('shapes', () => {
    expect(shapeOf(DEMO_A)).toBe('waves');
    expect(shapeOf(song([['verse', 40, -2], ['chorus', 40, -1], ['verse', 40, -2.5], ['chorus', 40, 0]]))).toBe('even');
    expect(shapeOf(song([['verse', 40, -16], ['verse', 40, -11], ['chorus', 40, -5], ['chorus', 40, 0], ['outro', 20, -30]]))).toBe('builds');
  });
});

describe('energy', () => {
  it('a library-median song is steady; the ends are calm and intense', () => {
    expect(energyBand(energyScore(prof({})))).toBe('steady');
    const calm = prof({ lufs: -18, onsetRate: 2.4, dense: 0.6, bright: -25, bass: -8, bpm: 70 });
    const loud = prof({ lufs: -5.5, onsetRate: 5, dense: 0.85, bright: -12.5, bass: -1, bpm: 150 });
    expect(energyScore(calm)).toBeLessThan(ENERGY_EDGES.calm);
    expect(energyScore(loud)).toBeGreaterThanOrEqual(ENERGY_EDGES.intense);
  });
  it('real songs (library run)', () => {
    for (const r of REAL) expect([r.name, energyBand(energyScore(r.profile, r.facts))]).toEqual([r.name, r.energy]);
  });
});

describe('real songs, every category', () => {
  it.each(REAL.map((r) => [r.name, r] as const))('%s', (_n, r) => {
    const t = smartTags(r.facts, r.profile);
    expect(t.tempo).toBe(r.tempo);
    expect(t.intro).toBe(r.intro);
    expect(t.moments).toEqual(r.moments);
  });
});

/* ---------------- inside the filters ---------------- */

let n = 0;
const track = (title: string, key: string): Track => ({
  fileKey: `f${++n}.opus`, folderId: 'x', trackKey: key, title, artist: 'A', featuring: [], album: null, albumArtist: null, trackNo: null, discNo: null, year: null, uploadDate: null,
  genres: [], durationMs: 200_000, codec: null, bitrate: null, sampleRate: null, coverId: null, coverSource: null, plainLyrics: null, sourceUrl: null,
  raw: { title: null, artist: null, genre: null }, sizeBytes: 0, lastModified: 0, scannedAt: 0, metadataVersion: 4, unplayable: false,
});
const songs = [track('Song A', 'demo-a'), track('Song B', 'demo-b'), track('Song C', 'demo-c'), track('Song D', 'new')];
const tags = new Map([
  ['demo-a', smartTags({ ...DEMO_A, trackKey: 'demo-a' }, prof({ trackKey: 'demo-a', lufs: -6, onsetRate: 4.6, dense: 0.83, bright: -14, bass: -1.2, bpm: 124 }))],
  ['demo-b', smartTags({ ...DEMO_B, trackKey: 'demo-b' }, null)],
  ['demo-c', smartTags({ ...DEMO_C, trackKey: 'demo-c' }, prof({ trackKey: 'demo-c', lufs: -18, onsetRate: 2.4, dense: 0.6, bright: -25, bass: -8, bpm: 66 }))],
]);
const ctx: Ctx = { likes: new Set(), playlists: [], smart: { tags } };
const names = new Map([['a', 'A']]);

describe('smart kinds in the filters', () => {
  it('an unmeasured song is PENDING, counted, and can be kept', () => {
    expect(smartValues(tags.get('new'), 'tempo')).toEqual([PENDING]);
    expect(smartValues(tags.get('demo-b'), 'energy')).toEqual([PENDING]); // analysed, no profile yet
    const f = toggle(NO_FILTERS, 'tempo', 'fast');
    expect(applyFilters(songs, f, ctx).map((t) => t.trackKey)).toEqual(['demo-b', 'demo-c']);
    expect(pendingHidden(songs, f, ctx).map((t) => t.trackKey)).toEqual(['new']);
    expect(applyFilters(songs, toggle(f, 'tempo', PENDING), ctx).map((t) => t.trackKey)).toEqual(['demo-b', 'demo-c', 'new']);
    expect(pendingHidden(songs, toggle(f, 'tempo', PENDING), ctx)).toEqual([]);
    expect(facetCounts(songs, NO_FILTERS, ctx).tempo.get(PENDING)).toBe(1);
  });
  it('AND across smart kinds; a pending kind still hides only as pending', () => {
    const f = toggle(toggle(NO_FILTERS, 'tempo', 'fast'), 'energy', 'calm');
    expect(applyFilters(songs, f, ctx).map((t) => t.trackKey)).toEqual(['demo-c']);
    expect(pendingHidden(songs, f, ctx).map((t) => t.trackKey)).toEqual(['demo-b', 'new']);
  });
  it('no smart ctx: no smart options, nothing changes', () => {
    const plain: Ctx = { likes: new Set(), playlists: [] };
    expect(allOptions(songs, plain, names).some((o) => o.kind === 'tempo')).toBe(false);
    expect(applyFilters(songs, toggle(NO_FILTERS, 'tempo', 'fast'), plain)).toEqual([]);
  });
  it('typed words become smart filters (English, Hinglish, filler dropped)', () => {
    const opts = allOptions(songs, ctx, names);
    const top = (q: string) => suggestFilters(q, opts, NO_FILTERS)[0];
    expect(top('fast')).toMatchObject({ kind: 'tempo', value: 'fast' });
    expect(top('fast songs')).toMatchObject({ kind: 'tempo', value: 'fast' });
    expect(top('tez gaane')).toMatchObject({ kind: 'tempo', value: 'fast' });
    expect(top('no intro')).toMatchObject({ kind: 'intro', value: 'instant' });
    expect(top('with a drop')).toMatchObject({ kind: 'moment', value: 'drop' });
    expect(top('calm')).toMatchObject({ kind: 'energy', value: 'calm' });
    expect(top('long intro')).toMatchObject({ kind: 'intro', value: 'long' });
    expect(suggestFilters('tempo:', opts, NO_FILTERS).every((s) => s.kind === 'tempo')).toBe(true);
    expect(suggestFilters('tempo:', opts, NO_FILTERS).some((s) => s.value === PENDING)).toBe(false);
  });
  it('vibe takes the measured calm / intense songs', () => {
    expect(smartVibesOf(songs[2], tags.get('demo-c'))).toContain('chill');
    expect(smartVibesOf(songs[0], tags.get('demo-a'))).toContain('party');
    expect(smartVibesOf(songs[1], tags.get('demo-b'))).toEqual([]);
  });
  it('lenses group and order, unmeasured last', () => {
    const { items, groups } = orderByLens(songs, tags, 'tempo');
    expect(items.map((t) => t.trackKey)).toEqual(['demo-a', 'demo-b', 'demo-c', 'new']);
    expect(groups.map((g) => [g.group, g.n])).toEqual([['medium', 1], ['fast', 2], [PENDING, 1]]);
  });
});
