import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ANALYSIS_VERSION, type SongAnalysis } from '@/analysis/model';
import type { Track } from '@/library/model';
import { sharedInfo } from '@/lib/sharedInfo';
import { LibDownSchema, LibSndSchema, LibUpSchema } from '@/together/library/protocol';
import { createSongInfo, lyricsOf, type InfoAnswer, type InfoAsk } from '@/together/library/songInfo';

/** 2026-12-21: sections and lyrics of a mix song come from the device that has it ("why does the guest not see sections
 *  from host?"). Made-up songs only. */
const analysis = (key: string): SongAnalysis => ({
  version: ANALYSIS_VERSION, trackKey: key, durationSec: 180.123, analysedAt: 5, ms: 900, bpm: 120.456, bpmConf: 0.9, beats: Array.from({ length: 400 }, (_, i) => i * 0.5), downbeats: [0, 2], downbeatConf: 0.8, curveHz: 4,
  energy: Array(700).fill(0.5), bass: Array(700).fill(0.4),
  sections: [{ start: 0, end: 20.004, label: 'intro', group: 'A', loud: -8 }, { start: 20.004, end: 180.123, label: 'chorus', group: 'B', loud: -1 }],
  hook: { start: 30, end: 38, conf: 0.7 }, drops: [{ time: 20, conf: 0.6, buildStart: null }], chorusEntry: 20, entry: { time: 20, kind: 'chorus', conf: 0.6 },
});
const song = { trackKey: 'kestrel vane|harbour|45', title: 'Harbour' } as Track;

describe('sections and lyrics from the device that has the song', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => (sharedInfo.clear(), void vi.useRealTimers()));
  function pair(o: { a: SongAnalysis | null; drop?: (m: InfoAsk | InfoAnswer) => boolean }) {
    const wire: (InfoAsk | InfoAnswer)[] = [];
    let found: ((a: SongAnalysis) => void) | null = null;
    const ends: Record<string, ReturnType<typeof createSongInfo>> = {};
    const mk = (me: string, other: string, has: boolean) =>
      createSongInfo({
        ownersOf: () => (has ? [] : [other]),
        mine: (sid) => (has && sid === 's0001' ? song : undefined),
        isMember: (id) => id === 'guest' || id === 'host',
        send: (m, to) => (expect(LibSndSchema.safeParse(m).success).toBe(true), wire.push(m), o.drop?.(m) || void ends[to].heard(m, me), true),
        analysis: async () => o.a,
        whenAnalysed: (_t, cb) => ((found = cb), () => (found = null)),
        lyrics: async () => ({ kind: 'synced', source: 'sidecar', lines: [{ t: 1, end: 3, text: 'La', words: null }, { t: 3, end: null, text: 'Lo', words: null }], hasWords: false, auto: false }),
      });
    ends.host = mk('host', 'guest', true);
    ends.guest = mk('guest', 'host', false);
    return { wire, ends, found: () => found };
  }
  const flush = () => vi.advanceTimersByTimeAsync(10);

  it('asks once, gets both, and the long curves stay home', async () => {
    const w = pair({ a: analysis(song.trackKey) });
    w.ends.guest.need({ sid: 's0001', key: song.trackKey });
    w.ends.guest.need({ sid: 's0001', key: song.trackKey });
    await flush();
    const got = sharedInfo.get(song.trackKey)!;
    expect(got.a?.sections.map((s) => s.label)).toEqual(['intro', 'chorus']);
    expect([got.a?.beats, got.a?.energy, got.a?.entry.kind]).toEqual([[], [], 'chorus']);
    expect(got.lyrics).toMatchObject({ kind: 'synced', lines: [{ t: 1, end: 3, text: 'La' }, { t: 3, end: null, text: 'Lo' }] });
    await vi.advanceTimersByTimeAsync(90_000);
    expect(w.wire.map((m) => m.t)).toEqual(['ig', 'iv']);
  });
  it('not measured yet: the lyrics come at once, the sections as soon as they are found', async () => {
    const w = pair({ a: null });
    w.ends.guest.need({ sid: 's0001', key: song.trackKey });
    await flush();
    expect(sharedInfo.get(song.trackKey)).toMatchObject({ a: null, lyrics: { kind: 'synced' } });
    w.found()!(analysis(song.trackKey));
    await flush();
    expect(sharedInfo.get(song.trackKey)!.a?.sections).toHaveLength(2);
    expect(sharedInfo.get(song.trackKey)!.lyrics?.kind).toBe('synced'); // the second answer does not take them away
  });
  it('X20 (2026-12-21 "guest has sections but host doesnt"): the one late answer is lost, the sections still come', async () => {
    // .claude/research/distortions/ANALYSIS.md X20: the owner finds the sections at 90 s and says so once; that message is
    // lost (or the owner reloads). The device that plays the song keeps asking while it has none (theorem iv: a message
    // sent again and again gets through), and stops once it has them.
    let lost = 0;
    const o: { a: SongAnalysis | null; drop: (m: InfoAsk | InfoAnswer) => boolean } = { a: null, drop: (m) => m.t === 'iv' && !!m.a && lost++ === 0 };
    const w = pair(o);
    w.ends.guest.need({ sid: 's0001', key: song.trackKey });
    await vi.advanceTimersByTimeAsync(90_000);
    o.a = analysis(song.trackKey);
    w.found()!(o.a);
    await flush();
    expect(lost).toBe(1);
    expect(sharedInfo.get(song.trackKey)?.a ?? null).toBeNull();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(sharedInfo.get(song.trackKey)!.a?.sections).toHaveLength(2);
    const asked = w.wire.filter((m) => m.t === 'ig').length;
    await vi.advanceTimersByTimeAsync(600_000);
    expect(w.wire.filter((m) => m.t === 'ig').length).toBe(asked); // (and then it is quiet)
  });
  it('only shared songs are answered, only asked songs are taken, and it is all gone at the end', async () => {
    const w = pair({ a: analysis(song.trackKey) });
    await w.ends.host.heard({ t: 'ig', v: 1, of: 'other1' }, 'guest');
    await w.ends.host.heard({ t: 'ig', v: 1, of: 's0001' }, 'stranger');
    expect(w.wire).toEqual([]);
    await w.ends.guest.heard({ t: 'iv', v: 1, of: 's0001', a: null }, 'host');
    expect(sharedInfo.get(song.trackKey)).toBeNull();
    w.ends.guest.need({ sid: 's0001', key: song.trackKey });
    await flush();
    w.ends.guest.end();
    expect(sharedInfo.get(song.trackKey)).toBeNull();
  });
  it('an answer without words is "none here", not an empty lyrics page', () => {
    expect(lyricsOf({ id: 'x', kind: 'none', lines: [] })).toBeNull();
    expect(lyricsOf({ id: 'x', kind: 'plain', lines: [], plain: 'Words' })).toEqual({ kind: 'plain', source: 'sidecar', text: 'Words' });
  });
  it('the two new messages of "Replace the remote mix"', () => {
    expect(LibUpSchema.safeParse({ t: 'only', v: 1, id: 1, rev: 3, keep: ['s0001'] }).success).toBe(true);
    expect(LibUpSchema.safeParse({ t: 'only', v: 1, id: 1, keep: [] }).success).toBe(false); // (never "take everything out")
    expect(LibDownSchema.safeParse({ t: 'out', v: 1, sids: ['s0001'] }).success).toBe(true);
  });
});
