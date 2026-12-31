import type { SectionLabel, SongAnalysis } from '@/analysis/model';

/**
 * M9 WP4: pure helpers behind the song-section designs (which section plays at time t, what the smart skip button
 * offers, which moments get a pin, labels and colours). The analyser is untouched; this only reads its result.
 */
export type SectionKind = SectionLabel | 'hook';

/** Display names, as on the #/label page. */
export const SECTION_NAME: Record<SectionKind, string> = { intro: 'Intro', verse: 'Verse', prechorus: 'Pre-chorus', chorus: 'Chorus', instrumental: 'Instrumental', bridge: 'Bridge', build: 'Build', drop: 'Drop', outro: 'Outro', hook: 'Hook' };

/** The night the shells sit on, and the paper text colour (proto.css). */
export const NIGHT = '#07061a';
export const PAPER = '#f4f1e8';

/**
 * `fill`: the section's colour for graphics only (ribbon segments, dots, pins); never under text. Chorus, build,
 * bridge and hook keep the #/label colours; intro, outro and drop are lighter so they read on the dark bar. No green,
 * no cyan (cyan is kept for focus rings).
 * `tile`: a dark tile in the section's hue that carries PAPER text at >= 7:1 (checked in sections.test.ts).
 */
const FILL: Record<SectionKind, string> = {
  intro: '#7d70b0',
  verse: '#9d86d6',
  prechorus: '#e0c398',
  chorus: '#d9a93c',
  instrumental: '#7f9be0',
  bridge: '#c58bb0',
  build: '#e0a070',
  drop: '#e8657f',
  outro: '#6a5fa0',
  hook: '#f4e2a6',
};
export const SECTION_STYLE: Record<SectionKind, { fill: string; tile: string }> = Object.fromEntries(
  (Object.keys(FILL) as SectionKind[]).map((k) => [k, { fill: FILL[k], tile: mixHex(FILL[k], NIGHT, 0.3) }]),
) as Record<SectionKind, { fill: string; tile: string }>;

/** One section as shown: runs of the same label are merged (Verse, Verse -> Verse); `n` counts that label (Chorus 2). */
export type DisplaySection = { i: number; label: SectionLabel; start: number; end: number; n: number; of: number };

export function displaySections(a: Pick<SongAnalysis, 'sections' | 'durationSec'>): DisplaySection[] {
  const out: DisplaySection[] = [];
  for (const s of a.sections) {
    const last = out[out.length - 1];
    if (last && last.label === s.label) last.end = s.end;
    else out.push({ i: out.length, label: s.label, start: s.start, end: s.end, n: 0, of: 0 });
  }
  const count = new Map<SectionLabel, number>();
  for (const s of out) count.set(s.label, (count.get(s.label) ?? 0) + 1);
  const seen = new Map<SectionLabel, number>();
  for (const s of out) {
    s.n = (seen.get(s.label) ?? 0) + 1;
    seen.set(s.label, s.n);
    s.of = count.get(s.label)!;
  }
  if (out.length) out[out.length - 1].end = Math.max(out[out.length - 1].end, a.durationSec);
  return out;
}

/** The section playing at time t (the last one starting at or before t), or null for an empty list. */
export function sectionAt<T extends { start: number }>(secs: readonly T[], t: number): T | null {
  if (!secs.length) return null;
  let lo = 0, hi = secs.length - 1;
  if (t < secs[0].start) return secs[0];
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (secs[mid].start <= t) lo = mid;
    else hi = mid - 1;
  }
  return secs[lo];
}

/** "Chorus 2" when the song has more than one chorus, else "Chorus". */
export const sectionName = (s: Pick<DisplaySection, 'label' | 'n' | 'of'>) => (s.of > 1 ? `${SECTION_NAME[s.label]} ${s.n}` : SECTION_NAME[s.label]);

/** m:ss (h:mm:ss past an hour); negative or NaN reads 0:00. */
export function clock(sec: number): string {
  if (!Number.isFinite(sec) || sec <= 0) return '0:00';
  const s = Math.floor(sec);
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), ss = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}

/** Screen-reader name of a jump target: "Jump to chorus 2, 1:47". */
export const jumpLabel = (name: string, time: number) => `Jump to ${name.toLowerCase()}, ${clock(time)}`;

/** A skip shorter than this is not worth a button (very short sections). */
export const MIN_LEAD = 3;

export type Skip = { kind: 'intro' | 'chorus' | 'drop' | 'outro'; label: string; time: number; target: string };

/**
 * The ONE smart skip for time t: Skip intro (while the opening intro has >= MIN_LEAD left) -> the nearer of the next
 * chorus or drop that is >= MIN_LEAD away ("Skip to chorus" / "Skip to drop") -> Skip outro (to the song's end, so the
 * player moves on as at a normal end) -> nothing.
 */
export function smartSkip(secs: readonly DisplaySection[], t: number, duration: number): Skip | null {
  const cur = sectionAt(secs, t);
  if (!cur) return null;
  if (cur.i === 0 && cur.label === 'intro' && cur.end - t >= MIN_LEAD && cur.end < duration - MIN_LEAD) return { kind: 'intro', label: 'Skip intro', time: cur.end, target: sectionName(secs[1] ?? cur) };
  const next = secs.find((s) => (s.label === 'chorus' || s.label === 'drop') && s.start - t >= MIN_LEAD && s.i > cur.i);
  if (next) return { kind: next.label as 'chorus' | 'drop', label: next.label === 'drop' ? 'Skip to drop' : 'Skip to chorus', time: next.start, target: sectionName(next) };
  if (cur.label === 'outro' && duration - t >= MIN_LEAD) return { kind: 'outro', label: 'Skip outro', time: duration, target: 'next song' };
  return null;
}

/** What comes after the playing section, and in how many seconds ("next: Drop in 0:12"). */
export function nextUp(secs: readonly DisplaySection[], t: number): { sec: DisplaySection; inSec: number } | null {
  const cur = sectionAt(secs, t);
  if (!cur) return null;
  const sec = secs[cur.i + 1];
  return sec ? { sec, inSec: Math.max(0, sec.start - t) } : null;
}

/** 0..1 through the playing section. */
export function progressIn(s: Pick<DisplaySection, 'start' | 'end'>, t: number): number {
  const len = s.end - s.start;
  return len > 0 ? Math.min(1, Math.max(0, (t - s.start) / len)) : 0;
}

export type Highlight = { kind: 'chorus' | 'drop' | 'hook'; time: number; name: string; buildStart: number | null };
const RANK = { drop: 0, chorus: 1, hook: 2 } as const;

/**
 * The key moments for pins: every chorus and drop start, and the hook (when confident). Pins closer than `minGap`
 * seconds keep only the stronger one (drop > chorus > hook), so very short sections never stack pins.
 * A drop's build-up start comes from the analyser's drop list (or the build section right before it).
 */
export function highlights(secs: readonly DisplaySection[], a: Pick<SongAnalysis, 'hook' | 'drops'>, minGap: number): Highlight[] {
  const all: Highlight[] = [];
  for (const s of secs) {
    if (s.label === 'drop') {
      const d = a.drops.find((x) => Math.abs(x.time - s.start) < 1.5);
      const prev = secs[s.i - 1];
      all.push({ kind: 'drop', time: s.start, name: sectionName(s), buildStart: d?.buildStart ?? (prev?.label === 'build' ? prev.start : null) });
    } else if (s.label === 'chorus') all.push({ kind: 'chorus', time: s.start, name: sectionName(s), buildStart: null });
  }
  if (a.hook && a.hook.conf >= 0.5) all.push({ kind: 'hook', time: a.hook.start, name: 'Hook', buildStart: null });
  const kept: Highlight[] = [];
  // A moment in the first second is the song's start: the play button already does that.
  for (const h of all.filter((x) => x.time >= 1).sort((x, y) => RANK[x.kind] - RANK[y.kind] || x.time - y.time)) if (kept.every((k) => Math.abs(k.time - h.time) >= minGap)) kept.push(h);
  return kept.sort((x, y) => x.time - y.time);
}

/** The hook, for its note on the ribbon: only when the app is sure of it, not at the song's very start, and not on top of a
 * drop's own mark. */
export function hookMark(secs: readonly DisplaySection[], a: Pick<SongAnalysis, 'hook'> | null, duration: number): number | null {
  const h = a?.hook;
  if (!h || h.conf < 0.5 || h.start < 1 || h.start >= duration) return null;
  return secs.some((s) => s.label === 'drop' && Math.abs(s.start - h.start) < duration * 0.015) ? null : h.start;
}

/** The countdown to the next drop: shown in the last `window` seconds before it (or from its build-up, if shorter). */
export function dropCountdown(hs: readonly Highlight[], t: number, window = 16): { drop: Highlight; inSec: number } | null {
  const drop = hs.find((h) => h.kind === 'drop' && h.time > t + 0.3);
  if (!drop) return null;
  const from = Math.max(drop.time - window, drop.buildStart ?? -Infinity);
  return t >= from ? { drop, inSec: drop.time - t } : null;
}

/** The quick actions for a big screen: skip intro, the next chorus, the next drop, the hook (each >= MIN_LEAD away). */
export function quickActions(secs: readonly DisplaySection[], a: Pick<SongAnalysis, 'hook'>, t: number): { id: string; label: string; time: number; aria: string }[] {
  const out: { id: string; label: string; time: number; aria: string }[] = [];
  const cur = sectionAt(secs, t);
  if (cur && cur.i === 0 && cur.label === 'intro' && cur.end - t >= MIN_LEAD) out.push({ id: 'intro', label: 'Skip intro', time: cur.end, aria: `Skip intro, to ${clock(cur.end)}` });
  for (const label of ['chorus', 'drop'] as const) {
    const s = secs.find((x) => x.label === label && x.start - t >= MIN_LEAD && (!cur || x.i > cur.i));
    if (s) out.push({ id: label, label: label === 'drop' ? 'Next drop' : 'Next chorus', time: s.start, aria: jumpLabel(sectionName(s), s.start) });
  }
  if (a.hook && a.hook.conf >= 0.5 && Math.abs(a.hook.start - t) >= MIN_LEAD) out.push({ id: 'hook', label: 'Play the hook', time: a.hook.start, aria: jumpLabel('the hook', a.hook.start) });
  return out;
}

// ---------- colour maths (sRGB, as CSS mixes it) ----------
// Function declarations (hoisted): SECTION_STYLE above uses mixHex while the module loads.
function rgb(hex: string): number[] {
  return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
}
function toHex(c: number[]): string {
  return `#${c.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')}`;
}
/** `w` of colour a, the rest b (gamma-encoded sRGB, like color-mix(in srgb, ...)). */
export function mixHex(a: string, b: string, w: number): string {
  const x = rgb(a), y = rgb(b);
  return toHex(x.map((v, i) => v * w + y[i] * (1 - w)));
}
function luminance(hex: string): number {
  const [r, g, b] = rgb(hex).map((v) => {
    const c = v / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
/** WCAG contrast ratio of two #rrggbb colours. */
export function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}
