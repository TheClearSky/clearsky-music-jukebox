import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { analysedKeys, exportLabels, getAnalysis, getLabels, importLabels, putAnalysis, putLabels } from '@/analysis/cache';
import { ANALYSIS_VERSION, type SongAnalysis } from '@/analysis/model';
import { createAnalysisQueue } from '@/analysis/queue';
import { openLibraryDb } from '@/library/db';

const fake = (trackKey: string, version = ANALYSIS_VERSION): SongAnalysis => ({
  version, trackKey, durationSec: 100, analysedAt: 0, ms: 1, bpm: 120, bpmConf: 1, beats: [], downbeats: [], downbeatConf: 0,
  curveHz: 2, energy: [], bass: [], sections: [], hook: null, drops: [], chorusEntry: null, entry: { time: 0, kind: 'start', conf: 0 },
});

describe('analysis queue', () => {
  it('runs one song at a time in order, skips analysed ones, and counts skips and failures', async () => {
    const log: string[] = [];
    let running = 0, maxRunning = 0;
    const saved: string[] = [];
    const q = createAnalysisQueue({
      isDone: async (k) => k === 'cached',
      analyse: async (k) => {
        running++;
        maxRunning = Math.max(maxRunning, running);
        log.push(k);
        await new Promise((r) => setTimeout(r, 5));
        running--;
        if (k === 'locked') return 'skip';
        if (k === 'broken') throw new Error('bad file');
        return fake(k);
      },
      save: async (a) => void saved.push(a.trackKey),
      idle: async () => {},
    });
    const none: string[] = [];
    q.onGiveUp((k) => void none.push(k));
    q.enqueue(['a', 'cached', 'locked', 'broken', 'b']);
    q.enqueue(['a', 'c']); // 'a' is already waiting or running: not added twice
    await q.drained();
    expect(maxRunning).toBe(1);
    expect(log).toEqual(['a', 'locked', 'broken', 'b', 'c']);
    expect(saved).toEqual(['a', 'b', 'c']);
    expect(none).toEqual(['locked', 'broken']); // told: no result is coming for these
    expect(q.state()).toMatchObject({ done: 3, skipped: 1, failed: 1, pending: 0, running: false });
  });

  it('pausing aborts the running song and puts it back first; resume finishes everything; front jumps the line', async () => {
    const order: string[] = [];
    const q = createAnalysisQueue({
      isDone: async () => false,
      analyse: (k, signal) =>
        new Promise((resolve, reject) => {
          const t = setTimeout(() => (order.push(k), resolve(fake(k))), 20);
          signal.addEventListener('abort', () => (clearTimeout(t), reject(new DOMException('x', 'AbortError'))));
        }),
      save: async () => {},
      idle: async () => {},
    });
    q.enqueue(['a', 'b', 'c']);
    await new Promise((r) => setTimeout(r, 5));
    q.pause();
    await q.drained();
    expect(q.state()).toMatchObject({ paused: true, pending: 3, done: 0 });
    q.enqueue(['c'], { front: true });
    q.resume();
    await q.drained();
    expect(order).toEqual(['c', 'a', 'b']);
  });
});

describe('analysis + labels storage (DB v4)', () => {
  it('the v4 upgrade keeps a v3 library and adds the analysis and labels stores', async () => {
    const name = `test-v4-${Math.random()}`;
    const { openDB } = await import('idb');
    const v3 = await openDB(name, 3, {
      upgrade(db) {
        db.createObjectStore('tracks', { keyPath: ['folderId', 'fileKey'] });
        db.createObjectStore('folders', { keyPath: 'id' });
        db.createObjectStore('meta');
        db.createObjectStore('likes', { keyPath: 'trackKey' });
      },
    });
    await v3.put('likes', { trackKey: 'k1', at: 5 });
    v3.close();
    const db = await openLibraryDb(name);
    expect(await db.get('likes', 'k1')).toEqual({ trackKey: 'k1', at: 5 });
    expect([...db.objectStoreNames]).toEqual(expect.arrayContaining(['analysis', 'labels', 'likes']));
    db.close();
  });

  it('caches analyses by trackKey and ignores ones from an older analyser version', async () => {
    const db = await openLibraryDb(`test-an-${Math.random()}`);
    await putAnalysis(db, fake('new'));
    await putAnalysis(db, fake('old', ANALYSIS_VERSION - 1));
    expect((await getAnalysis(db, 'new'))?.bpm).toBe(120);
    expect(await getAnalysis(db, 'old')).toBeNull();
    expect([...(await analysedKeys(db))]).toEqual(['new']);
  });

  it('labels round-trip through export and import (newer copy wins)', async () => {
    const db = await openLibraryDb(`test-lab-${Math.random()}`);
    await putLabels(db, { trackKey: 'k', fileKey: 'f.opus', title: 'T', artist: 'A', durationSec: 90, updatedAt: 10, marks: [{ t: 30, label: 'chorus' }, { t: 0, label: 'intro' }] });
    expect((await getLabels(db, 'k'))!.marks.map((m) => m.t)).toEqual([0, 30]);
    const file = JSON.parse(JSON.stringify(await exportLabels(db)));
    const db2 = await openLibraryDb(`test-lab2-${Math.random()}`);
    expect(await importLabels(db2, file)).toBe(1);
    expect(await importLabels(db2, file)).toBe(0); // same age: kept
    expect((await getLabels(db2, 'k'))!.marks).toHaveLength(2);
    await expect(importLabels(db2, { kind: 'other' })).rejects.toThrow();
  });
});
