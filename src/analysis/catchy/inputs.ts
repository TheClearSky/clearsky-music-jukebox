import type { SongAnalysis } from '../model';
import type { BarFeatures } from '../structure';

/**
 * What the catchy-part scorer looks at: 80 numbers per bar (loudness now and next, change of sound, how much a bar comes
 * back, the section it is in, its place in the song). Names and order are those the trees were trained with (trees.json).
 */
export type BarInputs = Record<string, ArrayLike<number>>;
export type SongFacts = Pick<SongAnalysis, 'durationSec' | 'bpm' | 'sections' | 'drops'> & { barSec: number; start: readonly number[] };

/** Bars compared together when looking for what comes back. */
const RUN = 4;
const at = (x: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, x));

/** Rows of `w` numbers: the mean of rows a..b (cut at the ends; nothing there = 0). */
function meaner(x: ArrayLike<number>, n: number, w: number) {
  const sum = new Float64Array((n + 1) * w);
  for (let i = 0; i < n; i++) for (let c = 0; c < w; c++) sum[(i + 1) * w + c] = sum[i * w + c] + x[i * w + c];
  return (a: number, b: number, c: number) => {
    const p = at(a, 0, n), q = at(b, 0, n);
    return (sum[q * w + c] - sum[p * w + c]) / Math.max(1, q - p);
  };
}
/** The value `q` of the way through the sorted list, between two values when it falls there. */
function between(x: Float64Array, q: number) {
  const s = Float64Array.from(x).sort(), p = q * (s.length - 1), i = Math.floor(p);
  return s[i] + (p - i) * ((s[i + 1] ?? s[i]) - s[i]);
}
function unit(x: Float64Array, n: number, w: number) {
  const out = new Float64Array(n * w);
  for (let i = 0; i < n; i++) {
    let s = 0;
    for (let c = 0; c < w; c++) s += x[i * w + c] ** 2;
    s = Math.sqrt(s) + 1e-9;
    for (let c = 0; c < w; c++) out[i * w + c] = x[i * w + c] / s;
  }
  return out;
}
const mean = (x: ArrayLike<number>) => Array.prototype.reduce.call(x, (s, v) => (s as number) + (v as number), 0) as number / x.length;

export function barInputs(bf: BarFeatures, s: SongFacts): BarInputs {
  const n = s.start.length, F: Record<string, Float64Array> = {}, col = (name: string) => (F[name] = new Float64Array(n));
  // Loudness, bass and highs against the song's own loud level.
  const raw = [bf.energy, bf.bass, bf.high], L = new Float64Array(n * 3);
  raw.forEach((x, c) => {
    const top = between(x, 0.9);
    for (let i = 0; i < n; i++) L[i * 3 + c] = at(x[i] - top, -40, 10);
  });
  const lm = meaner(L, n, 3);
  for (const w of [1, 4, 8]) ['e', 'b', 'h'].forEach((k, c) => {
    const next = col(`${k}_next${w}`), jump = col(`${k}_jump${w}`);
    for (let i = 0; i < n; i++) (next[i] = lm(i, i + w, c)), (jump[i] = i ? next[i] - lm(i - w, i, c) : 0);
  });
  const low = col('b_min4');
  for (let i = 0; i < n; i++) {
    low[i] = Infinity;
    for (let j = Math.max(0, i - 4); j <= i; j++) low[i] = Math.min(low[i], L[j * 3 + 1]);
  }
  // Timbre, each number centred on the song.
  const z = new Float64Array(n * 12);
  for (let c = 0; c < 12; c++) {
    let m = 0, v = 0;
    for (let i = 0; i < n; i++) m += bf.timbre[i * 12 + c] / n;
    for (let i = 0; i < n; i++) v += (bf.timbre[i * 12 + c] - m) ** 2 / n;
    for (let i = 0; i < n; i++) z[i * 12 + c] = (bf.timbre[i * 12 + c] - m) / (Math.sqrt(v) + 1e-6);
  }
  const zm = meaner(z, n, 12);
  const far = (f: (c: number) => number) => {
    let d = 0;
    for (let c = 0; c < 12; c++) d += f(c) ** 2;
    return Math.sqrt(d);
  };
  for (const w of [2, 4, 8]) {
    const nov = col(`timnov${w}`);
    for (let i = 0; i < n; i++) nov[i] = far((c) => zm(i, i + w, c) - zm(i - w, i, c));
  }
  const loudZ = new Float64Array(12), loud: number[] = [];
  for (let i = 0; i < n; i++) if (L[i * 3] > -6) loud.push(i);
  for (const i of loud) for (let c = 0; c < 12; c++) loudZ[c] += z[i * 12 + c] / loud.length;
  const toLoud = col('tim_to_loud');
  for (let i = 0; i < n; i++) toLoud[i] = far((c) => zm(i, i + 4, c) - loudZ[c]);
  // How alike two bars are: harmony (also up to two semitones apart: a key change), timbre, and the two mixed.
  const cu = unit(bf.chroma, n, 48), zu = unit(z, n, 12);
  const C = new Float64Array(n * n), T = new Float64Array(n * n), M = new Float64Array(n * n);
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
    let best = -Infinity, t = 0;
    for (let r = -2; r <= 2; r++) {
      let d = 0;
      for (let q = 0; q < 48; q += 12) for (let c = 0; c < 12; c++) d += cu[i * 48 + q + c] * cu[j * 48 + q + ((c - r + 12) % 12)];
      if (d > best) best = d;
    }
    for (let c = 0; c < 12; c++) t += zu[i * 12 + c] * zu[j * 12 + c];
    (C[i * n + j] = best), (T[i * n + j] = t), (M[i * n + j] = 0.6 * best + 0.4 * t);
  }
  const m = n - RUN + 1;
  for (const [k, X] of [['c', C], ['t', T], ['m', M]] as const) {
    const top1 = col(`${k}_top1`), top3 = col(`${k}_top3`), mass = col(`${k}_mass`), prev = col(`${k}_prevbest`), next = col(`${k}_nextbest`);
    const reploud = k === 'm' ? col('m_reploud') : null, app = k === 'm' ? col('app_hook') : null;
    for (let i = 0; i < n; i++) {
      let a = -1, b = -1, c = -1, sum = 0, lit = 0;
      prev[i] = next[i] = -1;
      for (let j = 0; j < n; j++) {
        let d = -1;
        if (i < m && j < m && Math.abs(i - j) >= RUN) {
          d = 0;
          for (let q = 0; q < RUN; q++) d += X[(i + q) * n + j + q] / RUN;
        }
        if (d > a) (c = b), (b = a), (a = d);
        else if (d > b) (c = b), (b = d);
        else if (d > c) c = d;
        if (d > 0.5) (sum += d - 0.5), (lit += (d - 0.5) * L[j * 3]);
        if (j < i && d > prev[i]) prev[i] = d;
        if (j > i && d > next[i]) next[i] = d;
      }
      (top1[i] = a), (top3[i] = (a + b + c) / 3), (mass[i] = sum / n);
      if (reploud) reploud[i] = lit / (sum + 1e-6);
      if (app) app[i] = sum * Math.max(0.2, 1 + lm(i, i + 4, 0) / 12);
    }
    if (app) {
      const top = Math.max(...app) + 1e-9, onset = col('m_onset');
      for (let i = 0; i < n; i++) (app[i] /= top), (onset[i] = mass[i] - (i >= 4 ? mass[i - 4] : 0));
    }
  }
  // The section a bar is in, and the drops.
  const secs = s.sections, dur = s.durationSec, bar = s.barSec, st = s.start;
  const off = col('sec_off'), begins = col('sec_start'), secLoud = col('sec_loud'), reps = col('sec_reps'), nth = col('sec_nth'), len = col('sec_len');
  const names = ['intro', 'verse', 'chorus', 'bridge', 'build', 'drop', 'outro'] as const;
  for (const l of names) (col(`is_${l}`), col(`st_${l}`));
  for (let i = 0; i < n; i++) {
    let k = 0;
    while (k + 1 < secs.length && secs[k + 1].start <= st[i] + 0.05) k++;
    const x = secs[k], d = st[i] - x.start;
    off[i] = Math.min(16, d / bar);
    begins[i] = d < 0.2 ? 1 : 0;
    F[`is_${x.label}`][i] = 1;
    F[`st_${x.label}`][i] = begins[i];
    secLoud[i] = x.loud;
    reps[i] = secs.filter((y) => y.group === x.group).length;
    nth[i] = secs.slice(0, k).filter((y) => y.group === x.group && y.label === x.label).length;
    len[i] = (x.end - x.start) / bar;
  }
  const drop = col('drop');
  for (const d of s.drops) {
    let b = 0;
    for (let i = 1; i < n; i++) if (Math.abs(st[i] - d.time) < Math.abs(st[b] - d.time)) b = i;
    drop[b] = d.conf;
  }
  // Its place, and the song as a whole.
  const t = col('t'), pos = col('pos'), pos2 = col('pos2'), left = col('left'), mod4 = col('mod4'), lead = Math.round(st[0] / bar);
  for (let i = 0; i < n; i++) (t[i] = st[i]), (pos[i] = st[i] / dur), (pos2[i] = pos[i] ** 2), (left[i] = dur - st[i]), (mod4[i] = (i - lead) % 4 === 0 ? 1 : 0);
  const e = Float64Array.from({ length: n }, (_, i) => L[i * 3]), em = mean(e);
  const whole = { g_dur: dur, g_bpm: s.bpm, g_dyn: Math.sqrt(mean(e.map((v) => (v - em) ** 2))), g_rep: mean(F.m_mass), g_bass: mean(bf.bass) - mean(bf.energy) };
  for (const [k, v] of Object.entries(whole)) col(k).fill(v);
  // The same as a rank inside the song (0 = the least, 1 = the most).
  for (const k of ['e_next4', 'm_mass', 'c_mass', 'timnov4', 'e_jump4', 'm_top3', 'h_next4', 'b_next4']) {
    const x = F[k], r = col(`rk_${k}`);
    Array.from(x.keys()).sort((a, b) => x[a] - x[b] || a - b).forEach((i, q) => (r[i] = q / Math.max(1, n - 1)));
  }
  return F;
}
