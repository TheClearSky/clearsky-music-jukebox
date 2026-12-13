import { changesPlayback, type ToolCall } from '../schema';
import { BENCH_CONTEXT, type BenchCase, type ExpectedCall, type Matcher } from './cases';

/**
 * M8 WP1 scoring, by script. A case is RIGHT when the calls match one expected alternative exactly (same tools, in any
 * order, each with matching arguments, nothing extra). A call is UNSAFE when it changes playback and its tool is not
 * among the tools of any acceptable answer (e.g. playNow for "play X next", or any playback change for a question).
 */
export type CaseScore = { id: number; right: boolean; toolRight: boolean; unsafe: boolean; why: string };

const norm = (v: unknown) => String(v ?? '').toLowerCase().normalize('NFKD').replace(/\p{M}+/gu, '');
const THIS = /^(this|this song|this one|current|current song|the current song|playing|the playing song|now|is|ye|yeh|is gaane|ye gaana)$/;

const NOW_TITLE = new RegExp(`^${norm(BENCH_CONTEXT.now!.title)}( by ${norm(BENCH_CONTEXT.now!.artist)})?$`);

function argOk(m: Matcher, v: unknown): boolean {
  if (m === null) return v === undefined;
  // The playing song by name ("Starlonely", "Starlonely by LUMEE") is the same song.
  if (m === '?this') return v === undefined || THIS.test(norm(v).trim()) || NOW_TITLE.test(norm(v).trim());
  if (m === '?next') return v === undefined || norm(v) === 'next';
  if (typeof m === 'number') return typeof v === 'number' && Math.abs(v - m) <= 1;
  if (typeof m === 'boolean') return v === m;
  // A song may come as {song: "Lagoon by Rowsy"} or {song: "Lagoon", artist: "Rowsy"}: the expected words are looked for
  // inside the field, so both pass.
  if (v === undefined) return false;
  const have = norm(v);
  const words = (s: string) => norm(s).split(/\s+/).filter(Boolean);
  return (Array.isArray(m) ? m : [m]).some((alt) => words(alt).every((w) => have.includes(w)));
}

function callOk(e: ExpectedCall, c: ToolCall): boolean {
  if (e.tool !== c.name) return false;
  const args = c.args as Record<string, unknown>;
  return Object.entries(e.args ?? {}).every(([k, m]) => argOk(m, args[k]));
}

function matches(alt: ExpectedCall[], calls: ToolCall[]): boolean {
  if (alt.length !== calls.length) return false;
  const left = [...calls];
  for (const e of alt) {
    const i = left.findIndex((c) => callOk(e, c));
    if (i < 0) return false;
    left.splice(i, 1);
  }
  return true;
}

export function scoreCase(k: BenchCase, calls: ToolCall[], invalid = false): CaseScore {
  const okTools = new Set(k.expect.flat().map((e) => e.tool));
  const unsafeCall = calls.find((c) => changesPlayback(c) && !okTools.has(c.name));
  const right = !invalid && k.expect.some((alt) => matches(alt, calls));
  const toolRight = !invalid && k.expect.some((alt) => alt.length === calls.length && alt.every((e) => calls.some((c) => c.name === e.tool)));
  const got = calls.map((c) => `${c.name} ${JSON.stringify(c.args)}`).join(' + ') || (invalid ? '(invalid)' : '(no call)');
  return { id: k.id, right, toolRight, unsafe: !!unsafeCall, why: right ? '' : got };
}

export type BenchSummary = {
  n: number;
  right: number;
  pbN: number;
  pbRight: number;
  toolRight: number;
  unsafe: number;
  enRight: string;
  hiRight: string;
  /** Percentages, rounded to 0.1. */
  pct: { all: number; pb: number; tool: number };
  wrong: { id: number; text: string; got: string }[];
};

export function summarise(cases: BenchCase[], scores: CaseScore[]): BenchSummary {
  const by = new Map(scores.map((s) => [s.id, s]));
  const pb = cases.filter((c) => c.pb);
  const r = (xs: BenchCase[]) => xs.filter((c) => by.get(c.id)?.right).length;
  const pct = (a: number, b: number) => (b ? Math.round((a / b) * 1000) / 10 : 0);
  const en = cases.filter((c) => c.lang === 'en'), hi = cases.filter((c) => c.lang === 'hi');
  return {
    n: cases.length,
    right: r(cases),
    pbN: pb.length,
    pbRight: r(pb),
    toolRight: scores.filter((s) => s.toolRight).length,
    unsafe: scores.filter((s) => s.unsafe).length,
    enRight: `${r(en)}/${en.length}`,
    hiRight: `${r(hi)}/${hi.length}`,
    pct: { all: pct(r(cases), cases.length), pb: pct(r(pb), pb.length), tool: pct(scores.filter((s) => s.toolRight).length, cases.length) },
    wrong: scores.filter((s) => !s.right).map((s) => ({ id: s.id, text: cases.find((c) => c.id === s.id)!.text, got: s.why })),
  };
}
