import { ANALYSIS_VERSION, type SectionLabel, type SongAnalysis } from '@/analysis/model';
import type { Track } from '@/library/model';
import type { ResolvedLyrics } from '@/lyrics/sources';
import { sharedInfo } from '@/lib/sharedInfo';
import { shareLyrics } from '../model';
import type { LyricsMessage } from '../protocol';
import type { LibSnd, OldLabel } from './protocol';

/**
 * Sections and lyrics of the song that plays, for devices without that song: asked from a device that shares it (like its
 * picture, covers.ts). The owner answers with what it has now, and again once its sections are found. Only songs shared
 * into the session are answered. Pure apart from timers.
 */
export type InfoAsk = Extract<LibSnd, { t: 'ig' }>;
export type InfoAnswer = Extract<LibSnd, { t: 'iv' }>;
export type SongInfoDeps = {
  ownersOf: (sid: string) => string[];
  /** The song this device shares under `sid`. */
  mine: (sid: string) => Track | undefined;
  isMember: (id: string) => boolean;
  send: (m: InfoAsk | InfoAnswer, to: string) => boolean;
  analysis: (t: Track) => Promise<SongAnalysis | null>;
  /** Its sections once they are found (it starts looking). Returns "never mind". */
  whenAnalysed: (t: Track, cb: (a: SongAnalysis) => void, /** Look for them also when this device's own settings do not. */ must?: boolean) => () => void;
  lyrics: (t: Track) => Promise<ResolvedLyrics | null>;
};
// Then every 30 s while the song plays here without its sections: the owner's one "found them" can be lost, or the owner
// can reload (ANALYSIS.md X20, 2026-12-21 "guest has sections but host doesnt"). Repeats are harmless (sharedInfo merges).
const RETRY_MS = [5000, 15_000, 40_000];
const KEEP_ASKING_MS = 30_000;
/** Catchy mode: a song's part is asked for again after this long. */
const FETCH_MS = 12_000;
/** Songs a member waits for at most. */
const LATER_MAX = 5;
const r2 = (x: number) => Math.round(x * 100) / 100;
/** What an older version is told for a name it does not know (it would refuse the whole answer). */
const OLD_NAME: Partial<Record<SectionLabel, OldLabel>> = { prechorus: 'build', instrumental: 'bridge' };
const named = (l: SectionLabel) => (OLD_NAME[l] ? { label: OLD_NAME[l], as: l } : { label: l as OldLabel });
/** The analysis without its long curves and beats: what the sections, pins and skips need. */
export const slimAnalysis = (a: SongAnalysis): NonNullable<InfoAnswer['a']> => ({
  dur: r2(a.durationSec),
  bpm: r2(a.bpm),
  sections: a.sections.slice(0, 64).map((s) => ({ start: r2(s.start), end: r2(s.end), ...named(s.label), group: s.group.slice(0, 4), loud: r2(s.loud) })),
  hook: a.hook && { start: r2(a.hook.start), end: r2(a.hook.end), conf: r2(a.hook.conf) },
  drops: a.drops.slice(0, 16).map((d) => ({ time: r2(d.time), conf: r2(d.conf), buildStart: d.buildStart === null ? null : r2(d.buildStart) })),
  chorus: a.chorusEntry === null ? null : r2(a.chorusEntry),
  entry: { time: r2(a.entry.time), kind: a.entry.kind === 'hook' ? 'chorus' : a.entry.kind, conf: r2(a.entry.conf) },
  ...(a.catchy === undefined ? {} : { cat: a.catchy && { at: r2(a.catchy.all[0]), end: a.catchy.ends?.all == null ? null : r2(a.catchy.ends.all), ...(a.catchy.first ? { f: a.catchy.first.map(r2) as [number, number] } : {}) }, bars: a.downbeats.slice(0, 250).map(r2) }),
});
const fullAnalysis = (key: string, a: NonNullable<InfoAnswer['a']>): SongAnalysis => ({
  version: ANALYSIS_VERSION, trackKey: key, durationSec: a.dur, analysedAt: 0, ms: 0, bpm: a.bpm, bpmConf: 0, beats: [], downbeats: a.bars ?? [], downbeatConf: 0, curveHz: 1, energy: [], bass: [],
  sections: a.sections.map(({ as, ...s }) => ({ ...s, label: as ?? s.label })), hook: a.hook, drops: a.drops, chorusEntry: a.chorus, entry: a.entry,
  ...(a.cat === undefined ? {} : { catchy: a.cat && { all: [a.cat.at], ends: { all: a.cat.end }, ...(a.cat.f ? { first: a.cat.f } : {}) } }),
});

/** What another device sent, as the Lyrics view shows it. Null: it has none. */
export function lyricsOf(m: LyricsMessage): ResolvedLyrics | null {
  const source = m.auto ? 'whisper' : 'sidecar';
  if (m.kind === 'synced' && m.lines.length) return { kind: 'synced', source, lines: m.lines.map((l, i) => ({ t: l.t, end: m.lines[i + 1]?.t ?? null, text: l.text, words: null })), hasWords: false, auto: !!m.auto };
  if (m.kind === 'plain' && m.plain) return { kind: 'plain', source, text: m.plain };
  return m.kind === 'instrumental' ? { kind: 'instrumental', source } : null;
}

export function createSongInfo(d: SongInfoDeps) {
  let ended = false;
  let want: { sid: string; key: string; tries: number; timer: ReturnType<typeof setTimeout> | null } | null = null;
  const later = new Map<string, () => void>();
  /** Songs whose catchy part is wanted before their turn. */
  const wanted = new Map<string, { key: string; at: number; n: number }>();
  const stop = () => (want?.timer && clearTimeout(want.timer), (want = null));
  function ask() {
    const w = want;
    if (!w || ended) return;
    const from = d.ownersOf(w.sid);
    if (from.length) d.send({ t: 'ig', v: 1, of: w.sid }, from[w.tries % from.length]);
    const ms = RETRY_MS[w.tries++] ?? KEEP_ASKING_MS;
    w.timer = setTimeout(() => want === w && (sharedInfo.get(w.key)?.a ? stop() : ask()), ms);
  }
  const answer = (of: string, to: string, t: Track, a: SongAnalysis | null, ly: ResolvedLyrics | null | undefined) =>
    void d.send({ t: 'iv', v: 1, of, a: a && slimAnalysis(a), ...(ly === undefined ? {} : { ly: shareLyrics(t.trackKey, ly ?? { kind: 'none' }, 14_000) }) }, to);
  return {
    /** This song plays here now and this library does not have it (null: nothing to ask for). */
    need(song: { sid: string; key: string } | null) {
      if (want?.sid === song?.sid) return;
      stop();
      if (!song || ended || sharedInfo.get(song.key)?.a) return;
      want = { ...song, tries: 0, timer: null };
      ask();
    },
    /** Catchy mode: where this song's catchy part is (sharedInfo has it once it came). Safe to call often. */
    fetch(song: { sid: string; key: string }) {
      const w = wanted.get(song.sid);
      if (ended || sharedInfo.get(song.key)?.a?.catchy !== undefined || (w && Date.now() - w.at < FETCH_MS)) return;
      const from = d.ownersOf(song.sid);
      if (!from.length) return;
      const n = (w?.n ?? -1) + 1;
      wanted.delete(song.sid);
      wanted.set(song.sid, { key: song.key, at: Date.now(), n });
      if (wanted.size > 30) wanted.delete(wanted.keys().next().value!);
      d.send({ t: 'ig', v: 1, of: song.sid, c: true }, from[n % from.length]);
    },
    async heard(m: InfoAsk | InfoAnswer, from: string) {
      if (ended) return;
      if (m.t === 'iv') {
        const key = want?.sid === m.of ? want.key : wanted.get(m.of)?.key;
        if (!key || !d.ownersOf(m.of).includes(from)) return;
        sharedInfo.put(key, { ...(m.a ? { a: fullAnalysis(key, m.a) } : {}), ...(m.ly ? { lyrics: lyricsOf(m.ly) } : {}) });
        return;
      }
      const t = d.mine(m.of);
      if (!t || !d.isMember(from)) return;
      const [a, ly] = await Promise.all([d.analysis(t).catch(() => null), d.lyrics(t).catch(() => null)]);
      if (ended) return;
      answer(m.of, from, t, a, ly);
      const k = `${from}|${m.of}`;
      later.get(k)?.();
      later.delete(k);
      if (a && !(m.c && a.catchy === undefined)) return;
      // (the songs that member asked for last)
      const its = [...later.keys()].filter((x) => x.startsWith(`${from}|`));
      if (its.length >= LATER_MAX) (later.get(its[0])!(), later.delete(its[0]));
      later.set(k, d.whenAnalysed(t, (found) => (later.delete(k), !ended && answer(m.of, from, t, found, undefined)), m.c));
    },
    end() {
      ended = true;
      stop();
      later.forEach((off) => off());
      later.clear();
      wanted.clear();
      sharedInfo.clear();
    },
  };
}
