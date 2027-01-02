import { afterEach, describe, expect, it, vi } from 'vitest';
import { analyse, initialAnalyser, silentFeatures } from '@/stage/audioBands';
import { QUIET_STAGE, songLevel, TO_LUFS } from '@/stage/songLevel';
import { stageLook } from '@/stage/scenes/shared';
import { makeFft } from '@/analysis/fft';
import { N, rng, songFrames, SR, type Genre } from './synthSongs';

/** M22: the record stage moves on quiet songs as on loud ones (lift -> analysis -> the deck, stars and dust). */
const FPS = 60;
vi.setConfig({ testTimeout: 60_000 }); // (minutes of music at 60 frames a second)
type Part = { s: number; song: Genre | 'hiss' | 'silence' | 'tape' | 'rain'; /** dB added to the made song; tape and rain: dB under full scale. */ db?: number };
/** Real noise through the analyser's own window, so neighbouring bins and frames hang together as in the app.
 *  tape = white, rain = low-heavy (falling from ~230 Hz on). */
function noiseFrames(kind: 'tape' | 'rain', db: number) {
  const r = rng(11), size = 2 * N, fft = makeFft(size), a = new Float32Array(SR * 6);
  let low = 0, sum = 0;
  for (let i = 0; i < a.length; i++) {
    const x = r() * 2 - 1;
    low = 0.97 * low + 0.06 * x;
    sum += (a[i] = kind === 'tape' ? x : low) ** 2;
  }
  const g = 10 ** (db / 20) / Math.sqrt(sum / a.length), fr = new Float32Array(size), pw = new Float32Array(N + 1), out = new Float32Array(N);
  return (t: number) => {
    const from = Math.floor((t * SR) / 1000) % (a.length - size);
    for (let i = 0; i < size; i++) fr[i] = a[from + i] * g * (0.42 - 0.5 * Math.cos((2 * Math.PI * i) / size) + 0.08 * Math.cos((4 * Math.PI * i) / size));
    fft.power(fr, pw);
    for (let i = 0; i < N; i++) out[i] = 10 * Math.log10(pw[i] / (size * size) + 1e-30);
    return { mid: out, side: null };
  };
}
type Seen = { dip: number; travel: number; hits: number; steps: number; hats: number; accents: number[]; pace: number };
/** Plays parts one after another through the stage's own chain; one result per part (its first 3 s left out). */
function watch(parts: Part[], lufs: number | null, o: { reduced?: boolean; lively?: boolean } = {}): Seen[] {
  const look = stageLook('j', !!o.reduced, { accent: 0x6fe3ff, accent2: 0xf4e2a6, deep: 0x1a1450 }, { tier: 'low' });
  const level = songLevel(), lively = o.lively ?? true;
  let st = initialAnalyser(), now = 1000;
  const mid = new Float32Array(N), side = new Float32Array(N), r = rng(7);
  const out = parts.map((p) => {
    const made = p.song === 'tape' || p.song === 'rain', db = made ? 0 : (p.db ?? 0);
    const frame = p.song === 'hiss' || p.song === 'silence' ? null : p.song === 'tape' || p.song === 'rain' ? noiseFrames(p.song, p.db!) : songFrames(p.song);
    const seen: Seen = { dip: 0, travel: 0, hits: 0, steps: 0, hats: 0, accents: [], pace: 0 };
    let lo = 9, hi = 0, was = look.rx.kick, n = 0;
    for (let k = 0; k < p.s * FPS; k++, now += 1000 / FPS) {
      const f = frame?.((k * 1000) / FPS);
      for (let i = 0; i < N; i++) {
        mid[i] = f ? f.mid[i] + db : p.song === 'hiss' ? db + 10 * Math.log10(-Math.log(1 - r() * 0.999999) + 1e-9) : -Infinity;
        side[i] = f?.side ? f.side[i] + db : -Infinity;
      }
      const lift = lively ? level.frame(st.rawDb, 1000 / FPS, lufs, st.heard.noise) : {};
      const a = analyse(st, mid, SR, now, 1000 / FPS, { side: f?.side ? side : null, ...lift });
      st = a.state;
      look.update(1 / FPS, a.f);
      if (a.f.accent) seen.accents.push(now);
      const kick = look.rx.kick * look.react!.tilt; // degrees the deck dips
      if (k >= 3 * FPS) {
        n++;
        lo = Math.min(lo, kick);
        hi = Math.max(hi, kick);
        seen.travel += Math.abs(kick - was);
        seen.pace += a.f.drive.pace;
        if (a.f.drive.hit.low || a.f.drive.hit.mid || a.f.drive.hit.high) seen.hits++;
        if (look.rx.stepNow > 0) seen.steps++;
        seen.hats = Math.max(seen.hats, look.rx.hats);
      }
      was = kick;
    }
    seen.dip = hi - lo;
    seen.travel /= n / FPS;
    seen.pace /= n;
    return seen;
  });
  look.dispose();
  return out;
}
/** The made song's own loudness as the lift hears it (LUFS, loud parts less 3), so a test can name a real level. */
function lufsOf(song: Genre): number {
  const frame = songFrames(song);
  let st = initialAnalyser(), sum = 0;
  for (let k = 0; k < 240; k++) {
    const f = frame((k * 1000) / FPS);
    st = analyse(st, f.mid, SR, 1000 + (k * 1000) / FPS, 1000 / FPS).state;
    if (k >= 60) sum += 10 ** (st.rawDb / 10);
  }
  return 10 * Math.log10(sum / 180) + TO_LUFS;
}
/** The song turned to `lufs`. */
const at = (song: Genre, lufs: number, s = 20): Part => ({ s, song, db: lufs - lufsOf(song) });

afterEach(() => void (QUIET_STAGE.breath = 0.4));

describe('quiet songs on the stage', () => {
  it('the same beat at -35 and at -9 moves the same within 25 %', () => {
    for (const song of ['midKick', 'bandSinger'] as const) {
      const [loud] = watch([at(song, -9)], -9), [quiet] = watch([at(song, -35)], -35);
      expect(loud.travel).toBeGreaterThan(0.3);
      for (const k of ['travel', 'dip', 'hits', 'steps', 'pace'] as const) {
        if (loud[k] === 0) continue;
        expect(quiet[k] / loud[k], `${song} ${k}`).toBeGreaterThan(0.75);
        expect(quiet[k] / loud[k], `${song} ${k}`).toBeLessThan(1.25);
      }
      const [old] = watch([at(song, -35)], -35, { lively: false });
      expect(old.pace / loud.pace, 'without the lift it is far slower').toBeLessThan(0.75);
    }
  });
  it('a loud song is analysed exactly as without the lift', () => {
    const run = (opts: object) => {
      const frame = songFrames('bandSinger');
      let st = initialAnalyser(), all = '';
      for (let k = 0; k < 300; k++) {
        const f = frame((k * 1000) / FPS), r = analyse(st, f.mid, SR, 1000 + (k * 1000) / FPS, 1000 / FPS, { side: f.side, ...opts });
        st = r.state;
        all += JSON.stringify(r.f);
      }
      return all;
    };
    expect(run({ boostDb: 0, quiet: 0, lively: 0 })).toBe(run({}));
    expect(run({ boostDb: 6 })).not.toBe(run({}));
  });
  it('hiss after music: no hits, no accents', () => {
    const [, hiss] = watch([at('midKick', -35), { s: 15, song: 'hiss', db: -116 }], -35);
    expect(hiss.hits).toBe(0);
    expect(hiss.accents.length).toBe(0);
    expect(hiss.dip).toBeLessThan(0.1);
  });
  it('steady noise alone stands still, however loud the song is said to be', () => {
    for (const song of ['tape', 'rain'] as const)
      for (const db of [-50, -57])
        for (const lufs of [-35, null]) {
          const [, n] = watch([{ s: 2, song, db }, { s: 20, song, db }], lufs), name = `${song} ${db} ${lufs}`;
          expect(n.hits, name).toBeLessThanOrEqual(1);
          expect(n.accents.length, name).toBe(0);
          expect(n.travel, name).toBeLessThan(0.05);
        }
  });
  it('noise after a quiet song: still within seconds; the song after it moves at once', () => {
    const [before, , n, after] = watch([at('midKick', -35), { s: 3, song: 'tape', db: -50 }, { s: 12, song: 'tape', db: -50 }, at('midKick', -35)], -35);
    expect(n.hits).toBe(0);
    expect(n.dip).toBeLessThan(0.1);
    expect(after.travel / before.travel).toBeGreaterThan(0.8);
  });
  it('a loud song moves as it always did: no bigger dips, no stars without hats, no breath', () => {
    for (const song of ['bassGuitar', 'padOnly', 'midKick'] as const) {
      const now = watch([at(song, -9)], -9), old = watch([at(song, -9)], -9, { lively: false });
      expect(now, song).toEqual(old);
    }
  });
  it('the help itself: none at 0, half at half', () => {
    // the same small kicks and strikes, no hats: how far the deck dips and the stars grow after 30 s (the measure of the strongest dip fades slowly)
    const look = (lively: number) => {
      const l = stageLook('j', false, { accent: 0x6fe3ff, accent2: 0xf4e2a6, deep: 0x1a1450 }, { tier: 'low' });
      let dip = 0, stars = 0;
      for (let k = 0; k < 36 * FPS; k++) {
        const f = silentFeatures(), hit = k % 30 === 0 ? 0.35 : 0;
        f.drive.lively = lively;
        f.drive.hit = { low: hit, mid: hit, high: 0 };
        l.update(1 / FPS, f);
        if (k > 30 * FPS) (dip = Math.max(dip, l.rx.kick)), (stars = Math.max(stars, l.rx.hats));
      }
      l.dispose();
      return { dip, stars };
    };
    const [none, half, full] = [0, 0.5, 1].map(look);
    expect(none.dip).toBeGreaterThan(0.1);
    expect(none.dip).toBeLessThanOrEqual(0.35);
    expect(none.stars).toBe(0);
    expect(full.dip / none.dip).toBeCloseTo(1.5, 1);
    expect(half.dip / none.dip).toBeCloseTo(1.25, 1);
    expect(half.stars).toBeGreaterThan(0.02);
    expect(full.stars).toBeGreaterThan(half.stars * 1.5);
  });
  it('silence: the deck stands', () => {
    const [, still] = watch([at('padOnly', -30), { s: 15, song: 'silence' }], -30);
    expect(still.hits).toBe(0);
    expect(still.dip).toBeLessThan(0.02);
  });
  it('a held chord: no hits, but the deck breathes 0.2 degrees or more', () => {
    const [pad] = watch([at('padOnly', -30, 25)], -30);
    expect(pad.hits).toBe(0);
    expect(pad.dip).toBeGreaterThanOrEqual(0.2);
    expect(pad.travel).toBeLessThan(0.4); // slow
    QUIET_STAGE.breath = 0;
    expect(watch([at('padOnly', -30, 25)], -30)[0].dip).toBe(0);
  });
  it('a quiet passage moves less than the loud one', () => {
    const [loud, quiet] = watch([at('midKick', -12), at('midKick', -32)], -12);
    expect(quiet.hits).toBeGreaterThan(0);
    expect(quiet.dip).toBeLessThan(loud.dip * 0.95);
    expect(quiet.travel).toBeLessThan(loud.travel * 0.95);
    expect(quiet.dip).toBeGreaterThan(0.15); // (but it never stands)
  });
  it('without hats the strikes size the stars', () => {
    const [s] = watch([at('guitarStrum', -25)], -25);
    expect(s.hats).toBeGreaterThan(0.1);
  });
  it('accents stay 1 s apart', () => {
    const [s] = watch([at('bandSinger', -35, 40)], -35);
    expect(s.accents.length).toBeGreaterThan(2);
    for (let i = 1; i < s.accents.length; i++) expect(s.accents[i] - s.accents[i - 1]).toBeGreaterThanOrEqual(999);
  });
  it('reduced motion: nothing', () => {
    for (const p of watch([at('midKick', -35, 8), at('padOnly', -30, 12)], -35, { reduced: true })) {
      expect(p.dip + p.travel + p.steps + p.hats).toBe(0);
    }
  });
});
