import { expect, test } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { device, row, songs, SRC } from './helpers';

/** The second song's tempo (the first one's is 120). */
const B = +(process.env.BPM ?? 126);
/** A click on every beat (its own pitch, so both songs can be told apart in one recording). */
function clicks(dir: string, title: string, bpm: number, hz: number, seconds: number): string {
  const rate = 22_050, n = rate * seconds, b = Buffer.alloc(44 + n * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) {
    const t = (i / rate) % (60 / bpm);
    b.writeInt16LE(Math.round(14_000 * Math.exp(-t * 60) * Math.sin(2 * Math.PI * hz * t)), 44 + i * 2);
  }
  mkdirSync(dir, { recursive: true });
  const f = join(dir, `${title}.wav`);
  writeFileSync(f, b);
  return f;
}

test('drop mode: starts before the drop, crosses on the beat (measured in the recorded sound), queue order kept', async ({ browser }) => {
  const D = join(import.meta.dirname, '.out', 'drop');
  const { page: p, errors } = await device(browser);
  await songs(p, [clicks(D, 'Amber Clicks', 120, 900, 70), clicks(D, 'Brass Clicks', B, 3200, 70), clicks(D, 'Copper Clicks', 120, 900, 70)]);
  // What the analysis would find: 4/4 bars from 0, drops at 14 s / 7 bars.
  await p.evaluate(async ([src, B]) => {
    const { libraryStore, libraryDb } = await import(/* @vite-ignore */ `${src}library/store.ts`), { prefs } = await import(/* @vite-ignore */ `${src}prefs/prefs.ts`), { ANALYSIS_VERSION, PARTS_BY } = await import(/* @vite-ignore */ `${src}analysis/model.ts`);
    const d = await libraryDb();
    for (const t of libraryStore.get().tracks) {
      const bpm = t.title.startsWith('Brass') ? +B : 120, bar = 240 / bpm;
      const beats = Array.from({ length: Math.floor((70 / bar) * 4) }, (_, i) => (i * bar) / 4);
      await d.put('analysis', { version: ANALYSIS_VERSION, trackKey: t.trackKey, durationSec: 70, analysedAt: 1, ms: 1, bpm, bpmConf: 0.95, beats, downbeats: beats.filter((_: number, i: number) => i % 4 === 0), downbeatConf: 0.9, curveHz: 1, energy: [], bass: [], sections: [{ start: 0, end: 70, label: 'verse', group: 'A', loud: 0 }], hook: null, drops: [{ time: 7 * bar, conf: 1, buildStart: null }], chorusEntry: null, entry: { time: 7 * bar, kind: 'drop', conf: 1 }, catchy: { all: [(t.title.startsWith('Brass') ? 13 : 7) * bar, 60], indian: [(t.title.startsWith('Brass') ? 13 : 7) * bar, 60], ends: { all: null, indian: null } }, parts: { by: PARTS_BY, words: false } });
    }
    prefs.set({ dropMode: true, dropUntil: 'bars', dropBars: 8 });
  }, [SRC, B] as const);
  await row(p, 'Amber Clicks').click();
  const now = () => p.evaluate(async (src) => { const s = (await import(/* @vite-ignore */ `${src}player/player.ts`)).playerStore.get(); return { t: s.track?.title as string, at: s.position as number, playing: s.playing as boolean, left: s.queue.items.length - s.queue.index - 1 }; }, SRC);
  await expect.poll(async () => (await now()).at, { timeout: 15_000 }).toBeGreaterThan(4);
  expect((await now()).at).toBeLessThan(7);
  // The Queue card says what comes.
  await p.locator('.pb').getByRole('button', { name: /^Queue/ }).click();
  await expect(p.locator('.dm-say')).toContainText('“Brass Clicks” comes in');
  await expect(p.locator('.dm-say')).toContainText('on the beat');
  await p.waitForTimeout(500);
  await p.screenshot({ path: join(import.meta.dirname, '.out', 'drop-card.png') });
  // Forward to just before the crossing (at 30 s), then record what is heard.
  await p.evaluate(async (src) => (await import(/* @vite-ignore */ `${src}player/player.ts`)).player.seek(23), SRC);
  const rec = p.evaluate(async (src) => {
    const { getAnalyser, playerStore } = await import(/* @vite-ignore */ `${src}player/player.ts`);
    const a = getAnalyser() as AnalyserNode, c = a.context as AudioContext, parts: Float32Array[] = [];
    // (recorded on the audio thread: a busy page loses nothing)
    await c.audioWorklet.addModule(URL.createObjectURL(new Blob(["registerProcessor('e2e-tap', class extends AudioWorkletProcessor { process([i]) { if (i[0]) this.port.postMessage(i[0].slice()); return true; } })"], { type: 'text/javascript' })));
    const tap = new AudioWorkletNode(c, 'e2e-tap');
    tap.port.onmessage = (e) => void parts.push(e.data);
    a.connect(tap).connect(c.destination);
    const names: string[] = [];
    for (let i = 0; i < 190; i++) {
      await new Promise((r) => setTimeout(r, 100));
      const t = playerStore.get().track.title;
      if (names.at(-1) !== t) names.push(t);
    }
    tap.disconnect();
    a.disconnect(tap);
    const all = new Float32Array(parts.length * 128);
    parts.forEach((x, i) => all.set(x, i * 128));
    /** Click times of one song: its band's level crossing up, at least 0.2 s apart. */
    const hits = async (hz: number) => {
      const off = new OfflineAudioContext(1, all.length, c.sampleRate), s = off.createBufferSource(), buf = off.createBuffer(1, all.length, c.sampleRate);
      buf.getChannelData(0).set(all);
      s.buffer = buf;
      const f = [0, 1].map(() => { const b = off.createBiquadFilter(); b.type = 'bandpass'; b.frequency.value = hz; b.Q.value = 3; return b; });
      s.connect(f[0]).connect(f[1]).connect(off.destination);
      s.start();
      const d = (await off.startRendering()).getChannelData(0), out: { t: number; peak: number }[] = [], w = Math.round(c.sampleRate / 1000), env: number[] = [];
      for (let i = 0; i + w <= d.length; i += w) { let m = 0; for (let k = i; k < i + w; k++) m = Math.max(m, Math.abs(d[k])); env.push(m); }
      const loud = Math.max(...env);
      for (let i = 1; i < env.length; i++) {
        if (env[i] < loud * 0.12 || (out.length && i - out.at(-1)!.t * 1000 < 200)) continue;
        const peak = Math.max(...env.slice(i, i + 12)), at = env.slice(i, i + 12).findIndex((x) => x > peak * 0.5);
        out.push({ t: (i + at) / 1000, peak });
      }
      return out;
    };
    let clip = 0, gap = 0, run = 0;
    for (const x of all) { clip = Math.max(clip, Math.abs(x)); run = Math.abs(x) < 1e-5 ? run + 1 : 0; gap = Math.max(gap, run); }
    return { names, a: await hits(900), b: await hits(3200), clip, gap: gap / c.sampleRate };
  }, SRC);
  const r = await rec;
  expect(r.names).toEqual(['Amber Clicks', 'Brass Clicks']);
  // Every click of the new song that is heard together with the old one stands on it.
  const both = r.b.filter((b) => b.t <= r.a.at(-1)!.t + 0.05).map((b) => Math.min(...r.a.map((a) => Math.abs(a.t - b.t))) * 1000);
  console.log(`beats heard together: ${both.length}, apart by up to ${Math.max(...both).toFixed(0)} ms, middle ${[...both].sort((x, y) => x - y)[both.length >> 1]?.toFixed(0)} ms, peak ${r.clip.toFixed(2)}, longest silence ${r.gap.toFixed(2)} s`);
  expect(both.length).toBeGreaterThanOrEqual(8);
  expect(Math.max(...both)).toBeLessThan(30); // (within 5 ms at an equal or faster tempo; a slowed click is smeared by the browser's own stretching)
  expect(r.gap).toBeLessThan(0.6);
  // The new song eases back to its own tempo.
  await expect.poll(() => p.evaluate(async (src) => (await import(/* @vite-ignore */ `${src}player/audioLog.ts`)).audioLog.text() as string, SRC), { timeout: 20_000 }).toContain('drop: own tempo');
  const s = await now();
  expect([s.t, s.playing, s.left]).toEqual(['Brass Clicks', true, 1]);
  // Next in drop mode starts before the drop too; the switch off, a song starts at its start.
  await p.evaluate(async (src) => (await import(/* @vite-ignore */ `${src}player/player.ts`)).player.next(), SRC);
  await expect.poll(async () => (await now()).t).toBe('Copper Clicks');
  expect((await now()).at).toBeGreaterThanOrEqual(4);
  await p.locator('.dm-on').click();
  await p.keyboard.press('Escape');
  await row(p, 'Brass Clicks').click({ timeout: 6000 });
  await expect.poll(async () => (await now()).t).toBe('Brass Clicks');
  expect((await now()).at).toBeLessThan(2.5);
  expect(errors).toEqual([]);
  await p.context().close();
});

test('Catchy mode: a song analysed before there was a scorer starts from its old mark, and the new one is made quietly', async ({ browser }) => {
  const D = join(import.meta.dirname, '.out', 'drop');
  const { page: p, errors } = await device(browser);
  await songs(p, [clicks(D, 'Dusty Clicks', 120, 900, 100), clicks(D, 'Early Clicks', 120, 900, 100), clicks(D, 'Faint Clicks', 120, 900, 100), clicks(D, 'Grand Clicks', 120, 900, 100)]);
  await p.evaluate(async (src) => {
    const { libraryStore, libraryDb } = await import(/* @vite-ignore */ `${src}library/store.ts`), { prefs } = await import(/* @vite-ignore */ `${src}prefs/prefs.ts`), { ANALYSIS_VERSION, PARTS_BY } = await import(/* @vite-ignore */ `${src}analysis/model.ts`);
    const d = await libraryDb(), downbeats = Array.from({ length: 50 }, (_, i) => i * 2);
    for (const t of libraryStore.get().tracks) await d.put('analysis', { version: ANALYSIS_VERSION, trackKey: t.trackKey, durationSec: 100, analysedAt: 1, ms: 1, bpm: 120, bpmConf: 0.95, beats: downbeats, downbeats, downbeatConf: 0.9, curveHz: 1, energy: [], bass: [], sections: [{ start: 0, end: 100, label: 'verse', group: 'A', loud: 0 }], hook: null, drops: [], chorusEntry: 40, entry: { time: 40, kind: 'chorus', conf: 1 } });
    prefs.set({ dropMode: true, dropUntil: 'bars', dropBars: 32 });
  }, SRC);
  await row(p, 'Dusty Clicks').click();
  const at = () => p.evaluate(async (src) => (await import(/* @vite-ignore */ `${src}player/player.ts`)).playerStore.get().position as number, SRC);
  await expect.poll(at, { timeout: 15_000 }).toBeGreaterThan(29);
  // Every song, the playing one and those that come later, gets its new mark while the music goes on.
  const made = () => p.evaluate(async (src) => ((await (await (await import(/* @vite-ignore */ `${src}library/store.ts`)).libraryDb()).getAll('analysis')) as { catchy?: { all: number[] } }[]).filter((a) => a.catchy?.all.length === 1).length, SRC);
  await expect.poll(made, { timeout: 60_000 }).toBe(4);
  // The two ways can be told apart and chosen.
  await p.locator('.pb').getByRole('button', { name: /^Queue/ }).click();
  const ways = p.getByRole('group', { name: 'How the catchy part is found' });
  await expect(ways.getByRole('button', { name: 'New' })).toHaveAttribute('aria-pressed', 'true');
  await ways.getByRole('button', { name: 'Before' }).click();
  await expect(ways.getByRole('button', { name: 'Before' })).toHaveAttribute('aria-pressed', 'true');
  expect(errors).toEqual([]);
});

test('Catchy mode, the whole part: a song starts with the lines before its catchy part and gives way where that part ends', async ({ browser }) => {
  const D = join(import.meta.dirname, '.out', 'drop');
  const { page: p, errors } = await device(browser);
  await songs(p, [clicks(D, 'Hollow Clicks', 120, 900, 100), clicks(D, 'Ivory Clicks', 120, 900, 100)]);
  await p.evaluate(async (src) => {
    const { libraryStore, libraryDb } = await import(/* @vite-ignore */ `${src}library/store.ts`), { ANALYSIS_VERSION, PARTS_BY } = await import(/* @vite-ignore */ `${src}analysis/model.ts`), { prefs } = await import(/* @vite-ignore */ `${src}prefs/prefs.ts`);
    const d = await libraryDb(), beats = Array.from({ length: 200 }, (_, i) => i / 2), sec = (start: number, end: number, label: string) => ({ start, end, label, group: label[0].toUpperCase(), loud: 0 });
    // The catchy part is at 60 to 80 s; the lines before it begin at 30 s.
    for (const t of libraryStore.get().tracks) await d.put('analysis', { version: ANALYSIS_VERSION, trackKey: t.trackKey, durationSec: 100, analysedAt: 1, ms: 1, bpm: 120, bpmConf: 0.95, beats, downbeats: beats.filter((_: number, i: number) => i % 4 === 0), downbeatConf: 0.9, curveHz: 1, energy: [], bass: [], sections: [sec(0, 30, 'intro'), sec(30, 60, 'verse'), sec(60, 80, 'chorus'), sec(80, 100, 'outro')], hook: null, drops: [], chorusEntry: 60, entry: { time: 60, kind: 'chorus', conf: 1 }, catchy: { all: [60, 20], indian: [60, 20], ends: { all: 80, indian: 80 } }, parts: { by: PARTS_BY, words: false } });
    prefs.set({ dropMode: true, dropUntil: 'bars', dropBars: 8 });
  }, SRC);
  const now = () => p.evaluate(async (src) => { const s = (await import(/* @vite-ignore */ `${src}player/player.ts`)).playerStore.get(); return { t: s.track?.title as string, at: s.position as number }; }, SRC);
  await row(p, 'Ivory Clicks').click(); // (the player bar is there once something plays)
  await p.locator('.pb').getByRole('button', { name: /^Queue/ }).click();
  const whole = p.getByRole('button', { name: 'Whole part' });
  await expect(whole).toHaveAttribute('aria-pressed', 'false');
  await whole.click();
  await expect(whole).toHaveAttribute('aria-pressed', 'true');
  await p.keyboard.press('Escape');
  await row(p, 'Hollow Clicks').click();
  // (a slow computer still has the song before for a moment, and that one is past 29 s too)
  await expect.poll(async () => (await now()).t, { timeout: 15_000 }).toBe('Hollow Clicks');
  await expect.poll(async () => (await now()).at, { timeout: 15_000 }).toBeGreaterThan(29);
  expect((await now()).at).toBeLessThan(36);
  await p.evaluate(async (src) => (await import(/* @vite-ignore */ `${src}player/player.ts`)).player.seek(74), SRC);
  await p.waitForTimeout(3000);
  expect((await now()).t).toBe('Hollow Clicks'); // (8 bars would have ended at 76 s)
  await expect.poll(async () => (await now()).t, { timeout: 16_000 }).toBe('Ivory Clicks');
  expect((await now()).at).toBeGreaterThan(28);
  expect((await now()).at).toBeLessThan(46);
  expect(errors).toEqual([]);
});
