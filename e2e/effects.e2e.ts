import { expect, test } from '@playwright/test';
import { SRC, device, type Device } from './helpers';

/* M15 Advanced Effects: every effect measured in the real sound chain (offline, as a download renders it). */
let one: Device | null = null;
test.afterEach(async () => {
  expect(one?.errors ?? []).toEqual([]);
  await one?.page.context().close();
});

type Case = { t: string; v: Record<string, number> };
/** Loudness, highest peak, level at some frequencies, and how far each ear is from the plain sound. */
type Seen = { rms: [number, number]; peak: number; diff: number; at: Record<number, number>; tail: number; swing: number };

test('each effect: neutral settings change nothing, and the others do what they say', async ({ browser }) => {
  one = await device(browser);
  const run = (list: Case[], hz = 440, seconds = 2) => one!.page.evaluate(async ([src, list, hz, seconds]) => {
    const { buildGraph } = await import(/* @vite-ignore */ `${src}player/graph/build.ts`);
    const RATE = 48000;
    const render = async (nodes: { id: string; t: string; x: number; y: number; v: object }[]) => {
      const off = new OfflineAudioContext(2, RATE * (seconds as number), RATE);
      const osc = off.createOscillator(), amp = off.createGain();
      osc.frequency.value = hz as number;
      amp.gain.value = 0.25;
      const ids = ['in', ...nodes.map((n) => n.id), 'out'];
      const b = buildGraph(off, { nodes, wires: ids.slice(1).map((x, i) => [ids[i], x]) });
      await b.ready;
      osc.connect(amp).connect(b.input);
      b.output.connect(off.destination);
      osc.start();
      osc.stop((seconds as number) * 0.75);
      const buf = await off.startRendering();
      return [buf.getChannelData(0), buf.getChannelData(1)];
    };
    const plain = await render([]);
    const out: Seen[] = [];
    for (const c of list as Case[]) {
      const d = await render([{ id: 'n1', t: c.t, x: 0, y: 0, v: c.v }]);
      const a = RATE * 0.5, z = RATE * (seconds as number) * 0.7;
      const rms = (x: Float32Array, i = a, j = z) => { let s = 0; for (let n = i | 0; n < (j | 0); n++) s += x[n] * x[n]; return Math.sqrt(s / (j - i)); };
      const at: Record<number, number> = {};
      for (const f of [110, 220, 340, 440, 540, 880, 1320, 1760, 2200]) {
        let re = 0, im = 0;
        for (let n = a; n < a + RATE / 2; n++) (re += d[0][n] * Math.cos((2 * Math.PI * f * n) / RATE), im += d[0][n] * Math.sin((2 * Math.PI * f * n) / RATE));
        at[f] = (2 * Math.hypot(re, im)) / (RATE / 2);
      }
      const parts = Array.from({ length: 36 }, (_, i) => rms(d[0], a + i * 1200, a + (i + 1) * 1200));
      out.push({ rms: [rms(d[0]), rms(d[1])], peak: Math.max(...d.map((x) => x.reduce((m, y) => Math.max(m, Math.abs(y)), 0))), diff: Math.max(...d[0].subarray(0, z).map((x, i) => Math.abs(x - plain[0][i]))), at, tail: rms(d[0], RATE * (seconds as number) * 0.78, RATE * (seconds as number) * 0.95), swing: Math.max(...parts) / Math.max(1e-9, Math.min(...parts)) });
    }
    return out;
  }, [SRC, list, hz, seconds] as const);

  const flat: Case[] = [
    { t: 'gain', v: { db: 0 } }, { t: 'eq3', v: {} }, { t: 'pan', v: {} }, { t: 'widener', v: {} }, { t: 'pitchShift', v: {} },
    { t: 'chebyshev', v: { order: 1, wet: 1 } }, { t: 'tremolo', v: { depth: 0 } }, { t: 'autoPanner', v: { depth: 0 } },
    ...['distortion', 'chebyshev', 'bitCrusher', 'chorus', 'phaser', 'vibrato', 'autoFilter', 'autoWah', 'delay', 'pingPong', 'reverb', 'jcReverb'].map((t) => ({ t, v: { wet: 0 } })),
  ];
  const same = await run(flat);
  same.forEach((r, i) => expect([flat[i].t, r.diff < 0.001], `${flat[i].t} ${r.diff}`).toEqual([flat[i].t, true]));

  const strong: Case[] = [
    { t: 'gain', v: { db: -6 } }, { t: 'filter', v: { type: 0, hz: 110 } }, { t: 'filter', v: { type: 1, hz: 110 } }, { t: 'eq3', v: { mid: 6 } },
    { t: 'compressor', v: { threshold: -40, ratio: 20 } }, { t: 'pan', v: { pan: 1 } }, { t: 'distortion', v: { amount: 0.8 } }, { t: 'chebyshev', v: { order: 3, wet: 1 } },
    { t: 'bitCrusher', v: { bits: 3 } }, { t: 'chorus', v: { wet: 1 } }, { t: 'phaser', v: {} }, { t: 'tremolo', v: { rate: 4, depth: 1, shape: 1 } },
    { t: 'vibrato', v: { depth: 1 } }, { t: 'autoFilter', v: { rate: 4, hz: 60, octaves: 5 } }, { t: 'autoWah', v: { hz: 60 } }, { t: 'autoPanner', v: { rate: 2 } },
    { t: 'delay', v: { time: 0.2, feedback: 0.6, wet: 0.5 } }, { t: 'pingPong', v: { time: 0.2, feedback: 0.6, wet: 0.5 } }, { t: 'reverb', v: { wet: 1 } }, { t: 'jcReverb', v: { room: 0.9, wet: 1 } },
    { t: 'freqShift', v: { shift: 100 } }, { t: 'pitchShift', v: { semitones: 12 } }, { t: 'widener', v: { width: 0 } }, { t: 'freqShift', v: { shift: -100 } },
  ];
  const r = await run(strong);
  console.log(strong.map((c, i) => `${c.t.padEnd(12)} rms ${r[i].rms.map((x) => x.toFixed(3)).join(' ')} peak ${r[i].peak.toFixed(2)} tail ${r[i].tail.toFixed(4)} swing ${r[i].swing.toFixed(1)}`).join('\n'));
  const by = (t: string, n = 0) => r[strong.map((c, i) => [c.t, i] as const).filter(([x]) => x === t)[n][1]];
  const RMS = 0.25 / Math.SQRT2;
  for (const [i, x] of r.entries()) expect([strong[i].t, Number.isFinite(x.peak), x.peak < 1.2]).toEqual([strong[i].t, true, true]); // (no broken numbers, nothing that grows without end)
  expect(by('gain').rms[0]).toBeCloseTo(RMS / 2, 2);
  expect(by('filter').rms[0]).toBeLessThan(RMS * 0.12);
  expect(by('filter', 1).rms[0]).toBeGreaterThan(RMS * 0.9);
  expect(by('eq3').rms[0]).toBeGreaterThan(RMS * 1.3);
  expect(by('compressor').diff).toBeGreaterThan(0.02);
  expect(by('pan').rms[0]).toBeLessThan(0.001);
  expect(by('distortion').at[1320]).toBeGreaterThan(0.02);
  expect(by('distortion').rms[0] / RMS).toBeLessThan(1.6); // (louder is not what it is for)
  expect(by('chebyshev').at[1320]).toBeGreaterThan(0.02);
  expect(by('chebyshev').rms[0] / RMS).toBeLessThan(1.6);
  expect(by('bitCrusher').at[1320] + by('bitCrusher').at[2200]).toBeGreaterThan(0.01);
  for (const t of ['chorus', 'phaser', 'vibrato']) expect([t, by(t).diff > 0.05]).toEqual([t, true]);
  expect(by('tremolo').swing).toBeGreaterThan(8);
  expect(by('autoFilter').swing).toBeGreaterThan(2);
  expect(by('autoWah').rms[0]).toBeGreaterThan(RMS * 0.3); // (it opened: 60 Hz alone would leave almost nothing)
  expect(by('autoPanner').swing).toBeGreaterThan(5);
  for (const t of ['delay', 'pingPong', 'reverb', 'jcReverb']) expect([t, by(t).tail > 0.004]).toEqual([t, true]);
  expect([by('freqShift').at[540] > 0.2, by('freqShift').at[340] < 0.01, by('freqShift', 1).at[340] > 0.2]).toEqual([true, true, true]);
  expect(by('pitchShift').at[880]).toBeGreaterThan(by('pitchShift').at[440] * 4);
});

test('every scene the chat can build: heard, about as loud as the song, and never broken', async ({ browser }) => {
  one = await device(browser);
  const got = await one.page.evaluate(async (src) => {
    const { buildGraph } = await import(/* @vite-ignore */ `${src}player/graph/build.ts`);
    const { SCENE_NAMES, wire } = await import(/* @vite-ignore */ `${src}chat/wire.ts`);
    const { EMPTY, READY } = await import(/* @vite-ignore */ `${src}player/graph/ready.ts`);
    const RATE = 48000, S = 4;
    // A song in short, always the same: chords and a bass that move every quarter second, a beat, and soft pink noise.
    // (steady tones would not do: an echo or a phaser cancels them in a way it never does with music)
    const song = new AudioBuffer({ numberOfChannels: 2, length: RATE * S, sampleRate: RATE });
    const roots = [220, 262, 196, 294, 247, 330, 175, 208, 233, 277, 311, 185, 220, 349, 165, 262];
    for (let c = 0; c < 2; c++) {
      const d = song.getChannelData(c);
      let seed = 7 + c, pink = 0;
      for (let n = 0; n < d.length; n++) {
        const t = n / RATE, step = Math.floor(t * 4), at = t * 4 - step, f = roots[step], beat = Math.exp(-((t * 2) % 1) * 9);
        seed = (seed * 16807) % 2147483647;
        const white = seed / 1073741823 - 1;
        pink = pink * 0.97 + white * 0.12;
        const note = Math.min(1, at * 30) * Math.exp(-at * 1.5);
        d[n] = 0.12 * Math.sin(Math.PI * 0.5 * f * t) + note * 0.05 * [1, 1.26, 1.5, 3, 5, 8].reduce((a, k, i) => a + Math.sin(2 * Math.PI * f * k * t + c * i) / (1 + i * 0.4), 0) + 0.12 * beat * white + 0.1 * pink;
      }
    }
    const render = async (g: unknown) => {
      const off = new OfflineAudioContext(2, RATE * S, RATE), s = off.createBufferSource(), b = buildGraph(off, g);
      s.buffer = song;
      await b.ready;
      s.connect(b.input);
      b.output.connect(off.destination);
      s.start();
      const o = await off.startRendering();
      return [o.getChannelData(0), o.getChannelData(1)];
    };
    const loud = (d: Float32Array[]) => 10 * Math.log10(d.reduce((a, x) => a + x.subarray(RATE).reduce((p, y) => p + y * y, 0) / (x.length - RATE), 0) / 2);
    const plain = await render(EMPTY), base = loud(plain);
    const all: [string, unknown][] = [...SCENE_NAMES.map((s: string) => [s, wire(undefined, { scene: [s] }).graph]), ...READY.map((r: { graph: { name: string } }) => [`ready ${r.graph.name}`, r.graph])];
    const out: { name: string; db: number; peak: number; diff: number; again: number }[] = [];
    for (const [name, g] of all) {
      const d = await render(g);
      const again = await render(g); // (the same effects sound the same every time they are built)
      out.push({ name, db: loud(d) - base, peak: Math.max(...d.map((x) => x.reduce((m, y) => Math.max(m, Math.abs(y)), 0))), diff: loud(d.map((x, c) => x.map((y, i) => y - plain[c][i]))) - base, again: loud(again) - base });
    }
    return out;
  }, SRC);
  console.log(got.map((x) => `${x.name.padEnd(18)} ${x.db.toFixed(1).padStart(6)} dB  peak ${x.peak.toFixed(2)}  change ${x.diff.toFixed(1)} dB`).join('\n'));
  for (const x of got) {
    expect([x.name, Number.isFinite(x.db), x.peak < 1.6]).toEqual([x.name, true, true]);
    // (the ready-made ones are as they were picked: only not silent and not a shock)
    expect(Math.abs(x.db), `${x.name}: ${x.db.toFixed(1)} dB against the song`).toBeLessThan(x.name.startsWith('ready') ? 11 : 4);
    expect(Math.abs(x.again - x.db), `${x.name}: the same again`).toBeLessThan(1);
    expect(x.diff, `${x.name} is heard`).toBeGreaterThan(-14);
  }
});
