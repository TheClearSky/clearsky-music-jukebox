import { afterEach, expect, it, vi } from 'vitest';
import { analyseInWorker } from '@/analysis/analysisClient';
import { profileInWorker } from '@/understand/signalService';

/** What the page tells the worker of a song, and what it remembers of the one before (each song has a worker of its own). */
type Ask = { plain?: boolean; profile?: unknown };
const asked: Ask[] = [];
let answer: object = {};
class FakeWorker {
  onmessage: ((e: { data: unknown }) => void) | null = null;
  onerror = null;
  terminate() {}
  postMessage(m: Ask) {
    asked.push(m);
    queueMicrotask(() => this.onmessage?.({ data: answer }));
  }
}
afterEach(() => (vi.unstubAllGlobals(), vi.useRealTimers()));

it('a quick program that did not come is waited for once, not with every song; ten minutes later it is asked for again', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('Worker', FakeWorker);
  const song = () => analyseInWorker(new Float32Array(8), 'k', null), done = { type: 'done', analysis: { bpm: 1 }, profile: null, featuresMs: 0 };
  answer = { ...done, came: true };
  await song();
  await song();
  answer = { ...done, came: false };
  await song();
  answer = done; // (a worker that did not try says nothing about it)
  expect(await song()).toEqual({ bpm: 1 });
  answer = { ...done, profile: { p: 1 } };
  expect(await profileInWorker(new Float32Array(8), 'k', null, null)).toMatchObject({ profile: { p: 1 }, analysis: { bpm: 1 } });
  expect(asked.map((x) => [x.plain, !!x.profile])).toEqual([[false, false], [false, false], [false, false], [true, false], [true, true]]);
  vi.setSystemTime(Date.now() + 601_000);
  await song();
  expect(asked.at(-1)!.plain).toBe(false);
});
it('an error in the worker is an error here, and still tells that the program did not come', async () => {
  vi.stubGlobal('Worker', FakeWorker);
  answer = { type: 'error', message: 'no model', came: false };
  await expect(analyseInWorker(new Float32Array(8), 'k', null)).rejects.toThrow('no model');
  await analyseInWorker(new Float32Array(8), 'k', null).catch(() => {});
  expect(asked.at(-1)!.plain).toBe(true);
});
