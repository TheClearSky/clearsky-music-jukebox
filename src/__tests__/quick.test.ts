import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { analysePcm } from '@/analysis/analyse';
import { frameFeatures } from '@/analysis/features';
import { makeFft } from '@/analysis/fft';
import { bands } from '@/analysis/parts/bands';
import { earsOf } from '@/analysis/parts/ears';
import { BANDS, hear } from '@/analysis/parts/hearing';
import { runPassageNets } from '@/analysis/parts/passageNet';
import { ask, loadQuick, makeQuick, setQuick } from '@/analysis/quick/quick';

// (the folder of this test, so that it finds the program wherever the two lie)
const near = (f: string) => readFileSync(new URL(f, import.meta.url)), model = () => { const b = near('../analysis/parts/parts.bin'); return b.buffer.slice(b.byteOffset, b.byteOffset + b.length) as ArrayBuffer; };
const program = makeQuick(near('../analysis/quick/quick.wasm')), withIt = <T>(on: boolean, f: () => T) => (setQuick(on ? program : null), f());
const SR = 22050;
/** Something like music: four parts that come and go, a beat, hiss. */
function sound(sec: number): Float32Array {
  let seed = 9;
  const noise = () => (seed = (seed * 16807) % 2147483647) / 1073741823.5 - 1, x = new Float32Array(Math.floor(sec * SR));
  for (let i = 0; i < x.length; i++) {
    const t = i / SR, part = Math.floor(t / 16) % 4, b = t % 0.5, n = [220, 262, 330, 196][Math.floor(t / 2) % 4];
    x[i] = 0.5 * Math.sin(2 * Math.PI * 55 * b) * Math.exp(-b * 14) * +(part > 0) + 0.12 * (Math.sin(2 * Math.PI * n * t) + Math.sin(2 * Math.PI * n * 1.5 * t)) * (1 + part) * 0.5 + 0.05 * noise() * Math.exp(-((t + 0.25) % 0.5) * 20);
  }
  return x;
}
const most = (a: ArrayLike<number>, b: ArrayLike<number>) => { expect(a.length).toBe(b.length); let m = 0; for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) m = Math.max(m, Math.abs(a[i] - b[i]) || 0); return m; };
afterEach(() => { setQuick(null); vi.unstubAllGlobals(); });

describe('the quick program says what the JavaScript says', () => {
  it('what is measured per moment: the same to the last bit', () => {
    for (const x of [sound(7.3), sound(0.2), sound(0.05), new Float32Array(0), new Float32Array(9000)]) {
      const a = withIt(false, () => frameFeatures(x)), b = withIt(true, () => frameFeatures(x));
      for (const k of ['onset', 'lowOnset', 'energy', 'bass', 'high', 'chroma', 'mfcc'] as const) expect(most(a[k], b[k]), k).toBe(0);
      expect(b.n).toBe(a.n);
    }
  });
  it('the 80 bands: never more than one step of 255 apart, and nearly always the same', () => {
    for (const x of [sound(9.1), sound(0.05), sound(0.07)]) {
      const a = withIt(false, () => bands(x)), b = withIt(true, () => bands(x));
      expect(most(a, b)).toBeLessThanOrEqual(1);
      expect(a.filter((v, i) => v !== b[i]).length).toBeLessThanOrEqual(a.length / 1000);
    }
  });
  it('a song of more than ten minutes is heard to its end; a program that hears only a part is not believed', () => {
    // (609 s: from there on samples times 320 do not fit into 32 bits)
    const x = new Float32Array(613 * SR);
    for (let i = 0; i < x.length; i++) x[i] = 0.3 * Math.sin(i * (0.05 + (i >> 16) * 0.002));
    const a = withIt(false, () => bands(x)), b = withIt(true, () => program.bands(x));
    expect(most(a, b)).toBeLessThanOrEqual(1);
    const real = WebAssembly.Instance;
    vi.stubGlobal('WebAssembly', { ...WebAssembly, Module: WebAssembly.Module, Instance: class { exports: object; constructor(m: WebAssembly.Module) { const e = new real(m).exports as Record<string, () => number>; this.exports = { ...e, bands_size: () => e.bands_size() - 80 }; } } });
    setQuick(makeQuick(near('../analysis/quick/quick.wasm')));
    expect(ask((q) => q.bands(x.subarray(0, SR)))).toBeNull();
  }, 60_000);
  it('the net that listens, over more than one slice', () => {
    program.model(model());
    const ears = earsOf(model()), mel = Uint8Array.from({ length: 2130 * BANDS }, (_, i) => 128 + 60 * Math.sin(i / 700) * Math.cos(i * 0.37)), a = withIt(false, () => hear(ears.net, mel, ears.times)), b = withIt(true, () => hear(ears.net, mel, ears.times));
    expect(Math.max(...a)).toBeGreaterThan(0.5);
    expect(most(a, b)).toBeLessThan(2e-3);
    expect(withIt(true, () => hear(ears.net, mel.subarray(0, 5 * BANDS), ears.times))).toHaveLength(0);
  });
  it('the nets that look at the whole song, short and very long', () => {
    program.model(model());
    const ears = earsOf(model());
    for (const n of [3, 90, 470]) {
      const start = Array.from({ length: n }, (_, i) => i * 1.9), x = Float32Array.from({ length: n * 303 }, (_, i) => Math.sin(i * 0.7)), M = new Float32Array(n * n * 7);
      for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) for (let c = 0; c < 7; c++) M[(i * n + j) * 7 + c] = Math.cos((i - j) * 0.3) * (c + 1) * 0.1;
      const [a, b] = [false, true].map((on) => withIt(on, () => runPassageNets(ears.net, 's', ears.times, x, 303, M, 7, start, n * 1.9)));
      for (const k of ['z', 'bar', 'pair'] as const) expect(most(a[k], b[k]), k).toBeLessThan(3e-3);
      expect(a.pair.filter((v) => v === -Infinity).length).toBe(b.pair.filter((v) => v === -Infinity).length);
    }
  });
  it('a whole song: the same sections, beats, drops and catchy part', () => {
    const x = sound(120), [a, b] = [false, true].map((on) => withIt(on, () => JSON.stringify({ ...analysePcm(x, SR, 'k', { ears: earsOf(model()) }), ms: 0, analysedAt: 0 })));
    expect(JSON.parse(a).beats.length).toBeGreaterThan(200);
    expect(JSON.parse(a).catchy).not.toBeNull();
    expect(b).toBe(a);
  }, 60_000);
  it('gives its memory back: twenty songs do not make it grow', () => {
    const x = sound(10);
    withIt(true, () => frameFeatures(x)), withIt(true, () => bands(x));
    const size = program.memory();
    for (let i = 0; i < 20; i++) withIt(true, () => (frameFeatures(x), bands(x)));
    expect(program.memory()).toBe(size);
  });
  it('is really asked, for each of the heavy steps', () => {
    program.model(model());
    const asked: string[] = [], spy = Object.fromEntries(Object.entries(program).map(([k, f]) => [k, (...a: never[]) => (asked.push(k), (f as (...a: never[]) => unknown)(...a))])) as typeof program, x = sound(90);
    setQuick(spy);
    analysePcm(x, SR, 'k', { ears: earsOf(model()) });
    expect([...new Set(asked)].sort()).toEqual(['bands', 'features', 'hear', 'model', 'passages']);
  });
  it('where the program cannot be fetched, everything still works', async () => {
    vi.stubGlobal('fetch', async () => { throw new Error('no internet'); });
    await loadQuick();
    expect(ask(() => 1)).toBeNull();
    expect(frameFeatures(sound(1)).n).toBeGreaterThan(30);
  });
  it('a program that fails in the middle of a song: the song is done in JavaScript, and it is not asked again', () => {
    // (a program that was never given the model stops with an error when it is asked to listen)
    const x = sound(90), ears = earsOf(model()), asked: string[] = [], bare = makeQuick(near('../analysis/quick/quick.wasm'));
    const plain = JSON.stringify({ ...analysePcm(x, SR, 'k', { ears }), ms: 0, analysedAt: 0 });
    setQuick({ ...bare, hear: (m) => (asked.push('hear'), bare.hear(m)), passages: (...a) => (asked.push('passages'), bare.passages(...a)) });
    expect(JSON.stringify({ ...analysePcm(x, SR, 'k', { ears }), ms: 0, analysedAt: 0 })).toBe(plain);
    expect(asked).toEqual(['hear']);
    expect(ask(() => 1)).toBeNull();
  }, 60_000);
});

describe('the transform in JavaScript', () => {
  it('is the power of the frame, as the formula says', () => {
    for (const n of [4, 8, 16, 32, 256]) {
      const x = Float32Array.from({ length: n }, (_, i) => Math.sin(i * 1.7) + 0.3 * Math.cos(i * i)), out = new Float32Array(n / 2 + 1);
      makeFft(n).power(x, out);
      for (let k = 0; k <= n / 2; k++) {
        let re = 0, im = 0;
        for (let i = 0; i < n; i++) (re += x[i] * Math.cos((2 * Math.PI * i * k) / n)), (im -= x[i] * Math.sin((2 * Math.PI * i * k) / n));
        expect(Math.abs(out[k] - (re * re + im * im)), `${n}, ${k}`).toBeLessThan(1e-5 * n);
      }
    }
  });
});

describe('quick.wasm and its source', () => {
  const check = (...a: string[]) => execFileSync(process.execPath, ['scripts/quick.mjs', '--check', ...a], { encoding: 'utf8', stdio: 'pipe' });
  it('belong together: change one and the check says so', () => {
    expect(check()).toMatch(/PASS/);
    const dir = 'node_modules/.cache/quick-check', lib = join(dir, 'native/core/src/maths.rs'), wasm = join(dir, 'src/analysis/quick/quick.wasm');
    try {
      mkdirSync(join(dir, 'src/analysis/quick'), { recursive: true });
      cpSync('native', join(dir, 'native'), { recursive: true });
      cpSync('src/analysis/quick/quick.wasm', wasm);
      // (line ends are git's business)
      writeFileSync(lib, readFileSync(lib, 'utf8').replaceAll('\n', '\r\n'));
      expect(check(dir)).toMatch(/PASS/);
      writeFileSync(lib, `${readFileSync(lib, 'utf8')}// changed`);
      expect(() => check(dir)).toThrow(/another source/);
      cpSync('native', join(dir, 'native'), { recursive: true });
      const b = readFileSync(wasm);
      b[b.length >> 1] ^= 1;
      writeFileSync(wasm, b);
      expect(() => check(dir)).toThrow(/FAIL|CompileError/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it('tells nothing about the computer it was built on', () => {
    expect(near('../analysis/quick/quick.wasm').toString('latin1')).not.toMatch(/[A-Za-z]:[\\/]|\/home\/|Users/);
  });
});
